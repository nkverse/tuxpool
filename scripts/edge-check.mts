/**
 * End-to-end check of the Pool server.
 *
 *   node --import tsx scripts/edge-check.mts --url http://127.0.0.1:8787 --token dev \
 *     --consumer-token dev-consumer-token
 *
 * It talks to the deployed shape, not to internals: bearer auth, HTTP registry
 * calls, ticketed WebSockets, command delivery and ack. Run it against the local
 * Node server first and against the live Pool second. Sections that leave
 * permanent intent or dispatch a workflow only run against a loopback pool. Every
 * run uses a random address range so a persistent pool does not confuse the
 * duplicate check.
 */
import assert from "node:assert/strict";

import { connectLeaseClient } from "@tuxpool/lease-client";

import { issueTicket } from "../src/edge/auth.ts";
import { DAILY_ROOT_CHANGES } from "../src/limits.ts";
import { defaultPoolConfig, withSpawnDefaults } from "../src/pool/config.ts";
import type {
  CommandRecord,
  Lease,
  PoolConfig,
  PoolSnapshot,
  ServerMessage,
} from "../src/pool/protocol.ts";
import {
  SNAPSHOT_SCHEMA,
  exitIdentity,
  parseExitIdentity,
  verifyLeaseToken,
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
const consumerToken = arg(
  "--consumer-token",
  process.env.TUXPOOL_CONSUMER_TOKEN ?? "dev-consumer-token",
);
/**
 * The Lease signing key, when the caller has it. Live runs do not, so the
 * signature check is skipped there; `verify:server` always passes it.
 */
const leaseSecret = arg("--lease-secret", process.env.TUXPOOL_LEASE_SECRET ?? "");
/** Mutation checks that leave permanent state only run against a loopback pool. */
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

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Every response — shell, API, asset — carries the browser-hardening headers. */
function assertSecurityHeaders(response: Response, label: string): void {
  assert.equal(response.headers.get("x-frame-options"), "DENY", `${label}: X-Frame-Options`);
  assert.equal(
    response.headers.get("referrer-policy"),
    "no-referrer",
    `${label}: Referrer-Policy`,
  );
  assert.equal(
    response.headers.get("x-content-type-options"),
    "nosniff",
    `${label}: X-Content-Type-Options`,
  );
  const csp = response.headers.get("content-security-policy") ?? "";
  assert.match(csp, /default-src 'self'/, `${label}: CSP default-src`);
  assert.match(csp, /frame-ancestors 'none'/, `${label}: CSP frame-ancestors`);
  assert.doesNotMatch(csp, /(?:script-src|connect-src)[^;]*\*/, `${label}: CSP wildcard`);
}

async function connect(ticket: string): Promise<{ ws: WebSocket; state: Pending }> {
  const base = url.replace(/^http/, "ws");
  const ws = new WebSocket(`${base}/v1/socket?ticket=${encodeURIComponent(ticket)}`);
  const state = watch(ws);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("socket failed to open")), { once: true });
  });
  return { ws, state };
}

async function socket(claims: unknown): Promise<{ ws: WebSocket; state: Pending }> {
  const ticket = await api<{ ticket: string }>("/v1/ticket", claims);
  assert.ok(ticket.ticket.length > 20, "ticket looks real");
  return connect(ticket.ticket);
}

/** A consumer trades its own bearer for a `consumer` ticket, never the pool token. */
async function consumerSocket(): Promise<{ ws: WebSocket; state: Pending }> {
  const response = await fetch(`${url}/v1/ticket`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${consumerToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ role: "consumer" }),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `consumer ticket expected 200, got ${response.status}: ${text}`);
  const ticket = JSON.parse(text) as { ticket: string };
  assert.ok(ticket.ticket.length > 20, "consumer ticket looks real");
  return connect(ticket.ticket);
}

/** Lease messages a socket has received, newest wins, one entry per Lease id. */
function leasesOf(state: Pending): Lease[] {
  const leases = new Map<string, Lease>();
  for (const message of state.messages) {
    if (message.type === "lease") leases.set(message.lease.id, message.lease);
  }
  return [...leases.values()];
}

async function waitForLeases(
  state: Pending,
  count: number,
  label: string,
  timeoutMs = 10_000,
): Promise<Lease[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const leases = leasesOf(state);
    if (leases.length >= count) return leases;
    await delay(50);
  }
  throw new Error(`timed out waiting for ${count} Leases (${label})`);
}

type LeaseLoss = Extract<ServerMessage, { type: "lease-lost" }>;

/** Every Lease loss a socket has been told about, newest last. */
function lossesOf(state: Pending): LeaseLoss[] {
  return state.messages.filter((message): message is LeaseLoss => message.type === "lease-lost");
}

/** Leases a socket still holds: everything it was sent minus every loss. */
function heldLeases(state: Pending): Lease[] {
  const lost = new Set(lossesOf(state).map((loss) => loss.id));
  return leasesOf(state).filter((lease) => !lost.has(lease.id));
}

function waitForLoss(
  state: Pending,
  id: string,
  reason: LeaseLoss["reason"],
  label: string,
  timeoutMs = 10_000,
): Promise<LeaseLoss> {
  return waitFor(
    state,
    (message) =>
      message.type === "lease-lost" && message.id === id && message.reason === reason,
    label,
    timeoutMs,
  ) as Promise<LeaseLoss>;
}

/** Poll the HTTP snapshot for a state the next broadcast will also carry. */
async function waitForSnapshot(
  match: (snapshot: PoolSnapshot) => boolean,
  label: string,
  timeoutMs = 10_000,
): Promise<PoolSnapshot> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snapshot = await api<PoolSnapshot>("/v1/snapshot");
    if (match(snapshot)) return snapshot;
    await delay(50);
  }
  throw new Error(`timed out waiting for the snapshot to show ${label}`);
}

const octet = () => 1 + Math.floor(Math.random() * 250);
const prefix = `10.${octet()}.${octet()}`;
const ip = (n: number) => `${prefix}.${n}`;

function exit(over: Partial<ExitRecord> & Pick<ExitRecord, "ip" | "slot">): ExitRecord {
  return {
    // `ip` is the egress identity; `(relayHost, port)` is what a consumer dials.
    relayHost: "server1.ipsharkk.com",
    depth: 0,
    port: 30_000,
    country: "United States",
    city: "Springfield",
    bucket: "203.0.113.9",
    live: true,
    source: "tuxler",
    firstSeen: Date.now(),
    lastSeen: Date.now(),
    ...over,
  };
}

type SlotOnWire = PoolSnapshot["slots"][number];
type ActionName = SlotOnWire["actions"][number]["action"];

/** The published decision for one action; every action must be present. */
function decision(slot: SlotOnWire | undefined, action: ActionName): SlotOnWire["actions"][number] {
  assert.ok(slot !== undefined, "slot is published");
  assert.deepEqual(
    slot.actions.map((entry) => entry.action),
    ["start", "stop", "drain", "rotate"],
    `${slot.slot} publishes exactly four actions in order`,
  );
  const entry = slot.actions.find((candidate) => candidate.action === action);
  assert.ok(entry !== undefined, `${slot.slot} publishes ${action}`);
  return entry;
}

async function main(): Promise<void> {
  console.log(`pool: ${url}`);

  const health = await api<{ ok: boolean }>("/health");
  assert.equal(health.ok, true);
  ok("health");

  // --- same-origin delivery (read-only, safe against production) ------------
  // Ticket 04: the server serves the built cockpit at `/` and on a deep link,
  // keeps `/health` and unknown `/v1/*` as JSON, and stamps every response with
  // the browser-hardening headers.
  const shell = await fetch(`${url}/`);
  assert.equal(shell.status, 200, "/ did not return the cockpit shell");
  assert.match(shell.headers.get("content-type") ?? "", /text\/html/i);
  const shellHtml = await shell.text();
  assert.match(shellHtml, /<!doctype html/i, "the shell is HTML");
  assert.match(shellHtml, /<div id="root"/i, "the shell carries the app root");
  assertSecurityHeaders(shell, "/");

  const assetPath = /(?:src|href)="(\/assets\/[^"]+)"/i.exec(shellHtml)?.[1];
  assert.ok(assetPath !== undefined, "the shell references a built asset");
  const asset = await fetch(`${url}${assetPath}`);
  assert.equal(asset.status, 200, `${assetPath} did not load`);
  assertSecurityHeaders(asset, assetPath);

  const deepLink = await fetch(`${url}/slots/deep-link-check`);
  assert.equal(deepLink.status, 200, "a deep link did not return the shell");
  assert.match(deepLink.headers.get("content-type") ?? "", /text\/html/i);
  assert.match(await deepLink.text(), /<div id="root"/i);
  assertSecurityHeaders(deepLink, "/slots/deep-link-check");

  const healthResponse = await fetch(`${url}/health`);
  assert.equal(healthResponse.status, 200);
  assert.deepEqual(await healthResponse.json(), { ok: true, service: "tuxpool-edge", version: 1 });
  assertSecurityHeaders(healthResponse, "/health");

  const unknownApi = await fetch(`${url}/v1/not-a-route`);
  assert.equal(unknownApi.status, 404, "an unknown /v1 path must stay a JSON 404");
  assert.match(unknownApi.headers.get("content-type") ?? "", /application\/json/i);
  assert.deepEqual(await unknownApi.json(), { error: "not found" });
  assertSecurityHeaders(unknownApi, "/v1/not-a-route");
  ok("same-origin shell, deep link, asset, health and JSON 404 carry the security headers");
  // --- end same-origin delivery ---------------------------------------------

  const unauthorized = await fetch(`${url}/v1/list`);
  assert.equal(unauthorized.status, 401);
  const badTicket = await fetch(`${url}/v1/ticket`, { method: "POST" });
  assert.equal(badTicket.status, 401);
  ok("unauthenticated reads and ticket requests are refused");

  // A ticket is signed with TICKET_SECRET only. A ticket forged with the
  // operator bearer must not open a socket, even though the bearer is valid.
  const poolSigned = await issueTicket(token, {
    role: "ui",
    slot: null,
    runId: null,
    bucket: null,
    country: null,
  });
  const forgedSocket = await fetch(
    `${url}/v1/socket?ticket=${encodeURIComponent(poolSigned.ticket)}`,
  );
  assert.equal(forgedSocket.status, 401, "a ticket signed with POOL_TOKEN is refused");
  ok("a ticket signed with the pool token is refused");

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

  // Liveness outranks age: an expired probe loses to a fresh passing one. The
  // writer's own live flag is not trusted either way.
  await api<RegisterResult>("/v1/register", {
    record: exit({
      ip: ip(2),
      port: 30_003,
      slot: "edge-slot-0",
      live: true,
      probeOk: true,
      probeExpiresAt: Date.now() - 1,
      firstSeen: 500,
    }),
  });
  const live = await api<RegisterResult>("/v1/register", {
    record: exit({
      ip: ip(2),
      port: 30_004,
      slot: "edge-slot-1",
      live: false,
      probeOk: true,
      probeExpiresAt: Date.now() + 60_000,
      firstSeen: 900,
    }),
  });
  assert.equal(live.status, "kept");
  const liveness = (await api<ExitRecord[]>("/v1/list")).filter((r) => r.ip === ip(2));
  assert.deepEqual(
    liveness.map((r) => r.slot),
    ["edge-slot-1"],
  );
  ok("a fresh probe beats an expired one even when the expired exit is older");

  // A runner socket, then a command that must reach it and come back acked.
  const runner = await socket({ role: "runner", slot: "edge-slot-1", runId: "run-edge-check" });
  const runnerHello = (await waitFor(
    runner.state,
    (m) => m.type === "hello",
    "runner hello",
  )) as Extract<ServerMessage, { type: "hello" }>;
  assert.equal(runnerHello.slot, "edge-slot-1");
  ok("runner socket connects with its slot");

  // A report may only name the slot the socket claimed; another slot is refused
  // and no fact about it changes.
  const beforeReport = await api<PoolSnapshot>("/v1/snapshot");
  const otherSlotBefore = beforeReport.slots.find((slot) => slot.slot === "edge-slot-0") ?? null;
  runner.ws.send(
    JSON.stringify({
      type: "report",
      report: {
        slot: "edge-slot-0",
        bucket: "198.51.100.9",
        country: "ZZ",
        phase: "holding",
        leasable: 99,
        uniqueIps: 99,
        changesSpent: 99,
        allowance: 99,
        runId: "intruder",
      },
    }),
  );
  const reportRefusal = (await waitNext(
    runner.state,
    (m) => m.type === "error",
    "report refusal",
  )) as Extract<ServerMessage, { type: "error" }>;
  assert.equal(reportRefusal.message, "report slot does not match the socket claim");
  const afterReport = await api<PoolSnapshot>("/v1/snapshot");
  assert.deepEqual(
    afterReport.slots.find((slot) => slot.slot === "edge-slot-0") ?? null,
    otherSlotBefore,
    "a mismatched report must change no slot fact",
  );
  ok("a report naming another slot is refused and changes nothing");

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

  const commandStatus = async (): Promise<string | undefined> => {
    const snapshot = await api<PoolSnapshot>("/v1/snapshot");
    return snapshot.commands.find((entry) => entry.id === command.id)?.status;
  };

  // A UI socket must not be able to ack, even with the correct command id.
  ui.ws.send(JSON.stringify({ type: "ack", id: command.id, ok: true, result: "ui ack" }));
  await delay(100);
  assert.equal(await commandStatus(), "delivered", "a UI ack must be ignored");

  // Another slot's runner must not be able to ack it either, and the refusal is
  // visible to the caller rather than silently dropped.
  const wrongRunner = await socket({ role: "runner", slot: "edge-slot-0" });
  await waitFor(wrongRunner.state, (m) => m.type === "hello", "wrong runner hello");
  wrongRunner.ws.send(
    JSON.stringify({ type: "ack", id: command.id, ok: true, result: "wrong slot" }),
  );
  const wrongAck = (await waitNext(
    wrongRunner.state,
    (m) => m.type === "error",
    "wrong-slot ack refusal",
  )) as Extract<ServerMessage, { type: "error" }>;
  assert.equal(wrongAck.message, "ack does not belong to this socket");
  await delay(100);
  assert.equal(await commandStatus(), "delivered", "a wrong-slot runner ack must be ignored");
  wrongRunner.ws.close();
  ok("acks are refused from a UI socket and another slot's runner");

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

  // A settled command is terminal: a second ack is refused and moves nothing.
  runner.ws.send(JSON.stringify({ type: "ack", id: command.id, ok: false, result: "again" }));
  const settledRefusal = (await waitNext(
    runner.state,
    (m) => m.type === "error",
    "terminal ack refusal",
  )) as Extract<ServerMessage, { type: "error" }>;
  assert.equal(settledRefusal.message, "command is already settled");
  assert.equal(await commandStatus(), "acked", "a terminal ack must not move the command");
  ok("a terminal command cannot be re-acked");

  // A second runner on the same slot must not open; the first keeps ownership.
  const wsBase = url.replace(/^http/, "ws");
  const secondTicket = await api<{ ticket: string }>("/v1/ticket", {
    role: "runner",
    slot: "edge-slot-1",
    runId: "run-second",
  });
  const secondRunner = new WebSocket(
    `${wsBase}/v1/socket?ticket=${encodeURIComponent(secondTicket.ticket)}`,
  );
  const secondOutcome = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("second runner did not settle")), 5_000);
    secondRunner.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        secondRunner.close();
        resolve("open");
      },
      { once: true },
    );
    secondRunner.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        resolve("refused");
      },
      { once: true },
    );
  });
  assert.equal(secondOutcome, "refused", "a second runner must not get a socket");
  runner.ws.send(JSON.stringify({ type: "ping" }));
  await waitNext(runner.state, (m) => m.type === "pong", "owner pong");
  assert.equal(await commandStatus(), "acked", "the existing runner keeps the slot");
  ok("a second runner on the same slot is refused while the first still works");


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

  // --- country boundary -----------------------------------------------------
  // A two-letter request must match every claim the record carries. `any` and
  // unknown requests accept any country, but a probe still decides `live`.
  const refusedRecord = exit({
    ip: ip(5),
    port: 30_005,
    slot: "edge-country-us",
    requestedCountry: "US",
    country: "Germany",
    relayCountryIso: "DE",
  });
  const refusedCountry = await fetch(`${url}/v1/register`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ record: refusedRecord }),
  });
  assert.equal(refusedCountry.status, 400, "a US slot must refuse a DE relay claim");
  const refusal = (await refusedCountry.json()) as { error?: string };
  assert.match(refusal.error ?? "", /relay country DE does not match requested US/);
  const afterRefusal = await api<PoolSnapshot>("/v1/snapshot");
  assert.equal(
    afterRefusal.exits.some((record) => record.ip === ip(5)),
    false,
    "a refused record must not appear in the snapshot",
  );
  ok("a US slot refuses a DE relay claim at /v1/register and stores nothing");

  await api<RegisterResult>("/v1/register", {
    record: exit({
      ip: ip(6),
      port: 30_006,
      slot: "edge-country-verify",
      requestedCountry: "US",
      country: "United States",
      relayCountryIso: "US",
      registryCountry: "US",
      probedCountry: "US",
      probedIp: ip(6),
      probeOk: true,
      lastProbeAt: Date.now(),
      probeExpiresAt: Date.now() + 2 * 60_000,
      // A writer's own live flag is never trusted; the probe decides.
      live: false,
    }),
  });
  const verified = (await api<ExitRecord[]>("/v1/list")).find((record) => record.ip === ip(6));
  assert.equal(verified?.live, true, "a fresh passing probe makes the exit live");

  await api<RegisterResult>("/v1/register", {
    record: exit({
      ip: ip(7),
      port: 30_007,
      slot: "edge-country-expired",
      requestedCountry: "US",
      country: "United States",
      relayCountryIso: "US",
      registryCountry: "US",
      probedCountry: "US",
      probedIp: ip(7),
      probeOk: true,
      lastProbeAt: Date.now() - 10 * 60_000,
      probeExpiresAt: Date.now() - 1,
      live: true,
    }),
  });
  const expired = (await api<ExitRecord[]>("/v1/list")).find((record) => record.ip === ip(7));
  assert.equal(
    expired?.live,
    false,
    "an expired probe is not live even when the writer said it was",
  );
  ok("a fresh probe is live over HTTP while an expired probe is not");

  for (const [recordIp, port, slot] of [
    [ip(6), 30_006, "edge-country-verify"],
    [ip(7), 30_007, "edge-country-expired"],
  ] as const) {
    await api("/v1/unregister", { ip: recordIp, port, slot });
  }
  ok("the country checks clean up after themselves");

  // --- exit addressing ------------------------------------------------------
  // `ip` is the residential egress identity; `(relayHost, port)` is the address
  // a consumer dials. A record that cannot be dialled must be refused, not
  // stored and listed as usable.
  const withoutHost = exit({ ip: ip(8), port: 30_008, slot: "edge-address-nohost" });
  delete withoutHost.relayHost;
  const noHost = await fetch(`${url}/v1/register`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ record: withoutHost }),
  });
  assert.equal(noHost.status, 400, "a record with no relay host must be refused");
  const noHostBody = (await noHost.json()) as { error?: string };
  assert.match(noHostBody.error ?? "", /^record\.relayHost required$/);
  assert.equal(
    (await api<PoolSnapshot>("/v1/snapshot")).exits.some((record) => record.ip === ip(8)),
    false,
    "a record refused for missing addressing must not appear in the snapshot",
  );
  ok("a record with no relay host is refused and never reaches the snapshot");

  // A root (depth 0) is a leasable exit while its session is alive, so it
  // registers with its relay host and depth and is live on fresh probe evidence.
  await api<RegisterResult>("/v1/register", {
    record: exit({
      ip: ip(10),
      port: 30_010,
      slot: "edge-root-lease",
      relayHost: "server53.ipsharkk.com",
      depth: 0,
      requestedCountry: "US",
      country: "United States",
      relayCountryIso: "US",
      registryCountry: "US",
      probedCountry: "US",
      probedIp: ip(10),
      probeOk: true,
      lastProbeAt: Date.now(),
      probeExpiresAt: Date.now() + 2 * 60_000,
      // A writer's own live flag is never trusted; the probe decides.
      live: false,
    }),
  });
  const rootRecord = (await api<PoolSnapshot>("/v1/snapshot")).exits.find(
    (record) => record.ip === ip(10),
  );
  assert.equal(rootRecord?.live, true, "a fresh probe makes a depth-0 root live");
  assert.equal(rootRecord?.relayHost, "server53.ipsharkk.com");
  assert.equal(rootRecord?.depth, 0);
  ok("a depth-0 root with probe evidence is live and carries its relay host and depth");

  // A child is only reachable through its parent, so its record must carry the
  // chain. Without it the address is not dialable and must be refused.
  const childNoVia = exit({
    ip: ip(11),
    port: 30_011,
    slot: "edge-child-novia",
    depth: 1,
  });
  const noVia = await fetch(`${url}/v1/register`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ record: childNoVia }),
  });
  assert.equal(noVia.status, 400, "a child with no via chain must be refused");
  const noViaBody = (await noVia.json()) as { error?: string };
  assert.match(noViaBody.error ?? "", /^record\.via required for a child exit$/);

  const via = [{ relayHost: "server53.ipsharkk.com", port: 30_010, ip: ip(10) }];
  await api<RegisterResult>("/v1/register", {
    record: exit({
      ip: ip(11),
      port: 30_011,
      slot: "edge-child-lease",
      relayHost: "server53.ipsharkk.com",
      depth: 1,
      via,
      requestedCountry: "US",
      country: "United States",
      relayCountryIso: "US",
      registryCountry: "US",
      probedCountry: "US",
      probedIp: ip(11),
      probeOk: true,
      lastProbeAt: Date.now(),
      probeExpiresAt: Date.now() + 2 * 60_000,
      live: false,
    }),
  });
  const childRecord = (await api<PoolSnapshot>("/v1/snapshot")).exits.find(
    (record) => record.ip === ip(11),
  );
  assert.equal(childRecord?.live, true, "a fresh probe makes a depth-1 child live");
  assert.deepEqual(childRecord?.via, via, "the child carries the chain a consumer dials");
  ok("a child without a via chain is refused; with one it is live and addressable");

  await api("/v1/unregister", { ip: ip(11), port: 30_011, slot: "edge-child-lease" });
  await api("/v1/unregister", { ip: ip(10), port: 30_010, slot: "edge-root-lease" });
  ok("the exit addressing checks clean up after themselves");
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

  // The origin rule covers every cookie mutation, not only the proxy routes.
  const foreignTicket = await fetch(`${url}/v1/ticket`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example", ...cookie },
    body: JSON.stringify({ role: "ui" }),
  });
  assert.equal(foreignTicket.status, 403, "a cookie ticket with a foreign Origin is refused");

  const ownTicket = await fetch(`${url}/v1/ticket`, {
    method: "POST",
    headers: { "content-type": "application/json", ...cookie },
    body: JSON.stringify({ role: "ui" }),
  });
  assert.equal(ownTicket.status, 200, "a cookie ticket with no Origin is allowed");

  const foreignLogout = await fetch(`${url}/v1/session`, {
    method: "DELETE",
    headers: { origin: "https://evil.example", ...cookie },
  });
  assert.equal(foreignLogout.status, 403, "a cookie logout with a foreign Origin is refused");
  assert.equal(foreignLogout.headers.get("set-cookie"), null, "a refused logout clears nothing");

  const ownLogout = await fetch(`${url}/v1/session`, {
    method: "DELETE",
    headers: cookie,
  });
  assert.equal(ownLogout.status, 200, "a cookie logout with no Origin is allowed");

  const bearerTicket = await fetch(`${url}/v1/ticket`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      origin: "https://evil.example",
    },
    body: JSON.stringify({ role: "ui" }),
  });
  assert.equal(bearerTicket.status, 200, "bearer ticket requests are not origin-checked");
  ok("the same-origin rule covers cookie ticket and logout requests, not bearer");
  // --- end browser session authentication -----------------------------------

  // --- durable desired intent and honest command acks ----------------------
  // Intent is stored beside the runtime view so a stop outlives the runner, and
  // the snapshot shows both: what the operator asked for and what is happening.
  //
  // Intent is never pruned, so these checks leave permanent slots behind. They
  // also issue a real start, which would dispatch a workflow against production.
  // Both are fine against a loopback test server and unacceptable against the live pool.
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
    assert.equal(idle?.runtime, "stopped");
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
    ok("stop without a runner acks, records stopped intent, and shows a stopped slot");

    await api("/v1/prune", { ttlMs: 10_000 });
    const afterPrune = await api<PoolSnapshot>("/v1/snapshot");
    const pruned = afterPrune.slots.find((slot) => slot.slot === idleSlot);
    assert.equal(pruned?.desired, "stopped");
    assert.equal(pruned?.runtime, "stopped");
    // A no-view slot still publishes the full action list, from intent/runtime.
    assert.deepEqual(decision(pruned, "start"), {
      action: "start",
      enabled: true,
      label: "Start",
      reason: null,
    });
    assert.deepEqual(decision(pruned, "stop"), {
      action: "stop",
      enabled: false,
      label: "Stop",
      reason: "slot is already stopped",
    });
    assert.deepEqual(decision(pruned, "drain"), {
      action: "drain",
      enabled: false,
      label: "Drain",
      reason: "slot is not connected",
    });
    assert.deepEqual(decision(pruned, "rotate"), {
      action: "rotate",
      enabled: false,
      label: "Rotate",
      reason: "slot is not connected",
    });
    assert.equal(pruned?.runtimeLabel, "stopped");
    assert.equal(pruned?.runtimeTone, "neutral");
    assert.equal(pruned?.runtimeDeadlineMs, null);
    ok("a stopped slot publishes start enabled and every refusal from the machine");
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
        m.snapshot.slots.some(
          (slot) => slot.slot === runnerSlot && slot.country === "US",
        ),
      "runner report",
    )) as Extract<ServerMessage, { type: "snapshot" }>;
    const reportedView = reported.snapshot.slots.find((slot) => slot.slot === runnerSlot);
    assert.equal(reportedView?.desired, "stopped");
    assert.equal(reportedView?.runtime, "stopped");
    ok("a runner report cannot overwrite stopped intent and a stopped slot stays stopped");

    const refusedStart = await control({ action: "start", slot: runnerSlot });
    assert.equal(refusedStart.status, "failed");
    assert.equal(refusedStart.result, "slot is already connected");
    const afterRefusedStart = await api<PoolSnapshot>("/v1/snapshot");
    const refusedStartView = afterRefusedStart.slots.find((slot) => slot.slot === runnerSlot);
    assert.equal(refusedStartView?.desired, "stopped");
    assert.equal(refusedStartView?.runtime, "stopped");
    ok("start while connected is refused with an exact reason and changes no intent or runtime");

    // Acceptance is the transition: a stop on an already-stopped slot is refused
    // rather than delivered a second time.
    const refusedSecondStop = await control({ action: "stop", slot: runnerSlot });
    assert.equal(refusedSecondStop.status, "failed");
    assert.equal(refusedSecondStop.result, "slot is already stopped");
    ok("a stop on an already-stopped slot is refused and changes nothing");

    runnerSocket.ws.close();
    const disconnected = (await waitNext(
      intentUi.state,
      (m) =>
        m.type === "snapshot" &&
        m.snapshot.slots.some(
          (slot) => slot.slot === runnerSlot && !slot.connected && slot.runtime === "stopped",
        ),
      "runner disconnect",
    )) as Extract<ServerMessage, { type: "snapshot" }>;
    const disconnectedView = disconnected.snapshot.slots.find(
      (slot) => slot.slot === runnerSlot,
    );
    assert.equal(disconnectedView?.desired, "stopped");
    assert.equal(disconnectedView?.runtime, "stopped");
    ok("a runner disconnecting cannot overwrite stopped intent");

    // A dispatched slot with no runner must be named lost when its window closes.
    // The window is only short when the server runs with POOL_DEADLINE_SCALE.
    const lostSlot = "edge-intent-lost";
    const dispatched = await control({ action: "start", slot: lostSlot });
    assert.ok(
      dispatched.result === "workflow dispatched" ||
        dispatched.result === "workflow dispatch is not configured",
      `a start without a runner attempts a dispatch, got: ${dispatched.result}`,
    );
    const afterDispatch = await api<PoolSnapshot>("/v1/snapshot");
    const dispatchedView = afterDispatch.slots.find((slot) => slot.slot === lostSlot);
    assert.equal(dispatchedView?.desired, "running");
    if (dispatched.result === "workflow dispatch is not configured") {
      // The dispatch never reached GitHub, so no run is coming: DISPATCH_FAILED
      // drops the slot to lost with no deadline right away, and the next
      // reconcile retries it instead of holding awaiting-supervisor for the
      // full dispatch window.
      assert.equal(dispatchedView?.runtime, "lost");
      assert.equal(dispatchedView?.runtimeLabel, "lost");
      assert.equal(dispatchedView?.runtimeTone, "error");
      assert.equal(dispatchedView?.runtimeDeadlineAt, null);
      assert.equal(dispatchedView?.runtimeDeadlineMs, null);
      // Intent is still running, so the retry keeps the "Start now" wording.
      assert.deepEqual(decision(dispatchedView, "start"), {
        action: "start",
        enabled: true,
        label: "Start now",
        reason: null,
      });
      ok("a start whose dispatch fails is lost immediately with intent running, ready to retry");
    } else {
      assert.equal(dispatchedView?.runtime, "awaiting-supervisor");
      assert.equal(dispatchedView?.runtimeLabel, "waiting for supervisor");
      assert.equal(dispatchedView?.runtimeTone, "warning");
      assert.equal(typeof dispatchedView?.runtimeDeadlineAt, "number");
      assert.equal(
        dispatchedView?.runtimeDeadlineMs,
        (dispatchedView?.runtimeDeadlineAt ?? 0) - (dispatchedView?.runtimeSince ?? 0),
        "the published window matches the applied deadline",
      );
      const windowMs = (dispatchedView?.runtimeDeadlineAt ?? 0) - afterDispatch.now;
      if (windowMs > 30_000) {
        console.log("  --  lost deadline check skipped: POOL_DEADLINE_SCALE is not set");
      } else {
        // 600_000 * 0.02: the local test server runs with POOL_DEADLINE_SCALE:0.02.
        assert.equal(dispatchedView?.runtimeDeadlineMs, 12_000);
        const lost = (await waitFor(
          intentUi.state,
          (m) =>
            m.type === "snapshot" &&
            m.snapshot.slots.some(
              (slot) => slot.slot === lostSlot && slot.runtime === "lost",
            ),
          "slot lost",
          Math.max(15_000, windowMs + 8_000),
        )) as Extract<ServerMessage, { type: "snapshot" }>;
        const lostView = lost.snapshot.slots.find((slot) => slot.slot === lostSlot);
        assert.equal(lostView?.desired, "running");
        assert.equal(lostView?.runtime, "lost");
        assert.equal(lostView?.runtimeLabel, "lost");
        assert.equal(lostView?.runtimeTone, "error");
        assert.equal(lostView?.runtimeDeadlineAt, null);
        assert.equal(lostView?.runtimeDeadlineMs, null);
        // Intent is still running, so the retry keeps the "Start now" wording.
        assert.deepEqual(decision(lostView, "start"), {
          action: "start",
          enabled: true,
          label: "Start now",
          reason: null,
        });
        ok("a dispatched slot with no runner reaches lost when its deadline elapses");
      }
    }

    // A second drain is refused by the same table the cockpit will render.
    const drainSlot = "edge-intent-drain";
    const drainRunner = await socket({ role: "runner", slot: drainSlot, runId: "run-drain" });
    await waitFor(drainRunner.state, (m) => m.type === "hello", "drain runner hello");
    drainRunner.ws.send(
      JSON.stringify({
        type: "report",
        report: {
          slot: drainSlot,
          bucket: "203.0.113.9",
          country: "US",
          phase: "holding",
          leasable: 0,
          uniqueIps: 0,
          changesSpent: 0,
          allowance: null,
          runId: "run-drain",
        },
      }),
    );
    const holding = (await waitFor(
      intentUi.state,
      (m) =>
        m.type === "snapshot" &&
        m.snapshot.slots.some((slot) => slot.slot === drainSlot && slot.runtime === "holding"),
      "drain slot holding",
    )) as Extract<ServerMessage, { type: "snapshot" }>;
    const holdingView = holding.snapshot.slots.find((slot) => slot.slot === drainSlot);
    // A connected holding slot: start is refused, the live-runner actions open.
    assert.equal(holdingView?.desired, "running");
    assert.equal(holdingView?.runtime, "holding");
    assert.equal(holdingView?.runtimeLabel, "holding");
    assert.equal(holdingView?.runtimeTone, "success");
    assert.equal(holdingView?.runtimeDeadlineMs, null);
    assert.deepEqual(decision(holdingView, "start"), {
      action: "start",
      enabled: false,
      label: "Start",
      reason: "slot is already connected",
    });
    assert.equal(decision(holdingView, "stop").enabled, true);
    assert.equal(decision(holdingView, "drain").enabled, true);
    assert.equal(decision(holdingView, "rotate").enabled, true);
    ok("a connected holding slot refuses start and enables stop, drain and rotate");
    const firstDrain = await control({ action: "drain", slot: drainSlot });
    assert.equal(firstDrain.status, "delivered");
    await waitFor(
      drainRunner.state,
      (m) => m.type === "command" && m.command.id === firstDrain.id,
      "drain delivery",
    );
    drainRunner.ws.send(
      JSON.stringify({ type: "ack", id: firstDrain.id, ok: true, result: "draining" }),
    );
    const draining = (await waitFor(
      intentUi.state,
      (m) =>
        m.type === "snapshot" &&
        m.snapshot.slots.some((slot) => slot.slot === drainSlot && slot.runtime === "draining"),
      "drain acked",
    )) as Extract<ServerMessage, { type: "snapshot" }>;
    const drainingView = draining.snapshot.slots.find((slot) => slot.slot === drainSlot);
    assert.equal(drainingView?.runtimeLabel, "draining");
    assert.equal(drainingView?.runtimeTone, "warning");
    assert.deepEqual(decision(drainingView, "drain"), {
      action: "drain",
      enabled: false,
      label: "Drain",
      reason: "slot is already draining",
    });
    const secondDrain = await control({ action: "drain", slot: drainSlot });
    assert.equal(secondDrain.status, "failed");
    assert.equal(secondDrain.result, "slot is already draining");
    ok("a second drain is refused with the machine's exact reason");
    drainRunner.ws.close();

    // A runner reporting no change allowance left still publishes a full list.
    const allowanceSlot = "edge-intent-allowance";
    const allowanceRunner = await socket({
      role: "runner",
      slot: allowanceSlot,
      runId: "run-allowance",
    });
    await waitFor(allowanceRunner.state, (m) => m.type === "hello", "allowance runner hello");
    allowanceRunner.ws.send(
      JSON.stringify({
        type: "report",
        report: {
          slot: allowanceSlot,
          bucket: "203.0.113.9",
          country: "US",
          phase: "holding",
          leasable: 0,
          uniqueIps: 0,
          changesSpent: 0,
          allowance: 0,
          runId: "run-allowance",
        },
      }),
    );
    const allowance = (await waitFor(
      intentUi.state,
      (m) =>
        m.type === "snapshot" &&
        m.snapshot.slots.some(
          (slot) => slot.slot === allowanceSlot && slot.runtime === "holding",
        ),
      "allowance slot holding",
    )) as Extract<ServerMessage, { type: "snapshot" }>;
    const allowanceView = allowance.snapshot.slots.find((slot) => slot.slot === allowanceSlot);
    assert.equal(decision(allowanceView, "drain").enabled, true);
    assert.deepEqual(decision(allowanceView, "rotate"), {
      action: "rotate",
      enabled: false,
      label: "Rotate",
      reason: "no change allowance left on this bucket",
    });
    ok("a spent allowance refuses rotate with the machine's exact reason");
    allowanceRunner.ws.close();

    // A delivered command that is never acknowledged ages into a stale failure.
    const staleSlot = "edge-intent-stale";
    const staleRunner = await socket({ role: "runner", slot: staleSlot, runId: "run-stale" });
    await waitFor(staleRunner.state, (m) => m.type === "hello", "stale runner hello");
    staleRunner.ws.send(
      JSON.stringify({
        type: "report",
        report: {
          slot: staleSlot,
          bucket: "203.0.113.9",
          country: "US",
          phase: "holding",
          leasable: 0,
          uniqueIps: 0,
          changesSpent: 0,
          allowance: null,
          runId: "run-stale",
        },
      }),
    );
    await waitFor(
      intentUi.state,
      (m) =>
        m.type === "snapshot" &&
        m.snapshot.slots.some((slot) => slot.slot === staleSlot && slot.runtime === "holding"),
      "stale slot holding",
    );
    const staleCommand = await control({
      action: "rotate",
      slot: staleSlot,
      arg: "203.0.113.7",
    });
    assert.equal(staleCommand.status, "delivered");
    const stale = (await waitFor(
      intentUi.state,
      (m) =>
        m.type === "snapshot" &&
        m.snapshot.commands.some(
          (command) =>
            command.id === staleCommand.id &&
            command.status === "failed" &&
            command.result === "stale: no acknowledgement before the deadline",
        ),
      "stale command",
      20_000,
    )) as Extract<ServerMessage, { type: "snapshot" }>;
    const staleRecord = stale.snapshot.commands.find(
      (command) => command.id === staleCommand.id,
    );
    assert.equal(staleRecord?.status, "failed");
    assert.equal(staleRecord?.result, "stale: no acknowledgement before the deadline");
    assert.equal("ackDeadlineAt" in (staleRecord ?? {}), false, "internal fields stay off the wire");
    ok("a delivered command that is never acked ages to failed with the stale result");
    staleRunner.ws.close();

    const carries = await api<PoolSnapshot>("/v1/snapshot");
    assert.ok(
      carries.slots.every(
        (slot) =>
          typeof slot.runtime === "string" &&
          (slot.desired === "running" || slot.desired === "stopped") &&
          typeof slot.runtimeLabel === "string" &&
          (slot.runtimeTone === "success" ||
            slot.runtimeTone === "warning" ||
            slot.runtimeTone === "error" ||
            slot.runtimeTone === "neutral") &&
          (slot.runtimeDeadlineMs === null || typeof slot.runtimeDeadlineMs === "number") &&
          slot.actions.map((entry) => entry.action).join(",") ===
            "start,stop,drain,rotate",
      ),
      "every slot carries a runtime, a desired state, a label/tone/window and four actions",
    );
    // The new fields did not move the existing snapshot shape.
    const finalIdle = carries.slots.find((slot) => slot.slot === idleSlot);
    assert.equal(finalIdle?.desired, "stopped");
    assert.equal(finalIdle?.runtime, "stopped");
    ok("the snapshot carries runtime state and desired state");

    // Prune must persist and push its deletions. The exit TTL floor is ten
    // seconds, so age one exit past it and watch the cockpit receive the change.
    const pruneExitIp = ip(9);
    await api("/v1/register", {
      record: exit({ ip: pruneExitIp, port: 30_099, slot: "edge-prune", firstSeen: Date.now() }),
    });
    await delay(10_500);
    const pruneDelivery = waitNext(
      intentUi.state,
      (m) =>
        m.type === "snapshot" &&
        m.snapshot.exits.every((record) => record.ip !== pruneExitIp),
      "prune broadcast",
    );
    const dropped = await api<ExitRecord[]>("/v1/prune", { ttlMs: 10_000 });
    assert.ok(
      dropped.some((record) => record.ip === pruneExitIp),
      "prune reports the stale exit it dropped",
    );
    await pruneDelivery;
    ok("prune persists and broadcasts a dropped exit");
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

    // The fresh-pool document is whatever the pool config module defines as
    // its default; derive it so a changed default cannot drift from a copy.
    const baseSlots = ["slot-0"];
    const defaultDoc: PoolConfig = defaultPoolConfig(0);

    const initial = await readConfig();
    if (initial.updatedAt === 0) {
      assert.deepEqual(initial, defaultDoc);
      const freshSnapshot = await api<PoolSnapshot>("/v1/snapshot");
      assert.equal(freshSnapshot.schema, SNAPSHOT_SCHEMA);
      assert.deepEqual(freshSnapshot.config.defaults, defaultDoc.defaults);
      assert.deepEqual(freshSnapshot.effectiveDefaults, {
        autoSpawnEnabled: { value: true, source: "default" },
        maxTotalSlots: { value: 8, source: "default" },
        vpnTunnelCap: { value: 32, source: "default" },
      });
      ok("a pool with no stored config reports the documented start defaults and effective sources");
    } else {
      console.log("  --  defaults check skipped: this pool already has a config");
    }

    // A complete document is written whole; the server owns `updatedAt`.
    // `roots: 10` is the daily change allowance, so it must be storable.
    const custom: PoolConfig = {
      slots: [...baseSlots, "slot-extra"],
      defaults: { country: "DE", roots: 10, branch: 3, holdMinutes: 30, maxCycles: 25 },
      updatedAt: 0,
    };
    const written = await putConfig(custom);
    const writtenText = await written.text();
    assert.equal(written.status, 200, `PUT /v1/config failed: ${writtenText.slice(0, 200)}`);
    const stored = JSON.parse(writtenText) as PoolConfig;
    assert.deepEqual(stored.slots, custom.slots);
    assert.deepEqual(stored.defaults, withSpawnDefaults(custom.defaults));
    assert.ok(typeof stored.updatedAt === "number" && stored.updatedAt > 0);
    assert.deepEqual(await readConfig(), stored);
    ok("PUT stores the complete document and GET reads it back");
    assert.deepEqual(stored.proxies, defaultDoc.proxies);
    assert.equal(stored.defaults.autoSpawnEnabled, defaultDoc.defaults.autoSpawnEnabled);
    assert.equal(stored.defaults.maxTotalSlots, defaultDoc.defaults.maxTotalSlots);
    assert.equal(stored.defaults.vpnTunnelCap, defaultDoc.defaults.vpnTunnelCap);
    ok("an older config document without optional blocks loads with defaults");

    // Each invalid field is refused with one stable message and changes nothing.
    const invalidName = await putConfig({ ...stored, slots: ["slot-0", "Slot-1"] });
    assert.equal(invalidName.status, 400);
    assert.deepEqual(await invalidName.json(), {
      error: 'invalid slot name "Slot-1": must match slot-[a-z0-9-]{1,24}',
    });
    const duplicate = await putConfig({ ...stored, slots: ["slot-0", "slot-0"] });
    assert.equal(duplicate.status, 400);
    assert.deepEqual(await duplicate.json(), { error: 'duplicate slot name "slot-0"' });
    const declaredAuto = await putConfig({ ...stored, slots: ["slot-0", "auto-0"] });
    assert.equal(declaredAuto.status, 400);
    assert.deepEqual(await declaredAuto.json(), {
      error: 'invalid slot name "auto-0": must match slot-[a-z0-9-]{1,24}',
    });
    const badRoots = await putConfig({
      ...stored,
      defaults: { ...stored.defaults, roots: 11 },
    });
    assert.equal(badRoots.status, 400);
    assert.deepEqual(await badRoots.json(), {
      error: `defaults.roots must not exceed the ${DAILY_ROOT_CHANGES} changes a bucket has per day`,
    });
    assert.deepEqual(await readConfig(), stored);
    ok("eleven roots is refused by name and the config changes nothing");

    // Adding a slot is free: intent only, no workflow dispatch.
    const afterAdd = await api<PoolSnapshot>("/v1/snapshot");
    assert.deepEqual(afterAdd.config, stored);
    const addedSlot = afterAdd.slots.find((slot) => slot.slot === "slot-extra");
    assert.equal(addedSlot?.desired, "running");
    assert.equal(addedSlot?.connected, false);
    assert.equal(addedSlot?.runtime, "awaiting-supervisor");
    assert.equal(addedSlot?.runtimeLabel, "waiting for supervisor");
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
    assert.equal(
      afterRemove.slots.some((slot) => slot.slot === "slot-extra"),
      false,
      "the removed slot leaves the Snapshot",
    );
    assert.equal(
      afterRemove.commands.some(
        (command) => command.action === "stop" && command.slot === "slot-extra",
      ),
      true,
      "the removal stop stays in Command history",
    );
    ok("removal hard-deletes the Slot and keeps the stop in Command history");

    // Removing an idle slot is intent only: no runner means no stop command to
    // record, so a first save cannot flood the command log.
    const idleRemovalSlot = "slot-removal-idle";
    const currentConfig = await readConfig();
    const withIdleSlot: PoolConfig = {
      ...currentConfig,
      slots: [...currentConfig.slots, idleRemovalSlot],
    };
    const addIdle = await putConfig(withIdleSlot);
    assert.equal(addIdle.status, 200, `adding an idle slot failed: ${(await addIdle.text()).slice(0, 200)}`);
    const beforeIdleRemoval = await api<PoolSnapshot>("/v1/snapshot");
    const removeIdle = await putConfig({ ...withIdleSlot, slots: currentConfig.slots });
    assert.equal(
      removeIdle.status,
      200,
      `removing an idle slot failed: ${(await removeIdle.text()).slice(0, 200)}`,
    );
    const afterIdleRemoval = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(
      afterIdleRemoval.slots.some((slot) => slot.slot === idleRemovalSlot),
      false,
      "the removed idle slot leaves the Snapshot",
    );
    assert.equal(
      afterIdleRemoval.commands.length,
      beforeIdleRemoval.commands.length,
      "removing an idle slot records no stop command",
    );
    ok("removing an idle slot hard-deletes it with no stop command");

    // A stale runtime slot whose name is absent from config is auto-cleaned on
    // the next config save, and its attached runner receives a stop.
    const staleSlot = "slot-stale-edge";
    const staleRunner = await socket({ role: "runner", slot: staleSlot, runId: "run-stale" });
    await waitFor(staleRunner.state, (m) => m.type === "hello", "stale runner hello");
    const staleStop = waitNext(
      staleRunner.state,
      (m) => m.type === "command" && m.command.action === "stop" && m.command.slot === staleSlot,
      "stale removal stop",
    );
    const cleanupConfig = await readConfig();
    const cleanupPut = await putConfig({ ...cleanupConfig, slots: cleanupConfig.slots });
    assert.equal(cleanupPut.status, 200);
    await staleStop;
    const afterCleanup = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(
      afterCleanup.slots.some((slot) => slot.slot === staleSlot),
      false,
      "the stale slot leaves the Snapshot on config save",
    );
    ok("config save auto-cleans stale slots absent from config");
    staleRunner.ws.close();

    // An ephemeral auto slot connects and appears in the snapshot marked auto,
    // remaining absent from operator config inventory.
    const autoRunner = await socket({ role: "runner", slot: "auto-0", runId: "run-auto" });
    await waitFor(autoRunner.state, (m) => m.type === "hello", "auto runner hello");
    const withAuto = await waitForSnapshot(
      (snapshot) => snapshot.slots.some((slot) => slot.slot === "auto-0" && slot.auto === true),
      "the auto slot with its auto marker",
    );
    assert.equal(withAuto.schema, SNAPSHOT_SCHEMA);
    assert.equal(
      withAuto.config.slots.includes("auto-0"),
      false,
      "the auto slot never enters operator config inventory",
    );
    assert.equal(
      withAuto.slots.find((slot) => slot.slot === "auto-0")?.autoSpawnDecision?.reason,
      "auto-spawn-seed-missing",
      "the slot view carries the named auto-spawn reason",
    );
    ok("an auto slot appears marked in the snapshot and stays out of config inventory");

    // An auto slot is controllable like any Slot: rotate, drain and stop are
    // accepted for its auto-<n> name, operator drain/stop records suppression,
    // other live auto slots stay untouched, and declared inventory stays clean.
    autoRunner.ws.send(
      JSON.stringify({
        type: "report",
        report: {
          slot: "auto-0",
          bucket: "198.51.100.40",
          country: "US",
          phase: "holding",
          leasable: 0,
          uniqueIps: 0,
          changesSpent: 0,
          allowance: 50,
          runId: "run-auto",
          gateway: { host: "127.0.0.1", port: 41_200 },
        },
      }),
    );
    const autoHolding = await waitForSnapshot(
      (snapshot) =>
        snapshot.slots.some(
          (slot) => slot.slot === "auto-0" && slot.runtime === "holding",
        ),
      "the auto slot holding report",
    );
    const autoView = autoHolding.slots.find((slot) => slot.slot === "auto-0");
    for (const action of ["rotate", "drain", "stop"] as const) {
      assert.equal(
        autoView?.actions.find((entry) => entry.action === action)?.enabled,
        true,
        `the auto slot exposes an enabled ${action} control`,
      );
    }
    const autoSecond = await socket({ role: "runner", slot: "auto-1", runId: "run-auto-1" });
    await waitFor(autoSecond.state, (m) => m.type === "hello", "second auto runner hello");
    await waitForSnapshot(
      (snapshot) => snapshot.slots.some((slot) => slot.slot === "auto-1" && slot.auto === true),
      "the second auto slot in the snapshot",
    );

    const rotateAuto = await control({ action: "rotate", slot: "auto-0" });
    assert.equal(rotateAuto.status, "delivered");
    const rotateDelivery = (await waitFor(
      autoRunner.state,
      (m) => m.type === "command" && m.command.id === rotateAuto.id,
      "auto rotate command delivery",
    )) as Extract<ServerMessage, { type: "command" }>;
    assert.equal(rotateDelivery.command.action, "rotate");
    autoRunner.ws.send(
      JSON.stringify({ type: "ack", id: rotateAuto.id, ok: true, result: "rotated" }),
    );
    await waitFor(
      autoRunner.state,
      (m) => m.type === "snapshot" || m.type === "pong",
      "auto rotate acknowledgement",
    );
    const afterRotate = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(
      afterRotate.slots.find((slot) => slot.slot === "slot-0")?.autoSpawnDecision?.reason,
      "auto-spawn-seed-missing",
      "a rotate does not set auto-spawn suppression",
    );

    const drainAuto = await control({ action: "drain", slot: "auto-0" });
    assert.equal(drainAuto.status, "delivered");
    await waitFor(
      autoRunner.state,
      (m) => m.type === "command" && m.command.id === drainAuto.id,
      "auto drain command delivery",
    );
    const drainingSnapshot = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(
      drainingSnapshot.slots.find((slot) => slot.slot === "auto-0")?.retiring,
      true,
      "operator drain retires the auto slot",
    );
    assert.equal(
      drainingSnapshot.slots.find((slot) => slot.slot === "slot-0")?.autoSpawnDecision?.reason,
      "auto-spawn-suppressed-operator-drain",
      "operator drain records its suppression reason",
    );
    assert.equal(
      drainingSnapshot.slots.find((slot) => slot.slot === "auto-1")?.retiring,
      false,
      "another live auto slot is not drained solely by suppression",
    );

    const stopAuto = await control({ action: "stop", slot: "auto-0" });
    assert.equal(stopAuto.status, "delivered");
    await waitFor(
      autoRunner.state,
      (m) => m.type === "command" && m.command.id === stopAuto.id,
      "auto stop command delivery",
    );
    const stoppedSnapshot = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(
      stoppedSnapshot.slots.some((slot) => slot.slot === "auto-0"),
      false,
      "operator stop removes the auto slot",
    );
    assert.equal(
      stoppedSnapshot.slots.some(
        (slot) => slot.slot === "auto-1" && slot.retiring === false,
      ),
      true,
      "other live auto slots remain after stop suppression",
    );
    assert.equal(
      stoppedSnapshot.slots.find((slot) => slot.slot === "slot-0")?.autoSpawnDecision?.reason,
      "auto-spawn-suppressed-operator-stop",
      "operator stop records its suppression reason",
    );
    assert.equal(stoppedSnapshot.config.slots.includes("auto-0"), false);
    assert.equal(stoppedSnapshot.config.slots.includes("auto-1"), false);
    ok("auto slot rotate, drain and stop work and record suppression without touching other auto slots");

    const beforeClear = await readConfig();
    const cleared = await putConfig({
      ...beforeClear,
      defaults: { ...beforeClear.defaults, maxTotalSlots: 9 },
    });
    assert.equal(cleared.status, 200);
    const afterClear = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(
      afterClear.slots.find((slot) => slot.slot === "slot-0")?.autoSpawnDecision?.reason,
      "auto-spawn-seed-missing",
      "changing Max total slots clears auto-spawn suppression",
    );
    const clearedStop = await putConfig(beforeClear);
    assert.equal(clearedStop.status, 200);
    ok("changing Max total slots clears auto-spawn suppression");
    autoSecond.ws.close();
    autoRunner.ws.close();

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
    assert.equal(afterPrune.slots.some((slot) => slot.slot === "slot-extra"), false);
    ok("prune leaves the config and the removed slot absent");
    configUi.ws.close();
  }
  // --- end pool config ------------------------------------------------------

  // --- Lease feed -----------------------------------------------------------
  // The consumer is the third role. These checks need a live runner socket and
  // leave exits behind, so they only run against a loopback pool.
  if (!isLoopbackPool) {
    console.log("  --  lease checks skipped: they need a loopback pool");
  } else {
    const leaseCountry = `Q${String.fromCharCode(65 + Math.floor(Math.random() * 26))}`;
    const leaseSlot = `edge-lease-${octet()}`;
    const noGatewaySlot = `edge-lease-nogw-${octet()}`;
    const leaseBasePort = 31_000 + Math.floor(Math.random() * 300);
    const leaseRecords: ExitRecord[] = [];

    const leaseExit = (n: number, over: Partial<ExitRecord> = {}): ExitRecord => {
      const record = exit({
        ip: ip(100 + n),
        port: leaseBasePort + n,
        slot: leaseSlot,
        requestedCountry: leaseCountry,
        country: leaseCountry,
        relayCountryIso: leaseCountry,
        registryCountry: leaseCountry,
        probedCountry: leaseCountry,
        probedIp: ip(100 + n),
        probeOk: true,
        lastProbeAt: Date.now(),
        probeExpiresAt: Date.now() + 2 * 60_000,
        // The probe decides liveness; a writer's own flag is not trusted.
        live: false,
        firstSeen: Date.now() + n,
        ...over,
      });
      leaseRecords.push(record);
      return record;
    };

    /** The private registry key for an egress IP; a consumer never receives it. */
    const keyOf = (exitIp: string): string => {
      const record = leaseRecords.find((entry) => entry.ip === exitIp);
      assert.ok(record !== undefined, `no registered Exit for ${exitIp}`);
      return `${record.ip}:${record.port}`;
    };

    const leaseRunner = await socket({ role: "runner", slot: leaseSlot, runId: "run-lease" });
    await waitFor(leaseRunner.state, (m) => m.type === "hello", "lease runner hello");
    const leaseGateway = {
      host: "127.0.0.1",
      port: 42_000 + Math.floor(Math.random() * 1_000),
    };
    leaseRunner.ws.send(
      JSON.stringify({
        type: "report",
        report: {
          slot: leaseSlot,
          bucket: "203.0.113.9",
          country: leaseCountry,
          phase: "holding",
          leasable: 8,
          uniqueIps: 8,
          changesSpent: 0,
          allowance: null,
          runId: "run-lease",
          gateway: leaseGateway,
        },
      }),
    );
    await waitForSnapshot(
      (snapshot) =>
        snapshot.slots.some(
          (slot) => slot.slot === leaseSlot && slot.gateway?.port === leaseGateway.port,
        ),
      "the lease slot's Gateway",
    );

    const operatorConsumerTicket = await fetch(`${url}/v1/ticket`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ role: "consumer" }),
    });
    assert.equal(operatorConsumerTicket.status, 403, "the pool token cannot become a consumer");
    ok("an operator token cannot mint a consumer ticket");

    const consumerRunnerTicket = await fetch(`${url}/v1/ticket`, {
      method: "POST",
      headers: { authorization: `Bearer ${consumerToken}`, "content-type": "application/json" },
      body: JSON.stringify({ role: "runner", slot: leaseSlot }),
    });
    assert.equal(consumerRunnerTicket.status, 403, "a consumer cannot become a runner");
    const consumerUiTicket = await fetch(`${url}/v1/ticket`, {
      method: "POST",
      headers: { authorization: `Bearer ${consumerToken}`, "content-type": "application/json" },
      body: JSON.stringify({ role: "ui" }),
    });
    assert.equal(consumerUiTicket.status, 403, "a consumer cannot become a cockpit");
    ok("a consumer token cannot mint a runner or ui ticket");

    const leaseUi = await socket({ role: "ui" });
    await waitFor(leaseUi.state, (m) => m.type === "hello", "lease ui hello");
    leaseUi.ws.send(JSON.stringify({ type: "demand", parallel: 1 }));
    const uiDemandRefusal = (await waitNext(
      leaseUi.state,
      (m) => m.type === "error",
      "ui demand refusal",
    )) as Extract<ServerMessage, { type: "error" }>;
    assert.equal(uiDemandRefusal.message, "demand is only for a consumer socket");

    leaseRunner.ws.send(JSON.stringify({ type: "demand", parallel: 1 }));
    const runnerDemandRefusal = (await waitNext(
      leaseRunner.state,
      (m) => m.type === "error",
      "runner demand refusal",
    )) as Extract<ServerMessage, { type: "error" }>;
    assert.equal(runnerDemandRefusal.message, "demand is only for a consumer socket");
    ok("an operator socket and a runner socket cannot declare demand");

    // The unit-level storage fake proves the persist happens before the send. Over
    // the local server the observable half is that a Lease a consumer received is
    // already in the stored snapshot the same Pool server serves.
    const orderedConsumer = await consumerSocket();
    await waitFor(orderedConsumer.state, (m) => m.type === "hello", "ordered consumer hello");
    orderedConsumer.ws.send(JSON.stringify({ type: "demand", parallel: 1, country: leaseCountry }));
    await delay(200);
    const orderedExit = leaseExit(0);
    await api<RegisterResult>("/v1/register", { record: orderedExit });
    const [orderedLease] = await waitForLeases(orderedConsumer.state, 1, "the ordered Lease");
    const storedSnapshot = await api<{ leases: Array<{ id: string }> }>("/v1/snapshot");
    assert.ok(
      storedSnapshot.leases.some((lease) => lease.id === orderedLease.id),
      "the Lease the consumer received is in the stored snapshot",
    );
    orderedConsumer.ws.send(JSON.stringify({ type: "release", id: orderedLease.id }));
    await delay(200);
    await api("/v1/unregister", {
      ip: orderedExit.ip,
      port: orderedExit.port,
      slot: leaseSlot,
    });
    orderedConsumer.ws.close();
    ok("a Lease the consumer receives is in the stored snapshot");

    const consumerOne = await consumerSocket();
    const consumerHello = (await waitFor(
      consumerOne.state,
      (m) => m.type === "hello",
      "consumer hello",
    )) as Extract<ServerMessage, { type: "hello" }>;
    assert.equal(consumerHello.role, "consumer");
    assert.equal(consumerHello.snapshot.schema, SNAPSHOT_SCHEMA);
    assert.deepEqual(consumerHello.snapshot.exits, [], "a consumer never sees a relay port");
    assert.deepEqual(consumerHello.snapshot.leases, []);
    assert.equal(consumerHello.snapshot.counts.leased, 0);
    ok("a consumer ticket opens the feed and receives the snapshot");

    consumerOne.ws.send(
      JSON.stringify({ type: "demand", parallel: 3, country: leaseCountry }),
    );
    await delay(300);
    assert.deepEqual(leasesOf(consumerOne.state), [], "an empty pool sends no Lease");
    assert.equal(
      consumerOne.state.messages.some((message) => message.type === "error"),
      false,
      "an empty pool is not an error",
    );
    ok("with no live Exit the consumer receives no Lease and no error");

    await api<RegisterResult>("/v1/register", { record: leaseExit(1) });
    await api<RegisterResult>("/v1/register", { record: leaseExit(2) });
    const heldOne = await waitForLeases(consumerOne.state, 2, "consumer one leases");
    assert.ok(heldOne.length <= 3, "parallel 3 never yields more than three Leases");
    assert.deepEqual(
      new Set(heldOne.map((lease) => lease.exitIp)),
      new Set([ip(101), ip(102)]),
      "only the live matching Exits are leased",
    );
    ok("a consumer that declares parallel 3 receives at most three Leases");

    for (const lease of heldOne) {
      assert.equal(lease.username, lease.id, "the SOCKS5 username is the Lease id");
      assert.deepEqual(lease.gateway, leaseGateway);
      assert.equal(lease.country, leaseCountry);
      assert.ok(lease.exitIp.length > 0);
      assert.equal("exit" in lease, false, "a Lease never carries the relay port");
      assert.ok(lease.expiresAt > Date.now());
      if (leaseSecret !== "") {
        const claims = await verifyLeaseToken(leaseSecret, lease.password, {
          slot: leaseSlot,
          exits: new Set([keyOf(lease.exitIp)]),
          username: lease.username,
        });
        assert.equal(claims?.lease, lease.id, "the signed token names its Lease");
        assert.equal(
          await verifyLeaseToken(token, lease.password, {
            slot: leaseSlot,
            exits: new Set([keyOf(lease.exitIp)]),
            username: lease.username,
          }),
          null,
          "the pool token cannot verify a Lease token",
        );
      }
    }
    if (leaseSecret === "") {
      console.log("  --  lease signature check skipped: no --lease-secret was supplied");
    }
    ok("each Lease names the Gateway, its Lease-id username, a signed token, the Exit IP, country and expiry");

    // A Lease token is a SOCKS password, not a Pool bearer: it cannot mint a ticket.
    const leaseMint = await fetch(`${url}/v1/ticket`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${heldOne[0]?.password ?? ""}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ role: "consumer" }),
    });
    assert.equal(leaseMint.status, 401, "a Lease token cannot mint a ticket");
    ok("a Lease token cannot mint a ticket");

    const consumerTwo = await consumerSocket();
    await waitFor(consumerTwo.state, (m) => m.type === "hello", "consumer two hello");
    consumerTwo.ws.send(JSON.stringify({ type: "demand", parallel: 2, country: leaseCountry }));
    await api<RegisterResult>("/v1/register", { record: leaseExit(3) });
    await api<RegisterResult>("/v1/register", { record: leaseExit(4) });
    const heldOneNow = await waitForLeases(consumerOne.state, 3, "consumer one back to three");
    const heldTwo = await waitForLeases(consumerTwo.state, 1, "consumer two's first Lease");
    assert.equal(heldOneNow.length, 3);
    assert.equal(heldTwo.length, 1);
    assert.deepEqual(
      heldOneNow.filter((lease) =>
        heldTwo.some((other) => other.exitIp === lease.exitIp),
      ),
      [],
      "the two consumers hold disjoint Exits",
    );
    ok("two consumers never hold the same Exit at once");

    const withLeases = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(withLeases.schema, SNAPSHOT_SCHEMA);
    assert.equal(withLeases.counts.leased, withLeases.leases.length);
    assert.ok(withLeases.leases.length >= 4);
    assert.ok(
      withLeases.leases.every(
        (lease) =>
          !("password" in lease) &&
          typeof lease.consumer === "string" &&
          lease.username === lease.id &&
          lease.gateway !== null,
      ),
      "the snapshot carries Leases with their usernames and without their tokens",
    );
    ok(`the snapshot carries the Lease list, each username and a leased count at schema ${SNAPSHOT_SCHEMA}`);

    await api<RegisterResult>("/v1/register", { record: leaseExit(5) });
    const fullTwo = await waitForLeases(consumerTwo.state, 2, "consumer two's second Lease");
    await api<RegisterResult>("/v1/register", { record: leaseExit(6) });

    const candidate = fullTwo[0];
    assert.ok(candidate !== undefined);
    const candidateRecord = leaseRecords.find(
      (record) => record.ip === candidate.exitIp,
    );
    assert.ok(candidateRecord !== undefined, "the released Lease names a registered Exit");
    await api<RegisterResult>("/v1/register", {
      record: { ...candidateRecord, probeExpiresAt: Date.now() - 1, live: false },
    });
    consumerTwo.ws.send(JSON.stringify({ type: "release", id: candidate.id }));
    const afterRelease = await waitForLeases(consumerTwo.state, 3, "the replacement Lease");
    const replacement = afterRelease.find(
      (lease) => !fullTwo.some((held) => held.id === lease.id),
    );
    assert.ok(replacement !== undefined, "a release offers the next live Exit");
    assert.equal(replacement.exitIp, ip(106));
    ok("releasing a Lease leads the Pool to offer another live Exit");

    await api("/v1/unregister", {
      ip: ip(106),
      port: leaseBasePort + 6,
      slot: leaseSlot,
    });
    consumerTwo.ws.send(JSON.stringify({ type: "release", id: replacement.id }));
    await delay(400);
    assert.equal(
      leasesOf(consumerTwo.state).length,
      3,
      "no new Lease arrives when no live Exit exists",
    );
    ok("a release with no live Exit sends nothing");

    const noGatewayRunner = await socket({ role: "runner", slot: noGatewaySlot });
    await waitFor(noGatewayRunner.state, (m) => m.type === "hello", "no-gateway runner hello");
    noGatewayRunner.ws.send(
      JSON.stringify({
        type: "report",
        report: {
          slot: noGatewaySlot,
          bucket: "203.0.113.9",
          country: leaseCountry,
          phase: "holding",
          leasable: 1,
          uniqueIps: 1,
          changesSpent: 0,
          allowance: null,
          runId: "run-lease-nogw",
          gateway: null,
        },
      }),
    );
    const noGatewayRecord = exit({
      ip: ip(107),
      port: leaseBasePort + 7,
      slot: noGatewaySlot,
      requestedCountry: leaseCountry,
      country: leaseCountry,
      relayCountryIso: leaseCountry,
      registryCountry: leaseCountry,
      probedCountry: leaseCountry,
      probedIp: ip(107),
      probeOk: true,
      lastProbeAt: Date.now(),
      probeExpiresAt: Date.now() + 2 * 60_000,
      live: false,
    });
    leaseRecords.push(noGatewayRecord);
    await api<RegisterResult>("/v1/register", { record: noGatewayRecord });
    await delay(300);
    const noGatewaySnapshot = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(
      noGatewaySnapshot.leases.some(
        (lease) => lease.exit === `${ip(107)}:${leaseBasePort + 7}`,
      ),
      false,
      "a Slot without a Gateway yields no Lease",
    );
    ok("a Lease is never issued for a Slot that has not reported a Gateway");

    // A Slot name long enough to overflow the SOCKS5 password field never
    // issues a Lease; the refusal is visible as `counts.leaseErrors`.
    const overflowCountry = `Z${String.fromCharCode(65 + Math.floor(Math.random() * 26))}`;
    const overflowSlot = `edge-lease-overflow-${"x".repeat(150)}-${octet()}`;
    const overflowRunner = await socket({
      role: "runner",
      slot: overflowSlot,
      runId: "run-overflow",
    });
    await waitFor(overflowRunner.state, (m) => m.type === "hello", "overflow runner hello");
    const overflowGateway = {
      host: "127.0.0.1",
      port: 43_000 + Math.floor(Math.random() * 500),
    };
    overflowRunner.ws.send(
      JSON.stringify({
        type: "report",
        report: {
          slot: overflowSlot,
          bucket: "203.0.113.9",
          country: overflowCountry,
          phase: "holding",
          leasable: 1,
          uniqueIps: 1,
          changesSpent: 0,
          allowance: null,
          runId: "run-overflow",
          gateway: overflowGateway,
        },
      }),
    );
    await waitForSnapshot(
      (snapshot) =>
        snapshot.slots.some(
          (slot) => slot.slot === overflowSlot && slot.gateway?.port === overflowGateway.port,
        ),
      "the overflow slot's Gateway",
    );
    const overflowConsumer = await consumerSocket();
    await waitFor(overflowConsumer.state, (m) => m.type === "hello", "overflow consumer hello");
    overflowConsumer.ws.send(
      JSON.stringify({ type: "demand", parallel: 1, country: overflowCountry }),
    );
    await delay(200);
    const overflowRecord = exit({
      ip: ip(108),
      port: leaseBasePort + 30,
      slot: overflowSlot,
      requestedCountry: overflowCountry,
      country: overflowCountry,
      relayCountryIso: overflowCountry,
      registryCountry: overflowCountry,
      probedCountry: overflowCountry,
      probedIp: ip(108),
      probeOk: true,
      lastProbeAt: Date.now(),
      probeExpiresAt: Date.now() + 2 * 60_000,
      live: false,
    });
    leaseRecords.push(overflowRecord);
    const beforeErrors = (await api<PoolSnapshot>("/v1/snapshot")).counts.leaseErrors;
    await api<RegisterResult>("/v1/register", { record: overflowRecord });
    const counted = await waitForSnapshot(
      (snapshot) => snapshot.counts.leaseErrors > beforeErrors,
      "a counted Lease error",
    );
    assert.ok(counted.counts.leaseErrors >= 1);
    assert.equal(
      counted.leases.some(
        (lease) => lease.exit === `${overflowRecord.ip}:${overflowRecord.port}`,
      ),
      false,
      "an oversized token issues no Lease",
    );
    assert.deepEqual(leasesOf(overflowConsumer.state), []);
    await delay(200);
    const afterErrors = await api<PoolSnapshot>("/v1/snapshot");
    assert.ok(
      afterErrors.counts.leaseErrors >= counted.counts.leaseErrors,
      "leaseErrors is monotonic",
    );
    ok("an oversized token is counted as leaseErrors and issues no Lease");
    await api("/v1/unregister", {
      ip: overflowRecord.ip,
      port: overflowRecord.port,
      slot: overflowSlot,
    });
    overflowConsumer.ws.close();
    overflowRunner.ws.close();

    const consumerOneLabel = withLeases.leases.find(
      (lease) => lease.exitIp === heldOneNow[0]?.exitIp,
    )?.consumer;
    assert.ok(consumerOneLabel !== undefined);
    const beforeClose = await api<PoolSnapshot>("/v1/snapshot");
    consumerOne.ws.close();
    const afterClose = await waitForSnapshot(
      (snapshot) => snapshot.counts.leased < beforeClose.counts.leased,
      "a consumer close to release its Leases",
    );
    assert.equal(
      afterClose.leases.some((lease) => lease.consumer === consumerOneLabel),
      false,
      "the closed consumer holds nothing",
    );
    ok("closing a consumer socket releases every Lease it held");

    for (const record of leaseRecords) {
      await api("/v1/unregister", {
        ip: record.ip,
        port: record.port,
        slot: record.slot,
      });
    }
    leaseUi.ws.close();
    consumerTwo.ws.close();

    // The consumer package against the real feed: a Lease arrives unchanged, a
    // release returns it, and an unregistered Exit arrives as a loss.
    const clientRecord = leaseExit(20);
    await api<RegisterResult>("/v1/register", { record: clientRecord });
    const leaseClient = await connectLeaseClient({
      url,
      token: consumerToken,
      parallel: 1,
      country: leaseCountry,
      timeoutMs: 10_000,
    });
    try {
      const first = await leaseClient.next();
      assert.ok(first.kind === "lease", "the client receives a Lease");
      const firstLease = first.lease;
      assert.equal(firstLease.gateway.host, leaseGateway.host);
      assert.equal(firstLease.gateway.port, leaseGateway.port);
      assert.equal(firstLease.username, firstLease.id);
      if (leaseSecret !== "") {
        const claims = await verifyLeaseToken(leaseSecret, firstLease.password, {
          slot: leaseSlot,
          exits: new Set([keyOf(firstLease.exitIp)]),
          username: firstLease.username,
        });
        assert.equal(claims?.lease, firstLease.id, "the password is the Lease's signed token");
      }

      leaseClient.release(firstLease.id);
      const replacement = await leaseClient.next();
      assert.ok(replacement.kind === "lease", "a release makes room for another Lease");
      assert.notEqual(
        replacement.lease.id,
        firstLease.id,
        "a released Lease is never yielded again",
      );

      await api("/v1/unregister", {
        ip: clientRecord.ip,
        port: clientRecord.port,
        slot: leaseSlot,
      });
      const lost = await leaseClient.next();
      assert.ok(lost.kind === "lost", "an unregistered Exit reaches the client as a loss");
      assert.equal(lost.id, replacement.lease.id);
      assert.equal(lost.reason, "unregistered");
    } finally {
      leaseClient.close();
    }
    ok("the lease client yields, releases and loses a Lease over the real feed");

    leaseRunner.ws.close();
    noGatewayRunner.ws.close();
    ok("the lease checks clean up after themselves");
  }
  // --- end Lease feed -------------------------------------------------------

  // --- source-labeled Exits and namespaced P2P identities ------------------
  if (!isLoopbackPool) {
    console.log("  --  source-labeled Exit checks skipped: they need a loopback pool");
  } else {
    const sourceSlot = `edge-source-${octet()}`;
    const sourceGateway = {
      host: "127.0.0.1",
      port: 43_000 + Math.floor(Math.random() * 800),
    };
    const sourcePort = 35_000 + Math.floor(Math.random() * 300);
    const sourceRunner = await socket({
      role: "runner",
      slot: sourceSlot,
      runId: "run-source",
    });
    await waitFor(sourceRunner.state, (m) => m.type === "hello", "source runner hello");
    sourceRunner.ws.send(
      JSON.stringify({
        type: "report",
        report: {
          slot: sourceSlot,
          bucket: "203.0.113.9",
          country: "US",
          phase: "holding",
          leasable: 4,
          uniqueIps: 4,
          changesSpent: 1,
          allowance: 50,
          runId: "run-source",
          gateway: sourceGateway,
        },
      }),
    );
    await waitForSnapshot(
      (snapshot) => snapshot.slots.some((slot) => slot.slot === sourceSlot && slot.gateway !== null),
      "the source runner to report its Gateway",
    );

    const now = Date.now();
    const tuxlerRecord = exit({
      ip: ip(160),
      port: sourcePort,
      slot: sourceSlot,
      country: "United States",
      requestedCountry: "US",
      relayCountryIso: "US",
      registryCountry: "US",
      probedCountry: "US",
      probedIp: ip(160),
      probeOk: true,
      lastProbeAt: now,
      probeExpiresAt: now + 2 * 60_000,
      live: false,
      firstSeen: now,
      lastSeen: now,
    });
    // A legacy writer omits source; the Pool must accept it as tuxler.
    const { source: _legacySource, ...legacyWireRecord } = tuxlerRecord;
    void _legacySource;
    await api<RegisterResult>("/v1/register", { record: legacyWireRecord });

    // The duplicate-IP rule is global across sources: a P2P record on the same
    // residential IP loses to the older live Tuxler record and is evicted.
    const duplicateP2p = {
      ip: tuxlerRecord.ip,
      port: tuxlerRecord.port + 1,
      slot: sourceSlot,
      source: "p2p-residential",
      protocol: "socks5",
      host: "duplicate.example.test",
      feed: "stormsia",
      country: "United States",
      city: null,
      bucket: "203.0.113.9",
      live: true,
      requestedCountry: "US",
      relayCountryIso: "US",
      registryCountry: "US",
      probedCountry: "US",
      probedIp: tuxlerRecord.ip,
      probeOk: true,
      lastProbeAt: now,
      probeExpiresAt: now + 2 * 60_000,
      firstSeen: now + 2,
      lastSeen: now + 2,
    };
    const duplicateResult = await api<RegisterResult>("/v1/register", {
      record: duplicateP2p,
    });
    assert.equal(
      duplicateResult.status,
      "shadowed",
      "a P2P Exit on a Tuxler Exit's IP is a duplicate across sources",
    );
    assert.equal(duplicateResult.evicted.length, 1);
    assert.equal(duplicateResult.evicted[0]?.source, "p2p-residential");
    await waitForSnapshot(
      (snapshot) =>
        snapshot.exits.filter((record) => record.ip === tuxlerRecord.ip).length === 1,
      "the cross-source duplicate IP to be shadowed",
    );

    const p2pExitIp = ip(161);
    const p2pRecord = {
      ip: p2pExitIp,
      port: tuxlerRecord.port,
      slot: sourceSlot,
      source: "p2p-residential",
      protocol: "socks5",
      host: "proxy.example.test",
      feed: "stormsia",
      country: "United States",
      city: null,
      bucket: "203.0.113.9",
      live: true,
      requestedCountry: "US",
      relayCountryIso: "US",
      registryCountry: "US",
      probedCountry: "US",
      probedIp: p2pExitIp,
      probeOk: true,
      lastProbeAt: now,
      probeExpiresAt: now + 2 * 60_000,
      firstSeen: now + 1,
      lastSeen: now + 1,
      // A credential-bearing payload must never reach the snapshot or identity.
      username: "edge-proxy-user",
      password: "edge-proxy-pass",
    };
    const p2pKey = "p2p:socks5:proxy.example.test:" + String(p2pRecord.port);
    await api<RegisterResult>("/v1/register", { record: p2pRecord });

    const sourceSnapshot = await waitForSnapshot(
      (snapshot) =>
        snapshot.exits.some((record) => exitIdentity(record) === p2pKey) &&
        snapshot.exits.some((record) => exitIdentity(record) === `${tuxlerRecord.ip}:${tuxlerRecord.port}`),
      "the source-labeled Exits to appear",
    );
    const tuxlerView = sourceSnapshot.exits.find(
      (record) => exitIdentity(record) === `${tuxlerRecord.ip}:${tuxlerRecord.port}`,
    );
    const p2pView = sourceSnapshot.exits.find((record) => exitIdentity(record) === p2pKey);
    assert.equal(tuxlerView?.source, "tuxler", "a legacy record without source defaults to tuxler");
    assert.equal(p2pView?.source, "p2p-residential");
    assert.equal(p2pView?.feed, "stormsia");
    assert.equal(p2pView?.protocol, "socks5");
    assert.equal(p2pView?.host, "proxy.example.test");
    assert.equal(p2pView?.live, true, "P2P probe evidence is live without a relay chain");
    const serializedSourceSnapshot = JSON.stringify(sourceSnapshot);
    assert.equal(
      serializedSourceSnapshot.includes('"feed":"stormsia"'),
      true,
      "the P2P feed attribution reaches the credential-free Snapshot",
    );
    assert.equal(serializedSourceSnapshot.includes("edge-proxy-user"), false);
    assert.equal(serializedSourceSnapshot.includes("edge-proxy-pass"), false);
    assert.ok(p2pView !== undefined);
    assert.deepEqual(parseExitIdentity(exitIdentity(p2pView)), {
      source: "p2p-residential",
      protocol: "socks5",
      host: "proxy.example.test",
      port: p2pRecord.port,
    });
    assert.ok(
      sourceSnapshot.counts.leasable >= 2,
      "mixed Tuxler and P2P live Exits both count as leasable supply",
    );
    const sourceSlotView = sourceSnapshot.slots.find((slot) => slot.slot === sourceSlot);
    assert.equal(sourceSlotView?.changesSpent, 1, "P2P registration leaves changesSpent unchanged");
    assert.equal(sourceSlotView?.allowance, 50, "P2P registration leaves allowance unchanged");
    ok("Snapshot Exits carry source, a legacy record defaults to tuxler, and P2P feed attribution is credential-free");
    ok("a duplicate IP across Tuxler and P2P sources is shadowed and evicted");

    const sourceConsumer = await consumerSocket();
    await waitFor(sourceConsumer.state, (m) => m.type === "hello", "source consumer hello");
    sourceConsumer.ws.send(
      JSON.stringify({ type: "demand", parallel: 2, country: "US", source: "tuxler" }),
    );
    const sourceLeases = await waitForLeases(sourceConsumer.state, 2, "source-labeled Leases");
    const sourceSnapshotWithLeases = await waitForSnapshot(
      (snapshot) =>
        snapshot.leases.some((lease) => lease.source === "p2p-residential" && lease.feed === "stormsia") &&
        snapshot.leases.some((lease) => lease.source === "tuxler"),
      "Leases with both sources",
    );
    const p2pLease = sourceSnapshotWithLeases.leases.find(
      (lease) => lease.source === "p2p-residential",
    );
    const tuxlerLease = sourceSnapshotWithLeases.leases.find((lease) => lease.source === "tuxler");
    assert.ok(p2pLease !== undefined && tuxlerLease !== undefined);
    assert.equal(p2pLease.feed, "stormsia");
    assert.equal(p2pLease.exit, p2pKey);
    assert.equal(tuxlerLease.exit, `${tuxlerRecord.ip}:${tuxlerRecord.port}`);
    assert.notEqual(p2pLease.exit, tuxlerLease.exit);
    assert.ok(
      sourceLeases.some((lease) => lease.source === "p2p-residential" && lease.feed === "stormsia"),
      "the consumer Lease message carries the source and feed",
    );
    if (leaseSecret !== "") {
      // The snapshot never carries a password; verify the token the consumer received.
      const p2pMessage = sourceLeases.find((lease) => lease.id === p2pLease.id);
      assert.ok(p2pMessage !== undefined);
      const verified = await verifyLeaseToken(leaseSecret, p2pMessage.password, {
        slot: sourceSlot,
        exits: new Set([p2pKey]),
        username: p2pMessage.username,
      });
      assert.equal(verified?.lease, p2pMessage.id, "the P2P token names its namespaced Exit");
      const collided = await verifyLeaseToken(leaseSecret, p2pMessage.password, {
        slot: sourceSlot,
        exits: new Set([`${tuxlerRecord.ip}:${tuxlerRecord.port}`]),
        username: p2pMessage.username,
      });
      assert.equal(collided, null, "a P2P token never verifies against the Tuxler ip:port key");
      const tuxlerMessage = sourceLeases.find((lease) => lease.id === tuxlerLease.id);
      assert.ok(tuxlerMessage !== undefined);
      const verifiedTuxler = await verifyLeaseToken(leaseSecret, tuxlerMessage.password, {
        slot: sourceSlot,
        exits: new Set([`${tuxlerRecord.ip}:${tuxlerRecord.port}`]),
        username: tuxlerMessage.username,
      });
      assert.equal(verifiedTuxler?.lease, tuxlerMessage.id);
    }
    const sourceSlotAfterLeases = sourceSnapshotWithLeases.slots.find(
      (slot) => slot.slot === sourceSlot,
    );
    assert.equal(
      sourceSlotAfterLeases?.changesSpent,
      1,
      "leasing a P2P Exit leaves Tuxler changesSpent unchanged",
    );
    assert.equal(
      sourceSlotAfterLeases?.allowance,
      50,
      "leasing a P2P Exit leaves Tuxler allowance unchanged",
    );
    ok("active Leases carry source and a namespaced P2P identity never collides with Tuxler in tokens or Lease keys");

    const removed = await api<{ removed: boolean }>("/v1/unregister", {
      ip: p2pRecord.ip,
      port: p2pRecord.port,
      slot: sourceSlot,
      identity: p2pKey,
    });
    assert.equal(removed.removed, true);
    const afterP2pRemoval = await waitForSnapshot(
      (snapshot) => !snapshot.exits.some((record) => exitIdentity(record) === p2pKey),
      "the P2P Exit to leave by identity",
    );
    assert.ok(
      afterP2pRemoval.exits.some(
        (record) => exitIdentity(record) === `${tuxlerRecord.ip}:${tuxlerRecord.port}`,
      ),
      "unregistering the P2P identity leaves the Tuxler Exit intact",
    );
    const sourceSlotAfterRemoval = afterP2pRemoval.slots.find(
      (slot) => slot.slot === sourceSlot,
    );
    assert.equal(
      sourceSlotAfterRemoval?.changesSpent,
      1,
      "losing a P2P Exit leaves Tuxler changesSpent unchanged",
    );
    assert.equal(
      sourceSlotAfterRemoval?.allowance,
      50,
      "losing a P2P Exit leaves Tuxler allowance unchanged",
    );
    ok("unregister accepts a namespaced P2P identity and leaves the Tuxler ip:port record");
    sourceConsumer.ws.close();
    await api("/v1/unregister", {
      ip: tuxlerRecord.ip,
      port: tuxlerRecord.port,
      slot: sourceSlot,
    });
    sourceRunner.ws.close();
  }
  // --- end source-labeled Exits and namespaced P2P identities --------------

  // --- VPN Gate Exit source and hostname identity -------------------------
  if (!isLoopbackPool) {
    console.log("  --  VPN Gate source checks skipped: they need a loopback pool");
  } else {
    const vpngateSlot = `edge-vpngate-${octet()}`;
    const vpngateGateway = {
      host: "127.0.0.1",
      port: 46_000 + Math.floor(Math.random() * 800),
    };
    const vpngateRunner = await socket({
      role: "runner",
      slot: vpngateSlot,
      runId: "run-vpngate",
    });
    await waitFor(vpngateRunner.state, (m) => m.type === "hello", "vpngate runner hello");
    const vpngateReportAt = Date.now();
    vpngateRunner.ws.send(
      JSON.stringify({
        type: "report",
        report: {
          slot: vpngateSlot,
          bucket: "203.0.113.9",
          country: "US",
          phase: "holding",
          leasable: 4,
          uniqueIps: 4,
          changesSpent: 0,
          allowance: 50,
          runId: "run-vpngate",
          gateway: vpngateGateway,
          tunnelHealth: {
            egressNode: "vpngate:edge-egress.opengw.net",
            activeUsExitTunnels: 2,
            lastRefreshAt: vpngateReportAt,
            onlineUsNodes: 6,
            cap: 16,
            usExitCapacity: 15,
            status: {
              active: 3,
              usExits: 2,
              stopped: false,
              egress: {
                identity: "vpngate:edge-egress.opengw.net",
                state: "ready",
                detail: null,
              },
              cleanup: { state: "done", at: vpngateReportAt, detail: "stopped 1 tunnel(s)" },
            },
            skip: null,
            lastFailure: {
              identity: "vpngate:edge-dead.opengw.net",
              reason: "openvpn-exited",
              detail: "openvpn exit 1",
              at: vpngateReportAt - 1_000,
            },
          },
        },
      }),
    );
    const healthSnapshot = await waitForSnapshot(
      (snapshot) =>
        snapshot.slots.some(
          (slot) =>
            slot.slot === vpngateSlot &&
            slot.gateway !== null &&
            slot.tunnelHealth?.onlineUsNodes === 6 &&
            slot.tunnelHealth?.stale === false,
        ),
      "the VPN Gate runner to report its Gateway and tunnel health",
    );
    assert.equal(healthSnapshot.schema, SNAPSHOT_SCHEMA);
    const healthView = healthSnapshot.slots.find((slot) => slot.slot === vpngateSlot)
      ?.tunnelHealth;
    assert.deepEqual(healthView, {
      egressNode: "vpngate:edge-egress.opengw.net",
      activeUsExitTunnels: 2,
      lastRefreshAt: vpngateReportAt,
      onlineUsNodes: 6,
      cap: 16,
      usExitCapacity: 15,
      status: {
        active: 3,
        usExits: 2,
        stopped: false,
        egress: {
          identity: "vpngate:edge-egress.opengw.net",
          state: "ready",
          detail: null,
        },
        cleanup: { state: "done", at: vpngateReportAt, detail: "stopped 1 tunnel(s)" },
      },
      skip: null,
      lastFailure: {
        identity: "vpngate:edge-dead.opengw.net",
        reason: "openvpn-exited",
        detail: "openvpn exit 1",
        at: vpngateReportAt - 1_000,
      },
      stale: false,
    });
    vpngateRunner.ws.send(
      JSON.stringify({
        type: "report",
        report: {
          slot: vpngateSlot,
          bucket: "203.0.113.9",
          country: "US",
          phase: "holding",
          leasable: 4,
          uniqueIps: 4,
          changesSpent: 0,
          allowance: 50,
          runId: "run-vpngate",
          gateway: vpngateGateway,
          tunnelHealth: {
            egressNode: "vpngate:edge-egress.opengw.net",
            activeUsExitTunnels: 2,
            lastRefreshAt: Date.now() - 6 * 60_000,
            onlineUsNodes: 6,
          },
        },
      }),
    );
    const staleHealth = await waitForSnapshot(
      (snapshot) =>
        snapshot.slots.some(
          (slot) => slot.slot === vpngateSlot && slot.tunnelHealth?.stale === true,
        ),
      "an old VPN Gate inventory report to read stale",
    );
    assert.deepEqual(
      staleHealth.slots.find((slot) => slot.slot === vpngateSlot)?.tunnelHealth,
      {
        egressNode: "vpngate:edge-egress.opengw.net",
        activeUsExitTunnels: 2,
        lastRefreshAt: staleHealth.slots.find((slot) => slot.slot === vpngateSlot)
          ?.tunnelHealth?.lastRefreshAt,
        onlineUsNodes: 6,
        cap: 32,
        usExitCapacity: 31,
        status: null,
        skip: null,
        lastFailure: null,
        stale: true,
      },
      "a legacy report without the new fields loads effective defaults and reads stale",
    );
    ok("Snapshot exposes VPN Gate tunnel health and marks an old report stale");

    const vpngateNow = Date.now();
    const vpngateHost = `edge-node-${octet()}-${octet()}.opengw.net`;
    const vpngateKey = `vpngate:${vpngateHost}`;
    const vpngateIp = ip(162);
    const vpngatePort = 36_000 + Math.floor(Math.random() * 400);
    const vpngateBase = {
      ip: vpngateIp,
      port: vpngatePort,
      slot: vpngateSlot,
      source: "vpngate",
      protocol: "socks5",
      host: vpngateHost,
      country: "United States",
      city: null,
      bucket: "203.0.113.9",
      live: true,
      requestedCountry: "US",
      relayCountryIso: "US",
      registryCountry: "US",
      probedCountry: "US",
      probedIp: vpngateIp,
      probeOk: true,
      lastProbeAt: vpngateNow,
      probeExpiresAt: vpngateNow + 2 * 60_000,
      firstSeen: vpngateNow,
      lastSeen: vpngateNow,
    };
    const beforeVpngate = await api<PoolSnapshot>("/v1/snapshot");
    const vpngateBefore = beforeVpngate.proxyHealth.bySource?.vpngate;
    assert.ok(vpngateBefore !== undefined, "the Snapshot emits the vpngate summary");
    await api<RegisterResult>("/v1/register", { record: vpngateBase });
    const registeredVpngate = await waitForSnapshot(
      (snapshot) =>
        snapshot.exits.some((record) => exitIdentity(record) === vpngateKey),
      "the VPN Gate Exit to appear by hostname identity",
    );
    const vpngateView = registeredVpngate.exits.find(
      (record) => exitIdentity(record) === vpngateKey,
    );
    assert.equal(vpngateView?.source, "vpngate");
    assert.equal(vpngateView?.protocol, "socks5");
    assert.equal(vpngateView?.host, vpngateHost);
    assert.equal(vpngateView?.ip, vpngateIp);
    assert.equal(vpngateView?.live, true);
    assert.deepEqual(parseExitIdentity(vpngateKey), {
      source: "vpngate",
      protocol: null,
      host: vpngateHost,
      port: null,
    });
    assert.equal(
      registeredVpngate.proxyHealth.bySource?.vpngate?.live,
      vpngateBefore.live + 1,
      "a registered VPN Gate Exit increments the vpngate live count",
    );
    ok("Snapshot accepts a vpngate Exit on its vpngate:<HostName> identity");

    const movedPort = vpngatePort + 1;
    await api<RegisterResult>("/v1/register", {
      record: { ...vpngateBase, port: movedPort, lastProbeAt: vpngateNow + 1 },
    });
    const movedSnapshot = await waitForSnapshot(
      (snapshot) =>
        snapshot.exits.some(
          (record) =>
            exitIdentity(record) === vpngateKey && record.port === movedPort,
        ),
      "the VPN Gate Exit to refresh after a local tunnel port change",
    );
    assert.equal(
      movedSnapshot.exits.filter((record) => record.source === "vpngate" && record.host === vpngateHost).length,
      1,
      "a local tunnel port change keeps one VPN Gate identity",
    );
    ok("a changing local tunnel port never changes VPN Gate identity or dedupe");

    for (const record of [
      { ...vpngateBase, host: undefined },
      { ...vpngateBase, host: "bad host" },
      { ...vpngateBase, host: "edge-user@node.example.test" },
      { ...vpngateBase, host: "node.example.test:1080" },
      { ...vpngateBase, protocol: "http" },
      { ...vpngateBase, source: "other" },
    ]) {
      const response = await fetch(`${url}/v1/register`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ record }),
      });
      assert.equal(response.status, 400, `malformed vpngate record must be refused: ${JSON.stringify(record)}`);
    }
    ok("registration refuses malformed VPN Gate hostname identities and protocols");

    // Global duplicate-IP rule: Tuxler, P2P and another VPN Gate record each
    // reject a VPN Gate newcomer on the echoed address.
    const tuxlerDupIp = ip(163);
    await api<RegisterResult>("/v1/register", {
      record: exit({
        ip: tuxlerDupIp,
        port: vpngatePort,
        slot: vpngateSlot,
        country: "United States",
        requestedCountry: "US",
        relayCountryIso: "US",
        registryCountry: "US",
        probedCountry: "US",
        probedIp: tuxlerDupIp,
        probeOk: true,
        lastProbeAt: vpngateNow,
        probeExpiresAt: vpngateNow + 2 * 60_000,
        live: false,
        firstSeen: vpngateNow - 500,
        lastSeen: vpngateNow - 500,
      }),
    });
    const dupOverTuxler = await api<RegisterResult>("/v1/register", {
      record: { ...vpngateBase, ip: tuxlerDupIp, host: `tuxler-dup-${octet()}.opengw.net`, firstSeen: vpngateNow },
    });
    assert.equal(dupOverTuxler.status, "shadowed");
    assert.equal(dupOverTuxler.evicted[0]?.source, "vpngate");

    const p2pDupIp = ip(164);
    const p2pDupHost = "duplicate.example.test";
    await api<RegisterResult>("/v1/register", {
      record: {
        ip: p2pDupIp,
        port: vpngatePort,
        slot: vpngateSlot,
        source: "p2p-residential",
        protocol: "socks5",
        host: p2pDupHost,
        feed: "stormsia",
        country: "United States",
        city: null,
        bucket: "203.0.113.9",
        live: true,
        requestedCountry: "US",
        relayCountryIso: "US",
        registryCountry: "US",
        probedCountry: "US",
        probedIp: p2pDupIp,
        probeOk: true,
        lastProbeAt: vpngateNow,
        probeExpiresAt: vpngateNow + 2 * 60_000,
        firstSeen: vpngateNow - 500,
        lastSeen: vpngateNow - 500,
      },
    });
    const dupOverP2p = await api<RegisterResult>("/v1/register", {
      record: { ...vpngateBase, ip: p2pDupIp, host: `p2p-dup-${octet()}.opengw.net`, firstSeen: vpngateNow },
    });
    assert.equal(dupOverP2p.status, "shadowed");
    assert.equal(dupOverP2p.evicted[0]?.source, "vpngate");

    const vpngateDupIp = ip(165);
    const firstVpngateHost = `first-dup-${octet()}.opengw.net`;
    await api<RegisterResult>("/v1/register", {
      record: { ...vpngateBase, ip: vpngateDupIp, host: firstVpngateHost, firstSeen: vpngateNow - 500, lastSeen: vpngateNow - 500 },
    });
    const secondVpngateHost = `second-dup-${octet()}.opengw.net`;
    const dupOverVpngate = await api<RegisterResult>("/v1/register", {
      record: { ...vpngateBase, ip: vpngateDupIp, host: secondVpngateHost, firstSeen: vpngateNow },
    });
    assert.equal(dupOverVpngate.status, "shadowed");
    assert.equal(dupOverVpngate.evicted[0]?.host, secondVpngateHost);
    const dupSnapshot = await waitForSnapshot(
      (snapshot) =>
        snapshot.exits.filter((record) => record.ip === tuxlerDupIp).length === 1 &&
        snapshot.exits.filter((record) => record.ip === p2pDupIp).length === 1 &&
        snapshot.exits.filter((record) => record.ip === vpngateDupIp).length === 1,
      "cross-source duplicate IPs to settle",
    );
    assert.equal(
      dupSnapshot.exits.some((record) => record.host === secondVpngateHost),
      false,
    );
    ok("a VPN Gate IP duplicates Tuxler, P2P and another VPN Gate record");

    // Clean the other live records so the consumer Lease must land on the main
    // VPN Gate Exit with source vpngate.
    await api("/v1/unregister", {
      ip: tuxlerDupIp,
      port: vpngatePort,
      slot: vpngateSlot,
    });
    await api("/v1/unregister", {
      ip: p2pDupIp,
      port: vpngatePort,
      slot: vpngateSlot,
      identity: `p2p:socks5:${p2pDupHost}:${vpngatePort}`,
    });
    await api("/v1/unregister", {
      ip: vpngateDupIp,
      port: vpngatePort,
      slot: vpngateSlot,
      identity: `vpngate:${firstVpngateHost}`,
    });
    const vpngateConsumer = await consumerSocket();
    await waitFor(vpngateConsumer.state, (m) => m.type === "hello", "vpngate consumer hello");
    vpngateConsumer.ws.send(
      JSON.stringify({ type: "demand", parallel: 1, country: "US" }),
    );
    const vpngateLeases = await waitForLeases(
      vpngateConsumer.state,
      1,
      "the VPN Gate Lease",
    );
    const vpngateLeaseSnapshot = await waitForSnapshot(
      (snapshot) => snapshot.leases.some((lease) => lease.exit === vpngateKey),
      "the VPN Gate Lease in the Snapshot",
    );
    const vpngateLease = vpngateLeaseSnapshot.leases.find(
      (lease) => lease.exit === vpngateKey,
    );
    assert.equal(vpngateLease?.source, "vpngate");
    assert.equal(vpngateLease?.exitIp, vpngateIp);
    assert.equal(vpngateLeases[0]?.source, "vpngate");
    assert.equal(vpngateLeases[0]?.exitIp, vpngateIp);
    if (leaseSecret !== "") {
      const claims = await verifyLeaseToken(leaseSecret, vpngateLeases[0]?.password ?? "", {
        slot: vpngateSlot,
        exits: new Set([vpngateKey]),
        username: vpngateLeases[0]?.username ?? "",
      });
      assert.equal(claims?.lease, vpngateLeases[0]?.id);
    }
    ok("a registered VPN Gate Exit is leasable and its Lease carries source vpngate");
    vpngateConsumer.ws.close();

    await api<{ ok: boolean; updated: number }>("/v1/proxy-verdicts", {
      key: vpngateKey,
      verdict: "unbanned",
      source: "edge-check",
      country: "US",
      asnOrg: "Comcast",
      asnClass: "consumer",
    });
    const vpngateMemorySnapshot = await waitForSnapshot(
      (snapshot) =>
        snapshot.proxyHealth.records.some(
          (record) => record.key === vpngateKey && record.exitSource === "vpngate",
        ),
      "the VPN Gate proxy memory record",
    );
    const vpngateMemory = vpngateMemorySnapshot.proxyHealth.records.find(
      (record) => record.key === vpngateKey,
    );
    assert.equal(vpngateMemory?.source, "edge-check");
    assert.equal(vpngateMemory?.exitSource, "vpngate");
    assert.equal(vpngateMemory?.lastVerdict, "unbanned");
    const vpngateSweep = await api<{ records: Array<{ key: string }> }>("/v1/proxy-candidates");
    assert.equal(
      vpngateSweep.records.some((record) => record.key.startsWith("vpngate:")),
      false,
      "sweep candidates never include a VPN Gate node",
    );
    const vpngateFill = await fetch(`${url}/v1/exit-fill-candidates`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(vpngateFill.status, 200);
    const vpngateFillBody = (await vpngateFill.json()) as {
      records: Array<{ key: string }>;
    };
    assert.equal(
      vpngateFillBody.records.some((record) => record.key.startsWith("vpngate:")),
      false,
      "exit-fill candidates never include a VPN Gate node",
    );
    ok("VPN Gate proxy memory records verdicts while candidates never offer it as a dialable proxy");

    const vpngateSamplesBeforeDeath =
      vpngateMemorySnapshot.proxyHealth.bySource?.vpngate?.lifetimeSamples ?? 0;
    await api("/v1/unregister", {
      ip: vpngateIp,
      port: movedPort,
      slot: vpngateSlot,
      identity: vpngateKey,
    });
    const afterVpngate = await waitForSnapshot(
      (snapshot) =>
        !snapshot.exits.some((record) => exitIdentity(record) === vpngateKey) &&
        (snapshot.proxyHealth.bySource?.vpngate?.lifetimeSamples ?? 0) >=
          vpngateSamplesBeforeDeath + 1,
      "the VPN Gate Exit death and lifetime sample",
    );
    const vpngateAfter = afterVpngate.proxyHealth.bySource?.vpngate;
    assert.equal(vpngateAfter?.live, vpngateBefore.live);
    assert.equal(vpngateAfter?.lifetimeSamples, vpngateSamplesBeforeDeath + 1);
    assert.ok((vpngateAfter?.averageLifetimeMs ?? 0) > 0);
    assert.equal(
      afterVpngate.proxyHealth.records.some(
        (record) => record.key === vpngateKey && record.exitSource === "vpngate",
      ),
      true,
      "proxy memory survives the VPN Gate Exit death",
    );
    ok("VPN Gate Exit lifetime and per-source summary survive death");
    vpngateRunner.ws.close();
  }
  // --- end VPN Gate Exit source and hostname identity ----------------------

  // --- Lease loss and expiry -----------------------------------------------
  // Each reason is driven over the real server: an Exit that leaves the
  // registry, a probe that failed first, a duplicate eviction, a hold that ends,
  // a Slot that drops its Gateway, and a Slot that disconnects.
  if (!isLoopbackPool) {
    console.log("  --  lease loss checks skipped: they need a loopback pool");
  } else {
    const lossSlot = `edge-loss-${octet()}`;
    const expirySlot = `edge-loss-exp-${octet()}`;
    const goneSlot = `edge-loss-gone-${octet()}`;
    const drainSlot = `edge-loss-drain-${octet()}`;
    const lossBasePort = 33_000 + Math.floor(Math.random() * 400);
    const lossGateway = {
      host: "127.0.0.1",
      port: 45_000 + Math.floor(Math.random() * 500),
    };
    const lossRecords: ExitRecord[] = [];

    const lossExit = (
      n: number,
      slot: string,
      over: Partial<ExitRecord> = {},
    ): ExitRecord => {
      const record = exit({
        ip: ip(140 + n),
        port: lossBasePort + n,
        slot,
        country: "United States",
        requestedCountry: "US",
        relayCountryIso: "US",
        registryCountry: "US",
        probedCountry: "US",
        probedIp: ip(140 + n),
        probeOk: true,
        lastProbeAt: Date.now(),
        probeExpiresAt: Date.now() + 2 * 60_000,
        live: false,
        firstSeen: Date.now() + n,
        ...over,
      });
      lossRecords.push(record);
      return record;
    };

    const attachRunner = async (slot: string): Promise<{ ws: WebSocket; state: Pending }> => {
      const runner = await socket({ role: "runner", slot });
      await waitFor(runner.state, (m) => m.type === "hello", `${slot} hello`);
      return runner;
    };

    const reportHolding = (
      runner: { ws: WebSocket },
      slot: string,
      over: Record<string, unknown> = {},
    ): void => {
      runner.ws.send(
        JSON.stringify({
          type: "report",
          report: {
            slot,
            bucket: "203.0.113.9",
            country: "US",
            phase: "holding",
            leasable: 4,
            uniqueIps: 4,
            changesSpent: 0,
            allowance: null,
            runId: `run-${slot}`,
            gateway: lossGateway,
            ...over,
          },
        }),
      );
    };

    const attachConsumer = async (parallel = 1): Promise<{ ws: WebSocket; state: Pending }> => {
      const consumer = await consumerSocket();
      await waitFor(consumer.state, (m) => m.type === "hello", "loss consumer hello");
      consumer.ws.send(JSON.stringify({ type: "demand", parallel, country: "US" }));
      return consumer;
    };

    const openSlot = async (
      slot: string,
    ): Promise<{ ws: WebSocket; state: Pending }> => {
      const runner = await attachRunner(slot);
      reportHolding(runner, slot);
      await waitForSnapshot(
        (snapshot) =>
          snapshot.slots.some(
            (entry) => entry.slot === slot && entry.gateway?.port === lossGateway.port,
          ),
        `${slot} Gateway`,
      );
      return runner;
    };

    const lossRunner = await openSlot(lossSlot);

    const recordUnregistered = lossExit(1, lossSlot);
    await api<RegisterResult>("/v1/register", { record: recordUnregistered });
    const consumerUnregistered = await attachConsumer();
    const [leaseUnregistered] = await waitForLeases(
      consumerUnregistered.state,
      1,
      "the unregistered Lease",
    );
    assert.ok(leaseUnregistered !== undefined);
    await api("/v1/unregister", {
      ip: recordUnregistered.ip,
      port: recordUnregistered.port,
      slot: lossSlot,
    });
    await waitForLoss(
      consumerUnregistered.state,
      leaseUnregistered.id,
      "unregistered",
      "the unregistered reason",
    );
    assert.equal(
      heldLeases(consumerUnregistered.state).length,
      0,
      "an unregistered Exit is not offered again in the same pass",
    );
    assert.equal(
      (await api<PoolSnapshot>("/v1/snapshot")).leases.some(
        (lease) => lease.id === leaseUnregistered.id,
      ),
      false,
      "an unregistered Lease leaves the snapshot",
    );
    consumerUnregistered.ws.close();
    await delay(150);
    ok("an unregistered Exit reaches its consumer as lease-lost unregistered");

    const recordDead = lossExit(2, lossSlot);
    await api<RegisterResult>("/v1/register", { record: recordDead });
    const consumerDead = await attachConsumer();
    const [leaseDead] = await waitForLeases(consumerDead.state, 1, "the doomed Lease");
    assert.ok(leaseDead !== undefined);
    await api<RegisterResult>("/v1/register", {
      record: {
        ...recordDead,
        probeOk: false,
        probeExpiresAt: Date.now() - 1,
        probeFailure: "dial ECONNREFUSED",
      },
    });
    await api("/v1/unregister", {
      ip: recordDead.ip,
      port: recordDead.port,
      slot: lossSlot,
    });
    await waitForLoss(consumerDead.state, leaseDead.id, "dead", "the dead reason");
    assert.equal(
      heldLeases(consumerDead.state).length,
      0,
      "a dead Exit is not offered again in the same pass",
    );
    consumerDead.ws.close();
    await delay(150);
    ok("a probe failure that retires an Exit reaches its consumer as lease-lost dead");

    const recordDuplicate = lossExit(3, lossSlot);
    await api<RegisterResult>("/v1/register", { record: recordDuplicate });
    const consumerDuplicate = await attachConsumer();
    const [leaseDuplicate] = await waitForLeases(consumerDuplicate.state, 1, "the shadowed Lease");
    assert.ok(leaseDuplicate !== undefined);
    const duplicate = lossExit(4, lossSlot, {
      ip: recordDuplicate.ip,
      probedIp: recordDuplicate.ip,
      firstSeen: 1,
    });
    await api<RegisterResult>("/v1/register", { record: duplicate });
    await waitForLoss(
      consumerDuplicate.state,
      leaseDuplicate.id,
      "unregistered",
      "the duplicate-eviction reason",
    );
    consumerDuplicate.ws.close();
    await delay(150);
    await api("/v1/unregister", { ip: duplicate.ip, port: duplicate.port, slot: lossSlot });
    ok("a duplicate eviction reaches the shadowed Lease as lease-lost unregistered");

    const expiryRunner = await openSlot(expirySlot);
    const expiryRecord = lossExit(5, expirySlot);
    await api<RegisterResult>("/v1/register", { record: expiryRecord });
    const holdUntil = Date.now() + 2_500;
    reportHolding(expiryRunner, expirySlot, { holdUntil });
    await waitForSnapshot(
      (snapshot) =>
        snapshot.slots.find((entry) => entry.slot === expirySlot)?.holdUntil === holdUntil,
      "the Slot's hold deadline",
    );
    const expiryConsumer = await attachConsumer();
    const [leaseExpiring] = await waitForLeases(expiryConsumer.state, 1, "the expiring Lease");
    assert.ok(leaseExpiring !== undefined);
    assert.equal(leaseExpiring.expiresAt, holdUntil, "the hold deadline bounds the Lease");
    await waitForLoss(
      expiryConsumer.state,
      leaseExpiring.id,
      "expired",
      "the expired reason",
      10_000,
    );
    const afterExpiry = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(
      afterExpiry.leases.some((lease) => lease.id === leaseExpiring.id),
      false,
      "an expired Lease leaves the snapshot",
    );
    assert.equal(
      leasesOf(expiryConsumer.state).some(
        (lease) =>
          lease.id !== leaseExpiring.id && lease.exitIp === leaseExpiring.exitIp,
      ),
      false,
      "an ended hold offers no replacement Lease",
    );
    expiryConsumer.ws.close();
    expiryRunner.ws.close();
    await delay(150);
    ok("a Lease expires at the Slot's hold deadline and the alarm reports lease-lost expired");

    const goneRunner = await openSlot(goneSlot);
    const goneRecord = lossExit(6, goneSlot);
    await api<RegisterResult>("/v1/register", { record: goneRecord });
    const consumerGone = await attachConsumer();
    const [leaseGone] = await waitForLeases(consumerGone.state, 1, "the disconnected Lease");
    assert.ok(leaseGone !== undefined);
    goneRunner.ws.close();
    await waitForLoss(consumerGone.state, leaseGone.id, "slot-gone", "the disconnect reason");
    assert.equal(
      heldLeases(consumerGone.state).length,
      0,
      "a slot-gone Exit is not offered again in the same pass",
    );
    consumerGone.ws.close();
    await delay(150);
    await api("/v1/unregister", { ip: goneRecord.ip, port: goneRecord.port, slot: goneSlot });
    ok("a Slot disconnect reaches its consumer as lease-lost slot-gone");

    const drainRunner = await openSlot(drainSlot);
    const drainRecord = lossExit(7, drainSlot);
    await api<RegisterResult>("/v1/register", { record: drainRecord });
    const consumerDrain = await attachConsumer();
    const [leaseDraining] = await waitForLeases(consumerDrain.state, 1, "the draining Lease");
    assert.ok(leaseDraining !== undefined);
    const drainCommand = await control({ action: "drain", slot: drainSlot });
    assert.equal(drainCommand.status, "delivered");
    drainRunner.ws.send(JSON.stringify({ type: "ack", id: drainCommand.id, ok: true }));
    await waitForSnapshot(
      (snapshot) =>
        snapshot.slots.find((entry) => entry.slot === drainSlot)?.runtime === "draining",
      "the drain to be acknowledged",
    );
    const drainSecond = lossExit(8, drainSlot);
    await api<RegisterResult>("/v1/register", { record: drainSecond });
    await delay(400);
    assert.equal(lossesOf(consumerDrain.state).length, 0, "starting a drain loses nothing");
    assert.equal(
      leasesOf(consumerDrain.state).length,
      1,
      "a draining Slot is offered no new Lease",
    );
    assert.equal(
      (await api<PoolSnapshot>("/v1/snapshot")).leases.some(
        (lease) => lease.id === leaseDraining.id,
      ),
      true,
      "a draining Slot keeps the Lease it holds",
    );
    reportHolding(drainRunner, drainSlot, { gateway: null });
    await waitForLoss(consumerDrain.state, leaseDraining.id, "slot-gone", "the drain completion");
    consumerDrain.ws.close();
    drainRunner.ws.close();
    ok("a drain keeps its Leases, takes none, and ends them as slot-gone when the Slot is gone");

    // --- Slot report rules: move, shrink, demand ---------------------------
    // A report is the only input that can move a Slot, shorten its hold, or drop
    // its tunnel. Each check drives the real feed and asserts what the consumer
    // sees, never an internal field.
    const moveSlot = `edge-loss-move-${octet()}`;
    const moveRunner = await openSlot(moveSlot);
    const moveRecord = lossExit(9, moveSlot);
    await api<RegisterResult>("/v1/register", { record: moveRecord });
    const consumerMove = await attachConsumer();
    const [leaseMoved] = await waitForLeases(consumerMove.state, 1, "the pre-move Lease");
    assert.ok(leaseMoved !== undefined);
    assert.deepEqual(leaseMoved.gateway, lossGateway);

    const movedGateway = { host: "127.0.0.1", port: lossGateway.port + 1 };
    reportHolding(moveRunner, moveSlot, { gateway: movedGateway });
    await waitForLoss(consumerMove.state, leaseMoved.id, "gateway-changed", "the move reason");
    assert.equal(
      heldLeases(consumerMove.state).length,
      0,
      "a gateway-changed Exit is not offered again in the same pass",
    );
    assert.equal(
      (await api<PoolSnapshot>("/v1/snapshot")).leases.some(
        (lease) => lease.id === leaseMoved.id,
      ),
      false,
      "a moved Lease leaves the snapshot",
    );

    reportHolding(moveRunner, moveSlot, { gateway: movedGateway });
    const movedMessage = (await waitFor(
      consumerMove.state,
      (message) => message.type === "lease" && message.lease.id !== leaseMoved.id,
      "the Lease on the new endpoint",
    )) as Extract<ServerMessage, { type: "lease" }>;
    assert.notEqual(movedMessage.lease.id, leaseMoved.id, "a moved Lease is never revived");
    assert.equal(
      movedMessage.lease.gateway.host,
      movedGateway.host,
      "the next allocation uses the new host",
    );
    assert.equal(
      movedMessage.lease.gateway.port,
      movedGateway.port,
      "the next allocation uses the new port",
    );

    const lossesBeforeStable = lossesOf(consumerMove.state).length;
    reportHolding(moveRunner, moveSlot, { gateway: movedGateway });
    await delay(400);
    assert.equal(
      lossesOf(consumerMove.state).length,
      lossesBeforeStable,
      "a stable endpoint after a reconnect sends no terminal event",
    );
    assert.equal(
      heldLeases(consumerMove.state).length,
      1,
      "a stable endpoint keeps the healthy Lease",
    );
    consumerMove.ws.close();
    moveRunner.ws.close();
    await delay(150);
    ok("a gateway move ends Leases as gateway-changed, then the new endpoint leases again");
    ok("the same endpoint after a reconnect keeps the Lease and sends no terminal event");

    const shrinkSlot = `edge-loss-shrink-${octet()}`;
    const shrinkRunner = await openSlot(shrinkSlot);
    const shrinkRecord = lossExit(10, shrinkSlot);
    await api<RegisterResult>("/v1/register", { record: shrinkRecord });
    const longHold = Date.now() + 60 * 60_000;
    reportHolding(shrinkRunner, shrinkSlot, { holdUntil: longHold });
    await waitForSnapshot(
      (snapshot) =>
        snapshot.slots.find((entry) => entry.slot === shrinkSlot)?.holdUntil === longHold,
      "the long hold",
    );
    const consumerShrink = await attachConsumer();
    const [leaseShrink] = await waitForLeases(consumerShrink.state, 1, "the long-hold Lease");
    assert.ok(leaseShrink !== undefined);
    assert.ok(
      leaseShrink.expiresAt - leaseShrink.issuedAt <= 30 * 60_000,
      "a hold beyond 30 minutes still yields an expiry no later than 30 minutes",
    );

    const shorterHold = Date.now() + 3_000;
    reportHolding(shrinkRunner, shrinkSlot, { holdUntil: shorterHold });
    await waitForSnapshot(
      (snapshot) =>
        snapshot.leases.find((lease) => lease.id === leaseShrink.id)?.expiresAt ===
        shorterHold,
      "the shortened expiry",
    );
    await waitForLoss(
      consumerShrink.state,
      leaseShrink.id,
      "expired",
      "the shortened hold deadline",
      10_000,
    );
    assert.equal(
      heldLeases(consumerShrink.state).length,
      0,
      "a finished hold issues no replacement Lease",
    );
    consumerShrink.ws.close();
    shrinkRunner.ws.close();
    await delay(150);
    ok("a shorter hold moves the expiry earlier and the Lease ends as expired");

    const backSlot = `edge-loss-back-${octet()}`;
    const backRunner = await openSlot(backSlot);
    const backRecord = lossExit(11, backSlot);
    await api<RegisterResult>("/v1/register", { record: backRecord });
    const consumerBack = await attachConsumer();
    const [leaseBack] = await waitForLeases(consumerBack.state, 1, "the pre-null Lease");
    assert.ok(leaseBack !== undefined);
    reportHolding(backRunner, backSlot, { gateway: null });
    await waitForLoss(consumerBack.state, leaseBack.id, "slot-gone", "the null gateway");
    consumerBack.ws.send(
      JSON.stringify({ type: "demand", parallel: 1, country: "US" }),
    );
    await delay(500);
    assert.equal(
      heldLeases(consumerBack.state).length,
      0,
      "no Lease is issued while the tunnel is down",
    );
    assert.equal(
      (await api<PoolSnapshot>("/v1/snapshot")).leases.some(
        (lease) => lease.slot === backSlot,
      ),
      false,
      "a down tunnel holds no Lease in the snapshot",
    );
    reportHolding(backRunner, backSlot);
    const backMessage = (await waitFor(
      consumerBack.state,
      (message) => message.type === "lease" && message.lease.id !== leaseBack.id,
      "the returning tunnel's Lease",
    )) as Extract<ServerMessage, { type: "lease" }>;
    assert.equal(backMessage.lease.gateway.port, lossGateway.port, "the tunnel is back");
    consumerBack.ws.close();
    backRunner.ws.close();
    await delay(150);
    ok("a null gateway ends Leases as slot-gone and issues none until the tunnel returns");

    const demandSlot = `edge-loss-demand-${octet()}`;
    const demandRunner = await openSlot(demandSlot);
    const demandOld = lossExit(12, demandSlot);
    const demandNew = lossExit(13, demandSlot);
    await api<RegisterResult>("/v1/register", { record: demandOld });
    await api<RegisterResult>("/v1/register", { record: demandNew });
    const consumerLower = await attachConsumer(2);
    const heldBefore = await waitForLeases(consumerLower.state, 2, "two Leases before the drop");
    const [oldest, newest] = heldBefore;
    assert.ok(oldest !== undefined && newest !== undefined);

    const consumerWaiting = await attachConsumer(1);
    await delay(300);
    assert.equal(
      heldLeases(consumerWaiting.state).length,
      0,
      "a second consumer waits while the supply is leased",
    );

    consumerLower.ws.send(JSON.stringify({ type: "demand", parallel: 1, country: "US" }));
    await waitForLoss(
      consumerLower.state,
      newest.id,
      "demand-reduced",
      "the lower demand",
    );
    assert.deepEqual(
      heldLeases(consumerLower.state).map((lease) => lease.id),
      [oldest.id],
      "the lower demand leaves the oldest identity",
    );
    const [reoffered] = await waitForLeases(
      consumerWaiting.state,
      1,
      "the demand-reduced Exit",
    );
    assert.ok(reoffered !== undefined);
    assert.equal(
      reoffered.exitIp,
      newest.exitIp,
      "the demand-reduced Exit is offered again in the same pass",
    );
    consumerLower.ws.close();
    consumerWaiting.ws.close();
    demandRunner.ws.close();
    await delay(150);
    ok("a lower demand ends the newest surplus as demand-reduced and re-offers it at once");
    // --- end Slot report rules --------------------------------------------

    for (const record of lossRecords) {
      await api("/v1/unregister", { ip: record.ip, port: record.port, slot: record.slot });
    }
    lossRunner.ws.close();
    ok("the lease loss and report checks clean up after themselves");
  }
  // --- end Lease loss and expiry -------------------------------------------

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
    assert.equal(badCountry.result, 'country must be "any" or a two-letter code');
    ok("an invalid start country fails with the validator message");

    const paramsCountry = await control({
      action: "start",
      slot: invalidSlot,
      arg: "US",
      params: { country: "US", roots: 10, branch: 5, holdMinutes: 60, maxCycles: 50 },
    });
    assert.equal(paramsCountry.status, "failed");
    assert.equal(
      paramsCountry.result,
      "params.country is not a start parameter; send country in arg",
      "a country in params must not be silently ignored",
    );
    ok("a start country in params is rejected rather than ignored");

    const badRoots = await control({
      action: "start",
      slot: invalidSlot,
      arg: "any",
      params: { roots: 0 },
    });
    assert.equal(badRoots.status, "failed");
    assert.equal(
      badRoots.result,
      `params.roots must be an integer between 1 and ${DAILY_ROOT_CHANGES}`,
    );
    ok("invalid start params fail with the validator message");

    const overAllowance = await control({
      action: "start",
      slot: invalidSlot,
      arg: "any",
      params: { roots: 11 },
    });
    assert.equal(overAllowance.status, "failed");
    assert.equal(
      overAllowance.result,
      `params.roots must not exceed the ${DAILY_ROOT_CHANGES} changes a bucket has per day`,
      "a start above the allowance names the allowance instead of failing later",
    );
    ok("a start above the daily change allowance is refused by name");

    const afterInvalid = await api<PoolSnapshot>("/v1/snapshot");
    const invalidView = afterInvalid.slots.find((slot) => slot.slot === invalidSlot);
    assert.equal(invalidView?.desired, "stopped");
    ok("a refused start leaves desired unchanged and dispatches nothing");

    const validStart = await control({
      action: "start",
      slot: invalidSlot,
      arg: "any",
      params: { roots: 10, branch: 10, holdMinutes: 30, maxCycles: 500 },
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
    ok("a start at the allowance passes validation and records running intent");
  }
  // --- end start parameter validation --------------------------------------

  // --- proxy health memory ------------------------------------------------
  const proxyReport = (body: unknown) =>
    fetch(`${url}/v1/proxy-verdicts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const proxyUnauthorized = await proxyReport({
    key: "socks5:203.0.113.220:1080",
    verdict: "unbanned",
  });
  assert.equal(proxyUnauthorized.status, 401);
  const candidateUnauthorized = await fetch(`${url}/v1/proxy-candidates`);
  assert.equal(candidateUnauthorized.status, 401);
  ok("unauthenticated proxy verdict and candidate reports are refused");

  if (!isLoopbackPool) {
    console.log("  --  proxy health mutation skipped: it needs a loopback pool");
  } else {
    const proxyKey = "socks5:203.0.113.220:1080";
    const verdict = await api<{ ok: boolean; updated: number }>("/v1/proxy-verdicts", {
      key: proxyKey,
      verdict: "unbanned",
      username: "edge-secret-user",
      password: "edge-secret-pass",
      source: "edge-check",
      country: "US",
      asnOrg: "Comcast",
      asnClass: "consumer",
    });
    assert.equal(verdict.ok, true);
    assert.equal(verdict.updated, 1);

    const proxySnapshot = await api<PoolSnapshot>("/v1/snapshot");
    const proxyRecord = proxySnapshot.proxyHealth.records.find(
      (record) => record.key === proxyKey,
    );
    assert.equal(proxyRecord?.status, "known-good");
    assert.equal(proxyRecord?.exitSource, null);
    assert.equal(proxySnapshot.proxyHealth.counts.knownGood >= 1, true);
    assert.equal(proxySnapshot.config.proxies?.maxRecords, 500);
    const snapshotText = JSON.stringify(proxySnapshot);
    assert.equal(snapshotText.includes("edge-secret-user"), false);
    assert.equal(snapshotText.includes("edge-secret-pass"), false);
    ok("an authenticated proxy verdict updates the credential-free Snapshot summary");

    const candidates = await api<{
      records: Array<{ key: string; username?: string; password?: string }>;
      cooling: unknown[];
    }>("/v1/proxy-candidates");
    const candidate = candidates.records.find((record) => record.key === proxyKey);
    assert.equal(candidate?.username, "edge-secret-user");
    assert.equal(candidate?.password, "edge-secret-pass");
    ok("the authenticated candidate endpoint returns pool records with server-side credentials");

    // --- exit-fill candidates and two-way role exclusion ------------------
    const fillUser = "edge-fill-user";
    const fillPass = "edge-fill-pass";
    const fillHost = (n: number) => `${prefix}.${100 + n}`;
    const fillKey = (n: number) => `socks5:${fillHost(n)}:1080`;
    const fillCountry = `Q${String.fromCharCode(65 + Math.floor(Math.random() * 26))}`;
    const egressSlot = `edge-ef-egress-${octet()}`;
    const fillSlot = `edge-ef-${octet()}-${octet()}`;
    const fillGateway = {
      host: "127.0.0.1",
      port: 44_000 + Math.floor(Math.random() * 1_000),
    };
    const fillExit = (
      slot: string,
      proxyHost: string,
      exitIp: string,
      over: Partial<ExitRecord> = {},
    ): ExitRecord =>
      exit({
        ip: exitIp,
        port: 1080,
        slot,
        source: "p2p-residential",
        protocol: "socks5",
        host: proxyHost,
        feed: "stormsia",
        country: fillCountry,
        requestedCountry: fillCountry,
        relayCountryIso: fillCountry,
        registryCountry: fillCountry,
        probedCountry: fillCountry,
        probedIp: exitIp,
        probeOk: true,
        lastProbeAt: Date.now(),
        probeExpiresAt: Date.now() + 2 * 60_000,
        live: false,
        firstSeen: Date.now(),
        lastSeen: Date.now(),
        ...over,
      });

    const fillVerdicts = [
      { key: fillKey(10), verdict: "unbanned" },
      { key: fillKey(11), verdict: "unbanned", asnClass: "hosting" },
      { key: fillKey(12), verdict: "unbanned", country: "DE" },
      { key: fillKey(13), verdict: "banned" },
      { key: fillKey(14), verdict: "unbanned" },
      { key: fillKey(15), verdict: "unbanned" },
      { key: fillKey(16), verdict: "unbanned" },
      { key: fillKey(17), verdict: "unbanned", country: "United States" },
    ].map((entry) => ({
      username: fillUser,
      password: fillPass,
      source: "edge-check",
      country: "US",
      asnOrg: "Comcast",
      asnClass: "consumer",
      ...entry,
    }));
    const fillVerdict = await api<{ ok: boolean; updated: number }>("/v1/proxy-verdicts", {
      verdicts: fillVerdicts,
    });
    assert.equal(fillVerdict.updated, fillVerdicts.length);

    const egressRunner = await socket({
      role: "runner",
      slot: egressSlot,
      runId: "run-ef-egress",
    });
    await waitFor(egressRunner.state, (m) => m.type === "hello", "egress runner hello");
    const sendEgressReport = async (egressProxyKey: string | null): Promise<void> => {
      egressRunner.ws.send(
        JSON.stringify({
          type: "report",
          report: {
            slot: egressSlot,
            bucket: "203.0.113.9",
            country: "US",
            phase: "building",
            leasable: 0,
            uniqueIps: 0,
            changesSpent: 0,
            allowance: null,
            runId: "run-ef-egress",
            egressProxyKey,
          },
        }),
      );
      await waitForSnapshot(
        (snapshot) =>
          snapshot.slots.some(
            (slot) => slot.slot === egressSlot && slot.egressProxyKey === egressProxyKey,
          ),
        `egress key ${egressProxyKey ?? "null"}`,
      );
    };
    await sendEgressReport(fillKey(15));

    const fillRunner = await socket({
      role: "runner",
      slot: fillSlot,
      runId: "run-ef",
    });
    await waitFor(fillRunner.state, (m) => m.type === "hello", "fill runner hello");
    const fillHoldUntil = Date.now() + 5 * 60_000;
    fillRunner.ws.send(
      JSON.stringify({
        type: "report",
        report: {
          slot: fillSlot,
          bucket: "203.0.113.9",
          country: fillCountry,
          phase: "holding",
          leasable: 1,
          uniqueIps: 1,
          changesSpent: 0,
          allowance: null,
          runId: "run-ef",
          gateway: fillGateway,
          holdUntil: fillHoldUntil,
          egressProxyKey: null,
        },
      }),
    );
    await waitForSnapshot(
      (snapshot) =>
        snapshot.slots.some(
          (slot) => slot.slot === fillSlot && slot.gateway?.port === fillGateway.port,
        ),
      "the exit-fill slot gateway",
    );
    await api<RegisterResult>("/v1/register", {
      record: fillExit(fillSlot, fillHost(14), ip(150)),
    });
    const fillConsumer = await consumerSocket();
    await waitFor(fillConsumer.state, (m) => m.type === "hello", "fill consumer hello");
    fillConsumer.ws.send(
      JSON.stringify({ type: "demand", parallel: 1, country: fillCountry }),
    );
    const [fillLease] = await waitForLeases(fillConsumer.state, 1, "the P2P role Lease");
    assert.equal(fillLease.source, "p2p-residential");
    await waitForSnapshot(
      (snapshot) =>
        snapshot.leases.some(
          (lease) => lease.slot === fillSlot && lease.country === fillCountry,
        ),
      "the P2P Lease in the snapshot",
    );

    const fillUnauth = await fetch(`${url}/v1/exit-fill-candidates`);
    assert.equal(fillUnauth.status, 401);
    const fillUnauthText = await fillUnauth.text();
    assert.equal(fillUnauthText.includes(fillUser), false);
    assert.equal(fillUnauthText.includes(fillPass), false);

    const fillLogin = await fetch(`${url}/v1/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    const fillCookieValue = /^tuxpool_session=([^;]+)/.exec(
      fillLogin.headers.get("set-cookie") ?? "",
    )?.[1];
    assert.ok(fillCookieValue !== undefined, "the exit-fill check has a UI session cookie");
    const fillCookie = await fetch(`${url}/v1/exit-fill-candidates`, {
      headers: { cookie: `tuxpool_session=${fillCookieValue}` },
    });
    assert.equal(fillCookie.status, 403);
    const fillCookieText = await fillCookie.text();
    assert.equal(fillCookieText.includes(fillUser), false);
    assert.equal(fillCookieText.includes(fillPass), false);
    ok("unauthenticated and UI-cookie exit-fill candidate requests are refused without credentials");

    const fillBearer = await fetch(
      `${url}/v1/exit-fill-candidates?egress=${encodeURIComponent(fillKey(16))}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(fillBearer.status, 200);
    const fillBody = (await fillBearer.json()) as {
      records: Array<{ key: string; username?: string; password?: string }>;
      cooling: Array<{ key: string; cooldownUntil: number }>;
      excluded?: string[];
    };
    const fillKeys = new Set(fillBody.records.map((record) => record.key));
    assert.equal(fillKeys.has(fillKey(10)), true);
    assert.equal(fillKeys.has(fillKey(17)), true);
    assert.equal(fillKeys.has(fillKey(11)), false, "hosting ASN is not an exit-fill candidate");
    assert.equal(fillKeys.has(fillKey(12)), false, "non-US is not an exit-fill candidate");
    assert.equal(fillKeys.has(fillKey(13)), false, "cooling is not an exit-fill candidate");
    assert.equal(fillKeys.has(fillKey(14)), false, "active lease is excluded");
    assert.equal(fillKeys.has(fillKey(15)), false, "running slot egress is excluded");
    assert.equal(fillKeys.has(fillKey(16)), false, "requesting runner own egress is excluded");
    const fillAllowed = fillBody.records.find((record) => record.key === fillKey(10));
    assert.equal(fillAllowed?.username, fillUser);
    assert.equal(fillAllowed?.password, fillPass);
    assert.equal(
      fillBody.cooling.some((entry) => entry.key === fillKey(13)),
      true,
      "the cooling candidate is named",
    );
    assert.ok(
      fillBody.excluded?.includes(fillKey(14)),
      "the active P2P Lease key is named as excluded for feed fallback",
    );
    assert.ok(
      fillBody.excluded?.includes(fillKey(15)),
      "the running Slot egress key is named as excluded for feed fallback",
    );
    assert.ok(
      fillBody.excluded?.includes(fillKey(16)),
      "the requesting Runner's own egress key is named as excluded",
    );
    assert.equal(JSON.stringify(fillBody.excluded).includes(fillUser), false);
    assert.equal(JSON.stringify(fillBody.excluded).includes(fillPass), false);
    ok("exit-fill candidates return US consumer records with credentials and apply every exclusion");

    const fillSnapshotText = JSON.stringify(await api<PoolSnapshot>("/v1/snapshot"));
    assert.equal(fillSnapshotText.includes(fillUser), false);
    assert.equal(fillSnapshotText.includes(fillPass), false);
    const fillBadEgress = await fetch(
      `${url}/v1/exit-fill-candidates?egress=${encodeURIComponent(
        `socks5:${fillUser}:${fillPass}@${fillHost(16)}:1080`,
      )}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(fillBadEgress.status, 400);
    const fillBadEgressText = await fillBadEgress.text();
    assert.equal(fillBadEgressText.includes(fillUser), false);
    assert.equal(fillBadEgressText.includes(fillPass), false);
    const fillBadRegister = await fetch(`${url}/v1/register`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        record: fillExit(fillSlot, `user:${fillPass}@${fillHost(12)}`, ip(151)),
      }),
    });
    assert.equal(fillBadRegister.status, 400);
    const fillBadRegisterText = await fillBadRegister.text();
    assert.equal(fillBadRegisterText.includes(fillPass), false);
    ok("credentials stay out of the Snapshot and error messages");

    const refuseEgress = await fetch(`${url}/v1/register`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        record: fillExit(fillSlot, fillHost(15), ip(152)),
      }),
    });
    assert.equal(refuseEgress.status, 409);

    await sendEgressReport(fillKey(10));
    const rotated = await fetch(
      `${url}/v1/exit-fill-candidates?egress=${encodeURIComponent(fillKey(16))}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const rotatedKeys = new Set(
      ((await rotated.json()) as { records: Array<{ key: string }> }).records.map(
        (record) => record.key,
      ),
    );
    assert.equal(rotatedKeys.has(fillKey(15)), true, "rotating the egress frees the old key");
    assert.equal(rotatedKeys.has(fillKey(10)), false, "the new egress key is excluded");
    await sendEgressReport(null);
    const cleared = await fetch(
      `${url}/v1/exit-fill-candidates?egress=${encodeURIComponent(fillKey(16))}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const clearedKeys = new Set(
      ((await cleared.json()) as { records: Array<{ key: string }> }).records.map(
        (record) => record.key,
      ),
    );
    assert.equal(clearedKeys.has(fillKey(10)), true, "a null report clears the egress key");
    const acceptedAfterEgress = await api<RegisterResult>("/v1/register", {
      record: fillExit(fillSlot, fillHost(15), ip(152)),
    });
    assert.equal(acceptedAfterEgress.status, "kept");
    ok("running egress excludes exit-fill and registration and clears on rotation and report null");

    const sweepActive = await api<{
      records: Array<{ key: string }>;
      cooling: Array<{ key: string }>;
    }>("/v1/proxy-candidates");
    const sweepActiveKeys = new Set(sweepActive.records.map((record) => record.key));
    assert.equal(sweepActiveKeys.has(fillKey(14)), false, "the active P2P lease is not for sweep");
    assert.equal(sweepActiveKeys.has(fillKey(12)), true, "non-US stays selectable for login");
    const refuseLease = await fetch(`${url}/v1/register`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        record: fillExit(fillSlot, fillHost(14), ip(153)),
      }),
    });
    assert.equal(refuseLease.status, 409);

    fillConsumer.ws.send(JSON.stringify({ type: "demand", parallel: 0 }));
    await waitForSnapshot(
      (snapshot) => !snapshot.leases.some((lease) => lease.country === fillCountry),
      "the P2P role Lease to end",
    );
    const sweepReleased = await api<{ records: Array<{ key: string }> }>(
      "/v1/proxy-candidates",
    );
    assert.equal(
      sweepReleased.records.some((record) => record.key === fillKey(14)),
      true,
      "ending the Lease restores the sweep candidate",
    );
    const fillReleased = await fetch(
      `${url}/v1/exit-fill-candidates?egress=${encodeURIComponent(fillKey(16))}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(
      ((await fillReleased.json()) as { records: Array<{ key: string }> }).records.some(
        (record) => record.key === fillKey(14),
      ),
      true,
      "ending the Lease clears the exit-fill exclusion",
    );
    ok("active Lease excludes sweep and registration and clears when the Lease ends");

    await sendEgressReport(fillKey(17));
    const beforeClose = await fetch(
      `${url}/v1/exit-fill-candidates?egress=${encodeURIComponent(fillKey(16))}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(
      ((await beforeClose.json()) as { records: Array<{ key: string }> }).records.some(
        (record) => record.key === fillKey(17),
      ),
      false,
    );
    egressRunner.ws.close();
    await waitForSnapshot(
      (snapshot) =>
        snapshot.slots.find((slot) => slot.slot === egressSlot)?.egressProxyKey === null,
      "the egress key to clear on disconnect",
    );
    const afterClose = await fetch(
      `${url}/v1/exit-fill-candidates?egress=${encodeURIComponent(fillKey(16))}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(
      ((await afterClose.json()) as { records: Array<{ key: string }> }).records.some(
        (record) => record.key === fillKey(17),
      ),
      true,
      "disconnect clears the egress exclusion",
    );
    ok("a runner disconnect clears its egress exclusion");

    fillConsumer.ws.close();
    fillRunner.ws.close();

    const lifetimeSlot = `edge-lifetime-${octet()}`;
    const lifetimeBorn = Date.now() - 4_000;
    const beforeLifetime = (await api<PoolSnapshot>("/v1/snapshot")).proxyHealth.bySource;
    const tuxlerBefore = beforeLifetime?.tuxler;
    const p2pBefore = beforeLifetime?.["p2p-residential"];
    const vpngateLifetimeBefore = beforeLifetime?.vpngate;
    assert.ok(
      tuxlerBefore !== undefined &&
        p2pBefore !== undefined &&
        vpngateLifetimeBefore !== undefined,
      "the Snapshot always emits every per-source summary",
    );

    const tuxlerLifetimeRecord = exit({
      ip: ip(190),
      port: 31_900,
      slot: lifetimeSlot,
      country: "United States",
      requestedCountry: "US",
      relayCountryIso: "US",
      registryCountry: "US",
      probedCountry: "US",
      probedIp: ip(190),
      probeOk: true,
      lastProbeAt: Date.now(),
      probeExpiresAt: Date.now() + 2 * 60_000,
      live: false,
      firstSeen: lifetimeBorn,
      lastSeen: lifetimeBorn,
    });
    await api<RegisterResult>("/v1/register", { record: tuxlerLifetimeRecord });
    const withTuxlerLifetime = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(
      withTuxlerLifetime.proxyHealth.bySource?.tuxler?.live,
      tuxlerBefore.live + 1,
      "a registered Tuxler Exit increments the Tuxler live count",
    );
    assert.equal(
      withTuxlerLifetime.proxyHealth.bySource?.tuxler?.lifetimeSamples,
      tuxlerBefore.lifetimeSamples,
      "birth alone records no completed lifetime sample",
    );
    await api("/v1/unregister", {
      ip: tuxlerLifetimeRecord.ip,
      port: tuxlerLifetimeRecord.port,
      slot: lifetimeSlot,
    });
    const afterTuxlerLifetime = await api<PoolSnapshot>("/v1/snapshot");
    const tuxlerAfter = afterTuxlerLifetime.proxyHealth.bySource?.tuxler;
    assert.equal(tuxlerAfter?.live, tuxlerBefore.live);
    assert.equal(tuxlerAfter?.lifetimeSamples, tuxlerBefore.lifetimeSamples + 1);
    assert.ok((tuxlerAfter?.averageLifetimeMs ?? 0) > 0);
    ok("Tuxler per-source live count, average lifetime and sample count update on death");

    const p2pLifetimeRecord = {
      ip: ip(191),
      port: 31_980,
      slot: lifetimeSlot,
      source: "p2p-residential",
      protocol: "socks5",
      host: "lifetime.example.test",
      feed: "stormsia",
      country: "United States",
      city: null,
      bucket: "203.0.113.9",
      live: true,
      requestedCountry: "US",
      relayCountryIso: "US",
      registryCountry: "US",
      probedCountry: "US",
      probedIp: ip(191),
      probeOk: true,
      lastProbeAt: Date.now(),
      probeExpiresAt: Date.now() + 2 * 60_000,
      firstSeen: lifetimeBorn,
      lastSeen: lifetimeBorn,
    };
    const p2pLifetimeKey = `p2p:socks5:lifetime.example.test:${p2pLifetimeRecord.port}`;
    await api<RegisterResult>("/v1/register", { record: p2pLifetimeRecord });
    const withP2pLifetime = await api<PoolSnapshot>("/v1/snapshot");
    assert.equal(
      withP2pLifetime.proxyHealth.bySource?.["p2p-residential"]?.live,
      p2pBefore.live + 1,
      "a registered P2P Exit increments the P2P residential live count",
    );
    await api("/v1/unregister", {
      ip: p2pLifetimeRecord.ip,
      port: p2pLifetimeRecord.port,
      slot: lifetimeSlot,
      identity: p2pLifetimeKey,
    });
    const afterP2pLifetime = await api<PoolSnapshot>("/v1/snapshot");
    const p2pAfter = afterP2pLifetime.proxyHealth.bySource?.["p2p-residential"];
    assert.equal(p2pAfter?.live, p2pBefore.live);
    assert.equal(p2pAfter?.lifetimeSamples, p2pBefore.lifetimeSamples + 1);
    assert.ok((p2pAfter?.averageLifetimeMs ?? 0) > 0);
    assert.ok(
      afterP2pLifetime.proxyHealth.bySource?.tuxler?.lifetimeSamples ===
        tuxlerAfter?.lifetimeSamples,
      "P2P death leaves Tuxler lifetime evidence unchanged",
    );
    ok("P2P residential per-source live count, average lifetime and sample count persist through death");
  }

  console.log(`\n${passed} checks passed`);
}

await main();
