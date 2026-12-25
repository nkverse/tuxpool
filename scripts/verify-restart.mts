/**
 * Restart durability and boot catch-up check against the Node server process.
 *
 *   npm run verify:restart
 *
 * Starts the Node server process on a temporary SQLite data folder, mutates
 * config, Slot intent and exits, stops the process, starts a new process on the
 * same SQLite file and asserts the Snapshot, config, intent, exits, command log
 * and re-armed alarm survive. Then a second process pair creates a Lease and a
 * delivered command, stops the server until the stored alarm and deadlines are
 * past, restarts it on the same file and asserts catch-up reconciliation ran
 * immediately before the server became healthy.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { RECONCILE_MS } from "../src/pool/core.ts";
import { deliveryDeadlineMs } from "../packages/protocol/src/deadlines.ts";
import type { PoolSnapshot } from "../src/pool/protocol.ts";

/* --- configuration ------------------------------------------------------- */

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const serverEntry = path.join(root, "src/node/main.ts");
const token = "dev-token";
const leaseSecret = "dev-lease-secret";
const ticketSecret = "dev-ticket-secret";
const consumerToken = "dev-consumer-token";
const healthTimeoutMs = 30_000;
const logLimit = 200_000;

/* --- run state ----------------------------------------------------------- */

let server: RunningServer | null = null;
const dataDirs: string[] = [];
let shuttingDown = false;
let cleanedUp = false;

interface RunningServer {
  child: ChildProcess;
  base: string;
  log(): string;
  stop(): Promise<void>;
}

/* --- small utilities ----------------------------------------------------- */

const delay = (ms: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, ms));

function tail(value: string, max = 4_000): string {
  const text = value.trim();
  return text.length <= max ? text : `…${text.slice(-max)}`;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        probe.close(() => reject(new Error("could not allocate a port")));
        return;
      }
      const port = address.port;
      probe.close(error => (error ? reject(error) : resolve(port)));
    });
  });
}

function waitForExit(child: ChildProcess, ms: number): Promise<boolean> {
  return new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }
    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.removeListener("exit", onExit);
      resolve(false);
    }, ms);
    child.once("exit", onExit);
  });
}

/* --- SQLite alarm inspection --------------------------------------------- */

interface SqliteStatement {
  get(): unknown;
}

interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  close(): void;
}

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string) => SqliteDatabase;
};

function readStoredAlarm(dbPath: string): number | null {
  const db = new DatabaseSync(dbPath);
  try {
    const row = db
      .prepare("SELECT at FROM pool_alarm WHERE id = 1")
      .get() as { at?: unknown } | undefined;
    return row !== undefined && typeof row.at === "number" ? row.at : null;
  } finally {
    db.close();
  }
}

/* --- server process ------------------------------------------------------ */

async function startServer(
  dataDir: string,
  label: string,
  extraEnv: Record<string, string> = {},
): Promise<RunningServer> {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let log = "";
  const append = (chunk: unknown): void => {
    log += String(chunk);
    if (log.length > logLimit) log = log.slice(-logLimit);
  };
  const child = spawn(process.execPath, ["--import", "tsx", serverEntry], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      TUXPOOL_BIND_HOST: "127.0.0.1",
      TUXPOOL_BIND_PORT: String(port),
      TUXPOOL_DATA_DIR: dataDir,
      POOL_TOKEN: token,
      LEASE_SECRET: leaseSecret,
      TICKET_SECRET: ticketSecret,
      CONSUMER_TOKEN: consumerToken,
      GITHUB_REPO: "nkverse/tuxpool",
      ...extraEnv,
    },
  });
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  const spawnErrors: Error[] = [];
  child.on("error", error => {
    spawnErrors.push(error);
    append(`\n${error.message}`);
  });

  const stop = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGINT");
    if (await waitForExit(child, 20_000)) return;
    child.kill("SIGTERM");
    if (await waitForExit(child, 5_000)) return;
    child.kill("SIGKILL");
    await waitForExit(child, 5_000);
  };

  const running: RunningServer = {
    child,
    base,
    log: () => log,
    stop,
  };
  server = running;

  const deadline = Date.now() + healthTimeoutMs;
  while (Date.now() < deadline) {
    const spawnFailure = spawnErrors[0];
    if (spawnFailure !== undefined) {
      throw new Error(`${label} could not start Node server: ${spawnFailure.message}`);
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `${label} Node server exited (${child.exitCode ?? child.signalCode}) before becoming healthy\n${tail(log)}`,
      );
    }
    try {
      const response = await fetch(`${base}/health`, {
        signal: AbortSignal.timeout(1_500),
      });
      const health = (await response.json()) as { ok?: unknown };
      if (response.ok && health.ok === true) return running;
    } catch {
      // Not up yet.
    }
    await delay(150);
  }
  await stop();
  throw new Error(`${label} Node server did not become healthy at ${base}\n${tail(log)}`);
}

/* --- HTTP helpers -------------------------------------------------------- */

async function request<T>(
  base: string,
  route: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
  expected: number | number[] = 200,
): Promise<T> {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const allowed = Array.isArray(expected) ? expected : [expected];
  assert.ok(
    allowed.includes(response.status),
    `${route} returned ${response.status}, expected ${allowed.join(" or ")}: ${tail(text, 300)}`,
  );
  return (text === "" ? null : JSON.parse(text)) as T;
}

async function snapshotOf(base: string): Promise<PoolSnapshot> {
  return request<PoolSnapshot>(base, "/v1/snapshot");
}

function testExit(slot: string, ip: string, port: number, now: number): Record<string, unknown> {
  return {
    ip,
    relayHost: "server1.ipsharkk.com",
    port,
    depth: 0,
    country: "US",
    city: "Ashburn",
    bucket: "203.0.113.7",
    live: true,
    source: "tuxler",
    requestedCountry: "US",
    registryCountry: "US",
    probedCountry: "US",
    probeOk: true,
    lastProbeAt: now,
    probeExpiresAt: now + 10 * 60_000,
    firstSeen: now,
    lastSeen: now,
    slot,
  };
}

async function connectRunner(
  base: string,
  slot: string,
  runId: string,
): Promise<WebSocket> {
  const { ticket } = await request<{ ticket: string }>(base, "/v1/ticket", {
    role: "runner",
    slot,
    runId,
  });
  const socket = new WebSocket(
    `${base.replace(/^http/, "ws")}/v1/socket?ticket=${encodeURIComponent(ticket)}`,
  );
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("runner socket failed")), {
      once: true,
    });
  });
  return socket;
}

async function waitForSnapshot(
  base: string,
  label: string,
  check: (snapshot: PoolSnapshot) => boolean,
  timeoutMs = 15_000,
): Promise<PoolSnapshot> {
  const deadline = Date.now() + timeoutMs;
  let last: PoolSnapshot | null = null;
  while (Date.now() < deadline) {
    last = await snapshotOf(base);
    if (check(last)) return last;
    await delay(100);
  }
  throw new Error(`${label} did not appear; last snapshot: ${JSON.stringify(last).slice(0, 1_000)}`);
}

/* --- durability check ---------------------------------------------------- */

async function verifyRestartPersistence(): Promise<void> {
  console.log("restart persistence:");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "tuxpool-restart-durability-"));
  dataDirs.push(dataDir);
  const dbPath = path.join(dataDir, "tuxpool.sqlite");

  const first = await startServer(dataDir, "durability first");
  const initial = await request<{
    slots: string[];
    defaults: Record<string, unknown>;
    proxies?: unknown;
    updatedAt: number;
  }>(first.base, "/v1/config");
  assert.deepEqual(initial.slots, ["slot-0"], "fresh config starts with slot-0");
  const configured = await request<typeof initial>(
    first.base,
    "/v1/config",
    {
      ...initial,
      slots: ["slot-0", "slot-1"],
      defaults: {
        ...initial.defaults,
        holdMinutes: 45,
        autoSpawnEnabled: false,
        maxTotalSlots: 2,
        vpnTunnelCap: 32,
      },
      updatedAt: 0,
    },
    "PUT",
  );
  assert.deepEqual(configured.slots, ["slot-0", "slot-1"], "config slots saved");
  assert.ok(configured.updatedAt > 0, "server stamped config updatedAt");

  const stop = await request<{ id: string; status: string; result: string | null }>(
    first.base,
    "/v1/command",
    { action: "stop", slot: "slot-0" },
    "POST",
    [200, 202],
  );
  assert.equal(stop.status, "acked", "stop without a runner is durable intent");

  const now = Date.now();
  for (const record of [
    testExit("slot-1", "198.51.100.21", 31_021, now),
    testExit("slot-1", "198.51.100.22", 31_022, now + 1),
  ]) {
    const registered = await request<{ status: string }>(first.base, "/v1/register", {
      record,
    });
    assert.equal(registered.status, "kept", "test exit registered");
  }

  const before = await snapshotOf(first.base);
  assert.equal(before.schema, 10, "snapshot schema stays 10");
  assert.deepEqual(before.config.slots, ["slot-0", "slot-1"]);
  assert.equal(before.config.defaults.holdMinutes, 45);
  assert.equal(before.config.defaults.maxTotalSlots, 2);
  assert.equal(
    before.slots.find(slot => slot.slot === "slot-0")?.desired,
    "stopped",
    "slot-0 desired stopped",
  );
  assert.equal(
    before.slots.find(slot => slot.slot === "slot-1")?.desired,
    "running",
    "slot-1 desired running",
  );
  assert.equal(before.exits.length, 2, "both test exits are in the pre-restart snapshot");
  assert.ok(
    before.commands.some(command => command.id === stop.id && command.status === "acked"),
    "stop command is in the pre-restart snapshot",
  );

  await first.stop();
  assert.equal(server, first);
  const alarmBefore = readStoredAlarm(dbPath);
  assert.ok(
    alarmBefore !== null && alarmBefore > Date.now(),
    `stored alarm is armed in the future before restart: ${String(alarmBefore)}`,
  );
  const files = await readdir(dataDir);
  assert.ok(
    files.every(name => name.startsWith("tuxpool.sqlite")),
    `data folder holds only SQLite files: ${files.join(", ")}`,
  );

  const second = await startServer(dataDir, "durability second");
  const after = await snapshotOf(second.base);
  assert.equal(after.schema, 10);
  assert.deepEqual(after.config.slots, ["slot-0", "slot-1"], "config slots survived restart");
  assert.equal(after.config.defaults.holdMinutes, 45, "config default survived restart");
  assert.equal(after.config.defaults.maxTotalSlots, 2, "max total slots survived restart");
  assert.equal(
    after.slots.find(slot => slot.slot === "slot-0")?.desired,
    "stopped",
    "slot-0 stopped intent survived restart",
  );
  assert.equal(
    after.slots.find(slot => slot.slot === "slot-1")?.desired,
    "running",
    "slot-1 running intent survived restart",
  );
  assert.deepEqual(
    after.exits.map(exit => `${exit.ip}:${exit.port}`).sort(),
    ["198.51.100.21:31021", "198.51.100.22:31022"],
    "registered exits survived restart",
  );
  assert.ok(
    after.commands.some(
      command =>
        command.id === stop.id &&
        command.status === "acked" &&
        command.result === "stopped; no runner connected",
    ),
    "command log survived restart",
  );
  const alarmAfter = readStoredAlarm(dbPath);
  assert.ok(
    alarmAfter !== null && alarmAfter > Date.now(),
    `stored alarm re-armed in the future after restart: ${String(alarmAfter)}`,
  );
  assert.ok(
    alarmAfter <= Date.now() + RECONCILE_MS + 2_000,
    `re-armed alarm targets no later than the reconcile interval: ${alarmAfter} vs ${Date.now() + RECONCILE_MS}`,
  );
  await second.stop();
  server = null;
  console.log("  ok  config, intent, exits, commands and re-armed alarm survive process restart");
}

async function verifyBootCatchUp(): Promise<void> {
  console.log("boot catch-up:");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "tuxpool-restart-catchup-"));
  dataDirs.push(dataDir);
  const dbPath = path.join(dataDir, "tuxpool.sqlite");
  const scale = 0.02;
  const env = {
    POOL_DEADLINE_SCALE: String(scale),
    TUXPOOL_SLOT_LAUNCHER: "github",
  };

  const first = await startServer(dataDir, "catch-up first", env);
  const runner = await connectRunner(first.base, "slot-0", "run-restart-catchup");
  const reportAt = Date.now();
  const holdUntil = reportAt + 4_000;
  runner.send(
    JSON.stringify({
      type: "report",
      report: {
        slot: "slot-0",
        bucket: "203.0.113.7",
        country: "US",
        phase: "holding",
        leasable: 1,
        uniqueIps: 1,
        changesSpent: 1,
        allowance: 50,
        runId: "run-restart-catchup",
        gateway: { host: "127.0.0.1", port: await freePort() },
        holdUntil,
      },
    }),
  );
  await waitForSnapshot(
    first.base,
    "slot-0 holding before restart",
    snapshot => {
      const slot = snapshot.slots.find(entry => entry.slot === "slot-0");
      return slot?.connected === true && slot.runtime === "holding";
    },
  );

  const exitRecord = testExit("slot-0", "198.51.100.31", 31_031, Date.now());
  const registered = await request<{ status: string }>(first.base, "/v1/register", {
    record: exitRecord,
  });
  assert.equal(registered.status, "kept");

  const consumerTicketResponse = await fetch(`${first.base}/v1/ticket`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${consumerToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ role: "consumer" }),
  });
  const consumerTicketText = await consumerTicketResponse.text();
  assert.equal(
    consumerTicketResponse.status,
    200,
    `consumer ticket returned ${consumerTicketResponse.status}: ${tail(consumerTicketText, 200)}`,
  );
  const { ticket: consumerTicket } = JSON.parse(consumerTicketText) as { ticket: string };
  const consumer = new WebSocket(
    `${first.base.replace(/^http/, "ws")}/v1/socket?ticket=${encodeURIComponent(consumerTicket)}`,
  );
  await new Promise<void>((resolve, reject) => {
    consumer.addEventListener("open", () => resolve(), { once: true });
    consumer.addEventListener("error", () => reject(new Error("consumer socket failed")), {
      once: true,
    });
  });
  consumer.send(JSON.stringify({ type: "demand", parallel: 1 }));

  const leased = await waitForSnapshot(
    first.base,
    "consumer Lease before restart",
    snapshot => snapshot.leases.length === 1 && snapshot.counts.leased === 1,
  );
  const lease = leased.leases[0];
  assert.ok(lease !== undefined);
  assert.ok(lease.expiresAt <= holdUntil + 2, "Lease is bounded by the Slot hold deadline");
  const leaseExpiresAt = lease.expiresAt;

  const command = await request<{
    id: string;
    action: string;
    status: string;
    issuedAt: number;
  }>(
    first.base,
    "/v1/command",
    { action: "drain", slot: "slot-0" },
    "POST",
    [200, 202],
  );
  const commandDeadline = command.issuedAt + deliveryDeadlineMs("holding") * scale;
  await waitForSnapshot(
    first.base,
    "delivered drain command before restart",
    snapshot =>
      snapshot.commands.some(
        entry => entry.id === command.id && entry.status === "delivered",
      ),
  );

  await first.stop();
  consumer.close();
  runner.close();
  const storedAlarm = readStoredAlarm(dbPath);
  assert.ok(storedAlarm !== null, "a stored alarm exists before the catch-up restart");
  const waitFor = Math.max(storedAlarm, leaseExpiresAt, commandDeadline);
  const remaining = waitFor - Date.now() + 250;
  if (remaining > 0) await delay(remaining);
  assert.ok(
    storedAlarm !== null && storedAlarm < Date.now(),
    "the stored alarm is in the past before the restart",
  );
  assert.ok(leaseExpiresAt < Date.now(), "the stored Lease expiry is in the past");

  const second = await startServer(dataDir, "catch-up second", env);
  const caughtUp = await snapshotOf(second.base);
  assert.equal(
    caughtUp.leases.length,
    0,
    "expired Lease was caught up immediately on boot",
  );
  assert.equal(caughtUp.counts.leased, 0, "counts.leased is caught up");
  const failed = caughtUp.commands.find(entry => entry.id === command.id);
  assert.equal(failed?.status, "failed", "delivered command aged to failed during boot catch-up");
  assert.equal(
    failed?.result,
    "stale: no acknowledgement before the deadline",
    "catch-up named the stale command",
  );
  const alarmAfter = readStoredAlarm(dbPath);
  assert.ok(
    alarmAfter !== null && alarmAfter > Date.now(),
    `alarm re-armed after catch-up: ${String(alarmAfter)}`,
  );
  await second.stop();
  server = null;
  console.log("  ok  past stored alarm runs catch-up reconciliation immediately on boot");
}

/* --- cleanup ------------------------------------------------------------- */

async function cleanup(): Promise<void> {
  if (cleanedUp) return;
  cleanedUp = true;
  if (server !== null) {
    await server.stop().catch(() => {});
    server = null;
  }
  for (const dir of dataDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    console.error(`\nrestart verification interrupted (${signal}); cleaning up…`);
    void cleanup()
      .catch(error => console.error(`cleanup: ${(error as Error).message}`))
      .then(() => process.exit(1));
  });
}

async function main(): Promise<void> {
  try {
    await verifyRestartPersistence();
    await verifyBootCatchUp();
    console.log("\nrestart verification passed");
  } catch (error) {
    if (server !== null && server.log().trim() !== "") {
      console.error(`\nserver log tail:\n${tail(server.log())}`);
    }
    throw error;
  } finally {
    await cleanup();
  }
}

main()
  .then(() => {
    process.exitCode = 0;
  })
  .catch(error => {
    console.error(`\nrestart verification failed: ${(error as Error).message}`);
    process.exitCode = 1;
  });
