/**
 * End-to-end check of the pool Durable Object.
 *
 *   node --import tsx scripts/edge-check.mts --url http://127.0.0.1:8787 --token dev
 *
 * It talks to the deployed shape, not to internals: bearer auth, HTTP registry
 * calls, ticketed WebSockets, command delivery and ack. Run it against `wrangler
 * dev` first and against the production worker second. Sections that leave
 * permanent intent or dispatch a workflow only run against a loopback pool. Every
 * run uses a random address range so a persistent pool does not confuse the
 * duplicate check.
 */
import assert from "node:assert/strict";

import type {
  CommandRecord,
  PoolConfig,
  PoolSnapshot,
  ServerMessage,
} from "../src/pool/protocol.ts";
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
/** Mutation checks that leave permanent state only run against a local workerd. */
const poolHost = new URL(url).hostname;
const isLoopbackPool =
  poolHost === "127.0.0.1" || poolHost === "localhost" || poolHost === "[::1]";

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

/** A command call: failures are 502, and a refused command is still a result. */
async function control(body: unknown): Promise<CommandRecord> {
  const response = await fetch(`${url}/v1/command`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  assert.ok(
    response.status === 202 || response.status === 502,
    `/v1/command expected 202 or 502, got ${response.status}: ${text.slice(0, 200)}`,
  );
  return JSON.parse(text) as CommandRecord;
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

/** Forget buffered messages so a wait can only match what happens next. */
function waitNext(
  state: Pending,
  match: (message: ServerMessage) => boolean,
  label: string,
  timeoutMs = 10_000,
): Promise<ServerMessage> {
  state.messages.length = 0;
  return waitFor(state, match, label, timeoutMs);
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
    { action: "drain", slot: "edge-slot-404" },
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
    body: JSON.stringify({ action: "drain", slot: "edge-slot-404" }),
  });
  assert.equal(foreign.status, 403, "a foreign Origin is refused");
  const commandsAfter = (await api<PoolSnapshot>("/v1/snapshot")).commands.length;
  assert.equal(commandsAfter, commandsBefore, "a refused mutation records no command");
  ok("a cookie mutation with a foreign Origin is refused and records nothing");

  const sameOrigin = await fetch(`${url}/v1/command`, {
    method: "POST",
    headers: { "content-type": "application/json", ...cookie },
    body: JSON.stringify({ action: "drain", slot: "edge-slot-404" }),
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
    body: JSON.stringify({ action: "drain", slot: "edge-slot-404" }),
  });
  assert.notEqual(bearer.status, 403, "bearer requests are not origin-checked");
  ok("bearer requests are unaffected by the origin rule");
  // --- end browser session authentication -----------------------------------

  // --- durable desired intent and honest command acks ----------------------
  // Intent is stored beside the runtime view so a stop outlives the runner, and
  // the snapshot shows both: what the operator asked for and what is happening.
  //
  // Intent is never pruned, so these checks leave permanent slots behind. They
  // also issue a real start, which would dispatch a workflow against production.
  // Both are fine against a local workerd and unacceptable against the live pool.
  if (!isLoopbackPool) {
    console.log("  --  intent checks skipped: they need a loopback pool");
  } else {
    const idleSlot = "edge-intent-idle";
    const startSlot = "edge-intent-start";
    const runnerSlot = "edge-intent-runner";

    const stoppedIdle = await control({ action: "stop", slot: idleSlot });
    assert.equal(stoppedIdle.status, "acked");
    assert.equal(stoppedIdle.result, "stopped; no runner connected");
    assert.equal(stoppedIdle.issuedBy, "ui");

    const afterStop = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(afterStop.version, 1);
    assert.ok(
      afterStop.slots.every((slot) => slot.desired === "running" || slot.desired === "stopped"),
      "every slot carries a desired state",
    );
    const idle = afterStop.slots.find((slot) => slot.slot === idleSlot);
    assert.equal(idle?.desired, "stopped");
    assert.equal(idle?.phase, "offline");
    assert.equal(idle?.connected, false);
    assert.equal(idle?.bucket, null);
    assert.equal(idle?.country, null);
    assert.equal(idle?.leasable, 0);
    assert.equal(idle?.uniqueIps, 0);
    assert.equal(idle?.changesSpent, 0);
    assert.equal(idle?.allowance, null);
    assert.equal(idle?.runId, null);
    assert.equal(idle?.connectedAt, null);
    assert.equal(typeof idle?.lastSeen, "number");
    ok("stop without a runner acks, records stopped intent, and shows an offline slot");

    await api("/v1/prune", { ttlMs: 10_000 });
    const afterPrune = await api<PoolSnapshot>("/v1/snapshot");
    const pruned = afterPrune.slots.find((slot) => slot.slot === idleSlot);
    assert.equal(pruned?.desired, "stopped");
    assert.equal(pruned?.phase, "offline");
    ok("prune at the TTL floor keeps the intent and its intent-only slot");

    const drainNone = await control({ action: "drain", slot: idleSlot });
    assert.equal(drainNone.status, "failed");
    assert.equal(drainNone.result, "slot is not connected");
    const rotateNone = await control({ action: "rotate", slot: idleSlot, arg: "203.0.113.7" });
    assert.equal(rotateNone.status, "failed");
    assert.equal(rotateNone.result, "slot is not connected");
    const afterNoRunner = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(afterNoRunner.slots.find((slot) => slot.slot === idleSlot)?.desired, "stopped");
    ok("drain and rotate without a runner fail honestly and leave intent alone");

    const started = await control({ action: "start", slot: startSlot });
    assert.equal(started.issuedBy, "ui");
    assert.ok(
      started.result === "workflow dispatched" ||
        started.result === "workflow dispatch is not configured",
      `a start without a runner attempts a dispatch, got: ${started.result}`,
    );
    const afterStart = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(afterStart.slots.find((slot) => slot.slot === startSlot)?.desired, "running");
    ok("start records desired running");

    const spoofed = await control({ action: "stop", slot: startSlot, issuedBy: "attacker" });
    assert.equal(spoofed.issuedBy, "ui");
    ok("the issuer comes from the authenticated role, not the request body");

    // A runner may attach, report and leave without touching what the operator wants.
    const stoppedRunner = await control({ action: "stop", slot: runnerSlot });
    assert.equal(stoppedRunner.status, "acked");

    const intentUi = await socket({ role: "ui" });
    await waitFor(intentUi.state, (m) => m.type === "hello", "intent ui hello");

    const runnerSocket = await socket({ role: "runner", slot: runnerSlot, runId: "run-intent" });
    const intentRunnerHello = (await waitFor(
      runnerSocket.state,
      (m) => m.type === "hello",
      "intent runner hello",
    )) as Extract<ServerMessage, { type: "hello" }>;
    const connectedView = intentRunnerHello.snapshot.slots.find(
      (slot) => slot.slot === runnerSlot,
    );
    assert.equal(connectedView?.connected, true);
    assert.equal(connectedView?.desired, "stopped");
    ok("a runner connecting cannot overwrite stopped intent");

    runnerSocket.ws.send(
      JSON.stringify({
        type: "report",
        report: {
          slot: runnerSlot,
          bucket: "203.0.113.9",
          country: "US",
          phase: "holding",
          leasable: 0,
          uniqueIps: 0,
          changesSpent: 0,
          allowance: null,
          runId: "run-intent",
        },
      }),
    );
    const reported = (await waitNext(
      intentUi.state,
      (m) =>
        m.type === "snapshot" &&
        m.snapshot.slots.some((slot) => slot.slot === runnerSlot && slot.phase === "holding"),
      "runner report",
    )) as Extract<ServerMessage, { type: "snapshot" }>;
    assert.equal(
      reported.snapshot.slots.find((slot) => slot.slot === runnerSlot)?.desired,
      "stopped",
    );
    ok("a runner report cannot overwrite stopped intent");

    const refusedStart = await control({ action: "start", slot: runnerSlot });
    assert.equal(refusedStart.status, "failed");
    assert.equal(refusedStart.result, "slot is already connected");
    ok("start while connected is refused with an exact reason and no dispatch");

    // Put intent back to stopped while the runner is still attached, so the close
    // is not the thing that produced the intent.
    const stoppedConnected = await control({ action: "stop", slot: runnerSlot });
    assert.equal(stoppedConnected.status, "delivered");

    runnerSocket.ws.close();
    const disconnected = (await waitNext(
      intentUi.state,
      (m) =>
        m.type === "snapshot" &&
        m.snapshot.slots.some(
          (slot) => slot.slot === runnerSlot && !slot.connected && slot.phase === "stopped",
        ),
      "runner disconnect",
    )) as Extract<ServerMessage, { type: "snapshot" }>;
    assert.equal(
      disconnected.snapshot.slots.find((slot) => slot.slot === runnerSlot)?.desired,
      "stopped",
    );
    ok("a runner disconnecting cannot overwrite stopped intent");
    intentUi.ws.close();
  }

  // --- pool config ----------------------------------------------------------
  // Inventory and start defaults are one document. These checks leave a stored
  // config and permanent stopped intent behind, and connect a runner to a slot
  // the config owns, so they only run against a loopback pool.
  if (!isLoopbackPool) {
    console.log("  --  config checks skipped: they need a loopback pool");
  } else {
    const configUrl = `${url}/v1/config`;
    const readConfig = () => api<PoolConfig>("/v1/config");
    const putConfig = (body: unknown) =>
      fetch(configUrl, {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const baseSlots = Array.from({ length: 10 }, (_, index) => `slot-${index}`);
    const defaultDoc: PoolConfig = {
      slots: baseSlots,
      defaults: { country: "US", roots: 10, branch: 5, holdMinutes: 60, maxCycles: 50 },
      updatedAt: 0,
    };

    const initial = await readConfig();
    if (initial.updatedAt === 0) {
      assert.deepEqual(initial, defaultDoc);
      ok("a pool with no stored config reports the defaults");
    } else {
      console.log("  --  defaults check skipped: this pool already has a config");
    }

    // A complete document is written whole; the server owns `updatedAt`.
    const custom: PoolConfig = {
      slots: [...baseSlots, "slot-extra"],
      defaults: { country: "DE", roots: 7, branch: 3, holdMinutes: 30, maxCycles: 25 },
      updatedAt: 0,
    };
    const written = await putConfig(custom);
    const writtenText = await written.text();
    assert.equal(written.status, 200, `PUT /v1/config failed: ${writtenText.slice(0, 200)}`);
    const stored = JSON.parse(writtenText) as PoolConfig;
    assert.deepEqual(stored.slots, custom.slots);
    assert.deepEqual(stored.defaults, custom.defaults);
    assert.ok(typeof stored.updatedAt === "number" && stored.updatedAt > 0);
    assert.deepEqual(await readConfig(), stored);
    ok("PUT stores the complete document and GET reads it back");

    // Each invalid field is refused with one stable message and changes nothing.
    const invalidName = await putConfig({ ...stored, slots: ["slot-0", "Slot-1"] });
    assert.equal(invalidName.status, 400);
    assert.deepEqual(await invalidName.json(), {
      error: 'invalid slot name "Slot-1": must match slot-[a-z0-9-]{1,24}',
    });
    const duplicate = await putConfig({ ...stored, slots: ["slot-0", "slot-0"] });
    assert.equal(duplicate.status, 400);
    assert.deepEqual(await duplicate.json(), { error: 'duplicate slot name "slot-0"' });
    const badRoots = await putConfig({
      ...stored,
      defaults: { ...stored.defaults, roots: 21 },
    });
    assert.equal(badRoots.status, 400);
    assert.deepEqual(await badRoots.json(), {
      error: "defaults.roots must be an integer between 1 and 20",
    });
    assert.deepEqual(await readConfig(), stored);
    ok("an invalid config is rejected with the exact message and changes nothing");

    // Adding a slot is free: intent only, no workflow dispatch.
    const afterAdd = await api<PoolSnapshot>("/v1/snapshot");
    assert.deepEqual(afterAdd.config, stored);
    const addedSlot = afterAdd.slots.find((slot) => slot.slot === "slot-extra");
    assert.equal(addedSlot?.desired, "running");
    assert.equal(addedSlot?.connected, false);
    assert.equal(addedSlot?.phase, "offline");
    assert.equal(
      afterAdd.commands.some((command) => command.slot === "slot-extra"),
      false,
      "configuring a slot issues no command",
    );
    ok("adding a slot sets running intent and dispatches nothing");

    assert.equal(typeof afterAdd.repo, "string");
    if (afterAdd.repo !== "") assert.match(afterAdd.repo, /^[^/]+\/[^/]+$/);
    ok("the snapshot exposes the config and the dispatch repo");

    // Removing a connected slot drops it, stops it, and leaves stopped intent.
    const configUi = await socket({ role: "ui" });
    await waitFor(configUi.state, (m) => m.type === "hello", "config ui hello");
    const extraRunner = await socket({ role: "runner", slot: "slot-extra", runId: "run-config" });
    await waitFor(extraRunner.state, (m) => m.type === "hello", "config runner hello");

    // Wait before the PUT: the stop is sent while the write is being handled, so
    // the message can arrive before the response resolves.
    const stopDelivery = waitNext(
      extraRunner.state,
      (m) => m.type === "command" && m.command.action === "stop" && m.command.slot === "slot-extra",
      "removal stop",
    );
    const removal = await putConfig({ ...stored, slots: baseSlots, updatedAt: 0 });
    const removalText = await removal.text();
    assert.equal(removal.status, 200, `removal PUT failed: ${removalText.slice(0, 200)}`);
    const removedConfig = JSON.parse(removalText) as PoolConfig;
    assert.equal(removedConfig.slots.includes("slot-extra"), false);

    const stopCommand = (await stopDelivery) as Extract<ServerMessage, { type: "command" }>;
    assert.equal(stopCommand.command.slot, "slot-extra");
    ok("removing a connected slot drops it from config and delivers a stop");

    const afterRemove = await api<PoolSnapshot>("/v1/snapshot");
    assert.deepEqual(afterRemove.config, removedConfig);
    assert.equal(afterRemove.slots.find((slot) => slot.slot === "slot-extra")?.desired, "stopped");
    ok("removal records stopped intent");

    extraRunner.ws.send(
      JSON.stringify({ type: "ack", id: stopCommand.command.id, ok: true, result: "stopped" }),
    );
    extraRunner.ws.close();

    // Prune must not touch inventory or intent, or a stopped slot comes back.
    const beforePrune = await readConfig();
    await api("/v1/prune", { ttlMs: 10_000 });
    assert.deepEqual(await readConfig(), beforePrune);
    const afterPrune = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(afterPrune.config.slots.includes("slot-extra"), false);
    assert.equal(afterPrune.slots.find((slot) => slot.slot === "slot-extra")?.desired, "stopped");
    ok("prune leaves the config and the stopped intent untouched");
    configUi.ws.close();
  }
  // --- end pool config ------------------------------------------------------

  // --- start parameter validation ------------------------------------------
  // A start whose country or params fail the same validator the config uses
  // must fail with that exact message, dispatch nothing and leave intent alone.
  // It permanently stops one slot, so it only runs against a loopback pool.
  if (!isLoopbackPool) {
    console.log("  --  start validation checks skipped: they need a loopback pool");
  } else {
    const invalidSlot = "edge-start-invalid";

    const seeded = await control({ action: "stop", slot: invalidSlot });
    assert.equal(seeded.status, "acked");

    const badCountry = await control({
      action: "start",
      slot: invalidSlot,
      arg: "USA",
      params: { roots: 10, branch: 5, holdMinutes: 60, maxCycles: 50 },
    });
    assert.equal(badCountry.status, "failed");
    assert.equal(badCountry.result, 'params.country must be "any" or a two-letter code');
    ok("an invalid start country fails with the validator message");

    const badRoots = await control({
      action: "start",
      slot: invalidSlot,
      arg: "any",
      params: { roots: 0 },
    });
    assert.equal(badRoots.status, "failed");
    assert.equal(badRoots.result, "params.roots must be an integer between 1 and 20");
    ok("invalid start params fail with the validator message");

    const afterInvalid = await api<PoolSnapshot>("/v1/snapshot");
    const invalidView = afterInvalid.slots.find((slot) => slot.slot === invalidSlot);
    assert.equal(invalidView?.desired, "stopped");
    ok("a refused start leaves desired unchanged and dispatches nothing");

    const validStart = await control({
      action: "start",
      slot: invalidSlot,
      arg: "any",
      params: { roots: 1, branch: 1, holdMinutes: 1, maxCycles: 1 },
    });
    assert.equal(
      validStart.result?.startsWith("params."),
      false,
      `a valid composed start must pass validation, got: ${validStart.result}`,
    );
    const afterValid = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(
      afterValid.slots.find((slot) => slot.slot === invalidSlot)?.desired,
      "running",
    );
    ok("a valid start with country any passes validation and records running intent");
  }
  // --- end start parameter validation --------------------------------------

  console.log(`\n${passed} checks passed`);
}

await main();
