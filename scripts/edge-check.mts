/**
 * End-to-end check of the pool Durable Object.
 *
 *   node --import tsx scripts/edge-check.mts --url http://127.0.0.1:8787 --token dev
 *
 * It talks to the deployed shape, not to internals: bearer auth, HTTP registry
 * calls, ticketed WebSockets, command delivery and ack. Run it against `wrangler
 * dev` first and against the production worker second; the same assertions must
 * pass both times. Every run uses a random address range so a persistent pool does
 * not confuse the duplicate check.
 */
import assert from "node:assert/strict";

import type { PoolSnapshot, ServerMessage } from "../src/pool/protocol.ts";
import type { ExitRecord, RegisterResult } from "../src/pool/registry.ts";

function arg(name: string, fallback = ""): string {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

const url = arg("--url", process.env.TUXPOOL_POOL_URL ?? "http://127.0.0.1:8787").replace(
  /\/$/,
  "",
);
const token = arg("--token", process.env.TUXPOOL_POOL_TOKEN ?? "dev-token");

let passed = 0;
function ok(label: string): void {
  passed += 1;
  console.log(`  ok  ${label}`);
}

async function api<T>(path: string, body?: unknown, expect = 200): Promise<T> {
  const response = await fetch(`${url}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  assert.equal(
    response.status,
    expect,
    `${path} expected ${expect}, got ${response.status}: ${text.slice(0, 200)}`,
  );
  return (text === "" ? null : JSON.parse(text)) as T;
}

interface Pending {
  messages: ServerMessage[];
  waiters: { match: (message: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[];
}

function watch(socket: WebSocket): Pending {
  const state: Pending = { messages: [], waiters: [] };
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String((event as MessageEvent).data)) as ServerMessage;
    state.messages.push(message);
    for (const waiter of [...state.waiters]) {
      if (waiter.match(message)) {
        state.waiters.splice(state.waiters.indexOf(waiter), 1);
        waiter.resolve(message);
      }
    }
  });
  return state;
}

function waitFor(
  state: Pending,
  match: (message: ServerMessage) => boolean,
  label: string,
  timeoutMs = 10_000,
): Promise<ServerMessage> {
  const hit = state.messages.find(match);
  if (hit !== undefined) return Promise.resolve(hit);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), timeoutMs);
    state.waiters.push({
      match,
      resolve: (message) => {
        clearTimeout(timer);
        resolve(message);
      },
    });
  });
}

async function socket(claims: unknown): Promise<{ ws: WebSocket; state: Pending }> {
  const ticket = await api<{ ticket: string }>("/v1/ticket", claims);
  assert.ok(ticket.ticket.length > 20, "ticket looks real");
  const base = url.replace(/^http/, "ws");
  const ws = new WebSocket(`${base}/v1/socket?ticket=${encodeURIComponent(ticket.ticket)}`);
  const state = watch(ws);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("socket failed to open")), { once: true });
  });
  return { ws, state };
}

const octet = () => 1 + Math.floor(Math.random() * 250);
const prefix = `10.${octet()}.${octet()}`;
const ip = (n: number) => `${prefix}.${n}`;

function exit(over: Partial<ExitRecord> & Pick<ExitRecord, "ip" | "slot">): ExitRecord {
  return {
    port: 30_000,
    country: "United States",
    city: "Springfield",
    bucket: "203.0.113.9",
    live: true,
    firstSeen: Date.now(),
    lastSeen: Date.now(),
    ...over,
  };
}

async function main(): Promise<void> {
  console.log(`pool: ${url}`);

  const health = await api<{ ok: boolean }>("/health");
  assert.equal(health.ok, true);
  ok("health");

  const unauthorized = await fetch(`${url}/v1/list`);
  assert.equal(unauthorized.status, 401);
  const badTicket = await fetch(`${url}/v1/ticket`, { method: "POST" });
  assert.equal(badTicket.status, 401);
  ok("unauthenticated reads and ticket requests are refused");

  const ui = await socket({ role: "ui" });
  const hello = (await waitFor(ui.state, (m) => m.type === "hello", "ui hello")) as Extract<
    ServerMessage,
    { type: "hello" }
  >;
  assert.equal(hello.role, "ui");
  assert.ok(hello.snapshot.version === 1);
  ok("ui socket connects and receives a snapshot");

  // Two runners, same address: the registry must evict one, not keep both.
  const first = await api<RegisterResult>("/v1/register", {
    record: exit({ ip: ip(1), port: 30_001, slot: "edge-slot-0", firstSeen: 1_000 }),
  });
  assert.equal(first.status, "kept");
  const broadcast = (await waitFor(
    ui.state,
    (m) => m.type === "snapshot" && m.snapshot.exits.some((e) => e.ip === ip(1)),
    "duplicate broadcast",
  )) as Extract<ServerMessage, { type: "snapshot" }>;
  assert.ok(broadcast.snapshot.counts.exits >= 1);
  ok("register is accepted and broadcast to the cockpit");

  const second = await api<RegisterResult>("/v1/register", {
    record: exit({ ip: ip(1), port: 30_002, slot: "edge-slot-1", firstSeen: 2_000 }),
  });
  assert.equal(second.status, "shadowed");
  assert.equal(second.evicted.length, 1);
  // Two live copies settle on the earlier exit, so the newcomer is the loser.
  assert.equal(second.evicted[0]?.slot, "edge-slot-1");
  ok("a duplicate is shadowed and the loser is evicted");

  const after = await api<ExitRecord[]>("/v1/list");
  const copies = after.filter((record) => record.ip === ip(1));
  assert.equal(copies.length, 1);
  assert.equal(copies[0]?.slot, "edge-slot-0");
  ok("exactly one copy of the address remains");

  // Only the holder may remove an exit; the loser must not be able to delete it.
  const refused = await api<{ removed: boolean }>("/v1/unregister", {
    ip: ip(1),
    port: 30_001,
    slot: "edge-slot-1",
  });
  assert.equal(refused.removed, false);
  const removed = await api<{ removed: boolean }>("/v1/unregister", {
    ip: ip(1),
    port: 30_001,
    slot: "edge-slot-0",
  });
  assert.equal(removed.removed, true);
  assert.equal(
    (await api<ExitRecord[]>("/v1/list")).some((record) => record.ip === ip(1)),
    false,
  );
  ok("unregister removes the exit only for the slot that holds it");

  // Liveness outranks age: a dead older copy loses to a live newer one.
  await api<RegisterResult>("/v1/register", {
    record: exit({ ip: ip(2), port: 30_003, slot: "edge-slot-0", live: false, firstSeen: 500 }),
  });
  const live = await api<RegisterResult>("/v1/register", {
    record: exit({ ip: ip(2), port: 30_004, slot: "edge-slot-1", live: true, firstSeen: 900 }),
  });
  assert.equal(live.status, "kept");
  const liveness = (await api<ExitRecord[]>("/v1/list")).filter((r) => r.ip === ip(2));
  assert.deepEqual(
    liveness.map((r) => r.slot),
    ["edge-slot-1"],
  );
  ok("a live exit beats a dead one even when the dead one is older");

  // A runner socket, then a command that must reach it and come back acked.
  const runner = await socket({ role: "runner", slot: "edge-slot-1", runId: "run-edge-check" });
  const runnerHello = (await waitFor(
    runner.state,
    (m) => m.type === "hello",
    "runner hello",
  )) as Extract<ServerMessage, { type: "hello" }>;
  assert.equal(runnerHello.slot, "edge-slot-1");
  ok("runner socket connects with its slot");

  const command = await api<{ id: string; status: string }>(
    "/v1/command",
    { action: "drain", slot: "edge-slot-1" },
    202,
  );
  const delivered = (await waitFor(
    runner.state,
    (m) => m.type === "command" && m.command.id === command.id,
    "command delivery",
  )) as Extract<ServerMessage, { type: "command" }>;
  assert.equal(delivered.command.action, "drain");
  ok("command is delivered to the connected runner");

  runner.ws.send(JSON.stringify({ type: "ack", id: command.id, ok: true, result: "draining" }));
  const acked = (await waitFor(
    ui.state,
    (m) =>
      m.type === "snapshot" &&
      m.snapshot.commands.some((c) => c.id === command.id && c.status === "acked"),
    "command ack",
  )) as Extract<ServerMessage, { type: "snapshot" }>;
  const record = acked.snapshot.commands.find((c) => c.id === command.id);
  assert.equal(record?.result, "draining");
  ok("ack updates the command and reaches the cockpit");

  const nowhere = await api<{ status: string }>(
    "/v1/command",
    { action: "stop", slot: "edge-slot-404" },
    502,
  );
  assert.equal(nowhere.status, "failed");
  ok("a command to an absent slot fails instead of hanging");

  runner.ws.close();
  ui.ws.close();

  const snapshot = await api<PoolSnapshot>("/v1/snapshot");
  assert.ok(snapshot.slots.some((slot) => slot.slot === "edge-slot-1"));
  ok("snapshot exposes slots for the cockpit");

  // Leave the pool as we found it: these addresses are not real exits.
  for (const [recordIp, port, slot] of [
    [ip(1), 30_001, "edge-slot-0"],
    [ip(2), 30_004, "edge-slot-1"],
  ] as const) {
    await api("/v1/unregister", { ip: recordIp, port, slot });
  }
  ok("the checks clean up after themselves");

  // --- browser session authentication ---------------------------------------
  // Node's fetch has no cookie jar, so the Set-Cookie header is parsed and sent
  // back by hand, exactly as a browser would.
  const sessionPath = `${url}/v1/session`;
  const jsonPost = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(sessionPath, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  const wrongToken = "definitely-not-the-pool-token-03";
  const wrong = await jsonPost({ token: wrongToken });
  const wrongBody = await wrong.text();
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get("set-cookie"), null, "a wrong token sets no cookie");
  assert.equal(wrongBody.includes(wrongToken), false, "the wrong token is never echoed");
  ok("a wrong session token is refused with no cookie and no echo");

  const login = await jsonPost({ token });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get("set-cookie") ?? "";
  assert.match(
    setCookie,
    /^tuxpool_session=[^;]+; HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=604800$/,
  );
  assert.deepEqual(await login.json(), { ok: true });
  const sessionValue = /^tuxpool_session=([^;]+)/.exec(setCookie)?.[1];
  assert.ok(sessionValue !== undefined && sessionValue.length > 20, "session value looks real");
  ok("the correct token sets the exact session cookie flags");

  const cookieHeader = `tuxpool_session=${sessionValue}`;

  const read = await fetch(sessionPath, { headers: { cookie: cookieHeader } });
  assert.equal(read.status, 200);
  assert.deepEqual(await read.json(), { valid: true });
  ok("GET reports a cookie session as valid");

  const logout = await fetch(sessionPath, {
    method: "DELETE",
    headers: { cookie: cookieHeader },
  });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("set-cookie") ?? "", /Max-Age=0(?:;|$)/);
  assert.deepEqual(await logout.json(), { ok: true });
  const afterLogout = await fetch(sessionPath);
  assert.deepEqual(await afterLogout.json(), { valid: false });
  ok("DELETE clears the cookie and a later request is unauthenticated");

  const again = await jsonPost({ token });
  const againCookie = /^tuxpool_session=([^;]+)/.exec(again.headers.get("set-cookie") ?? "")?.[1];
  assert.ok(againCookie !== undefined, "logged in again for the cookie checks");
  const cookie = { cookie: `tuxpool_session=${againCookie}` };

  const cookieRead = await fetch(`${url}/v1/list`, { headers: cookie });
  assert.equal(cookieRead.status, 200);
  assert.ok(Array.isArray(await cookieRead.json()), "the cookie authenticates a read");
  const uiTicket = await fetch(`${url}/v1/ticket`, {
    method: "POST",
    headers: { "content-type": "application/json", ...cookie },
    body: JSON.stringify({ role: "ui" }),
  });
  assert.equal(uiTicket.status, 200);
  assert.ok(((await uiTicket.json()) as { ticket?: string }).ticket !== undefined);
  ok("the cookie authenticates a read and mints a ui ticket");

  const runnerTicket = await fetch(`${url}/v1/ticket`, {
    method: "POST",
    headers: { "content-type": "application/json", ...cookie },
    body: JSON.stringify({ role: "runner", slot: "edge-slot-0" }),
  });
  assert.equal(runnerTicket.status, 403, "a cookie cannot mint a runner ticket");
  ok("a cookie cannot mint a runner ticket");

  const commandsBefore = (await api<PoolSnapshot>("/v1/snapshot")).commands.length;
  const foreign = await fetch(`${url}/v1/command`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://evil.example",
      ...cookie,
    },
    body: JSON.stringify({ action: "stop", slot: "edge-slot-404" }),
  });
  assert.equal(foreign.status, 403, "a foreign Origin is refused");
  const commandsAfter = (await api<PoolSnapshot>("/v1/snapshot")).commands.length;
  assert.equal(commandsAfter, commandsBefore, "a refused mutation records no command");
  ok("a cookie mutation with a foreign Origin is refused and records nothing");

  const sameOrigin = await fetch(`${url}/v1/command`, {
    method: "POST",
    headers: { "content-type": "application/json", ...cookie },
    body: JSON.stringify({ action: "stop", slot: "edge-slot-404" }),
  });
  assert.notEqual(sameOrigin.status, 403, "no Origin header is allowed");
  ok("a cookie mutation with no Origin header is allowed");

  const bearer = await fetch(`${url}/v1/command`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      origin: "https://evil.example",
    },
    body: JSON.stringify({ action: "stop", slot: "edge-slot-404" }),
  });
  assert.notEqual(bearer.status, 403, "bearer requests are not origin-checked");
  ok("bearer requests are unaffected by the origin rule");
  // --- end browser session authentication -----------------------------------

  console.log(`\n${passed} checks passed`);
}

await main();
