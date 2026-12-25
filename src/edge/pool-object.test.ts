/**
 * Durable Object behaviour that the HTTP/WebSocket harness cannot force without
 * waiting half an hour or restarting a worker.
 *
 * The fake state is deliberately minimal: just storage, the alarm, and the
 * socket set the object reads. These tests pin the observable rules — a deleted
 * slot view is persisted and broadcast, a removed slot with no runner records no
 * stop command, and only the socket a command was delivered to can ack it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CommandInbox } from "../pool/command-inbox.ts";
import { defaultPoolConfig, type PoolConfig } from "../pool/config.ts";
import {
  LEASE_TOKEN_VERSION,
  MAX_LEASE_TOKEN_BYTES,
  exitIdentity,
  parseExitIdentity,
  signLeaseToken,
  verifyLeaseToken,
  type CommandRecord,
  type ExitRecord,
  type Lease,
  type LeaseLostReason,
  type PoolSnapshot,
  type ProxyCandidateRecord,
  type ServerMessage,
} from "../pool/protocol.ts";
import {
  type PoolRegistry,
  type RegisterResult,
  type UnregisterRequest,
} from "../pool/registry.ts";
import { runSlot } from "../runner.ts";
import type { ProbeResult } from "../tree.ts";
import type { ExitFillEchoFn } from "../tuxler/exit-fill.ts";
import { FakeRelay } from "../tuxler/fake-relay.ts";
import type { AsnLookup } from "../tuxler/validate.ts";
import { MAX_LEASE_MS } from "./leases.ts";
import { DISPATCH_TIMEOUT_MS, PoolObject, RECONCILE_MS } from "./pool-object.ts";

const NOW = Date.now();
const MINUTE = 60_000;

interface FakeSocket {
  attachment: unknown;
  sent: string[];
  /** How many times the attachment was written, so a no-op read is provable. */
  writes: number;
  /** When true, `send` throws the way a closed socket does. */
  failSend?: boolean;
  /** When true, the platform no longer lists the socket in `getWebSockets`. */
  closed?: boolean;
  send(data: string): void;
  deserializeAttachment(): unknown;
  serializeAttachment(value: unknown): void;
}

function fakeSocket(attachment: unknown): FakeSocket {
  return {
    attachment,
    sent: [],
    writes: 0,
    send(data: string) {
      if (this.failSend === true) throw new Error("socket closed");
      this.sent.push(data);
    },
    deserializeAttachment() {
      return this.attachment;
    },
    serializeAttachment(value: unknown) {
      this.writes += 1;
      this.attachment = value;
    },
  };
}

interface FakeEnv {
  POOL: DurableObjectNamespace;
  POOL_TOKEN: string;
  LEASE_SECRET: string;
  GITHUB_REPO: string;
  TUXPOOL_SLOT_LAUNCHER: string;
}

function storedView(slot: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    slot,
    bucket: "203.0.113.9",
    country: "US",
    runtime: "holding",
    runtimeSince: NOW - MINUTE,
    deadlineAt: null,
    connected: true,
    leasable: 2,
    uniqueIps: 2,
    changesSpent: 1,
    allowance: 50,
    runId: "run-1",
    connectedAt: NOW - MINUTE,
    lastSeen: NOW,
    ownerSocketId: null,
    ...over,
  };
}

function fakeContext(initial: unknown, sockets: FakeSocket[] = []) {
  let stored: unknown = initial;
  let puts = 0;
  let failNextPut = false;
  let onPut: ((value: unknown, count: number) => void) | null = null;
  let alarm: number | null = null;
  const alarms: number[] = [];
  const ctx = {
    storage: {
      get: async (key: string) => (key === "pool" ? stored : undefined),
      put: async (key: string, value: unknown) => {
        if (key === "pool") {
          if (failNextPut) {
            failNextPut = false;
            throw new Error("storage unavailable");
          }
          stored = value;
          puts += 1;
          onPut?.(value, puts);
        }
      },
      getAlarm: async () => alarm,
      setAlarm: async (at: number) => {
        alarm = at;
        alarms.push(at);
      },
    },
    blockConcurrencyWhile: async (fn: () => Promise<void>) => {
      await fn();
    },
    acceptWebSocket: () => {},
    getWebSockets: () =>
      sockets.filter((socket) => socket.closed !== true) as unknown as WebSocket[],
  };
  return {
    ctx: ctx as unknown as DurableObjectState,
    sockets,
    puts: () => puts,
    alarms: () => alarms,
    state: () => stored as Record<string, unknown>,
    /** Observe every storage write, after `stored` has been replaced. */
    setOnPut: (fn: ((value: unknown, count: number) => void) | null) => {
      onPut = fn;
    },
    /** Make the next storage write throw, the way a failed persist does. */
    failNextPersist: () => {
      failNextPut = true;
    },
  };
}

function storedState(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 2,
    exits: {},
    slots: {},
    desired: {},
    config: null,
    commands: [],
    duplicatesRemoved: 0,
    ...over,
  };
}

const env: FakeEnv = {
  POOL: {} as DurableObjectNamespace,
  POOL_TOKEN: "test-token",
  LEASE_SECRET: "test-lease-secret",
  GITHUB_REPO: "owner/repo",
  TUXPOOL_SLOT_LAUNCHER: "github",
};

const settle = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const waitUntil = async (
  condition: () => boolean,
  timeoutMs = 3_000,
  stepMs = 5,
): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await pause(stepMs);
  }
  return condition();
};

test("prune persists and broadcasts a deleted slot view even when no exit drops", async () => {
  const stale = storedView("slot-stale", { lastSeen: NOW - 31 * MINUTE });
  const ui = fakeSocket({ role: "ui", slot: null, runId: null });
  const config: PoolConfig = {
    slots: [],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const fake = fakeContext(
    storedState({
      config,
      slots: { "slot-stale": stale },
      // Only a stopped-intent view may be pruned; a running slot's runtime is
      // the fact we must keep.
      desired: { "slot-stale": { state: "stopped", updatedAt: NOW } },
    }),
    [ui],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const dropped = await pool.prune(10_000);

  assert.deepEqual(dropped, []);
  assert.equal("slot-stale" in (fake.state().slots as Record<string, unknown>), false);
  assert.ok(fake.puts() > 0, "the pruned view must be persisted");
  assert.equal(ui.sent.length, 1, "the pruned view must be broadcast");
  const message = JSON.parse(ui.sent[0] ?? "{}") as {
    type?: string;
    snapshot?: { slots?: Array<{ slot?: string; runtime?: string }> };
  };
  assert.equal(message.type, "snapshot");
  assert.deepEqual(
    message.snapshot?.slots?.map((slot) => [slot.slot, slot.runtime]),
    [["slot-stale", "stopped"]],
    "intent survives the pruned view as a stopped slot",
  );
});

test("an old lost view survives prune and still publishes lost with no deadline", async () => {
  const config: PoolConfig = {
    slots: ["slot-a"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const fake = fakeContext(
    storedState({
      config,
      slots: {
        "slot-a": storedView("slot-a", {
          runtime: "lost",
          deadlineAt: null,
          connected: false,
          lastSeen: NOW - 31 * MINUTE,
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.prune(10_000);

  const stored = (fake.state().slots as Record<string, Record<string, unknown>>)["slot-a"];
  assert.equal(stored?.runtime, "lost", "a running slot's view is not pruned");
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.runtime, "lost");
  assert.equal(slot?.runtimeDeadlineAt, null);
});

test("a stale running slot the config does not own is pruned with its intent", async () => {
  const config: PoolConfig = {
    slots: ["slot-0"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const fake = fakeContext(
    storedState({
      config,
      slots: {
        "slot-orphan": storedView("slot-orphan", {
          runtime: "lost",
          deadlineAt: null,
          connected: false,
          lastSeen: NOW - 31 * MINUTE,
        }),
      },
      desired: { "slot-orphan": { state: "running", updatedAt: NOW - 31 * MINUTE } },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.prune(10_000);

  const stored = fake.state();
  assert.equal("slot-orphan" in (stored.slots as Record<string, unknown>), false);
  assert.equal("slot-orphan" in (stored.desired as Record<string, unknown>), false);
  assert.equal(
    pool.snapshot().slots.some((entry) => entry.slot === "slot-orphan"),
    false,
  );
});

test("a stale orphaned running intent with no view is pruned", async () => {
  const fake = fakeContext(
    storedState({
      slots: {},
      desired: { "slot-orphan": { state: "running", updatedAt: NOW - 31 * MINUTE } },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.prune(10_000);

  const stored = fake.state();
  assert.equal("slot-orphan" in (stored.desired as Record<string, unknown>), false);
  assert.equal(
    pool.snapshot().slots.some((entry) => entry.slot === "slot-orphan"),
    false,
  );
});

test("removing an idle slot records no stop command", async () => {
  const config: PoolConfig = {
    slots: ["slot-a"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const fake = fakeContext(storedState({ config }));
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const response = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify({ ...config, slots: [] }),
    }),
  );

  assert.equal(response.status, 200);
  assert.deepEqual(fake.state().commands, []);
  const desired = fake.state().desired as Record<string, { state: string; updatedAt: number }>;
  assert.equal(desired["slot-a"], undefined);
  assert.equal(
    "slot-a" in (fake.state().slots as Record<string, unknown>),
    false,
    "a removed slot's stored view is gone",
  );
  assert.equal(pool.snapshot().slots.some((entry) => entry.slot === "slot-a"), false);
  assert.ok(fake.puts() > 0);
});

test("removing a connected slot still delivers one stop command", async () => {
  const config: PoolConfig = {
    slots: ["slot-a"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const runner = fakeSocket({ role: "runner", slot: "slot-a", runId: "run-1" });
  const fake = fakeContext(storedState({ config, slots: { "slot-a": storedView("slot-a") } }), [runner]);
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const response = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify({ ...config, slots: [] }),
    }),
  );

  assert.equal(response.status, 200);
  const commands = fake.state().commands as CommandRecord[];
  assert.equal(commands.length, 1);
  assert.equal(commands[0]?.action, "stop");
  assert.equal(commands[0]?.status, "delivered");
  assert.equal(
    runner.sent.filter((raw) => (JSON.parse(raw) as { type: string }).type === "command").length,
    1,
  );
  assert.equal(
    "slot-a" in (fake.state().slots as Record<string, unknown>),
    false,
    "the removed slot's view is hard-deleted after the stop is delivered",
  );
  assert.equal(pool.snapshot().slots.some((entry) => entry.slot === "slot-a"), false);
});

test("snapshot derives connected from live sockets, not the stored flag", async () => {
  const fake = fakeContext(
    storedState({
      slots: {
        "slot-a": storedView("slot-a", {
          connected: false,
          runtime: "holding",
        }),
      },
      desired: { "slot-a": { state: "stopped", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const offlineSnapshot = pool.snapshot();
  const offline = offlineSnapshot.slots.find((slot) => slot.slot === "slot-a");
  assert.equal(offline?.connected, false);
  assert.equal(offline?.runtime, "holding");
  assert.equal(offlineSnapshot.counts.connectedSlots, 0);

  fake.sockets.push(fakeSocket({ role: "runner", slot: "slot-a", runId: null }));
  const onlineSnapshot = pool.snapshot();
  const online = onlineSnapshot.slots.find((slot) => slot.slot === "slot-a");
  assert.equal(online?.connected, true);
  assert.equal(online?.runtime, "holding");
  assert.equal(onlineSnapshot.counts.connectedSlots, 1);
});

test("a configured slot with no stored runtime or intent publishes a start action", async () => {
  const config: PoolConfig = {
    ...defaultPoolConfig(NOW),
    slots: ["slot-configured"],
  };
  const fake = fakeContext(storedState({ config }));
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-configured");
  assert.equal(slot?.desired, "running");
  assert.equal(slot?.connected, false);
  assert.equal(slot?.runtime, "awaiting-supervisor");
  assert.equal(slot?.runtimeLabel, "waiting for supervisor");
  assert.equal(slot?.runtimeTone, "warning");
  assert.equal(slot?.runtimeDeadlineMs, null);
  assert.equal(slot?.runtimeDeadlineAt, null);
  assert.deepEqual(slot?.actions.find((action) => action.action === "start"), {
    action: "start",
    enabled: true,
    label: "Dispatch again",
    reason: null,
  });
});

test("an ack settles only when it comes from the socket the command was delivered to", async () => {
  const command = {
    id: "cmd-1",
    action: "stop",
    slot: "slot-a",
    arg: null,
    params: null,
    issuedAt: NOW,
    issuedBy: "ui",
    status: "delivered",
    result: null,
    ackDeadlineAt: null,
    landedRuntime: "holding",
    deliveredTo: "socket-a",
  };
  const ui = fakeSocket({ role: "ui", slot: null, runId: null, socketId: "socket-ui" });
  const wrongRunner = fakeSocket({
    role: "runner",
    slot: "slot-b",
    runId: null,
    socketId: "socket-b",
  });
  const runner = fakeSocket({
    role: "runner",
    slot: "slot-a",
    runId: null,
    socketId: "socket-a",
  });
  const fake = fakeContext(
    storedState({
      commands: [command],
      slots: {
        "slot-a": storedView("slot-a", {
          runtime: "stopping",
          deadlineAt: NOW + MINUTE,
          ownerSocketId: "socket-a",
        }),
      },
      desired: { "slot-a": { state: "stopped", updatedAt: NOW } },
    }),
    [ui, wrongRunner, runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const errorOf = (socket: FakeSocket): string | undefined =>
    socket.sent
      .map((raw) => JSON.parse(raw) as { type: string; message?: string })
      .find((message) => message.type === "error")?.message;

  await pool.webSocketMessage(
    ui as unknown as WebSocket,
    JSON.stringify({ type: "ack", id: "cmd-1", ok: true, result: "ui ack" }),
  );
  await pool.webSocketMessage(
    wrongRunner as unknown as WebSocket,
    JSON.stringify({ type: "ack", id: "cmd-1", ok: true, result: "wrong slot" }),
  );

  assert.equal(errorOf(ui), "ack does not belong to this socket");
  assert.equal(errorOf(wrongRunner), "ack does not belong to this socket");

  let current = (fake.state().commands as CommandRecord[])[0];
  assert.equal(current?.status, "delivered");
  assert.equal(current?.result, null);
  assert.equal(
    (fake.state().slots as Record<string, { runtime: string }>)["slot-a"]?.runtime,
    "stopping",
  );

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "ack", id: "cmd-1", ok: true, result: "stopped by runner" }),
  );

  current = (fake.state().commands as CommandRecord[])[0];
  assert.equal(current?.status, "acked");
  assert.equal(current?.result, "stopped by runner");
  assert.equal(
    (fake.state().slots as Record<string, { runtime: string }>)["slot-a"]?.runtime,
    "stopped",
  );
});

test("an ack for an unknown command is refused visibly", async () => {
  const runner = fakeSocket({
    role: "runner",
    slot: "slot-a",
    runId: null,
    socketId: "socket-a",
  });
  const fake = fakeContext(
    storedState({
      slots: { "slot-a": storedView("slot-a", { ownerSocketId: "socket-a" }) },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const before = structuredClone(fake.state());
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "ack", id: "cmd-missing", ok: true }),
  );

  const error = runner.sent
    .map((raw) => JSON.parse(raw) as { type: string; message?: string })
    .find((message) => message.type === "error");
  assert.equal(error?.message, "command not found");
  assert.deepEqual(fake.state(), before, "an unknown ack changes nothing");
});

test("an ack cannot move a terminal command", async () => {
  const command = {
    id: "cmd-settled",
    action: "stop",
    slot: "slot-a",
    arg: null,
    params: null,
    issuedAt: NOW,
    issuedBy: "ui",
    status: "acked",
    result: "stopped by runner",
    ackDeadlineAt: null,
    landedRuntime: "holding",
    deliveredTo: "socket-a",
  };
  const runner = fakeSocket({
    role: "runner",
    slot: "slot-a",
    runId: null,
    socketId: "socket-a",
  });
  const fake = fakeContext(
    storedState({
      commands: [command],
      slots: {
        "slot-a": storedView("slot-a", { runtime: "stopped", ownerSocketId: "socket-a" }),
      },
      desired: { "slot-a": { state: "stopped", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "ack", id: "cmd-settled", ok: false, result: "second ack" }),
  );

  const current = (fake.state().commands as CommandRecord[])[0];
  assert.equal(current?.status, "acked");
  assert.equal(current?.result, "stopped by runner");
  const error = runner.sent
    .map((raw) => JSON.parse(raw) as { type: string; message?: string })
    .find((message) => message.type === "error");
  assert.equal(error?.message, "command is already settled");
});

test("a report naming another slot is refused and changes nothing", async () => {
  const runner = fakeSocket({
    role: "runner",
    slot: "slot-a",
    runId: null,
    socketId: "socket-a",
  });
  const fake = fakeContext(
    storedState({
      slots: {
        "slot-a": storedView("slot-a", { ownerSocketId: "socket-a" }),
        "slot-b": storedView("slot-b", {
          country: "US",
          leasable: 1,
          ownerSocketId: null,
          connected: false,
        }),
      },
      desired: {
        "slot-a": { state: "running", updatedAt: NOW },
        "slot-b": { state: "running", updatedAt: NOW },
      },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const before = structuredClone(fake.state());
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: {
        slot: "slot-b",
        bucket: "203.0.113.7",
        country: "NL",
        phase: "holding",
        leasable: 9,
        uniqueIps: 9,
        changesSpent: 9,
        allowance: 9,
        runId: "stolen",
      },
    }),
  );

  assert.deepEqual(fake.state(), before, "a mismatched report changes no state");
  const error = runner.sent
    .map((raw) => JSON.parse(raw) as { type: string; message?: string })
    .find((message) => message.type === "error");
  assert.equal(error?.message, "report slot does not match the socket claim");
});

// The public surface cannot reach this seam any more: a second runner on the
// same slot is refused with 409 by `openSocket`, so a non-owner close cannot be
// produced through HTTP/WebSocket. This fake socket is the only way to pin the
// guard itself.
test("a close from a socket that does not own the slot changes nothing", async () => {
  const owner = fakeSocket({
    role: "runner",
    slot: "slot-a",
    runId: null,
    socketId: "socket-a",
  });
  const fake = fakeContext(
    storedState({
      slots: {
        "slot-a": storedView("slot-a", { runtime: "holding", ownerSocketId: "socket-a" }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [owner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const intruder = fakeSocket({
    role: "runner",
    slot: "slot-a",
    runId: null,
    socketId: "socket-intruder",
  });
  // A closed socket is already gone from the live set when its handler runs.
  const before = structuredClone(fake.state());
  await pool.webSocketClose(intruder as unknown as WebSocket);

  assert.deepEqual(fake.state(), before, "a non-owner close changes no state");

  await pool.webSocketClose(owner as unknown as WebSocket);

  const view = (fake.state().slots as Record<string, Record<string, unknown>>)["slot-a"];
  assert.equal(view?.runtime, "lost", "the owner's close applies RUNNER_DISCONNECTED");
  assert.equal(view?.connected, false);
  assert.equal(view?.ownerSocketId, null, "the owner's close clears ownership");
});

test("a second runner on a held slot is refused before the upgrade", async () => {
  const owner = fakeSocket({
    role: "runner",
    slot: "slot-a",
    runId: null,
    socketId: "socket-a",
  });
  const fake = fakeContext(
    storedState({
      slots: {
        "slot-a": storedView("slot-a", { runtime: "holding", ownerSocketId: "socket-a" }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [owner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const refused = await pool.fetch(
    new Request("https://pool/socket", {
      headers: {
        upgrade: "websocket",
        "x-pool-role": "runner",
        "x-pool-slot": "slot-a",
      },
    }),
  );

  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: "slot already has a runner" });
  assert.equal(fake.sockets.length, 1, "the existing runner is the only socket");
  assert.equal(
    (fake.state().slots as Record<string, Record<string, unknown>>)["slot-a"]?.ownerSocketId,
    "socket-a",
  );
});

test("a version 1 document loads with runtime implied by intent and no facts lost", async () => {
  const legacy = (slot: string): Record<string, unknown> => ({
    slot,
    bucket: "203.0.113.9",
    country: "US",
    phase: "holding",
    connected: false,
    leasable: 2,
    uniqueIps: 2,
    changesSpent: 1,
    allowance: 50,
    runId: "run-1",
    connectedAt: NOW - MINUTE,
    lastSeen: NOW,
  });
  const command: CommandRecord = {
    id: "cmd-legacy",
    action: "drain",
    slot: "slot-run",
    arg: null,
    params: null,
    issuedAt: NOW - MINUTE,
    issuedBy: "ui",
    status: "acked",
    result: "draining",
  };
  const fake = fakeContext({
    version: 1,
    exits: {},
    slots: { "slot-run": legacy("slot-run"), "slot-stop": legacy("slot-stop") },
    desired: {
      "slot-run": { state: "running", updatedAt: NOW },
      "slot-stop": { state: "stopped", updatedAt: NOW },
    },
    config: null,
    commands: [command],
    duplicatesRemoved: 7,
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const snapshot = pool.snapshot();
  const running = snapshot.slots.find((slot) => slot.slot === "slot-run");
  assert.equal(running?.runtime, "lost");
  assert.equal(running?.desired, "running");
  assert.equal(running?.bucket, "203.0.113.9");
  assert.equal(running?.country, "US");
  assert.equal(running?.leasable, 2);
  assert.equal(running?.uniqueIps, 2);
  assert.equal(running?.changesSpent, 1);
  assert.equal(running?.allowance, 50);
  assert.equal(running?.runId, "run-1");
  assert.equal(running?.connectedAt, NOW - MINUTE);

  const stopped = snapshot.slots.find((slot) => slot.slot === "slot-stop");
  assert.equal(stopped?.runtime, "stopped");
  assert.equal(stopped?.desired, "stopped");

  const stored = fake.state();
  assert.equal(stored.version, 2);
  assert.equal(stored.duplicatesRemoved, 7);
  const storedRunning = (stored.slots as Record<string, Record<string, unknown>>)["slot-run"];
  assert.equal(storedRunning?.runtime, "lost");
  assert.equal("phase" in (storedRunning ?? {}), false, "the legacy phase is not stored");
  const storedCommand = (stored.commands as Array<Record<string, unknown>>)[0];
  const { ackDeadlineAt, landedRuntime, deliveredTo, cleanup, ...wire } = storedCommand ?? {};
  assert.deepEqual(wire, command);
  assert.equal(ackDeadlineAt, null);
  assert.equal(landedRuntime, null);
  assert.equal(deliveredTo, null);
  assert.equal(cleanup, null);
});

test("a stopped slot stays stopped after its old view is pruned", async () => {
  const fake = fakeContext(
    storedState({
      slots: {
        "slot-a": storedView("slot-a", {
          runtime: "stopped",
          deadlineAt: null,
          connected: false,
          lastSeen: NOW - 31 * MINUTE,
        }),
      },
      desired: { "slot-a": { state: "stopped", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.prune(10_000);

  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.runtime, "stopped");
  assert.equal(slot?.desired, "stopped");
  assert.equal(slot?.runtimeDeadlineAt, null);
});

test("a slot past its awaiting deadline becomes lost on the alarm", async () => {
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", {
          runtime: "awaiting-supervisor",
          connected: false,
          deadlineAt: NOW - 1,
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.alarm();

  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.runtime, "lost");
  assert.equal(slot?.runtimeDeadlineAt, null);
  assert.ok(fake.puts() > 0, "the new runtime is persisted");
});

test("a delivered command past its acknowledgement deadline fails with the stale result", async () => {
  const command = {
    id: "cmd-stale",
    action: "drain",
    slot: "slot-a",
    arg: null,
    params: null,
    issuedAt: NOW - MINUTE,
    issuedBy: "ui",
    status: "delivered",
    result: null,
    ackDeadlineAt: NOW - 1,
    landedRuntime: "holding",
    deliveredTo: null,
  };
  const fake = fakeContext(
    storedState({
      commands: [command],
      slots: { "slot-a": storedView("slot-a") },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.alarm();

  const current = pool.snapshot().commands.find((entry) => entry.id === "cmd-stale");
  assert.equal(current?.status, "failed");
  assert.equal(current?.result, "stale: no acknowledgement before the deadline");
  assert.equal("ackDeadlineAt" in (current ?? {}), false, "internal fields stay off the wire");

  const stored = (fake.state().commands as Array<Record<string, unknown>>)[0];
  assert.equal(stored?.ackDeadlineAt, null);
  assert.equal(stored?.status, "failed");
});

test("a runner that disconnects without a stop intent is replaced by the alarm", async () => {
  const dispatchEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
  };
  const runner = fakeSocket({
    role: "runner",
    slot: "slot-a",
    runId: "run-1",
    socketId: "socket-a",
  });
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", { runtime: "holding", ownerSocketId: "socket-a" }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  // The socket is gone; its close is the only event the pool receives.
  await pool.webSocketClose(runner as unknown as WebSocket);
  const lost = pool.snapshot().slots.find((slot) => slot.slot === "slot-a");
  assert.equal(lost?.runtime, "lost");
  assert.equal(lost?.connected, false);

  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  try {
    // No operator command: the alarm alone is the replacement path.
    await pool.alarm();
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(calls.length, 1, "the alarm dispatches exactly one replacement");
  assert.match(calls[0] ?? "", /\/actions\/workflows\/[^/]+\/dispatches$/);

  const replacement = pool.snapshot().slots.find((slot) => slot.slot === "slot-a");
  assert.equal(replacement?.runtime, "awaiting-supervisor");
  assert.equal(replacement?.desired, "running");
  assert.equal(typeof replacement?.runtimeDeadlineAt, "number");

  const command = pool
    .snapshot()
    .commands.find((entry) => entry.slot === "slot-a" && entry.action === "start");
  assert.equal(command?.issuedBy, "alarm", "the replacement names who dispatched it");
  assert.equal(command?.status, "delivered");
  assert.equal(command?.result, "workflow dispatched");
});

test("a slot whose intent is stopped is never re-dispatched, even after it is lost", async () => {
  const dispatchEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
  };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", {
          runtime: "lost",
          connected: false,
          deadlineAt: null,
        }),
      },
      desired: { "slot-a": { state: "stopped", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  try {
    await pool.alarm();
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(calls, [], "a stopped slot is never dispatched");
  assert.equal(pool.snapshot().commands.length, 0, "no start command is recorded");
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.desired, "stopped");
  assert.equal(slot?.runtime, "lost");
});

test("a slot with an outstanding dispatch is not dispatched twice", async () => {
  const dispatchEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
  };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", {
          runtime: "awaiting-supervisor",
          connected: false,
          deadlineAt: NOW + MINUTE,
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/runs")) {
      return new Response(
        JSON.stringify({ workflow_runs: [{ name: "tuxpool slot a c1", status: "queued" }] }),
        { status: 200 },
      );
    }
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  try {
    await pool.alarm();
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(calls.filter((url) => url.includes("/dispatches")).length, 0, "no duplicate dispatch");
  assert.equal(calls.filter((url) => url.includes("/runs")).length, 1, "run evidence was checked");
  assert.equal(pool.snapshot().commands.length, 0);
});

test("a slot that just lost its dispatch window is reported lost before it is replaced", async () => {
  const dispatchEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
  };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", {
          runtime: "awaiting-supervisor",
          connected: false,
          deadlineAt: NOW - 1,
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    // The expiry evidence read finds no live run; only a dispatch is counted.
    if (url.includes("/runs")) {
      return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 });
    }
    calls.push(url);
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  try {
    await pool.alarm();
    assert.deepEqual(calls, [], "the loss is reported before a retry is dispatched");
    assert.equal(
      pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.runtime,
      "lost",
    );

    await pool.alarm();
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(calls.length, 1, "the next tick dispatches the replacement");
  assert.equal(
    pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.runtime,
    "awaiting-supervisor",
  );
});

test("a queued run at the awaiting deadline rolls the window forward instead of losing the slot", async () => {
  const dispatchEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
  };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", {
          runtime: "awaiting-supervisor",
          connected: false,
          deadlineAt: NOW - 1,
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/runs")) {
      return new Response(
        JSON.stringify({
          workflow_runs: [{ name: "tuxpool slot a c1", status: "queued" }],
        }),
        { status: 200 },
      );
    }
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  try {
    await pool.alarm();
    const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
    assert.equal(slot?.runtime, "awaiting-supervisor", "a credibly queued run is not lost");
    assert.ok(
      (slot?.runtimeDeadlineAt ?? 0) > Date.now(),
      "the deadline rolled forward past the evidence read",
    );
    assert.equal(
      calls.filter((url) => url.includes("/dispatches")).length,
      0,
      "no duplicate run is dispatched while the first is queued",
    );

    // The next alarm re-checks the live run and still dispatches nothing.
    const reads = calls.filter((url) => url.includes("/runs")).length;
    await pool.alarm();
    assert.equal(calls.filter((url) => url.includes("/runs")).length, reads + 1);
    assert.equal(
      calls.filter((url) => url.includes("/dispatches")).length,
      0,
      "the queued run still owns the slot",
    );
    assert.equal(
      pool.snapshot().slots.find((entry) => entry.slot === "slot-a")?.runtime,
      "awaiting-supervisor",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("an awaiting slot with no live run at its deadline is lost, then replaced", async () => {
  const dispatchEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
  };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", {
          runtime: "awaiting-supervisor",
          connected: false,
          deadlineAt: NOW - 1,
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const dispatches: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/runs")) {
      return new Response(
        JSON.stringify({
          workflow_runs: [{ name: "tuxpool slot a c1", status: "completed" }],
        }),
        { status: 200 },
      );
    }
    dispatches.push(url);
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  try {
    await pool.alarm();
    assert.equal(
      pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.runtime,
      "lost",
      "a finished run is no evidence of a queued one",
    );
    assert.deepEqual(dispatches, [], "the loss is visible before the replacement");

    await pool.alarm();
    assert.equal(dispatches.length, 1, "the next pass dispatches the replacement");
    assert.equal(
      pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.runtime,
      "awaiting-supervisor",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("an awaiting slot whose dispatched run finished early is lost, then replaced", async () => {
  const dispatchEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
  };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", {
          runtime: "awaiting-supervisor",
          runtimeSince: NOW - 2 * MINUTE,
          connected: false,
          deadlineAt: NOW + 5 * MINUTE,
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const dispatches: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/runs")) {
      return new Response(
        JSON.stringify({
          workflow_runs: [
            { name: "tuxpool slot a c1", status: "completed", conclusion: "failure" },
          ],
        }),
        { status: 200 },
      );
    }
    dispatches.push(url);
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  try {
    await pool.alarm();
    assert.equal(
      pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.runtime,
      "lost",
      "a finished run is not a live dispatch",
    );
    assert.deepEqual(dispatches, [], "the loss is reported before the replacement");

    await pool.alarm();
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(dispatches.length, 1, "the next tick replaces the finished run");
  assert.equal(
    pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.runtime,
    "awaiting-supervisor",
  );
});

test("a failed run-evidence read is no evidence, so the slot is lost at its deadline", async () => {
  const dispatchEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
  };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", {
          runtime: "awaiting-supervisor",
          connected: false,
          deadlineAt: NOW - 1,
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("no", { status: 500 })) as typeof fetch;
  try {
    await pool.alarm();
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(
    pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.runtime,
    "lost",
  );
});

test("a config save preserves demand-driven rollout flags", async () => {
  const fake = fakeContext(storedState({}));
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const current = pool.config();
  const requested: PoolConfig = {
    ...current,
    defaults: {
      ...current.defaults,
      allowPartiallySpentBucket: true,
      demandDrivenGrowth: true,
      branchFloor: 1,
    },
  };
  const response = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify(requested),
    }),
  );
  assert.equal(response.status, 200);
  const saved = (await response.json()) as PoolConfig;
  assert.equal(saved.defaults.allowPartiallySpentBucket, true);
  assert.equal(saved.defaults.demandDrivenGrowth, true);
  assert.equal(saved.defaults.branchFloor, 1);
  assert.equal(pool.snapshot().config.defaults.allowPartiallySpentBucket, true);
  assert.equal(pool.snapshot().config.defaults.demandDrivenGrowth, true);
  assert.equal(pool.snapshot().config.defaults.branchFloor, 1);
});

test("a dispatch forwards configured demand-driven rollout flags; defaults keep them off", async () => {
  const dispatchEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
  };
  const configuredDefaults = {
    ...defaultPoolConfig(0).defaults,
    allowPartiallySpentBucket: true,
    demandDrivenGrowth: true,
    branchFloor: 1,
  };
  for (const [defaults, expected] of [
    [defaultPoolConfig(0).defaults, { allowPartiallySpentBucket: "false", demandDrivenGrowth: "false", branchFloor: "0" }],
    [configuredDefaults, { allowPartiallySpentBucket: "true", demandDrivenGrowth: "true", branchFloor: "1" }],
  ] as const) {
    const fake = fakeContext(
      storedState({
        config: { slots: ["slot-a"], defaults, updatedAt: 1 },
        slots: {
          "slot-a": storedView("slot-a", { runtime: "lost", connected: false, deadlineAt: null }),
        },
        desired: { "slot-a": { state: "running", updatedAt: NOW } },
      }),
    );
    const pool = new PoolObject(fake.ctx, dispatchEnv as never);
    await settle();
    let inputs: Record<string, string> | undefined;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { inputs?: Record<string, string> };
      inputs = body.inputs;
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    try {
      await pool.alarm();
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal(inputs?.allowPartiallySpentBucket, expected.allowPartiallySpentBucket);
    assert.equal(inputs?.demandDrivenGrowth, expected.demandDrivenGrowth);
    assert.equal(inputs?.branchFloor, expected.branchFloor);
  }
});

test("environment overrides change effective settings and dispatch inputs with sources", async () => {
  const overrideEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
    TUXPOOL_AUTO_SPAWN_ENABLED: "false",
    TUXPOOL_AUTO_SPAWN_MAX_SLOTS: "2",
    TUXPOOL_VPN_TUNNEL_CAP: "16",
  };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-b"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: { "slot-b": lostSlot("slot-b") },
      desired: { "slot-b": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, overrideEnv as never);
  await settle();
  const snapshot = pool.snapshot();
  assert.deepEqual(snapshot.effectiveDefaults, {
    autoSpawnEnabled: { value: false, source: "environment" },
    maxTotalSlots: { value: 2, source: "environment" },
    vpnTunnelCap: { value: 16, source: "environment" },
  });
  assert.equal(snapshot.config.defaults.autoSpawnEnabled, true, "stored config is untouched");
  assert.equal(snapshot.config.defaults.maxTotalSlots, 8);
  assert.equal(snapshot.config.defaults.vpnTunnelCap, 32);

  let inputs: Record<string, string> | undefined;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { inputs?: Record<string, string> };
    inputs = body.inputs;
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  try {
    await pool.alarm();
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(inputs?.autoSpawnEnabled, "false");
  assert.equal(inputs?.maxTotalSlots, "2");
  assert.equal(inputs?.vpnTunnelCap, "16");
  assert.equal(inputs?.autoSpawnEnabledSource, "environment");
  assert.equal(inputs?.maxTotalSlotsSource, "environment");
  assert.equal(inputs?.vpnTunnelCapSource, "environment");
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-b");
  assert.equal(slot?.spawnDecision?.outcome, "approved");
  assert.equal(slot?.spawnDecision?.maxConcurrentRunners, 2);
});

test("the effective total slot ceiling refuses a spawn at the environment ceiling", async () => {
  const overrideEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
    TUXPOOL_AUTO_SPAWN_MAX_SLOTS: "2",
  };
  const observations = [
    ...Array.from({ length: 8 }, () => ({ at: NOW, outcome: "fresh" as const })),
    ...Array.from({ length: 2 }, () => ({ at: NOW, outcome: "duplicate" as const })),
  ];
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a", "slot-b", "slot-c"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": holdingSlot("slot-a"),
        "slot-b": holdingSlot("slot-b"),
        "slot-c": lostSlot("slot-c"),
      },
      desired: {
        "slot-a": { state: "running", updatedAt: NOW },
        "slot-b": { state: "running", updatedAt: NOW },
        "slot-c": { state: "running", updatedAt: NOW },
      },
      rootYieldObservations: observations,
    }),
    [runnerSocketFor("slot-a"), runnerSocketFor("slot-b")],
  );
  const pool = new PoolObject(fake.ctx, overrideEnv as never);
  await settle();
  const stub = stubDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }
  assert.deepEqual(stub.calls, []);
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-c");
  assert.equal(slot?.spawnDecision?.outcome, "refused");
  assert.equal(slot?.spawnDecision?.reason, "concurrency-cap-reached");
  assert.equal(slot?.spawnDecision?.maxConcurrentRunners, 2);
});

test("a fresh pool reports effective default sources and dispatches the default tunnel cap", async () => {
  const freshEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
  };
  const fake = fakeContext(
    storedState({
      slots: { "slot-a": lostSlot("slot-a") },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, freshEnv as never);
  await settle();
  assert.deepEqual(pool.snapshot().effectiveDefaults, {
    autoSpawnEnabled: { value: true, source: "default" },
    maxTotalSlots: { value: 8, source: "default" },
    vpnTunnelCap: { value: 32, source: "default" },
  });

  let inputs: Record<string, string> | undefined;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { inputs?: Record<string, string> };
    inputs = body.inputs;
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  try {
    await pool.alarm();
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(inputs?.vpnTunnelCap, "32");
  assert.equal(inputs?.vpnTunnelCapSource, "default");
  assert.equal(inputs?.autoSpawnEnabledSource, "default");
  assert.equal(inputs?.maxTotalSlotsSource, "default");
});

test("a legacy stored config loads the new defaults with a default source", async () => {
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: { country: "DE", roots: 10, branch: 10, holdMinutes: 30, maxCycles: 500 },
        updatedAt: 7,
      },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const snapshot = pool.snapshot();
  assert.equal(snapshot.config.defaults.autoSpawnEnabled, true);
  assert.equal(snapshot.config.defaults.maxTotalSlots, 8);
  assert.equal(snapshot.config.defaults.vpnTunnelCap, 32);
  assert.deepEqual(snapshot.effectiveDefaults, {
    autoSpawnEnabled: { value: true, source: "default" },
    maxTotalSlots: { value: 8, source: "default" },
    vpnTunnelCap: { value: 32, source: "default" },
  });
});

test("saving the new defaults stores them and reports config as their source", async () => {
  const fake = fakeContext(storedState({}));
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const current = pool.config();
  const requested: PoolConfig = {
    ...current,
    defaults: {
      ...current.defaults,
      autoSpawnEnabled: false,
      maxTotalSlots: 12,
      vpnTunnelCap: 48,
    },
  };
  const response = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify(requested),
    }),
  );
  assert.equal(response.status, 200);
  const saved = (await response.json()) as PoolConfig;
  assert.equal(saved.defaults.autoSpawnEnabled, false);
  assert.equal(saved.defaults.maxTotalSlots, 12);
  assert.equal(saved.defaults.vpnTunnelCap, 48);
  assert.deepEqual(pool.snapshot().effectiveDefaults, {
    autoSpawnEnabled: { value: false, source: "config" },
    maxTotalSlots: { value: 12, source: "config" },
    vpnTunnelCap: { value: 48, source: "config" },
  });
});

test("a hung dispatch times out and the same pass still dispatches the next slot", async (t) => {
  const dispatchEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
  };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a", "slot-b"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", { runtime: "lost", connected: false, deadlineAt: null }),
        "slot-b": storedView("slot-b", { runtime: "lost", connected: false, deadlineAt: null }),
      },
      desired: {
        "slot-a": { state: "running", updatedAt: NOW },
        "slot-b": { state: "running", updatedAt: NOW },
      },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const attempted: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { inputs?: { slot?: string } };
    const slot = body.inputs?.slot ?? "";
    attempted.push(slot);
    if (slot === "a") {
      // Hung until the caller's timeout aborts it, the way a stalled API does.
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      });
    }
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const running = pool.alarm();
    // Let the pass reach the hung dispatch on microtasks, then fire its timer.
    for (let i = 0; i < 100 && attempted.length === 0; i += 1) await Promise.resolve();
    assert.deepEqual(attempted, ["a"], "the first dispatch is in flight");
    t.mock.timers.tick(DISPATCH_TIMEOUT_MS);
    await running;
  } finally {
    t.mock.timers.reset();
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(attempted, ["a", "b"], "the next slot is dispatched in the same pass");
  const commands = pool.snapshot().commands;
  assert.match(
    commands.find((c) => c.slot === "slot-a")?.result ?? "",
    /timed out/,
    "the hung dispatch names its timeout",
  );
  assert.equal(
    commands.find((c) => c.slot === "slot-b")?.result,
    "workflow dispatched",
  );
  assert.equal(
    pool.snapshot().slots.find((slot) => slot.slot === "slot-b")?.runtime,
    "awaiting-supervisor",
  );
});

test("the configured awaiting window is the deadline a dispatch lands with", async () => {
  const dispatchEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
    SLOT_AWAITING_TIMEOUT_MS: "120000",
  };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", { runtime: "lost", connected: false, deadlineAt: null }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(null, { status: 204 })) as typeof fetch;
  try {
    await pool.alarm();
  } finally {
    globalThis.fetch = originalFetch;
  }

  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.runtime, "awaiting-supervisor");
  assert.equal(slot?.runtimeDeadlineMs, 120_000, "the published window is the configured one");
  assert.equal(
    (slot?.runtimeDeadlineAt ?? 0) - (slot?.runtimeSince ?? 0),
    120_000,
    "the applied deadline is the configured window",
  );
});

test("a drained runner that leaves is replaced by the pool dispatcher", async () => {
  const dispatchEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
  };
  const runner = fakeSocket({
    role: "runner",
    slot: "slot-a",
    runId: "run-1",
    socketId: "socket-a",
  });
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", {
          runtime: "draining",
          ownerSocketId: "socket-a",
          deadlineAt: NOW + MINUTE,
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  await pool.webSocketClose(runner as unknown as WebSocket);
  const left = pool.snapshot().slots.find((slot) => slot.slot === "slot-a");
  assert.equal(left?.runtime, "awaiting-supervisor");
  assert.equal(left?.runtimeDeadlineAt, null, "no phantom dispatch window guards the slot");

  const dispatches: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    dispatches.push(String(input));
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  try {
    await pool.alarm();
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(dispatches.length, 1, "the pool dispatches the drained slot's replacement");
  const command = pool
    .snapshot()
    .commands.find((entry) => entry.slot === "slot-a" && entry.action === "start");
  assert.equal(command?.issuedBy, "alarm", "the replacement came from the pool, not the runner");
  assert.equal(
    pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.runtime,
    "awaiting-supervisor",
  );
});

const dispatchEnv = {
  ...env,
  GITHUB_DISPATCH_TOKEN: "dispatch-token",
  GITHUB_API_BASE: "https://github.test",
};

function stubDispatchFetch(): { calls: string[]; restore: () => void } {
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

function lostSlot(slot: string): Record<string, unknown> {
  return storedView(slot, { runtime: "lost", connected: false, deadlineAt: null, ownerSocketId: null });
}

function holdingSlot(slot: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return storedView(slot, {
    runtime: "holding",
    ownerSocketId: `socket-${slot}`,
    supplyReason: "filling",
    allowance: 4,
    ...over,
  });
}

function runnerSocketFor(slot: string): FakeSocket {
  return fakeSocket({
    role: "runner",
    slot,
    runId: "run-1",
    socketId: `socket-${slot}`,
  });
}

test("a baseline spawn at zero inventory is approved, decided in the snapshot, and reserves minutes", async () => {
  const fake = fakeContext(
    storedState({
      config: { slots: ["slot-a"], defaults: defaultPoolConfig(0).defaults, updatedAt: 1 },
      slots: { "slot-a": lostSlot("slot-a") },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const stub = stubDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }

  assert.equal(stub.calls.length, 1, "the baseline spawn dispatches");
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.spawnDecision?.outcome, "approved");
  assert.equal(slot?.spawnDecision?.reason, "inventory-below-demand");
  assert.equal(slot?.spawnDecision?.concurrentRunners, 0);
  assert.equal(slot?.spawnDecision?.baselineConcurrentRunners, 2);
  assert.equal(slot?.spawnDecision?.maxConcurrentRunners, 8);
  assert.equal(slot?.spawnDecision?.inventory, 0);
  assert.equal(slot?.spawnDecision?.demand, 0);
  assert.equal(slot?.spawnDecision?.freshYield?.healthy, false);
  assert.deepEqual(slot?.runnerMinutes, {
    consumedMinutes: 0,
    reservedMinutes: 55,
    ceilingMinutes: 720,
    headroomMinutes: 665,
  });
  assert.equal(pool.snapshot().config.defaults.maxTotalSlots, 8);
  assert.equal(pool.snapshot().config.defaults.autoSpawnEnabled, true);
  assert.equal(pool.snapshot().config.defaults.vpnTunnelCap, 32);
  assert.deepEqual(pool.snapshot().effectiveDefaults, {
    autoSpawnEnabled: { value: true, source: "config" },
    maxTotalSlots: { value: 8, source: "config" },
    vpnTunnelCap: { value: 32, source: "config" },
  });
});

test("inventory above demand refuses the replacement as speculative and dispatches nothing", async () => {
  const exit = {
    ip: "203.0.113.50",
    relayHost: "server1.test",
    port: 1080,
    depth: 0,
    via: [],
    country: "US",
    city: null,
    slot: "slot-b",
    bucket: null,
    live: true,
    probeOk: true,
    probeExpiresAt: NOW + 60 * MINUTE,
    firstSeen: NOW - MINUTE,
    lastSeen: NOW,
  };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-b", "slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-b": holdingSlot("slot-b", { gateway: { host: "gw.test", port: 1080 } }),
        "slot-a": lostSlot("slot-a"),
      },
      desired: {
        "slot-b": { state: "running", updatedAt: NOW },
        "slot-a": { state: "running", updatedAt: NOW },
      },
      exits: { "203.0.113.50:1080": exit },
    }),
    [runnerSocketFor("slot-b")],
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const stub = stubDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }

  assert.deepEqual(stub.calls, [], "a speculative spawn never reaches GitHub");
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.spawnDecision?.outcome, "refused");
  assert.equal(slot?.spawnDecision?.reason, "speculative-spawn-refused");
  assert.equal(slot?.spawnDecision?.inventory, 1);
  assert.equal(slot?.spawnDecision?.demand, 0);
});

test("scaling beyond the baseline without fresh yield is refused by name", async () => {
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a", "slot-b", "slot-c"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": holdingSlot("slot-a"),
        "slot-b": holdingSlot("slot-b"),
        "slot-c": lostSlot("slot-c"),
      },
      desired: {
        "slot-a": { state: "running", updatedAt: NOW },
        "slot-b": { state: "running", updatedAt: NOW },
        "slot-c": { state: "running", updatedAt: NOW },
      },
    }),
    [runnerSocketFor("slot-a"), runnerSocketFor("slot-b")],
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const stub = stubDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }

  assert.deepEqual(stub.calls, []);
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-c");
  assert.equal(slot?.spawnDecision?.outcome, "refused");
  assert.equal(slot?.spawnDecision?.reason, "yield-too-low");
  assert.equal(slot?.spawnDecision?.concurrentRunners, 2);
  assert.equal(slot?.spawnDecision?.freshYield?.recentRoots, 0);
  assert.equal(slot?.spawnDecision?.freshYield?.healthy, false);
});

test("scaling beyond the baseline with healthy fresh yield approves and reserves", async () => {
  const observations = [
    ...Array.from({ length: 8 }, () => ({ at: NOW, outcome: "fresh" as const })),
    ...Array.from({ length: 2 }, () => ({ at: NOW, outcome: "duplicate" as const })),
  ];
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a", "slot-b", "slot-c"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": holdingSlot("slot-a"),
        "slot-b": holdingSlot("slot-b"),
        "slot-c": lostSlot("slot-c"),
      },
      desired: {
        "slot-a": { state: "running", updatedAt: NOW },
        "slot-b": { state: "running", updatedAt: NOW },
        "slot-c": { state: "running", updatedAt: NOW },
      },
      rootYieldObservations: observations,
    }),
    [runnerSocketFor("slot-a"), runnerSocketFor("slot-b")],
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const stub = stubDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }

  assert.equal(stub.calls.length, 1, "proven fresh yield lets the third runner dispatch");
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-c");
  assert.equal(slot?.spawnDecision?.outcome, "approved");
  assert.equal(slot?.spawnDecision?.reason, "fresh-yield-healthy");
  assert.deepEqual(slot?.spawnDecision?.freshYield, {
    recentRoots: 10,
    freshIps: 8,
    duplicateIps: 2,
    healthy: true,
    lastFreshAt: NOW,
  });
  assert.equal(slot?.runnerMinutes?.reservedMinutes, 55);
});

test("roots registering fresh and duplicate feed the yield signal the decision shows", async () => {
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a", "slot-b", "slot-c"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": holdingSlot("slot-a"),
        "slot-b": holdingSlot("slot-b"),
        "slot-c": lostSlot("slot-c"),
      },
      desired: {
        "slot-a": { state: "running", updatedAt: NOW },
        "slot-b": { state: "running", updatedAt: NOW },
        "slot-c": { state: "running", updatedAt: NOW },
      },
    }),
    [runnerSocketFor("slot-a"), runnerSocketFor("slot-b")],
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const root = (ip: string, port: number, slot: string) => ({
    ip,
    relayHost: "server1.test",
    port,
    depth: 0,
    via: [],
    country: "US",
    city: null,
    slot,
    bucket: null,
    live: true,
    probeOk: true,
    probeExpiresAt: Date.now() + 60 * MINUTE,
    firstSeen: Date.now(),
    lastSeen: Date.now(),
  });
  await pool.register(root("203.0.113.1", 1, "slot-a") as never);
  await pool.register(root("203.0.113.2", 2, "slot-a") as never);
  await pool.register(root("203.0.113.3", 3, "slot-a") as never);
  await pool.register(root("203.0.113.1", 9, "slot-b") as never);

  const stub = stubDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }

  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-c");
  assert.equal(slot?.spawnDecision?.freshYield?.recentRoots, 4);
  assert.equal(slot?.spawnDecision?.freshYield?.freshIps, 3);
  assert.equal(slot?.spawnDecision?.freshYield?.duplicateIps, 1);
  assert.equal(slot?.spawnDecision?.freshYield?.healthy, true);
  assert.equal(slot?.spawnDecision?.outcome, "approved");
});

test("seven concurrent runners approve the eighth under the default total ceiling", async () => {
  const names = ["slot-a", "slot-b", "slot-c", "slot-d", "slot-e", "slot-f", "slot-g", "slot-h"];
  const observations = [
    ...Array.from({ length: 8 }, () => ({ at: NOW, outcome: "fresh" as const })),
    ...Array.from({ length: 2 }, () => ({ at: NOW, outcome: "duplicate" as const })),
  ];
  const fake = fakeContext(
    storedState({
      config: { slots: names, defaults: defaultPoolConfig(0).defaults, updatedAt: 1 },
      slots: Object.fromEntries([
        ...names.slice(0, 7).map((slot) => [slot, holdingSlot(slot)]),
        ["slot-h", lostSlot("slot-h")],
      ]),
      desired: Object.fromEntries(names.map((slot) => [slot, { state: "running", updatedAt: NOW }])),
      rootYieldObservations: observations,
    }),
    names.slice(0, 7).map(runnerSocketFor),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const stub = stubDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }

  assert.equal(stub.calls.length, 1, "the eighth slot dispatches under the default ceiling");
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-h");
  assert.equal(slot?.spawnDecision?.outcome, "approved");
  assert.equal(slot?.spawnDecision?.reason, "fresh-yield-healthy");
  assert.equal(slot?.spawnDecision?.concurrentRunners, 7);
  assert.equal(slot?.spawnDecision?.maxConcurrentRunners, 8);
});

test("at eight concurrent runners the next spawn is refused at the total ceiling", async () => {
  const names = ["slot-a", "slot-b", "slot-c", "slot-d", "slot-e", "slot-f", "slot-g", "slot-h", "slot-i"];
  const fake = fakeContext(
    storedState({
      config: { slots: names, defaults: defaultPoolConfig(0).defaults, updatedAt: 1 },
      slots: Object.fromEntries([
        ...names.slice(0, 8).map((slot) => [slot, holdingSlot(slot)]),
        ["slot-i", lostSlot("slot-i")],
      ]),
      desired: Object.fromEntries(names.map((slot) => [slot, { state: "running", updatedAt: NOW }])),
    }),
    names.slice(0, 8).map(runnerSocketFor),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const stub = stubDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }

  assert.deepEqual(stub.calls, []);
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-i");
  assert.equal(slot?.spawnDecision?.outcome, "refused");
  assert.equal(slot?.spawnDecision?.reason, "concurrency-cap-reached");
  assert.equal(slot?.spawnDecision?.concurrentRunners, 8);
  assert.equal(slot?.spawnDecision?.maxConcurrentRunners, 8);
});

test("ordinary Tuxler dispatch still refuses low fresh yield under the new ceiling", async () => {
  const names = ["slot-a", "slot-b", "slot-c", "slot-d", "slot-e", "slot-f", "slot-g", "slot-h"];
  const fake = fakeContext(
    storedState({
      config: { slots: names, defaults: defaultPoolConfig(0).defaults, updatedAt: 1 },
      slots: Object.fromEntries([
        ...names.slice(0, 7).map((slot) => [slot, holdingSlot(slot)]),
        ["slot-h", lostSlot("slot-h")],
      ]),
      desired: Object.fromEntries(names.map((slot) => [slot, { state: "running", updatedAt: NOW }])),
    }),
    names.slice(0, 7).map(runnerSocketFor),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const stub = stubDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }

  assert.deepEqual(stub.calls, []);
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-h");
  assert.equal(slot?.spawnDecision?.outcome, "refused");
  assert.equal(slot?.spawnDecision?.reason, "yield-too-low");
});

test("a reserve that would breach the ceiling paces the spawn with the backstop reason", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const fake = fakeContext(
    storedState({
      config: { slots: ["slot-a"], defaults: defaultPoolConfig(0).defaults, updatedAt: 1 },
      slots: { "slot-a": lostSlot("slot-a") },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
      spawnLedger: { day: today, consumedMinutes: 700, reservations: [] },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const stub = stubDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }

  assert.deepEqual(stub.calls, [], "the paced spawn never reaches GitHub");
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.spawnDecision?.outcome, "paced");
  assert.equal(slot?.spawnDecision?.reason, "runner-minutes-backstop");
  assert.deepEqual(slot?.runnerMinutes, {
    consumedMinutes: 700,
    reservedMinutes: 0,
    ceilingMinutes: 720,
    headroomMinutes: 20,
  });
});

test("a finishing cycle reconciles to actual minutes, and its pool replacement faces the backstop", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const runner = runnerSocketFor("slot-a");
  const fake = fakeContext(
    storedState({
      config: { slots: ["slot-a"], defaults: defaultPoolConfig(0).defaults, updatedAt: 1 },
      slots: { "slot-a": holdingSlot("slot-a") },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
      // A zero-yield cycle (no exits ever registered) dispatched ten minutes ago.
      spawnLedger: {
        day: today,
        consumedMinutes: 700,
        reservations: [
          { slot: "slot-a", reservedMinutes: 55, dispatchedAt: Date.now() - 10 * MINUTE + 5_000 },
        ],
      },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  await pool.webSocketClose(runner as unknown as WebSocket);
  const finished = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.deepEqual(
    finished?.runnerMinutes,
    {
      consumedMinutes: 700,
      reservedMinutes: 55,
      ceilingMinutes: 720,
      headroomMinutes: 0,
    },
    "the close alone settles nothing: only a replacement dispatch proves the cycle finished",
  );

  runner.closed = true;
  const stub = stubDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }
  assert.deepEqual(stub.calls, [], "the self-recycle replacement is paced by the same backstop");
  const replaced = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(replaced?.spawnDecision?.outcome, "paced");
  assert.equal(replaced?.spawnDecision?.reason, "runner-minutes-backstop");
});

test("a replacement dispatch reconciles the finished cycle before reserving, so actuals face the backstop", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const runner = runnerSocketFor("slot-a");
  const fake = fakeContext(
    storedState({
      config: { slots: ["slot-a"], defaults: defaultPoolConfig(0).defaults, updatedAt: 1 },
      slots: { "slot-a": holdingSlot("slot-a") },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
      spawnLedger: {
        day: today,
        consumedMinutes: 655,
        reservations: [
          { slot: "slot-a", reservedMinutes: 55, dispatchedAt: Date.now() - 10 * MINUTE + 5_000 },
        ],
      },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();
  await pool.webSocketClose(runner as unknown as WebSocket);
  runner.closed = true;

  const stub = stubDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }
  // Projected: 655 + 10 actual = 665 consumed, + 55 new reserve = 720 exactly.
  assert.equal(stub.calls.length, 1, "the replacement fits exactly once the finished cycle reconciles");
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.deepEqual(slot?.runnerMinutes, {
    consumedMinutes: 665,
    reservedMinutes: 55,
    ceilingMinutes: 720,
    headroomMinutes: 0,
  });
});

test("a transient socket close does not settle the reservation; the channel reconnects the same cycle", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const runner = runnerSocketFor("slot-a");
  const fake = fakeContext(
    storedState({
      config: { slots: ["slot-a"], defaults: defaultPoolConfig(0).defaults, updatedAt: 1 },
      slots: { "slot-a": holdingSlot("slot-a") },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
      spawnLedger: {
        day: today,
        consumedMinutes: 700,
        reservations: [
          { slot: "slot-a", reservedMinutes: 55, dispatchedAt: Date.now() - 10 * MINUTE + 5_000 },
        ],
      },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  await pool.webSocketClose(runner as unknown as WebSocket);
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.deepEqual(
    slot?.runnerMinutes,
    {
      consumedMinutes: 700,
      reservedMinutes: 55,
      ceilingMinutes: 720,
      headroomMinutes: 0,
    },
    "a holding slot's socket close is a transient channel drop, not a finished cycle",
  );
});

test("an owner close after the slot is draining settles the reservation to actual minutes", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const runner = runnerSocketFor("slot-a");
  const fake = fakeContext(
    storedState({
      config: { slots: ["slot-a"], defaults: defaultPoolConfig(0).defaults, updatedAt: 1 },
      slots: { "slot-a": holdingSlot("slot-a", { runtime: "draining" }) },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
      spawnLedger: {
        day: today,
        consumedMinutes: 700,
        reservations: [
          { slot: "slot-a", reservedMinutes: 55, dispatchedAt: Date.now() - 10 * MINUTE + 5_000 },
        ],
      },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  await pool.webSocketClose(runner as unknown as WebSocket);
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.deepEqual(slot?.runnerMinutes, {
    consumedMinutes: 710,
    reservedMinutes: 0,
    ceilingMinutes: 720,
    headroomMinutes: 10,
  });
});

test("a fresh day with a configured ceiling shows a real zero quota view, not a blank", async () => {
  const fake = fakeContext(
    storedState({
      config: { slots: ["slot-a"], defaults: defaultPoolConfig(0).defaults, updatedAt: 1 },
      slots: { "slot-a": lostSlot("slot-a") },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.deepEqual(slot?.runnerMinutes, {
    consumedMinutes: 0,
    reservedMinutes: 0,
    ceilingMinutes: 720,
    headroomMinutes: 720,
  });
});

test("a dispatch under a 180-minute hold reserves the derived 205 minutes at the pool gate", async () => {
  const defaults = { ...defaultPoolConfig(0).defaults, holdMinutes: 180 };
  const fake = fakeContext(
    storedState({
      config: { slots: ["slot-a"], defaults, updatedAt: 1 },
      slots: { "slot-a": lostSlot("slot-a") },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();
  const stub = stubDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }
  assert.equal(stub.calls.length, 1);
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.runnerMinutes?.reservedMinutes, 205);
  assert.equal(slot?.runnerMinutes?.headroomMinutes, 515);
});

test("a stored legacy one-slot default config loads raised to the two-slot baseline", async () => {
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-0"],
        defaults: { country: "US", roots: 10, branch: 10, holdMinutes: 30, maxCycles: 500 },
        updatedAt: 7,
      },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  assert.deepEqual(pool.config().slots, ["slot-0", "slot-1"]);
});

test("a customized stored one-slot config loads unchanged", async () => {
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-0"],
        defaults: { country: "DE", roots: 10, branch: 10, holdMinutes: 30, maxCycles: 500 },
        updatedAt: 7,
      },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  assert.deepEqual(pool.config().slots, ["slot-0"]);
  assert.equal(pool.config().defaults.country, "DE");
});

test("an IP that expired and re-registers inside the yield window counts as a duplicate", async () => {
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a", "slot-b"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": holdingSlot("slot-a"),
        "slot-b": holdingSlot("slot-b"),
      },
      desired: {
        "slot-a": { state: "running", updatedAt: NOW },
        "slot-b": { state: "running", updatedAt: NOW },
      },
    }),
    [runnerSocketFor("slot-a"), runnerSocketFor("slot-b")],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const root = (ip: string, port: number, slot: string) => ({
    ip,
    relayHost: "server1.test",
    port,
    depth: 0,
    via: [],
    country: "US",
    city: null,
    slot,
    bucket: null,
    live: true,
    probeOk: true,
    probeExpiresAt: Date.now() + 60 * MINUTE,
    firstSeen: Date.now(),
    lastSeen: Date.now(),
  });
  await pool.register(root("203.0.113.77", 1, "slot-a") as never);
  await pool.unregister({ ip: "203.0.113.77", port: 1, slot: "slot-a" });
  await pool.register(root("203.0.113.77", 9, "slot-b") as never);
  const observations = (fake.state().rootYieldObservations ?? []) as Array<{ outcome: string }>;
  assert.equal(observations.at(-1)?.outcome, "duplicate");
});

test("an IP re-registering after the yield window counts as fresh again", async () => {
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: { "slot-a": holdingSlot("slot-a") },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
      recentRootIps: [{ ip: "203.0.113.78", at: Date.now() - 31 * MINUTE }],
    }),
    [runnerSocketFor("slot-a")],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.register({
    ip: "203.0.113.78",
    relayHost: "server1.test",
    port: 3,
    depth: 0,
    via: [],
    country: "US",
    city: null,
    slot: "slot-a",
    bucket: null,
    live: true,
    probeOk: true,
    probeExpiresAt: Date.now() + 60 * MINUTE,
    firstSeen: Date.now(),
    lastSeen: Date.now(),
  } as never);
  const observations = (fake.state().rootYieldObservations ?? []) as Array<{ outcome: string }>;
  assert.equal(observations.at(-1)?.outcome, "fresh");
});

test("the pool arms its replacement check within a named interval shorter than the old cron", async () => {
  const fake = fakeContext(storedState());
  new PoolObject(fake.ctx, env as never);
  await settle();

  const next = fake.alarms().at(-1) ?? 0;
  assert.ok(next > 0, "the pool always has a next wake-up");
  assert.ok(next - Date.now() <= RECONCILE_MS, "the wake-up is at most one interval away");
  assert.ok(RECONCILE_MS < 10 * MINUTE, "the interval is shorter than the old ten-minute cron");
});

test("a later alarm arming never defers an already-armed earlier alarm", async () => {
  const fake = fakeContext(storedState());
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const armed = fake.alarms().at(-1) ?? 0;
  assert.ok(armed > Date.now(), "the pool armed a wake-up");

  // A heartbeat-style persist at a later wall-clock time recomputes its
  // target from `now`; the earlier armed wake-up must survive it instead
  // of being pushed a full interval forward on every persist.
  await pause(20);
  await pool.alarm();
  assert.equal(fake.alarms().at(-1), armed);
});

test("a refused start leaves desired and runtime untouched", async () => {
  const runner = fakeSocket({ role: "runner", slot: "slot-a", runId: "run-1" });
  const fake = fakeContext(
    storedState({
      slots: {
        "slot-a": storedView("slot-a", {
          runtime: "holding",
          connected: true,
        }),
      },
      desired: { "slot-a": { state: "stopped", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const before = fake.state().slots as Record<string, { runtime: string; runtimeSince: number }>;
  const beforeDesired = (fake.state().desired as Record<string, { state: string; updatedAt: number }>)[
    "slot-a"
  ];
  const command = await pool.command({ action: "start", slot: "slot-a" }, "ui");

  assert.equal(command.status, "failed");
  assert.equal(command.result, "slot is already connected");
  assert.deepEqual(
    (fake.state().desired as Record<string, { state: string; updatedAt: number }>)["slot-a"],
    beforeDesired,
  );
  assert.equal(
    (fake.state().slots as Record<string, { runtime: string }>)["slot-a"]?.runtime,
    "holding",
  );
  assert.equal(
    (fake.state().slots as Record<string, { runtimeSince: number }>)["slot-a"]?.runtimeSince,
    before["slot-a"]?.runtimeSince,
  );
  assert.equal((fake.state().commands as CommandRecord[]).length, 1);
});

test("a refused dispatch names the status, the likely cause and GitHub's reason", async () => {
  const dispatchEnv = {
    ...env,
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_API_BASE: "https://github.test",
  };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-dispatch"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
    }),
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();

  const originalFetch = globalThis.fetch;
  const respond = (status: number, body: string): void => {
    globalThis.fetch = (async () => new Response(body, { status })) as typeof fetch;
  };

  try {
    respond(403, JSON.stringify({ message: "Repository access blocked" }));
    const refused = await pool.command({ action: "start", slot: "slot-dispatch" }, "ui");
    assert.equal(refused.status, "failed");
    assert.match(refused.result ?? "", /dispatch failed \(403\)/);
    assert.match(refused.result ?? "", /suspended or the token lacks repository access/);
    assert.match(refused.result ?? "", /Repository access blocked/);

    // The refusal clears the awaiting window immediately: intent stays
    // running, but no 600s deadline holds the slot, so the next alarm
    // retries the dispatch instead of waiting the window out.
    const refusedSlot = pool.snapshot().slots.find((slot) => slot.slot === "slot-dispatch");
    assert.equal(refusedSlot?.runtime, "lost");
    assert.equal(refusedSlot?.runtimeDeadlineAt, null);
    assert.equal(refusedSlot?.desired, "running");

    let dispatchPosts = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/dispatches")) {
        dispatchPosts += 1;
        return new Response(JSON.stringify({ message: "Repository access blocked" }), {
          status: 403,
        });
      }
      return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 });
    }) as typeof fetch;
    await pool.alarm();
    assert.equal(dispatchPosts, 1, "the next alarm re-posts the dispatch");
    const retriedSlot = pool.snapshot().slots.find((slot) => slot.slot === "slot-dispatch");
    assert.equal(retriedSlot?.runtime, "lost");
    assert.equal(retriedSlot?.runtimeDeadlineAt, null);

    respond(404, "");
    const missing = await pool.command({ action: "start", slot: "slot-dispatch" }, "ui");
    assert.equal(missing.status, "failed");
    assert.match(missing.result ?? "", /dispatch failed \(404\)/);
    assert.match(missing.result ?? "", /repository or workflow not found/);
    assert.equal(
      pool.snapshot().slots.find((slot) => slot.slot === "slot-dispatch")?.runtime,
      "lost",
    );

    globalThis.fetch = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    const thrown = await pool.command({ action: "start", slot: "slot-dispatch" }, "ui");
    assert.equal(thrown.status, "failed");
    assert.match(thrown.result ?? "", /dispatch failed \(network down\)/);
    const thrownSlot = pool.snapshot().slots.find((slot) => slot.slot === "slot-dispatch");
    assert.equal(thrownSlot?.runtime, "lost");
    assert.equal(thrownSlot?.runtimeDeadlineAt, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function registerRequest(record: Record<string, unknown>): Request {
  return new Request("https://pool/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ record }),
  });
}

const baseRecord = (over: Record<string, unknown>): Record<string, unknown> => ({
  ip: "198.51.100.10",
  relayHost: "server53.ipsharkk.com",
  port: 30_010,
  depth: 0,
  city: "Berlin",
  bucket: "203.0.113.9",
  firstSeen: NOW,
  lastSeen: NOW,
  ...over,
});

test("a US slot refuses a DE relay claim, registry country or probe and stores nothing", async () => {
  const cases: Array<Record<string, unknown> & { label: RegExp }> = [
    { country: "DE", label: /relay country DE does not match requested US/ },
    {
      country: "Germany",
      relayCountryIso: "DE",
      label: /relay country DE does not match requested US/,
    },
    {
      country: "US",
      registryCountry: "DE",
      label: /registry country DE does not match requested US/,
    },
    {
      country: "US",
      registryCountry: "US",
      probeOk: true,
      probedCountry: "DE",
      probeExpiresAt: NOW + MINUTE,
      label: /probe country DE does not match requested US/,
    },
  ];

  for (const { label, ...evidence } of cases) {
    const fake = fakeContext(
      storedState({ slots: { "slot-us": storedView("slot-us", { country: "US" }) } }),
    );
    const pool = new PoolObject(fake.ctx, env as never);
    await settle();

    const response = await pool.fetch(
      registerRequest(baseRecord({ slot: "slot-us", ...evidence })),
    );

    assert.equal(response.status, 400, `${label} must be refused`);
    const body = (await response.json()) as { error?: string };
    assert.match(body.error ?? "", label);
    assert.deepEqual(pool.snapshot().exits, [], "a refused record is stored nowhere");
    assert.deepEqual(await pool.list(), []);
  }
});

test("a US record with a display country and a US relay ISO is accepted and live", async () => {
  const fake = fakeContext(
    storedState({ slots: { "slot-us": storedView("slot-us", { country: "US" }) } }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const response = await pool.fetch(
    registerRequest(
      baseRecord({
        slot: "slot-us",
        requestedCountry: "US",
        country: "United States",
        relayCountryIso: "US",
        registryCountry: "US",
        probedCountry: "US",
        probedIp: "198.51.100.10",
        probeOk: true,
        probeExpiresAt: NOW + 2 * MINUTE,
        live: false,
      }),
    ),
  );

  assert.equal(response.status, 200);
  const [stored] = pool.snapshot().exits;
  assert.equal(stored?.country, "United States", "the full display name is preserved");
  assert.equal(stored?.relayCountryIso, "US");
  assert.equal(stored?.live, true);
});

test("a full display name without an ISO is not refused for the name alone", async () => {
  const fake = fakeContext(
    storedState({ slots: { "slot-us": storedView("slot-us", { country: "US" }) } }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const response = await pool.fetch(
    registerRequest(
      baseRecord({
        slot: "slot-us",
        requestedCountry: "US",
        country: "Germany",
        probeOk: false,
      }),
    ),
  );

  assert.equal(response.status, 200);
  const [stored] = pool.snapshot().exits;
  assert.equal(stored?.country, "Germany");
  assert.equal(stored?.relayCountryIso, null);
  assert.equal(stored?.live, false, "an unverified exit is accepted but not live");
});

test("an any slot accepts a DE record but leaves it unverified", async () => {
  const fake = fakeContext(
    storedState({ slots: { "slot-any": storedView("slot-any", { country: "any" }) } }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const response = await pool.fetch(
    registerRequest(
      baseRecord({
        slot: "slot-any",
        country: "DE",
        registryCountry: "DE",
        live: true,
        probeOk: false,
      }),
    ),
  );

  assert.equal(response.status, 200);
  const body = (await response.json()) as { status?: string };
  assert.equal(body.status, "kept");
  const [stored] = pool.snapshot().exits;
  assert.equal(stored?.country, "DE");
  assert.equal(stored?.probeOk, false);
  assert.equal(stored?.live, false, "a writer's live flag is not trusted");
});

test("live comes from a fresh passing probe, not the stored flag", async () => {
  const fake = fakeContext(
    storedState({ slots: { "slot-us": storedView("slot-us", { country: "US" }) } }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.fetch(
    registerRequest(
      baseRecord({
        ip: "198.51.100.20",
        port: 30_020,
        slot: "slot-us",
        country: "US",
        registryCountry: "US",
        probedCountry: "US",
        probeOk: true,
        probeExpiresAt: NOW + 2 * MINUTE,
        live: false,
      }),
    ),
  );
  await pool.fetch(
    registerRequest(
      baseRecord({
        ip: "198.51.100.21",
        port: 30_021,
        slot: "slot-us",
        country: "US",
        registryCountry: "US",
        probedCountry: "US",
        probeOk: true,
        probeExpiresAt: NOW - 1,
        live: true,
      }),
    ),
  );

  const exits = pool.snapshot().exits;
  assert.equal(exits.find((record) => record.ip === "198.51.100.20")?.live, true);
  assert.equal(
    exits.find((record) => record.ip === "198.51.100.21")?.live,
    false,
    "an expired probe is not live even when the writer said it was",
  );
});

test("an expired probe cannot win a duplicate", async () => {
  const fake = fakeContext(undefined);
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const expired = await pool.register({
    ip: "198.51.100.22",
    relayHost: "server53.ipsharkk.com",
    port: 30_022,
    depth: 0,
    country: "US",
    city: null,
    slot: "slot-old",
    source: "tuxler",
    bucket: "203.0.113.9",
    live: true,
    probeOk: true,
    probeExpiresAt: NOW - 1,
    firstSeen: 1_000,
    lastSeen: NOW,
  });
  assert.equal(expired.status, "kept");

  const fresh = await pool.register({
    ip: "198.51.100.22",
    relayHost: "server53.ipsharkk.com",
    port: 30_023,
    depth: 0,
    country: "US",
    city: null,
    slot: "slot-new",
    source: "tuxler",
    bucket: "203.0.113.9",
    live: false,
    probeOk: true,
    probeExpiresAt: NOW + 2 * MINUTE,
    firstSeen: 2_000,
    lastSeen: NOW,
  });

  assert.equal(fresh.status, "kept", "the fresh probe outranks the older expired one");
  assert.deepEqual(
    pool.snapshot().exits.map((record) => record.slot),
    ["slot-new"],
  );
});

test("a heartbeat refreshes lastSeen but never an expired probe", async () => {
  const expiredRecord = {
    ...baseRecord({
      ip: "198.51.100.30",
      port: 30_030,
      slot: "slot-hb",
      country: "US",
      lastSeen: NOW - MINUTE,
    }),
    live: true,
    probeOk: true,
    probeExpiresAt: NOW - 1,
  };
  const fake = fakeContext(
    storedState({
      exits: { "198.51.100.30:30030": expiredRecord },
      slots: { "slot-hb": storedView("slot-hb", { country: "US" }) },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.heartbeat("slot-hb");

  const stored = (fake.state().exits as Record<string, Record<string, unknown>>)[
    "198.51.100.30:30030"
  ];
  assert.equal(stored?.live, false);
  assert.equal(pool.snapshot().exits[0]?.live, false);
  assert.ok(
    typeof stored?.lastSeen === "number" && (stored.lastSeen as number) >= NOW,
    "the heartbeat still refreshes lastSeen",
  );
});

test("an old record with no probe fields loads unverified", async () => {
  const fake = fakeContext(
    storedState({
      exits: {
        "198.51.100.40:30040": {
          ip: "198.51.100.40",
          port: 30_040,
          country: "US",
          city: "Springfield",
          slot: "slot-old",
          bucket: "203.0.113.9",
          live: true,
          firstSeen: NOW - MINUTE,
          lastSeen: NOW,
        },
      },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const [stored] = pool.snapshot().exits;
  assert.equal(stored?.live, false);
  assert.equal(stored?.probeOk, false);
  assert.equal(stored?.requestedCountry, null);
  assert.equal(stored?.relayCountryIso, null);
  assert.equal((await pool.list())[0]?.live, false);
});

test("the snapshot reports schema 10", () => {
  const fake = fakeContext(undefined);
  const pool = new PoolObject(fake.ctx, env as never);
  assert.equal(pool.snapshot().schema, 10);
});

test("a legacy stored document loads defaults for every schema 10 field", async () => {
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-legacy"],
        defaults: { country: "DE", roots: 10, branch: 10, holdMinutes: 30, maxCycles: 500 },
        updatedAt: 7,
      },
      slots: { "slot-legacy": storedView("slot-legacy") },
      desired: { "slot-legacy": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const snapshot = pool.snapshot();
  assert.equal(snapshot.schema, 10);
  assert.equal(snapshot.config.defaults.autoSpawnEnabled, true);
  assert.equal(snapshot.config.defaults.maxTotalSlots, 8);
  assert.equal(snapshot.config.defaults.vpnTunnelCap, 32);
  assert.deepEqual(snapshot.effectiveDefaults, {
    autoSpawnEnabled: { value: true, source: "default" },
    maxTotalSlots: { value: 8, source: "default" },
    vpnTunnelCap: { value: 32, source: "default" },
  });
  const slot = snapshot.slots.find((entry) => entry.slot === "slot-legacy");
  assert.equal(slot?.auto, false);
  assert.equal(slot?.retiring, false);
  assert.equal(slot?.egressProxyKey, null);
  assert.deepEqual(slot?.tunnelHealth, {
    egressNode: null,
    activeUsExitTunnels: 0,
    lastRefreshAt: null,
    onlineUsNodes: 0,
    cap: 32,
    usExitCapacity: 31,
    status: null,
    skip: null,
    lastFailure: null,
    stale: true,
  });
  assert.equal(slot?.autoSpawnDecision?.reason, "auto-spawn-seed-missing");
  assert.deepEqual(snapshot.proxyHealth.bySource?.vpngate, {
    live: 0,
    averageLifetimeMs: null,
    lifetimeSamples: 0,
  });
});

test("register refuses a record without a relay host and stores nothing", async () => {
  const missing = baseRecord({ slot: "slot-a", depth: 0 });
  delete missing.relayHost;
  const cases: Array<Record<string, unknown>> = [
    missing,
    baseRecord({ slot: "slot-a", depth: 0, relayHost: "" }),
    baseRecord({ slot: "slot-a", depth: 0, relayHost: 42 }),
  ];
  for (const record of cases) {
    const fake = fakeContext(undefined);
    const pool = new PoolObject(fake.ctx, env as never);
    await settle();

    const response = await pool.fetch(registerRequest(record));

    assert.equal(response.status, 400, `${JSON.stringify(record.relayHost)} must be refused`);
    const body = (await response.json()) as { error?: string };
    assert.match(body.error ?? "", /^record\.relayHost required$/);
    assert.deepEqual(pool.snapshot().exits, [], "a refused record is stored nowhere");
    assert.deepEqual(await pool.list(), []);
  }
});

test("register refuses a missing, negative or non-integer depth and stores nothing", async () => {
  const cases: Array<Record<string, unknown>> = [
    {},
    { depth: -1 },
    { depth: 1.5 },
    { depth: null },
    { depth: "0" },
  ];
  for (const over of cases) {
    const fake = fakeContext(undefined);
    const pool = new PoolObject(fake.ctx, env as never);
    await settle();

    const record = baseRecord({
      slot: "slot-a",
      relayHost: "server53.ipsharkk.com",
      depth: 0,
      ...over,
    });
    if (!("depth" in over)) delete record.depth;
    const response = await pool.fetch(registerRequest(record));

    assert.equal(response.status, 400, `depth ${JSON.stringify(over)} must be refused`);
    const body = (await response.json()) as { error?: string };
    assert.match(body.error ?? "", /^record\.depth must be a non-negative integer$/);
    assert.deepEqual(pool.snapshot().exits, [], "a refused record is stored nowhere");
  }
});

test("an accepted record stores its relay host, depth and via chain unchanged", async () => {
  const fake = fakeContext(undefined);
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const via = [{ relayHost: "server53.ipsharkk.com", port: 30_000, ip: "198.51.100.9" }];
  const response = await pool.fetch(
    registerRequest(
      baseRecord({
        slot: "slot-a",
        relayHost: "server53.ipsharkk.com",
        depth: 1,
        via,
        probeOk: false,
      }),
    ),
  );

  assert.equal(response.status, 200);
  const [stored] = pool.snapshot().exits;
  assert.equal(stored?.relayHost, "server53.ipsharkk.com");
  assert.equal(stored?.depth, 1);
  assert.deepEqual(stored?.via, via);
  const [listed] = await pool.list();
  assert.equal(listed?.relayHost, "server53.ipsharkk.com");
  assert.equal(listed?.depth, 1);
  assert.deepEqual(listed?.via, via);
});

test("register refuses a child without a via chain and stores nothing", async () => {
  for (const via of [undefined, [], [{ relayHost: "", port: 1, ip: "198.51.100.9" }]]) {
    const fake = fakeContext(undefined);
    const pool = new PoolObject(fake.ctx, env as never);
    await settle();

    const response = await pool.fetch(
      registerRequest(baseRecord({ slot: "slot-a", depth: 1, ...(via === undefined ? {} : { via }) })),
    );

    assert.equal(response.status, 400);
    const body = (await response.json()) as { error?: string };
    assert.match(body.error ?? "", /^record\.via required for a child exit$/);
    assert.deepEqual(pool.snapshot().exits, [], "a refused record is stored nowhere");
  }
});

test("a child with a via chain is dialable and live on a fresh probe", async () => {
  const fake = fakeContext(undefined);
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const response = await pool.fetch(
    registerRequest(
      baseRecord({
        slot: "slot-a",
        ip: "198.51.100.11",
        port: 30_011,
        depth: 1,
        via: [{ relayHost: "server53.ipsharkk.com", port: 30_010, ip: "198.51.100.10" }],
        probeOk: true,
        lastProbeAt: NOW,
        probeExpiresAt: NOW + MINUTE,
        live: false,
      }),
    ),
  );

  assert.equal(response.status, 200);
  assert.equal(pool.snapshot().exits[0]?.live, true);
});

test("a stored record with no relay host or depth loads with nulls and is not live", async () => {
  const fake = fakeContext(
    storedState({
      exits: {
        "198.51.100.41:30041": {
          ip: "198.51.100.41",
          port: 30_041,
          country: "United States",
          city: "Springfield",
          slot: "slot-old",
          bucket: "203.0.113.9",
          live: true,
          probeOk: true,
          probeExpiresAt: NOW + MINUTE,
          firstSeen: NOW - MINUTE,
          lastSeen: NOW,
        },
      },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const [stored] = pool.snapshot().exits;
  assert.equal(stored?.relayHost, null);
  assert.equal(stored?.depth, null);
  assert.equal(stored?.probeOk, false, "an undialable record has no usable probe evidence");
  assert.equal(
    stored?.live,
    false,
    "a record that cannot be dialled must not be listed as usable",
  );
  assert.equal((await pool.list())[0]?.live, false);
});

test("a fresh depth-0 probe record is live and keeps its relay host and depth", async () => {
  const fake = fakeContext(undefined);
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const response = await pool.fetch(
    registerRequest(
      baseRecord({
        slot: "slot-a",
        relayHost: "server53.ipsharkk.com",
        depth: 0,
        probeOk: true,
        probeExpiresAt: NOW + 2 * MINUTE,
        live: false,
      }),
    ),
  );

  assert.equal(response.status, 200);
  const [stored] = pool.snapshot().exits;
  assert.equal(stored?.live, true);
  assert.equal(stored?.relayHost, "server53.ipsharkk.com");
  assert.equal(stored?.depth, 0);
});

// ---------------------------------------------------------------------------
// The Gateway address (ticket 02).
// ---------------------------------------------------------------------------

function runnerSocket(slot: string): FakeSocket {
  return fakeSocket({ role: "runner", slot, runId: null, socketId: `socket-${slot}` });
}

function report(slot: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    slot,
    bucket: "203.0.113.9",
    country: "US",
    phase: "holding",
    leasable: 2,
    uniqueIps: 2,
    changesSpent: 1,
    allowance: 50,
    runId: "run-1",
    ...over,
  };
}

test("a report carries the gateway onto the slot and into the snapshot", async () => {
  const runner = runnerSocket("slot-a");
  const fake = fakeContext(
    storedState({
      slots: { "slot-a": storedView("slot-a", { ownerSocketId: "socket-slot-a" }) },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", { gateway: { host: "127.0.0.1", port: 41_000 } }),
    }),
  );

  assert.deepEqual(pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.gateway, {
    host: "127.0.0.1",
    port: 41_000,
  });
  assert.equal(
    runner.sent.some((raw) => (JSON.parse(raw) as { type: string }).type === "error"),
    false,
    "a report with a gateway is accepted",
  );
});

test("a report carries VPN Gate tunnel health into the snapshot as fresh", async () => {
  const runner = runnerSocket("slot-a");
  const fake = fakeContext(
    storedState({
      slots: { "slot-a": storedView("slot-a", { ownerSocketId: "socket-slot-a" }) },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const refreshedAt = Date.now();

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        tunnelHealth: {
          egressNode: "vpngate:egress.opengw.net",
          activeUsExitTunnels: 2,
          lastRefreshAt: refreshedAt,
          onlineUsNodes: 7,
        },
      }),
    }),
  );

  assert.deepEqual(pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.tunnelHealth, {
    egressNode: "vpngate:egress.opengw.net",
    activeUsExitTunnels: 2,
    lastRefreshAt: refreshedAt,
    onlineUsNodes: 7,
    cap: 32,
    usExitCapacity: 31,
    status: null,
    skip: null,
    lastFailure: null,
    stale: false,
  });
});

test("a report carries tunnel cap, status, skip and last failure into the snapshot", async () => {
  const runner = runnerSocket("slot-a");
  const fake = fakeContext(
    storedState({
      slots: { "slot-a": storedView("slot-a", { ownerSocketId: "socket-slot-a" }) },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const refreshedAt = Date.now();
  const failedAt = refreshedAt - 5_000;

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        tunnelHealth: {
          egressNode: "vpngate:egress.opengw.net",
          activeUsExitTunnels: 1,
          lastRefreshAt: refreshedAt,
          onlineUsNodes: 9,
          cap: 16,
          usExitCapacity: 15,
          status: {
            active: 2,
            usExits: 1,
            stopped: false,
            egress: {
              identity: "vpngate:egress.opengw.net",
              state: "ready",
              detail: null,
            },
            cleanup: { state: "done", at: failedAt, detail: "stopped 1 tunnel(s)" },
          },
          skip: null,
          lastFailure: {
            identity: "vpngate:dead.opengw.net",
            reason: "openvpn-exited",
            detail: "openvpn exit 1",
            at: failedAt,
          },
        },
      }),
    }),
  );

  assert.deepEqual(pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.tunnelHealth, {
    egressNode: "vpngate:egress.opengw.net",
    activeUsExitTunnels: 1,
    lastRefreshAt: refreshedAt,
    onlineUsNodes: 9,
    cap: 16,
    usExitCapacity: 15,
    status: {
      active: 2,
      usExits: 1,
      stopped: false,
      egress: {
        identity: "vpngate:egress.opengw.net",
        state: "ready",
        detail: null,
      },
      cleanup: { state: "done", at: failedAt, detail: "stopped 1 tunnel(s)" },
    },
    skip: null,
    lastFailure: {
      identity: "vpngate:dead.opengw.net",
      reason: "openvpn-exited",
      detail: "openvpn exit 1",
      at: failedAt,
    },
    stale: false,
  });
});

test("a legacy stored slot view loads default tunnel health and an old report reads stale", async () => {
  const legacy = new PoolObject(
    fakeContext(
      storedState({
        slots: { "slot-legacy": storedView("slot-legacy") },
        desired: { "slot-legacy": { state: "running", updatedAt: NOW } },
      }),
    ).ctx,
    env as never,
  );
  await settle();
  assert.deepEqual(
    legacy.snapshot().slots.find((slot) => slot.slot === "slot-legacy")?.tunnelHealth,
    {
      egressNode: null,
      activeUsExitTunnels: 0,
      lastRefreshAt: null,
      onlineUsNodes: 0,
      cap: 32,
      usExitCapacity: 31,
      status: null,
      skip: null,
      lastFailure: null,
      stale: true,
    },
    "an older stored view loads defaults and never reads as fresh",
  );

  const oldHealth = {
    egressNode: "vpngate:old.opengw.net",
    activeUsExitTunnels: 3,
    lastRefreshAt: NOW - 6 * MINUTE,
    onlineUsNodes: 9,
  };
  const staleReport = new PoolObject(
    fakeContext(
      storedState({
        slots: {
          "slot-old": storedView("slot-old", {
            lastSeen: NOW - 6 * MINUTE,
            tunnelHealth: oldHealth,
          }),
          "slot-old-refresh": storedView("slot-old-refresh", {
            lastSeen: NOW,
            tunnelHealth: oldHealth,
          }),
        },
        desired: {
          "slot-old": { state: "running", updatedAt: NOW },
          "slot-old-refresh": { state: "running", updatedAt: NOW },
        },
      }),
    ).ctx,
    env as never,
  );
  await settle();
  const snapshot = staleReport.snapshot();
  const oldExpected = {
    ...oldHealth,
    cap: 32,
    usExitCapacity: 31,
    status: null,
    skip: null,
    lastFailure: null,
    stale: true,
  };
  assert.deepEqual(
    snapshot.slots.find((slot) => slot.slot === "slot-old")?.tunnelHealth,
    oldExpected,
    "a report older than five minutes is stale for scale-up",
  );
  assert.deepEqual(
    snapshot.slots.find((slot) => slot.slot === "slot-old-refresh")?.tunnelHealth,
    oldExpected,
    "an old VPN Gate refresh is stale even when the socket reported recently",
  );
});

test("a report without a gateway is accepted and leaves the address empty", async () => {
  const runner = runnerSocket("slot-a");
  const fake = fakeContext(
    storedState({
      slots: {
        "slot-a": storedView("slot-a", {
          ownerSocketId: "socket-slot-a",
          gateway: { host: "127.0.0.1", port: 41_000 },
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "report", report: report("slot-a") }),
  );

  assert.equal(pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.gateway, null);
  const stored = (fake.state().slots as Record<string, Record<string, unknown>>)["slot-a"];
  assert.equal(stored?.gateway, null);
  assert.equal(
    runner.sent.some((raw) => (JSON.parse(raw) as { type: string }).type === "error"),
    false,
    "the Pool still accepts a report with no gateway",
  );
});

test("a stored runtime view from before the gateway reads no address", async () => {
  const fake = fakeContext(
    storedState({
      slots: { "slot-a": storedView("slot-a") },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  assert.equal(pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.gateway, null);
});

// ---------------------------------------------------------------------------
// The Lease feed (ticket 03).
// ---------------------------------------------------------------------------

function consumerSocket(label: string): FakeSocket {
  return fakeSocket({
    role: "consumer",
    slot: null,
    runId: null,
    socketId: `socket-${label}`,
    consumer: label,
  });
}

function liveRecord(
  over: Record<string, unknown> & Pick<Record<string, unknown>, "ip" | "port" | "slot">,
): Record<string, unknown> {
  return {
    relayHost: "server53.ipsharkk.com",
    depth: 0,
    via: [],
    country: "United States",
    city: null,
    bucket: "203.0.113.9",
    live: true,
    requestedCountry: "US",
    relayCountryIso: "US",
    registryCountry: "US",
    probedCountry: "US",
    probedIp: over.ip,
    probeOk: true,
    lastProbeAt: NOW,
    probeExpiresAt: NOW + MINUTE,
    firstSeen: NOW,
    lastSeen: NOW,
    ...over,
  };
}

function sentLeases(socket: FakeSocket): Lease[] {
  return socket.sent
    .map((raw) => JSON.parse(raw) as { type: string; lease?: Lease })
    .filter((message) => message.type === "lease" && message.lease !== undefined)
    .map((message) => message.lease as Lease);
}

function sentLosses(socket: FakeSocket): Array<{ id: string; reason: LeaseLostReason }> {
  return socket.sent
    .map(
      (raw) =>
        JSON.parse(raw) as { type: string; id?: unknown; reason?: LeaseLostReason },
    )
    .filter(
      (message) =>
        message.type === "lease-lost" &&
        typeof message.id === "string" &&
        message.reason !== undefined,
    )
    .map((message) => ({ id: message.id as string, reason: message.reason as LeaseLostReason }));
}

function leaseFixture(
  consumer: FakeSocket,
  runner: FakeSocket,
  exits: Record<string, Record<string, unknown>>,
  over: Record<string, unknown> = {},
): ReturnType<typeof fakeContext> {
  return fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      exits,
      slots: {
        "slot-a": storedView("slot-a", {
          gateway: { host: "127.0.0.1", port: 41_000 },
          ownerSocketId: "socket-slot-a",
          ...over,
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [consumer, runner],
  );
}

test("a consumer demand receives one signed Lease per live Exit and the snapshot counts them", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
    "198.51.100.2:30002": liveRecord({ ip: "198.51.100.2", port: 30_002, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 2 }),
  );

  const leases = sentLeases(consumer);
  assert.equal(leases.length, 2, "one Lease per live Exit, up to the demand");
  const snapshot = pool.snapshot();
  for (const lease of leases) {
    assert.equal(lease.username, lease.id, "the SOCKS5 username is the Lease id");
    assert.equal(lease.slot, "slot-a");
    assert.deepEqual(lease.gateway, { host: "127.0.0.1", port: 41_000 });
    assert.equal(lease.country, "United States");
    assert.equal("exit" in lease, false, "a Lease never names the relay port");
    // The registry key stays private; the UI snapshot is where it is joined.
    const held = snapshot.leases.find((entry) => entry.id === lease.id);
    assert.equal(held?.exitIp, lease.exitIp);
    assert.equal(
      held?.exit.startsWith(`${lease.exitIp}:`),
      true,
      "the snapshot key names the same egress IP",
    );
    assert.equal(lease.expiresAt - lease.issuedAt, MAX_LEASE_MS);
    const claims = await verifyLeaseToken(env.LEASE_SECRET, lease.password, {
      slot: "slot-a",
      exits: new Set([held?.exit ?? ""]),
      username: lease.username,
    });
    assert.equal(claims?.lease, lease.id, "the token names its Lease");
  }

  const unique = new Set(
    leases.map((lease) => `${lease.gateway.host}:${lease.gateway.port}:${lease.username}`),
  );
  assert.equal(
    unique.size,
    leases.length,
    "two Leases from one Slot are unique under (host, port, username)",
  );

  assert.equal(snapshot.schema, 10);
  assert.equal(snapshot.leases.length, 2);
  assert.equal(snapshot.counts.leased, 2);
  assert.deepEqual(
    snapshot.leases.map((lease) => lease.consumer),
    ["consumer-1", "consumer-1"],
  );
  assert.deepEqual(
    new Set(snapshot.leases.map((lease) => lease.username)),
    new Set(leases.map((lease) => lease.id)),
    "the snapshot keeps each Lease's username",
  );
  assert.equal("password" in (snapshot.leases[0] ?? {}), false, "the token never reaches the snapshot");
});

test("a Lease whose token would exceed the SOCKS5 password limit is not issued and does not crash the pass", async () => {
  const consumer = consumerSocket("consumer-overflow");
  const slot = `slot-${"x".repeat(140)}`;
  const fake = fakeContext(
    storedState({
      exits: {
        "198.51.100.9:30009": liveRecord({ ip: "198.51.100.9", port: 30_009, slot }),
      },
      slots: {
        [slot]: storedView(slot, {
          gateway: { host: "127.0.0.1", port: 41_000 },
          ownerSocketId: `socket-${slot}`,
        }),
      },
      desired: { [slot]: { state: "running", updatedAt: NOW } },
    }),
    [consumer, runnerSocket(slot)],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map((value) => String(value)).join(" "));
  };
  try {
    await pool.webSocketMessage(
      consumer as unknown as WebSocket,
      JSON.stringify({ type: "demand", parallel: 1 }),
    );
  } finally {
    console.error = original;
  }

  assert.deepEqual(sentLeases(consumer), [], "an oversized token is never sent");
  assert.equal(pool.snapshot().counts.leased, 0);
  assert.equal(pool.snapshot().counts.leaseErrors, 1, "the refusal is counted");
  assert.equal(
    logged.some((line) => line.includes(slot) && /lease=[0-9a-f-]{36}/.test(line)),
    true,
    `the pass logs the Slot and the candidate Lease id: ${logged.join("\n")}`,
  );
});

test("without LEASE_SECRET the Pool issues no Leases and logs a configuration error", async () => {
  const consumer = consumerSocket("consumer-no-lease-secret");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, { ...env, LEASE_SECRET: "" } as never);
  await settle();

  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map((value) => String(value)).join(" "));
  };
  try {
    await pool.webSocketMessage(
      consumer as unknown as WebSocket,
      JSON.stringify({ type: "demand", parallel: 1 }),
    );
  } finally {
    console.error = original;
  }

  assert.deepEqual(sentLeases(consumer), [], "no Lease is issued without a signing secret");
  assert.equal(pool.snapshot().counts.leased, 0);
  assert.equal(
    logged.some((line) => line.includes("LEASE_SECRET")),
    true,
    `the configuration error names LEASE_SECRET: ${logged.join("\n")}`,
  );
});

// ---------------------------------------------------------------------------
// Lease issuance order and post-sign races (ticket 12).
// ---------------------------------------------------------------------------

test("a Lease is persisted before it reaches the consumer", async () => {
  const consumer = consumerSocket("consumer-order");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const deliveredAtPersist: number[] = [];
  fake.setOnPut((value) => {
    const stored = value as { leases?: unknown[] };
    if ((stored.leases?.length ?? 0) > 0) {
      deliveredAtPersist.push(sentLeases(consumer).length);
    }
  });

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );

  assert.ok(deliveredAtPersist.length >= 1, "the Lease was persisted");
  assert.equal(
    deliveredAtPersist[0],
    0,
    "the storage write that first carries the Lease happens before the send",
  );
  assert.equal(sentLeases(consumer).length, 1, "the Lease reaches the consumer after the persist");
});

test("a failed Lease send releases it and persists the release", async () => {
  const consumer = consumerSocket("consumer-send-fails");
  consumer.failSend = true;
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const before = fake.puts();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );

  assert.deepEqual(sentLeases(consumer), [], "the consumer never saw the Lease");
  assert.deepEqual(pool.snapshot().leases, [], "a Lease the consumer never saw is released");
  assert.equal(
    (fake.state().leases as unknown[]).length,
    0,
    "the release is what was stored last",
  );
  assert.ok(
    fake.puts() >= before + 2,
    "the persist and the release persist are both recorded",
  );
});

test("a failed persist sends no Lease at all", async () => {
  const consumer = consumerSocket("consumer-persist-fails");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  fake.failNextPersist();

  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map((value) => String(value)).join(" "));
  };
  try {
    await pool.webSocketMessage(
      consumer as unknown as WebSocket,
      JSON.stringify({ type: "demand", parallel: 1 }),
    );
  } finally {
    console.error = original;
  }

  assert.deepEqual(sentLeases(consumer), [], "nothing is sent when the persist fails");
  assert.deepEqual(pool.snapshot().leases, []);
  assert.equal(
    logged.some((line) => line.includes("lease-persist-failed")),
    true,
    "the failed persist is visible in the run log",
  );
});

test("an Exit removed while the token is signed yields no Lease and no stuck reservation", async () => {
  const consumer = consumerSocket("consumer-exit-race");
  const runner = runnerSocket("slot-a");
  const record = liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" });
  const fake = leaseFixture(consumer, runner, { "198.51.100.1:30001": record });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const pending = pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const removed = await pool.unregister({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" });
  assert.equal(removed, true);
  await pending;

  assert.deepEqual(sentLeases(consumer), [], "an Exit removed during signing is not leased");
  assert.deepEqual(pool.snapshot().leases, []);
  assert.equal(pool.snapshot().counts.leased, 0);

  await pool.register(record as never);
  await settle();
  assert.equal(
    sentLeases(consumer).length,
    1,
    "the reservation was released, so the Exit serves the next pass",
  );
});

test("a Slot disconnected while the token is signed yields no Lease and no stuck reservation", async () => {
  const consumer = consumerSocket("consumer-slot-race");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const pending = pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const closing = pool.webSocketClose(runner as unknown as WebSocket);
  // The platform stops listing the socket as soon as its close begins; the
  // handler's own exclusion only covers the handler's own awaits.
  runner.closed = true;
  await closing;
  await pending;

  assert.deepEqual(sentLeases(consumer), [], "a disconnected Slot issues no Lease");
  assert.deepEqual(pool.snapshot().leases, []);

  const reconnected = runnerSocket("slot-a");
  fake.sockets.push(reconnected);
  await pool.webSocketMessage(
    reconnected as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", { gateway: { host: "127.0.0.1", port: 41_000 } }),
    }),
  );
  await settle();
  assert.equal(
    sentLeases(consumer).length,
    1,
    "the reservation was released, so the next pass issues the Lease",
  );
});

test("a Lease that expires and then loses its Slot sends exactly one terminal event", async () => {
  const consumer = consumerSocket("consumer-expire-close");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never, 40);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [first] = sentLeases(consumer);
  assert.ok(first !== undefined);
  await pause(60);
  await pool.alarm();
  await pool.webSocketClose(runner as unknown as WebSocket);

  const losses = sentLosses(consumer).filter((loss) => loss.id === first.id);
  assert.deepEqual(losses, [{ id: first.id, reason: "expired" }]);
});

async function largestFittingSlot(
  secret: string,
  lease: string,
  exit: string,
  expiresAt: number,
): Promise<number> {
  let last = -1;
  for (let length = 0; length <= MAX_LEASE_TOKEN_BYTES + 1; length += 1) {
    try {
      await signLeaseToken(secret, {
        version: LEASE_TOKEN_VERSION,
        lease,
        slot: "s".repeat(length),
        exit,
        expiresAt,
      });
      last = length;
    } catch {
      return last;
    }
  }
  return last;
}

function slotIssuanceFixture(slotName: string, consumer: FakeSocket, gatewayPort: number) {
  const exitIp = "198.51.100.20";
  const exitPort = 30_020;
  return fakeContext(
    storedState({
      exits: {
        [`${exitIp}:${exitPort}`]: liveRecord({ ip: exitIp, port: exitPort, slot: slotName }),
      },
      slots: {
        [slotName]: storedView(slotName, {
          gateway: { host: "127.0.0.1", port: gatewayPort },
          ownerSocketId: `socket-${slotName}`,
        }),
      },
      desired: { [slotName]: { state: "running", updatedAt: NOW } },
    }),
    [consumer, runnerSocket(slotName)],
  );
}

test("a Slot name at the SOCKS password boundary fits and one character more is counted", async () => {
  const exit = "198.51.100.20:30020";
  const expiresAt = Date.now() + MAX_LEASE_MS;
  const boundary = await largestFittingSlot(
    env.LEASE_SECRET,
    "00000000-0000-4000-8000-000000000000",
    exit,
    expiresAt,
  );
  assert.ok(boundary > 0, "the token has a fitting Slot name");

  const fitConsumer = consumerSocket("consumer-boundary-fit");
  const fit = slotIssuanceFixture("s".repeat(boundary), fitConsumer, 41_100);
  const fitPool = new PoolObject(fit.ctx, env as never);
  await settle();
  await fitPool.webSocketMessage(
    fitConsumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  assert.equal(sentLeases(fitConsumer).length, 1, "the boundary Slot name still issues a Lease");
  assert.equal(fitPool.snapshot().counts.leaseErrors, 0);

  const overConsumer = consumerSocket("consumer-boundary-over");
  const overSlot = "s".repeat(boundary + 1);
  const over = slotIssuanceFixture(overSlot, overConsumer, 41_101);
  const overPool = new PoolObject(over.ctx, env as never);
  await settle();
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map((value) => String(value)).join(" "));
  };
  try {
    await overPool.webSocketMessage(
      overConsumer as unknown as WebSocket,
      JSON.stringify({ type: "demand", parallel: 1 }),
    );
  } finally {
    console.error = original;
  }
  assert.deepEqual(sentLeases(overConsumer), [], "one character more is never issued");
  assert.equal(overPool.snapshot().counts.leaseErrors, 1);
  assert.equal(
    logged.some((line) => line.includes(overSlot) && /lease=[0-9a-f-]{36}/.test(line)),
    true,
    "the refusal names the Slot and the candidate Lease id",
  );
});

test("leaseErrors is monotonic for the object and does not survive recreation", async () => {
  const consumer = consumerSocket("consumer-count");
  const overflowSlot = "s".repeat(MAX_LEASE_TOKEN_BYTES);
  const fake = slotIssuanceFixture(overflowSlot, consumer, 41_102);
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  assert.equal(pool.snapshot().counts.leaseErrors, 1);

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  assert.equal(pool.snapshot().counts.leaseErrors, 2, "a second refusal increments the count");

  const recreated = new PoolObject(fake.ctx, env as never);
  await settle();
  assert.equal(
    recreated.snapshot().counts.leaseErrors,
    0,
    "the count is a diagnostic and is not durable",
  );
});

test("a persisted Lease whose username is not its id is dropped instead of served", async () => {
  const exit = liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" });
  const fake = fakeContext(
    storedState({
      exits: { "198.51.100.1:30001": exit },
      slots: {
        "slot-a": storedView("slot-a", {
          gateway: { host: "127.0.0.1", port: 41_000 },
        }),
      },
      leases: [
        {
          id: "lease-old",
          slot: "slot-a",
          exit: "198.51.100.1:30001",
          exitIp: "198.51.100.1",
          gateway: { host: "127.0.0.1", port: 41_000 },
          username: "lease",
          password: "old-signed-token",
          country: "United States",
          issuedAt: NOW,
          expiresAt: NOW + MINUTE,
          consumer: "consumer-1",
          socketId: "socket-consumer-1",
        },
      ],
    }),
    [runnerSocket("slot-a")],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  assert.deepEqual(
    pool.snapshot().leases,
    [],
    "there is no dual-accept window for a Lease whose username is the old constant",
  );
});

function sentSnapshots(socket: FakeSocket): PoolSnapshot[] {
  return socket.sent
    .map((raw) => JSON.parse(raw) as ServerMessage)
    .filter(
      (message): message is Extract<ServerMessage, { type: "snapshot" }> =>
        message.type === "snapshot",
    )
    .map((message) => message.snapshot);
}

test("a consumer snapshot carries neither exits nor leases while the UI snapshot carries both", async () => {
  const consumer = consumerSocket("consumer-1");
  const ui = fakeSocket({ role: "ui", slot: null, runId: null, socketId: "socket-ui" });
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(
    consumer,
    runner,
    {
      "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
      "198.51.100.2:30002": liveRecord({ ip: "198.51.100.2", port: 30_002, slot: "slot-a" }),
    },
    { ownerSocketId: "socket-slot-a" },
  );
  fake.sockets.push(ui);
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 2 }),
  );

  const consumerSnapshot = sentSnapshots(consumer).at(-1);
  assert.deepEqual(consumerSnapshot?.exits, [], "a consumer is never handed a relay port");
  assert.deepEqual(consumerSnapshot?.leases, [], "the Lease list is a cockpit surface");
  assert.equal(consumerSnapshot?.counts.leasable, 0, "supply is still readable, and all of it is leased");
  assert.equal(consumerSnapshot?.counts.leased, 2);

  const uiSnapshot = sentSnapshots(ui).at(-1);
  assert.equal(uiSnapshot?.exits.length, 2, "the UI keeps every Exit");
  assert.equal(uiSnapshot?.leases.length, 2, "the UI keeps its Lease rows");
});

test("a runner snapshot broadcast carries current consumer demand and allocator leasable exits", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
    "198.51.100.2:30002": liveRecord({ ip: "198.51.100.2", port: 30_002, slot: "slot-a" }),
    "198.51.100.3:30003": liveRecord({ ip: "198.51.100.3", port: 30_003, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const first = sentSnapshots(runner).at(-1);
  assert.equal(first?.counts.demand, 1, "the runner sees the declared demand");
  assert.equal(first?.counts.leasable, 2, "two of the three live exits are still leasable");

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 3 }),
  );
  const second = sentSnapshots(runner).at(-1);
  assert.equal(second?.counts.demand, 3, "the runner sees the raised demand");
  assert.equal(second?.counts.leasable, 0, "all three live exits are leased under demand");
  assert.equal(pool.snapshot().counts.demand, 3);

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 0 }),
  );
  const third = sentSnapshots(runner).at(-1);
  assert.equal(third?.counts.demand, 0, "the runner sees the demand go idle");
  assert.equal(third?.counts.leasable, 3, "reducing demand releases the surplus exits");
});

/** Node's Response refuses status 101; the hello is sent before the response is built. */
async function openConsumerHello(
  pool: PoolObject,
  role: "consumer" | "ui",
): Promise<FakeSocket> {
  const server = fakeSocket(null);
  const globals = globalThis as { WebSocketPair?: unknown };
  const previous = globals.WebSocketPair;
  globals.WebSocketPair = function WebSocketPair() {
    return { 0: fakeSocket(null), 1: server };
  };
  try {
    await pool
      .fetch(
        new Request("https://pool/socket", {
          headers: { upgrade: "websocket", "x-pool-role": role },
        }),
      )
      .catch(() => undefined);
  } finally {
    globals.WebSocketPair = previous;
  }
  return server;
}

test("a consumer hello carries neither exits nor leases while the UI hello carries both", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const consumerServer = await openConsumerHello(pool, "consumer");
  const consumerHello = JSON.parse(consumerServer.sent[0] ?? "{}") as Extract<
    ServerMessage,
    { type: "hello" }
  >;
  assert.equal(consumerHello.type, "hello");
  assert.equal(consumerHello.role, "consumer");
  assert.deepEqual(consumerHello.snapshot.exits, [], "no registry key reaches a consumer");
  assert.deepEqual(consumerHello.snapshot.leases, []);

  const uiServer = await openConsumerHello(pool, "ui");
  const uiHello = JSON.parse(uiServer.sent[0] ?? "{}") as Extract<
    ServerMessage,
    { type: "hello" }
  >;
  assert.equal(uiHello.type, "hello");
  assert.equal(uiHello.role, "ui");
  assert.equal(uiHello.snapshot.exits.length, 1, "the cockpit still sees its Exits");
  assert.equal(uiHello.snapshot.counts.leasable >= 0, true);
});

test("two consumers racing one live Exit receive exactly one Lease", async () => {
  const first = consumerSocket("consumer-1");
  const second = consumerSocket("consumer-2");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(first, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  fake.sockets.push(second);
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  // Both demands are handled in the same tick, so the second allocator call sees
  // the first assignment long before its token is signed.
  await Promise.all([
    pool.webSocketMessage(
      first as unknown as WebSocket,
      JSON.stringify({ type: "demand", parallel: 1 }),
    ),
    pool.webSocketMessage(
      second as unknown as WebSocket,
      JSON.stringify({ type: "demand", parallel: 1 }),
    ),
  ]);

  const leases = [...sentLeases(first), ...sentLeases(second)];
  assert.equal(leases.length, 1, "an Exit is promised to one consumer, once");
  assert.equal(pool.snapshot().counts.leased, 1);
});

test("counts.leasable is the allocator's supply, not the runner's own number", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(
    consumer,
    runner,
    {
      "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
      "198.51.100.2:30002": liveRecord({ ip: "198.51.100.2", port: 30_002, slot: "slot-a" }),
    },
    { leasable: 9 },
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const snapshot = pool.snapshot();
  assert.equal(snapshot.counts.leasable, 2, "the two live Exits are the supply");
  assert.equal(
    snapshot.slots.find((slot) => slot.slot === "slot-a")?.leasable,
    9,
    "the Slot row keeps the runner's own arithmetic",
  );
});

test("the consumer parallel ceiling comes from the Durable Object env", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a", firstSeen: 1 }),
    "198.51.100.2:30002": liveRecord({ ip: "198.51.100.2", port: 30_002, slot: "slot-a", firstSeen: 2 }),
    "198.51.100.3:30003": liveRecord({ ip: "198.51.100.3", port: 30_003, slot: "slot-a", firstSeen: 3 }),
  });
  const pool = new PoolObject(
    fake.ctx,
    { ...env, MAX_CONSUMER_PARALLEL: "2" } as never,
  );
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 5 }),
  );

  assert.equal(sentLeases(consumer).length, 2, "the configured ceiling bounds the demand");
});

test("a consumer attachment is read without re-serialising it", async () => {
  const consumer = consumerSocket("consumer-1");
  consumer.serializeAttachment({
    ...(consumer.deserializeAttachment() as Record<string, unknown>),
    demand: { parallel: 2, country: null },
  });
  const fake = fakeContext(storedState(), [consumer]);
  new PoolObject(fake.ctx, env as never);
  await settle();

  assert.equal(consumer.writes, 1, "only the test's own write touched the attachment");
});

test("an operator socket and a runner socket cannot declare demand", async () => {
  const ui = fakeSocket({ role: "ui", slot: null, runId: null, socketId: "socket-ui" });
  const runner = runnerSocket("slot-a");
  const fake = fakeContext(
    storedState({
      slots: { "slot-a": storedView("slot-a", { gateway: { host: "127.0.0.1", port: 41_000 } }) },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [ui, runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  for (const socket of [ui, runner]) {
    await pool.webSocketMessage(
      socket as unknown as WebSocket,
      JSON.stringify({ type: "demand", parallel: 1 }),
    );
    const error = socket.sent
      .map((raw) => JSON.parse(raw) as { type: string; message?: string })
      .find((message) => message.type === "error");
    assert.equal(error?.message, "demand is only for a consumer socket");
  }
  assert.deepEqual(pool.snapshot().leases, []);
});

test("a release asks the allocator for another live Exit", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a", firstSeen: 1 }),
    "198.51.100.2:30002": liveRecord({ ip: "198.51.100.2", port: 30_002, slot: "slot-a", firstSeen: 2 }),
    "198.51.100.3:30003": liveRecord({ ip: "198.51.100.3", port: 30_003, slot: "slot-a", firstSeen: 3 }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 2 }),
  );
  const [first] = sentLeases(consumer);
  assert.ok(first !== undefined);

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "release", id: first.id }),
  );

  const leases = sentLeases(consumer);
  assert.equal(leases.length, 3, "the released Exit is replaced from the remaining supply");
  assert.equal(pool.snapshot().counts.leased, 2);
  assert.equal(
    pool.snapshot().leases.some((lease) => lease.id === first.id),
    false,
    "the released Lease is gone",
  );
});

test("a release with no live Exit sends nothing", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined);

  await pool.unregister({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" });
  consumer.sent.length = 0;
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "release", id: lease.id }),
  );

  assert.deepEqual(sentLeases(consumer), [], "an empty pool is a pause, not an error");
  assert.equal(pool.snapshot().counts.leased, 0);
});

test("three rapid releases of one Exit suppress it for that consumer, so the next Lease is another Exit", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const farProbe = { probeExpiresAt: Date.now() + 60 * MINUTE };
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({
      ip: "198.51.100.1",
      port: 30_001,
      slot: "slot-a",
      firstSeen: 1,
      ...farProbe,
    }),
    "198.51.100.2:30002": liveRecord({
      ip: "198.51.100.2",
      port: 30_002,
      slot: "slot-a",
      firstSeen: 2,
      ...farProbe,
    }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );

  for (let release = 0; release < 3; release += 1) {
    const [current] = sentLeases(consumer).slice(-1);
    assert.ok(current !== undefined);
    assert.equal(
      current.exitIp,
      "198.51.100.1",
      `Lease ${release + 1} is the first Exit until the third rapid release`,
    );
    await pool.webSocketMessage(
      consumer as unknown as WebSocket,
      JSON.stringify({ type: "release", id: current.id }),
    );
  }

  const [replacement] = sentLeases(consumer).slice(-1);
  assert.equal(
    replacement?.exitIp,
    "198.51.100.2",
    "after three rapid releases the allocator skips the suppressed Exit",
  );
  assert.equal(sentLeases(consumer).length, 4);
});

test("slow releases do not count toward rapid-release suppression", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const farProbe = { probeExpiresAt: Date.now() + 60 * MINUTE };
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({
      ip: "198.51.100.1",
      port: 30_001,
      slot: "slot-a",
      firstSeen: 1,
      ...farProbe,
    }),
    "198.51.100.2:30002": liveRecord({
      ip: "198.51.100.2",
      port: 30_002,
      slot: "slot-a",
      firstSeen: 2,
      ...farProbe,
    }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );

  for (let release = 0; release < 3; release += 1) {
    const [current] = sentLeases(consumer).slice(-1);
    assert.ok(current !== undefined);
    assert.equal(current.exitIp, "198.51.100.1");
    // Age the stored Lease past the rapid window before releasing it, the
    // way a Lease held for two minutes looks to the release handler.
    const stored = fake.state().leases as Array<Record<string, unknown>>;
    const entry = stored.find((lease) => lease.id === current.id);
    assert.ok(entry !== undefined);
    entry.issuedAt = Date.now() - 121_000;
    await pool.webSocketMessage(
      consumer as unknown as WebSocket,
      JSON.stringify({ type: "release", id: current.id }),
    );
  }

  const [replacement] = sentLeases(consumer).slice(-1);
  assert.equal(
    replacement?.exitIp,
    "198.51.100.1",
    "three slow releases never suppress the Exit",
  );
});

test("a rapid-release suppression expires after its window and the Exit is offered again", async (t) => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  // The mocked Date starts at the epoch; align it to the wall clock first,
  // then the fixtures (probe windows measured from the real clock) stay live.
  const wallNow = Date.now();
  t.mock.timers.enable({ apis: ["Date"] });
  t.mock.timers.tick(wallNow);
  try {
    const farProbe = { probeExpiresAt: Date.now() + 60 * MINUTE };
    const fake = leaseFixture(consumer, runner, {
      "198.51.100.1:30001": liveRecord({
        ip: "198.51.100.1",
        port: 30_001,
        slot: "slot-a",
        firstSeen: 1,
        ...farProbe,
      }),
      "198.51.100.2:30002": liveRecord({
        ip: "198.51.100.2",
        port: 30_002,
        slot: "slot-a",
        firstSeen: 2,
        ...farProbe,
      }),
    });
    const pool = new PoolObject(fake.ctx, env as never);
    await settle();

    await pool.webSocketMessage(
      consumer as unknown as WebSocket,
      JSON.stringify({ type: "demand", parallel: 1 }),
    );
    for (let release = 0; release < 3; release += 1) {
      const [current] = sentLeases(consumer).slice(-1);
      assert.ok(current !== undefined);
      await pool.webSocketMessage(
        consumer as unknown as WebSocket,
        JSON.stringify({ type: "release", id: current.id }),
      );
    }
    const [suppressed] = sentLeases(consumer).slice(-1);
    assert.equal(suppressed?.exitIp, "198.51.100.2", "the third rapid release suppresses the first Exit");

    // Move past the 120s suppression. The replacement Lease is now 121s old,
    // so releasing it is a slow release and cannot re-suppress anything.
    t.mock.timers.tick(121_000);
    await pool.webSocketMessage(
      consumer as unknown as WebSocket,
      JSON.stringify({ type: "release", id: suppressed!.id }),
    );

    const [afterExpiry] = sentLeases(consumer).slice(-1);
    assert.equal(
      afterExpiry?.exitIp,
      "198.51.100.1",
      "once the suppression window passes, the first Exit is offered again",
    );
  } finally {
    t.mock.timers.reset();
  }
});

test("a consumer socket close releases every Lease it held", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
    "198.51.100.2:30002": liveRecord({ ip: "198.51.100.2", port: 30_002, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 2 }),
  );
  assert.equal(pool.snapshot().counts.leased, 2);

  await pool.webSocketClose(consumer as unknown as WebSocket);

  assert.deepEqual(pool.snapshot().leases, []);
  assert.equal(pool.snapshot().counts.leased, 0);
});

test("with no live Exit a demand waits, and an Exit that becomes live is pushed", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {});
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  assert.deepEqual(sentLeases(consumer), [], "an empty pool sends no Lease and no error");
  assert.equal(
    consumer.sent.some((raw) => (JSON.parse(raw) as { type: string }).type === "error"),
    false,
  );

  await pool.register(
    liveRecord({
      ip: "198.51.100.7",
      port: 30_007,
      slot: "slot-a",
    }) as never,
  );

  assert.equal(sentLeases(consumer).length, 1, "supply is pushed at once");
  assert.equal(pool.snapshot().counts.leased, 1);
});

test("a Slot that never reported a Gateway never receives a Lease", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(
    consumer,
    runner,
    {
      "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
    },
    { gateway: null },
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );

  assert.deepEqual(sentLeases(consumer), []);
  assert.equal(pool.snapshot().counts.leased, 0);
});

test("the Lease ceiling is the injected value", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never, 1_000);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );

  const [lease] = sentLeases(consumer);
  assert.equal((lease?.expiresAt ?? 0) - (lease?.issuedAt ?? 0), 1_000);
});

test("a demand survives a hibernated actor through the socket attachment", async () => {
  const consumer = consumerSocket("consumer-1");
  consumer.serializeAttachment({
    ...(consumer.deserializeAttachment() as Record<string, unknown>),
    demand: { parallel: 1, country: null },
  });
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {});
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.register(
    liveRecord({ ip: "198.51.100.8", port: 30_008, slot: "slot-a" }) as never,
  );

  assert.equal(sentLeases(consumer).length, 1, "the restored demand takes the new supply");
});

// ---------------------------------------------------------------------------
// Lease loss and expiry (ticket 04).
// ---------------------------------------------------------------------------

test("a Lease on an unregistered Exit reaches its consumer as unregistered", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined);

  await pool.unregister({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" });

  assert.deepEqual(sentLosses(consumer), [{ id: lease.id, reason: "unregistered" }]);
  assert.equal(
    sentLeases(consumer).length,
    1,
    "an unregistered Exit is not offered again in the same pass",
  );
  assert.equal(
    pool.snapshot().leases.some((entry) => entry.id === lease.id),
    false,
    "the lost Lease leaves the snapshot",
  );
});

test("a probe failure that retires an Exit loses its Lease as dead", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined);

  await pool.register(
    liveRecord({
      ip: "198.51.100.1",
      port: 30_001,
      slot: "slot-a",
      probeOk: false,
      probeExpiresAt: NOW - 1,
      probeFailure: "dial ECONNREFUSED",
    }) as never,
  );
  await pool.unregister({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" });

  assert.deepEqual(sentLosses(consumer), [{ id: lease.id, reason: "dead" }]);
  assert.equal(
    sentLeases(consumer).length,
    1,
    "a dead Exit is not offered again in the same pass",
  );
});

test("a duplicate eviction loses the shadowed Exit's Lease as unregistered", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined);

  await pool.register(
    liveRecord({
      ip: "198.51.100.1",
      port: 30_009,
      slot: "slot-a",
      firstSeen: 1,
    }) as never,
  );

  assert.deepEqual(sentLosses(consumer), [{ id: lease.id, reason: "unregistered" }]);
});

test("prune loses the Lease on the Exit it drops as unregistered", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined);

  const stored = fake.state().exits as Record<string, Record<string, unknown>>;
  const record = stored["198.51.100.1:30001"];
  assert.ok(record !== undefined);
  record.lastSeen = NOW - 20_000;
  await pool.prune(10_000);

  assert.deepEqual(sentLosses(consumer), [{ id: lease.id, reason: "unregistered" }]);
  assert.deepEqual(pool.snapshot().leases, []);
});

test("a runner disconnect loses every Lease on its Slot as slot-gone", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
    "198.51.100.2:30002": liveRecord({ ip: "198.51.100.2", port: 30_002, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 2 }),
  );
  const held = sentLeases(consumer);
  assert.equal(held.length, 2);

  await pool.webSocketClose(runner as unknown as WebSocket);

  assert.deepEqual(
    sentLosses(consumer).map((loss) => loss.reason),
    ["slot-gone", "slot-gone"],
  );
  assert.deepEqual(pool.snapshot().leases, []);
  assert.equal(pool.snapshot().counts.leasesIssued, 2);
  assert.equal(pool.snapshot().counts.leasesEndedByLoss, 2);
  assert.equal(pool.snapshot().counts.leasesExpiredWhileHeld, 0);
  assert.equal(pool.snapshot().counts.leasesEndedByDemandReduction, 0);
});

test("a Slot disconnect hands the consumer a Lease from another Slot", async () => {
  const consumer = consumerSocket("consumer-1");
  const runnerA = runnerSocket("slot-a");
  const runnerB = runnerSocket("slot-b");
  const fake = fakeContext(
    storedState({
      exits: {
        "198.51.100.1:30001": liveRecord({
          ip: "198.51.100.1",
          port: 30_001,
          slot: "slot-a",
          firstSeen: 1,
        }),
        "198.51.100.2:30002": liveRecord({
          ip: "198.51.100.2",
          port: 30_002,
          slot: "slot-b",
          firstSeen: 2,
        }),
      },
      slots: {
        "slot-a": storedView("slot-a", {
          gateway: { host: "127.0.0.1", port: 41_000 },
          ownerSocketId: "socket-slot-a",
        }),
        "slot-b": storedView("slot-b", {
          gateway: { host: "127.0.0.1", port: 41_001 },
          ownerSocketId: "socket-slot-b",
        }),
      },
      desired: {
        "slot-a": { state: "running", updatedAt: NOW },
        "slot-b": { state: "running", updatedAt: NOW },
      },
    }),
    [consumer, runnerA, runnerB],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [first] = sentLeases(consumer);
  assert.ok(first !== undefined);
  assert.equal(first.slot, "slot-a");

  await pool.webSocketClose(runnerA as unknown as WebSocket);

  assert.deepEqual(sentLosses(consumer), [{ id: first.id, reason: "slot-gone" }]);
  const replacement = sentLeases(consumer).find((lease) => lease.id !== first.id);
  assert.ok(replacement !== undefined, "the allocator offers another live Exit at once");
  assert.equal(replacement.slot, "slot-b");
  assert.equal(replacement.exitIp, "198.51.100.2", "the replacement names its new egress IP");
  assert.equal(replacement.id === first.id, false, "the replacement is a new Lease");
});

test("a report that drops the Gateway loses its Leases as slot-gone", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined);

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "report", report: report("slot-a", { gateway: null }) }),
  );

  assert.deepEqual(sentLosses(consumer), [{ id: lease.id, reason: "slot-gone" }]);
});

test("a draining Slot keeps its Leases and is offered no new ones", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 2 }),
  );
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined);

  const drain = await pool.command({ action: "drain", slot: "slot-a" });
  assert.equal(drain.status, "delivered");
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "ack", id: drain.id, ok: true }),
  );
  await pool.register(
    liveRecord({ ip: "198.51.100.2", port: 30_002, slot: "slot-a" }) as never,
  );

  assert.deepEqual(sentLosses(consumer), [], "starting a drain loses nothing");
  assert.equal(sentLeases(consumer).length, 1, "a draining Slot takes no new Lease");
  assert.deepEqual(
    pool.snapshot().leases.map((entry) => entry.id),
    [lease.id],
    "the Lease it holds survives",
  );
  assert.equal(pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.runtime, "draining");
});

test("the alarm expires a Lease at the injected ceiling and offers its Exit again", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never, 40);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [first] = sentLeases(consumer);
  assert.ok(first !== undefined);
  assert.equal(first.expiresAt - first.issuedAt, 40);
  assert.ok(
    fake.alarms().includes(first.expiresAt),
    "the alarm is armed at the Lease expiry, not only at the reconcile window",
  );

  await pause(60);
  await pool.alarm();

  assert.deepEqual(sentLosses(consumer), [{ id: first.id, reason: "expired" }]);
  const second = sentLeases(consumer).find((entry) => entry.id !== first.id);
  assert.ok(second !== undefined, "the freed Exit is offered as a new Lease");
  assert.equal(second.exitIp, first.exitIp);
  assert.equal(first.id === second.id, false, "a lost Lease is never revived under its old id");
  assert.equal(
    pool.snapshot().leases.some((entry) => entry.id === first.id),
    false,
    "the expired Lease leaves the snapshot",
  );
  const counts = pool.snapshot().counts;
  assert.equal(counts.leasesIssued, 2, "the expired Lease and its replacement were issued");
  assert.equal(counts.leasesExpiredWhileHeld, 1);
  assert.equal(counts.leasesEndedByDemandReduction, 0);
  assert.equal(counts.leasesEndedByLoss, 0);
});

test("a Lease ends at the Slot's hold deadline when it comes before the ceiling", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(
    consumer,
    runner,
    {
      "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
    },
    { holdUntil: NOW + 5_000 },
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );

  const [lease] = sentLeases(consumer);
  assert.equal(lease?.expiresAt, NOW + 5_000, "the hold deadline wins over the 30 minute ceiling");
});

test("a report carries the hold deadline onto the Slot", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {});
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "report", report: report("slot-a", { holdUntil: NOW + 60_000 }) }),
  );

  assert.equal(
    pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.holdUntil,
    NOW + 60_000,
  );
});

// ---------------------------------------------------------------------------
// Slot report rules: move, shrink, demand (ticket 13).
// ---------------------------------------------------------------------------

test("a report whose gateway moves ends its Leases as gateway-changed and the next allocation uses the new endpoint", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined);
  assert.deepEqual(lease.gateway, { host: "127.0.0.1", port: 41_000 });

  const moved = { host: "127.0.0.1", port: 41_001 };
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "report", report: report("slot-a", { gateway: moved }) }),
  );

  assert.deepEqual(sentLosses(consumer), [{ id: lease.id, reason: "gateway-changed" }]);
  assert.equal(
    sentLeases(consumer).length,
    1,
    "the moved Exit is not offered again in the pass that ended its Lease",
  );
  assert.deepEqual(pool.snapshot().leases, []);

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "report", report: report("slot-a", { gateway: moved }) }),
  );

  const replacement = sentLeases(consumer).find((entry) => entry.id !== lease.id);
  assert.ok(replacement !== undefined, "a new Lease follows on the new endpoint");
  assert.deepEqual(replacement.gateway, moved);
  assert.equal(replacement.id === lease.id, false, "a moved Lease is never revived");
});

test("a report with the same endpoint after a reconnect keeps its Leases and sends no terminal event", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined);

  const stable = { host: "127.0.0.1", port: 41_000 };
  for (let index = 0; index < 2; index += 1) {
    await pool.webSocketMessage(
      runner as unknown as WebSocket,
      JSON.stringify({ type: "report", report: report("slot-a", { gateway: stable }) }),
    );
  }

  assert.deepEqual(sentLosses(consumer), [], "a stable endpoint sends no terminal event");
  assert.deepEqual(pool.snapshot().leases.map((entry) => entry.id), [lease.id]);
});

test("a shorter hold moves each Lease's expiry earlier and ends it as expired at that deadline", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never, 10 * MINUTE);
  await settle();

  const stableGateway = { host: "127.0.0.1", port: 41_000 };
  const holdAhead = Date.now() + 5 * MINUTE;
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", { gateway: stableGateway, holdUntil: holdAhead }),
    }),
  );
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined);
  assert.equal(lease.expiresAt, holdAhead);

  const shorter = Date.now() + 150;
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", { gateway: stableGateway, holdUntil: shorter }),
    }),
  );
  assert.equal(
    pool.snapshot().leases.find((entry) => entry.id === lease.id)?.expiresAt,
    shorter,
    "the shorter hold moves the effective expiry earlier",
  );

  await pause(250);
  await pool.alarm();

  assert.deepEqual(sentLosses(consumer), [{ id: lease.id, reason: "expired" }]);
  assert.deepEqual(pool.snapshot().leases, [], "a finished hold issues no replacement");
});

test("a later report with a longer hold restores the expiry up to its issued expiry", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never, 10 * MINUTE);
  await settle();

  const gateway = { host: "127.0.0.1", port: 41_000 };
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "report", report: report("slot-a", { gateway }) }),
  );
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined);
  const issuedExpiry = lease.expiresAt;

  const shorter = Date.now() + 2 * MINUTE;
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "report", report: report("slot-a", { gateway, holdUntil: shorter }) }),
  );
  assert.equal(
    pool.snapshot().leases.find((entry) => entry.id === lease.id)?.expiresAt,
    shorter,
    "the shorter hold moves the expiry earlier",
  );

  const longer = Date.now() + 6 * MINUTE;
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "report", report: report("slot-a", { gateway, holdUntil: longer }) }),
  );
  assert.equal(
    pool.snapshot().leases.find((entry) => entry.id === lease.id)?.expiresAt,
    longer,
    "a later longer hold restores the expiry it was issued with",
  );

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", { gateway, holdUntil: Date.now() + 60 * MINUTE }),
    }),
  );
  assert.equal(
    pool.snapshot().leases.find((entry) => entry.id === lease.id)?.expiresAt,
    issuedExpiry,
    "a hold beyond the issued expiry never extends the Lease past it",
  );
  assert.deepEqual(sentLosses(consumer), [], "a restored Lease is not ended");
});

test("a hold beyond the Lease ceiling does not extend a Lease", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined);
  assert.equal(lease.expiresAt - lease.issuedAt, MAX_LEASE_MS);

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        gateway: { host: "127.0.0.1", port: 41_000 },
        holdUntil: Date.now() + 60 * MINUTE,
      }),
    }),
  );

  const held = pool.snapshot().leases.find((entry) => entry.id === lease.id);
  assert.equal(held?.expiresAt, lease.expiresAt, "a longer hold never extends the Lease");
  assert.ok(
    (held?.expiresAt ?? 0) - lease.issuedAt <= MAX_LEASE_MS,
    "a Lease never lives beyond the 30 minute ceiling",
  );
});

test("a null gateway ends its Leases as slot-gone and issues none until the tunnel returns", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined);

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "report", report: report("slot-a", { gateway: null }) }),
  );
  assert.deepEqual(sentLosses(consumer), [{ id: lease.id, reason: "slot-gone" }]);

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  assert.equal(sentLeases(consumer).length, 1, "no Lease is issued while the tunnel is down");
  assert.deepEqual(pool.snapshot().leases, []);

  const back = { host: "127.0.0.1", port: 41_002 };
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "report", report: report("slot-a", { gateway: back }) }),
  );
  const replacement = sentLeases(consumer).find((entry) => entry.id !== lease.id);
  assert.ok(replacement !== undefined, "the returning tunnel allows a new Lease");
  assert.deepEqual(replacement.gateway, back);
});

/** Open a runner socket through the real upgrade path, as `openConsumerHello` does for consumers. */
async function openRunnerHello(pool: PoolObject, slot: string): Promise<FakeSocket> {
  const server = fakeSocket(null);
  const globals = globalThis as { WebSocketPair?: unknown };
  const previous = globals.WebSocketPair;
  globals.WebSocketPair = function WebSocketPair() {
    return { 0: fakeSocket(null), 1: server };
  };
  try {
    await pool
      .fetch(
        new Request("https://pool/socket", {
          headers: { upgrade: "websocket", "x-pool-role": "runner", "x-pool-slot": slot },
        }),
      )
      .catch(() => undefined);
  } finally {
    globals.WebSocketPair = previous;
  }
  return server;
}

test("a reconnecting runner incarnation clears the predecessor gateway until it reports", async () => {
  const consumer = consumerSocket("consumer-1");
  const predecessor = runnerSocket("slot-a");
  const predecessorHoldUntil = Date.now() + 5 * MINUTE;
  const fake = leaseFixture(
    consumer,
    predecessor,
    {
      "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
    },
    { holdUntil: predecessorHoldUntil },
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const before = pool.snapshot().slots.find((slot) => slot.slot === "slot-a");
  assert.deepEqual(before?.gateway, { host: "127.0.0.1", port: 41_000 });
  assert.equal(before?.holdUntil, predecessorHoldUntil);

  // The predecessor socket is gone from the live set (its close may never
  // reach this object), and a new incarnation connects. Its gateway and hold
  // are the predecessor's facts, not this runner's, so neither may be issued
  // against until this incarnation's first report replaces them.
  predecessor.closed = true;
  const incarnation = await openRunnerHello(pool, "slot-a");
  fake.sockets.push(incarnation);
  await settle();

  const cleared = pool.snapshot().slots.find((slot) => slot.slot === "slot-a");
  assert.equal(cleared?.connected, true, "the new incarnation is the connected runner");
  assert.equal(cleared?.gateway, null, "the predecessor gateway is cleared on reconnect");
  assert.equal(cleared?.holdUntil, null, "the predecessor hold is cleared on reconnect");

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  assert.deepEqual(sentLeases(consumer), [], "nothing is issued against the cleared gateway");
  assert.deepEqual(pool.snapshot().leases, []);

  const gateway = { host: "127.0.0.1", port: 41_000 };
  const nextHoldUntil = Date.now() + 5 * MINUTE;
  await pool.webSocketMessage(
    incarnation as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", { gateway, holdUntil: nextHoldUntil }),
    }),
  );

  const restored = pool.snapshot().slots.find((slot) => slot.slot === "slot-a");
  assert.deepEqual(restored?.gateway, gateway, "the first report restores the gateway");
  assert.equal(restored?.holdUntil, nextHoldUntil, "the first report restores the hold");
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined, "the restored gateway issues again");
  assert.deepEqual(lease.gateway, gateway);
});

test("a runner close clears the stored gateway", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  assert.equal(sentLeases(consumer).length, 1, "the gateway was live before the close");

  // The platform stops listing the socket as soon as its close begins.
  runner.closed = true;
  await pool.webSocketClose(runner as unknown as WebSocket);

  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.connected, false);
  assert.equal(slot?.gateway, null, "a closed runner leaves no gateway to issue against");
  assert.equal(slot?.leasable, 0);
  const stored = (fake.state().slots as Record<string, Record<string, unknown>>)["slot-a"];
  assert.equal(stored?.gateway, null, "the cleared gateway is persisted, not just presented");
  assert.deepEqual(pool.snapshot().leases, [], "the close still ends the slot's Leases");
});

test("a lower demand ends the newest surplus as demand-reduced and leaves the oldest", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
    "198.51.100.2:30002": liveRecord({ ip: "198.51.100.2", port: 30_002, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 2 }),
  );
  const held = sentLeases(consumer);
  assert.equal(held.length, 2);
  const [oldest, newest] = held;
  assert.ok(oldest !== undefined && newest !== undefined);

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );

  assert.deepEqual(sentLosses(consumer), [{ id: newest.id, reason: "demand-reduced" }]);
  assert.deepEqual(
    pool.snapshot().leases.map((entry) => entry.id),
    [oldest.id],
    "the oldest identity survives a lower demand",
  );
  const counts = pool.snapshot().counts;
  assert.equal(counts.leasesIssued, 2);
  assert.equal(counts.leasesEndedByDemandReduction, 1);
  assert.equal(counts.leasesExpiredWhileHeld, 0);
  assert.equal(counts.leasesEndedByLoss, 0);
  assert.equal(counts.leasesReleased, 0);
});

test("lease counters distinguish issued, lost and released leases and persist", async () => {
  const consumer = consumerSocket("consumer-counters");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
  });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  assert.equal(pool.snapshot().counts.leasesIssued, 1);

  const [first] = sentLeases(consumer);
  assert.ok(first !== undefined);
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "release", id: first.id }),
  );
  const second = sentLeases(consumer).find((lease) => lease.id !== first.id);
  assert.ok(second !== undefined, "the released Exit is offered as a new Lease");
  let counts = pool.snapshot().counts;
  assert.equal(counts.leasesIssued, 2);
  assert.equal(counts.leasesReleased, 1);
  assert.equal(counts.leasesEndedByLoss, 0);

  await pool.webSocketClose(runner as unknown as WebSocket);
  counts = pool.snapshot().counts;
  assert.equal(counts.leasesIssued, 2);
  assert.equal(counts.leasesReleased, 1);
  assert.equal(counts.leasesEndedByLoss, 1);
  assert.equal(counts.leasesExpiredWhileHeld, 0);
  assert.equal(counts.leasesEndedByDemandReduction, 0);

  const recreated = new PoolObject(fake.ctx, env as never);
  await settle();
  const persisted = recreated.snapshot().counts;
  assert.equal(persisted.leasesIssued, 2);
  assert.equal(persisted.leasesReleased, 1);
  assert.equal(persisted.leasesEndedByLoss, 1);
});

test("a demand-reduced Exit is offered to another consumer in the same pass", async () => {
  const consumerOne = consumerSocket("consumer-1");
  const consumerTwo = consumerSocket("consumer-2");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumerOne, runner, {
    "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
    "198.51.100.2:30002": liveRecord({ ip: "198.51.100.2", port: 30_002, slot: "slot-a" }),
  });
  fake.sockets.push(consumerTwo);
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumerOne as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 2 }),
  );
  const [oldest, newest] = sentLeases(consumerOne);
  assert.ok(oldest !== undefined && newest !== undefined);

  await pool.webSocketMessage(
    consumerTwo as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  assert.equal(sentLeases(consumerTwo).length, 0, "there is no supply for the second consumer yet");

  await pool.webSocketMessage(
    consumerOne as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );

  assert.deepEqual(sentLosses(consumerOne), [{ id: newest.id, reason: "demand-reduced" }]);
  const [offered] = sentLeases(consumerTwo);
  assert.ok(offered !== undefined, "the freed Exit is offered again in the same pass");
  assert.equal(offered.exitIp, newest.exitIp);
  assert.deepEqual(
    pool.snapshot().leases.map((entry) => entry.id).sort(),
    [oldest.id, offered.id].sort(),
  );
});

// ---------------------------------------------------------------------------
// Shared cross-repo contract fixtures (live-proxy-funnel ticket 01).
// The same fixture payloads drive the fake feed in cpaa. Ticket 01 is
// additive only, so these pin that today's pool handling accepts every
// fixture report — new fields present or absent — unchanged.
// ---------------------------------------------------------------------------

const contractFixtures = JSON.parse(
  readFileSync(
    new URL("../../packages/protocol/src/fixtures/contract.json", import.meta.url),
    "utf8",
  ),
) as Record<string, unknown>;

async function poolExpectingFixtureReport(fixtureKey: string) {
  const runner = runnerSocket("slot-1");
  const fake = fakeContext(
    storedState({
      slots: { "slot-1": storedView("slot-1", { ownerSocketId: "socket-slot-1" }) },
      desired: { "slot-1": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.webSocketMessage(runner as unknown as WebSocket, JSON.stringify(contractFixtures[fixtureKey]));
  assert.equal(
    runner.sent.some((raw) => (JSON.parse(raw) as { type: string }).type === "error"),
    false,
    "the fixture report is accepted without an error",
  );
  return pool.snapshot().slots.find((slot) => slot.slot === "slot-1");
}

test("the rich contract-fixture report lands its core fields on the slot snapshot", async () => {
  const slot = await poolExpectingFixtureReport("runnerReport");
  assert.equal(slot?.leasable, 4);
  assert.equal(slot?.uniqueIps, 4);
  assert.equal(slot?.changesSpent, 11);
  assert.equal(slot?.allowance, 6);
  assert.deepEqual(slot?.gateway, { host: "gw.tuxpool.test", port: 1080 });
  assert.equal(slot?.holdUntil, 1_760_003_600_000);
  // Ticket 02: the named saturation/cooldown, channel, spawn and quota fields
  // a runner reports are stored and published, never dropped by the pool.
  assert.equal(slot?.supplyReason, "cooling-down");
  assert.equal(slot?.cooldownEndsAt, 1_760_001_200_000);
  assert.equal(slot?.cooldownsUsed, 1);
  assert.deepEqual(slot?.channel, {
    status: "connected",
    firstDialFailed: false,
    attempts: 1,
    retrying: false,
    lastError: null,
  });
  assert.equal(slot?.gatewayReason, null);
  assert.equal(slot?.spawnDecision?.outcome, "refused");
  assert.equal(slot?.spawnDecision?.reason, "speculative-spawn-refused");
  assert.equal(slot?.spawnDecision?.concurrentRunners, 2);
  assert.equal(slot?.spawnDecision?.inventory, 4);
  assert.equal(slot?.spawnDecision?.demand, 3);
  assert.equal(slot?.spawnDecision?.freshYield?.healthy, true);
  assert.deepEqual(slot?.runnerMinutes, {
    consumedMinutes: 120,
    reservedMinutes: 110,
    ceilingMinutes: 720,
    headroomMinutes: 490,
  });
});

test("the channel-down contract-fixture report is accepted with no gateway", async () => {
  const slot = await poolExpectingFixtureReport("runnerReportChannelDown");
  assert.equal(slot?.leasable, 0);
  assert.equal(slot?.gateway, null);
  assert.equal(slot?.supplyReason, "filling");
  assert.equal(slot?.cooldownEndsAt, null);
  assert.equal(slot?.cooldownsUsed, 0);
  assert.equal(slot?.gatewayReason, "channel-disconnected");
  assert.equal(slot?.channel?.status, "retrying");
  assert.equal(slot?.channel?.firstDialFailed, true);
  assert.equal(slot?.channel?.attempts, 2);
  assert.equal(slot?.channel?.retrying, true);
  assert.equal(
    slot?.channel?.lastError,
    "first dial failed: connect ECONNREFUSED gw.tuxpool.test:1080",
  );
  assert.equal(slot?.channel?.nextRetryAt, 1_760_000_060_000);
  assert.equal(slot?.spawnDecision?.reason, "channel-down");
  assert.deepEqual(slot?.runnerMinutes, {
    consumedMinutes: 230,
    reservedMinutes: 55,
    ceilingMinutes: 720,
    headroomMinutes: 435,
  });
});

test("the legacy contract-fixture report without new fields behaves as today", async () => {
  const slot = await poolExpectingFixtureReport("runnerReportLegacy");
  assert.equal(slot?.leasable, 2);
  assert.equal(slot?.uniqueIps, 2);
  assert.equal(slot?.changesSpent, 3);
  assert.equal(slot?.allowance, 9);
  assert.equal(slot?.supplyReason, null);
  assert.equal(slot?.cooldownEndsAt, null);
  assert.equal(slot?.cooldownsUsed, 0);
  assert.equal(slot?.channel, null);
  assert.equal(slot?.gatewayReason, null);
  assert.equal(slot?.spawnDecision, null);
  assert.deepEqual(slot?.runnerMinutes, {
    consumedMinutes: 0,
    reservedMinutes: 0,
    ceilingMinutes: 720,
    headroomMinutes: 720,
  });
});

test("a mid-build report becomes snapshot state showing partial build progress", async () => {
  const runner = runnerSocket("slot-a");
  const fake = fakeContext(
    storedState({
      slots: {
        "slot-a": storedView("slot-a", {
          runtime: "building",
          ownerSocketId: "socket-slot-a",
          gateway: null,
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        phase: "building",
        leasable: 2,
        uniqueIps: 2,
        changesSpent: 2,
        allowance: 18,
        gateway: null,
        supplyReason: "filling",
        gatewayReason: "tunnel-not-published",
      }),
    }),
  );

  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.runtime, "building", "the partial build is the slot's runtime");
  assert.equal(slot?.leasable, 2, "roots built so far are visible during the build");
  assert.equal(slot?.changesSpent, 2, "spend so far is visible during the build");
  assert.equal(slot?.allowance, 18);
  assert.equal(slot?.gateway, null);
  assert.equal(slot?.gatewayReason, "tunnel-not-published");
  assert.equal(slot?.supplyReason, "filling");
});

test("each gateway-null reason is its own named snapshot state", async () => {
  const runner = runnerSocket("slot-a");
  const fake = fakeContext(
    storedState({
      slots: { "slot-a": storedView("slot-a", { ownerSocketId: "socket-slot-a" }) },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  for (const gatewayReason of [
    "channel-disconnected",
    "tunnel-not-published",
    "tunnel-failed",
    "lease-credential-missing",
  ] as const) {
    await pool.webSocketMessage(
      runner as unknown as WebSocket,
      JSON.stringify({
        type: "report",
        report: report("slot-a", { gateway: null, gatewayReason }),
      }),
    );
    const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
    assert.equal(slot?.gateway, null);
    assert.equal(slot?.gatewayReason, gatewayReason, `${gatewayReason} is named, not blank`);
  }

  // A published gateway has no null reason, whatever an earlier report said.
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        gateway: { host: "127.0.0.1", port: 41_000 },
        gatewayReason: "tunnel-failed",
      }),
    }),
  );
  assert.equal(
    pool.snapshot().slots.find((entry) => entry.slot === "slot-a")?.gatewayReason,
    null,
    "a published gateway carries no null reason",
  );
});

test("a later report supersedes the saturation and gateway reasons of an earlier one", async () => {
  const runner = runnerSocket("slot-a");
  const fake = fakeContext(
    storedState({
      slots: { "slot-a": storedView("slot-a", { ownerSocketId: "socket-slot-a" }) },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const send = (over: Record<string, unknown>) =>
    pool.webSocketMessage(
      runner as unknown as WebSocket,
      JSON.stringify({ type: "report", report: report("slot-a", over) }),
    );

  await send({
    phase: "holding",
    gateway: null,
    supplyReason: "cooling-down",
    cooldownEndsAt: NOW + 60_000,
    cooldownsUsed: 2,
    gatewayReason: "tunnel-failed",
  });
  let slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.supplyReason, "cooling-down");
  assert.equal(slot?.gatewayReason, "tunnel-failed");

  await send({
    phase: "holding",
    gateway: null,
    supplyReason: "filling",
    cooldownEndsAt: null,
    cooldownsUsed: 0,
    gatewayReason: "tunnel-not-published",
  });
  slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.supplyReason, "filling", "the latest supply reason wins");
  assert.equal(slot?.cooldownEndsAt, null, "a cleared cooldown does not linger");
  assert.equal(slot?.cooldownsUsed, 0);
  assert.equal(slot?.gatewayReason, "tunnel-not-published", "the latest gateway reason wins");

  // A legacy-shaped later report supersedes with no reasons at all.
  await send({ phase: "holding", gateway: { host: "127.0.0.1", port: 41_000 } });
  slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.supplyReason, null, "no field in the latest report means no stored reason");
  assert.equal(slot?.gatewayReason, null);
});

test("losing the runner socket explains a null gateway as channel-disconnected", async () => {
  const runner = runnerSocket("slot-a");
  const fake = fakeContext(
    storedState({
      slots: { "slot-a": storedView("slot-a", { ownerSocketId: "socket-slot-a" }) },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", { gateway: null, gatewayReason: "tunnel-failed" }),
    }),
  );
  assert.equal(
    pool.snapshot().slots.find((entry) => entry.slot === "slot-a")?.gatewayReason,
    "tunnel-failed",
    "while connected, the runner's own gateway reason is shown",
  );

  runner.closed = true;
  await pool.webSocketClose(runner as unknown as WebSocket);
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.connected, false);
  assert.equal(slot?.gateway, null);
  assert.equal(
    slot?.gatewayReason,
    "channel-disconnected",
    "with no runner socket, the channel is the named reason no leases can issue",
  );
});

// ---------------------------------------------------------------------------
// Slot channel health in the snapshot (live-proxy-funnel ticket 03).
// The report's channel view is stored and published; a slot whose runner
// socket is gone shows disconnected with its last known reason, and a
// gateway-less slot always carries the named reason, never a blank.
// ---------------------------------------------------------------------------

test("the rich fixture's channel health flows onto the slot snapshot", async () => {
  const slot = await poolExpectingFixtureReport("runnerReport");
  assert.deepEqual(slot?.channel, {
    status: "connected",
    firstDialFailed: false,
    attempts: 1,
    retrying: false,
    lastError: null,
  });
  assert.equal(slot?.gatewayReason, null);
});

test("the channel-down fixture's retrying health and gateway reason flow onto the snapshot", async () => {
  const slot = await poolExpectingFixtureReport("runnerReportChannelDown");
  assert.deepEqual(slot?.channel, {
    status: "retrying",
    firstDialFailed: true,
    attempts: 2,
    retrying: true,
    lastError: "first dial failed: connect ECONNREFUSED gw.tuxpool.test:1080",
    nextRetryAt: 1760000060000,
  });
  assert.equal(slot?.gateway, null);
  assert.equal(slot?.gatewayReason, "channel-disconnected");
});

test("a legacy report leaves channel unknown but gateway explained", async () => {
  const slot = await poolExpectingFixtureReport("runnerReportLegacy");
  assert.equal(slot?.channel ?? null, null);
  assert.equal(slot?.gatewayReason, null);
});

test("a slot whose runner socket is gone shows disconnected with its last known channel health", async () => {
  const runner = runnerSocket("slot-1");
  const fake = fakeContext(
    storedState({
      slots: { "slot-1": storedView("slot-1", { ownerSocketId: "socket-slot-1" }) },
      desired: { "slot-1": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.webSocketMessage(runner as unknown as WebSocket, JSON.stringify(contractFixtures.runnerReport));

  // The socket vanishes (hibernation restart, redeploy): no close handler
  // runs, so the snapshot must derive disconnected from the live socket set
  // while keeping the last reported attempts/error as the reason.
  runner.closed = true;
  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-1");
  assert.equal(slot?.connected, false);
  assert.deepEqual(slot?.channel, {
    status: "disconnected",
    firstDialFailed: false,
    attempts: 1,
    retrying: false,
    lastError: null,
    nextRetryAt: null,
  });
  assert.deepEqual(slot?.gateway, { host: "gw.tuxpool.test", port: 1080 });
});

test("exits registered while the channel is down show gateway-null with the channel-disconnected reason", async () => {
  const fake = fakeContext(
    storedState({
      exits: {
        "198.51.100.50:30050": {
          ip: "198.51.100.50",
          port: 30_050,
          country: "US",
          city: "Springfield",
          slot: "slot-1",
          bucket: "203.0.113.9",
          live: true,
          firstSeen: NOW - MINUTE,
          lastSeen: NOW,
        },
      },
      slots: {
        "slot-1": storedView("slot-1", { gateway: null, ownerSocketId: "socket-slot-1" }),
      },
      desired: { "slot-1": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const snapshot = pool.snapshot();
  assert.equal(snapshot.exits.length, 1);
  const slot = snapshot.slots.find((entry) => entry.slot === "slot-1");
  assert.equal(slot?.connected, false);
  assert.equal(slot?.gateway, null);
  assert.equal(slot?.gatewayReason, "channel-disconnected");
  assert.equal(slot?.channel ?? null, null);
});

test("a connected slot with no gateway yet is explained as tunnel-not-published", async () => {
  const runner = runnerSocket("slot-1");
  const fake = fakeContext(
    storedState({
      slots: { "slot-1": storedView("slot-1", { ownerSocketId: "socket-slot-1" }) },
      desired: { "slot-1": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "report", report: report("slot-1", { gateway: null }) }),
  );

  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-1");
  assert.equal(slot?.connected, true);
  assert.equal(slot?.gateway, null);
  assert.equal(slot?.gatewayReason, "tunnel-not-published");
});

test("a malformed channel view in a report is ignored, not stored or crashed on", async () => {
  const runner = runnerSocket("slot-1");
  const fake = fakeContext(
    storedState({
      slots: { "slot-1": storedView("slot-1", { ownerSocketId: "socket-slot-1" }) },
      desired: { "slot-1": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-1", {
        gateway: { host: "gw.tuxpool.test", port: 1080 },
        channel: { status: "bogus", attempts: "many" },
        gatewayReason: "bogus",
      }),
    }),
  );

  const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-1");
  assert.equal(slot?.channel ?? null, null);
  assert.equal(slot?.gatewayReason, null);
  assert.deepEqual(slot?.gateway, { host: "gw.tuxpool.test", port: 1080 });
});

// ---------------------------------------------------------------------------
// Proxy health memory (ticket 02).
// ---------------------------------------------------------------------------

function proxyVerdictRequest(body: unknown): Request {
  return new Request("https://pool/proxy-verdicts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("proxy verdict endpoint updates a record and the snapshot exposes only credential-free health", async () => {
  const fake = fakeContext(undefined);
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const response = await pool.fetch(
    proxyVerdictRequest({
      key: "socks5:192.0.2.10:1080",
      verdict: "unbanned",
      username: "secret-user",
      password: "secret-pass",
      source: "stormsia",
      country: "US",
      asnOrg: "Comcast",
      asnClass: "consumer",
    }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, updated: 1, pruned: 0 });

  const snapshot = pool.snapshot();
  assert.deepEqual(snapshot.proxyHealth.counts, { knownGood: 1, cooling: 0, untested: 0 });
  assert.equal(snapshot.proxyHealth.total, 1);
  const record = snapshot.proxyHealth.records[0]!;
  assert.equal(record.key, "socks5:192.0.2.10:1080");
  assert.equal(record.status, "known-good");
  assert.equal(record.lastSeen, record.lastSeen);
  const serialized = JSON.stringify(snapshot);
  assert.equal(serialized.includes("secret-user"), false);
  assert.equal(serialized.includes("secret-pass"), false);
  assert.equal(serialized.includes("://"), false);

  const candidates = await pool.fetch(new Request("https://pool/proxy-candidates"));
  assert.equal(candidates.status, 200);
  const candidateBody = (await candidates.json()) as {
    records: Array<{ key: string; username?: string; password?: string }>;
    cooling: unknown[];
  };
  assert.equal(candidateBody.records[0]?.username, "secret-user");
  assert.equal(candidateBody.records[0]?.password, "secret-pass");
  assert.deepEqual(candidateBody.cooling, []);
});

test("a batched proxy verdict request applies every verdict in one persist and one Snapshot broadcast", async () => {
  const fake = fakeContext(undefined);
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const ui = fakeSocket({ role: "ui", slot: null, runId: null });
  fake.sockets.push(ui);

  const putsBefore = fake.puts();
  const sentBefore = ui.sent.length;
  const response = await pool.fetch(
    proxyVerdictRequest({
      verdicts: [
        {
          key: "socks5:192.0.2.21:1080",
          verdict: "unbanned",
          source: "stormsia",
          country: "US",
          asnOrg: "Comcast",
          asnClass: "consumer",
        },
        { key: "socks5:192.0.2.22:1080", verdict: "banned" },
        { key: "socks5:192.0.2.23:1080", verdict: "error" },
      ],
    }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, updated: 3, pruned: 0 });
  assert.equal(fake.puts(), putsBefore + 1, "one state persist for the whole batch");
  assert.equal(ui.sent.length, sentBefore + 1, "one Snapshot broadcast for the whole batch");
  assert.deepEqual(pool.snapshot().proxyHealth.counts, {
    knownGood: 1,
    cooling: 2,
    untested: 0,
  });

  const putsBeforeSingle = fake.puts();
  const sentBeforeSingle = ui.sent.length;
  const single = await pool.fetch(
    proxyVerdictRequest({ key: "socks5:192.0.2.24:1080", verdict: "unbanned" }),
  );
  assert.equal(single.status, 200);
  assert.deepEqual(await single.json(), { ok: true, updated: 1, pruned: 0 });
  assert.equal(fake.puts(), putsBeforeSingle + 1, "the single request still persists once");
  assert.equal(ui.sent.length, sentBeforeSingle + 1, "the single request still broadcasts once");
  assert.deepEqual(pool.snapshot().proxyHealth.counts, {
    knownGood: 2,
    cooling: 2,
    untested: 0,
  });

  const arrayResponse = await pool.fetch(
    proxyVerdictRequest([
      { key: "socks5:192.0.2.25:1080", verdict: "unbanned" },
      { key: "socks5:192.0.2.26:1080", verdict: "spent" },
    ]),
  );
  assert.equal(arrayResponse.status, 200);
  assert.equal(
    ((await arrayResponse.json()) as { updated: number }).updated,
    2,
    "a top-level array is accepted as a batch",
  );
  assert.equal(fake.puts(), putsBeforeSingle + 2, "one state persist for the array batch");
  assert.equal(ui.sent.length, sentBeforeSingle + 2, "one Snapshot broadcast for the array batch");
});

test("proxy verdict endpoint maps hard, soft and neutral verdicts and rejects malformed bodies", async () => {
  const fake = fakeContext(undefined);
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const bad = await pool.fetch(
    new Request("https://pool/proxy-verdicts", { method: "POST", body: "{}" }),
  );
  assert.equal(bad.status, 400);

  await pool.fetch(
    proxyVerdictRequest({
      verdicts: [
        { key: "socks5:192.0.2.1:1080", verdict: "banned" },
        { key: "socks5:192.0.2.2:1080", verdict: "spent" },
        { key: "socks5:192.0.2.3:1080", verdict: "error" },
        { key: "socks5:192.0.2.4:1080", verdict: "slow" },
        { key: "socks5:192.0.2.5:1080", verdict: "no-verdict" },
        { key: "socks5:192.0.2.6:1080", verdict: "mismatch" },
        { key: "socks5:192.0.2.7:1080", verdict: "excluded" },
        { key: "socks5:192.0.2.8:1080", verdict: "unbanned" },
      ],
    }),
  );
  const snapshot = pool.snapshot();
  assert.deepEqual(snapshot.proxyHealth.counts, { knownGood: 1, cooling: 6, untested: 1 });
  const byKey = new Map(snapshot.proxyHealth.records.map((record) => [record.key, record]));
  assert.equal(byKey.get("socks5:192.0.2.7:1080")?.cooldownUntil, null);
  assert.equal(byKey.get("socks5:192.0.2.7:1080")?.lastFailureReason, null);
  const hardCooldown = byKey.get("socks5:192.0.2.1:1080")?.cooldownUntil ?? 0;
  assert.ok(hardCooldown > Date.now() + 86_400_000 - 2_000);
  assert.ok(hardCooldown <= Date.now() + 86_400_000 + 2_000);
  const cooling = await pool.fetch(new Request("https://pool/proxy-candidates"));
  const coolingBody = (await cooling.json()) as {
    records: Array<{ key: string }>;
    cooling: Array<{ key: string }>;
  };
  assert.deepEqual(
    coolingBody.records.map((record) => record.key),
    ["socks5:192.0.2.8:1080", "socks5:192.0.2.7:1080"],
  );
  assert.equal(coolingBody.cooling.length, 6);
});

test("old stored proxy records are pruned past retention and surplus records evict oldest", async () => {
  const config: PoolConfig = {
    ...defaultPoolConfig(0),
    proxies: { ...defaultPoolConfig(0).proxies!, maxRecords: 2 },
    updatedAt: 1,
  };
  const old = NOW - 8 * 24 * 60 * 60_000;
  const stored = storedState({
    config,
    proxies: {
      "socks5:192.0.2.30:1080": {
        key: "socks5:192.0.2.30:1080",
        source: null,
        protocol: "socks5",
        host: "192.0.2.30",
        port: 1080,
        country: null,
        asnOrg: null,
        asnClass: null,
        uptimePct: null,
        rttMs: null,
        lastSuccessAt: old,
        lastFailureReason: null,
        lastVerdict: "unbanned",
        lastSeen: old,
        cooldownUntil: null,
      },
    },
  });
  const fake = fakeContext(stored);
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  assert.equal(pool.snapshot().proxyHealth.total, 0, "an idle past-retention record is pruned on load");

  await pool.fetch(
    proxyVerdictRequest({
      verdicts: [
        { key: "socks5:192.0.2.1:1080", verdict: "unbanned" },
        { key: "socks5:192.0.2.2:1080", verdict: "banned" },
        { key: "socks5:192.0.2.3:1080", verdict: "unbanned" },
      ],
    }),
  );
  const summary = pool.snapshot().proxyHealth;
  assert.equal(summary.total, 2);
  assert.equal(summary.records.some((record) => record.key === "socks5:192.0.2.2:1080"), false);
  assert.equal(summary.counts.knownGood, 2);
});

test("an old config without a proxies block loads with defaults in the snapshot", async () => {
  const oldConfig = {
    slots: ["slot-a"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const fake = fakeContext(storedState({ config: oldConfig }));
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  assert.deepEqual(pool.config().proxies, defaultPoolConfig(0).proxies);
  assert.deepEqual(pool.snapshot().config.proxies, defaultPoolConfig(0).proxies);
  assert.deepEqual(pool.snapshot().proxyHealth, {
    counts: { knownGood: 0, cooling: 0, untested: 0 },
    total: 0,
    records: [],
    bySource: {
      tuxler: { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
      "p2p-residential": { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
      vpngate: { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
    },
  });
});

// ---------------------------------------------------------------------------
// Runner proxy outcome reports (ticket 05).
// ---------------------------------------------------------------------------

test("a runner report with proxy success marks the proxy known-good and no credentials appear", async () => {
  const runner = runnerSocket("slot-a");
  const fake = fakeContext(
    storedState({
      slots: { "slot-a": storedView("slot-a", { ownerSocketId: "socket-slot-a" }) },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        proxyKey: "socks5:192.0.2.90:1080",
        proxyOutcome: "success",
      }),
    }),
  );
  const summary = pool.snapshot().proxyHealth;
  assert.equal(summary.counts.knownGood, 1);
  assert.equal(summary.records[0]?.key, "socks5:192.0.2.90:1080");
  assert.equal(summary.records[0]?.status, "known-good");
  const serialized = JSON.stringify(pool.snapshot());
  assert.equal(serialized.includes("@"), false);
  assert.equal(serialized.includes("://"), false);
});

test("runner report proxy failures cool down and neutral outcomes leave health unchanged", async () => {
  const runner = runnerSocket("slot-a");
  const fake = fakeContext(
    storedState({
      slots: { "slot-a": storedView("slot-a", { ownerSocketId: "socket-slot-a" }) },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const send = (over: Record<string, unknown>) =>
    pool.webSocketMessage(
      runner as unknown as WebSocket,
      JSON.stringify({ type: "report", report: report("slot-a", over) }),
    );

  await send({ proxyKey: "socks5:192.0.2.91:1080", proxyOutcome: "success" });
  const before = JSON.stringify(pool.snapshot().proxyHealth);
  for (const neutral of [
    "hold-complete",
    "budget-exhausted",
    "saturation",
    "exhaustion",
    "rotation",
    "draining",
    "drained",
    "stop-requested",
    "cancelled-removal",
  ]) {
    await send({ proxyKey: "socks5:192.0.2.91:1080", proxyOutcome: neutral });
  }
  assert.equal(JSON.stringify(pool.snapshot().proxyHealth), before);

  // Zero-spend build-failed applies the runner failure cooldown; nonzero spend is neutral.
  await send({
    proxyKey: "socks5:192.0.2.92:1080",
    proxyOutcome: "hosting-banned",
    changesSpent: 0,
  });
  let summary = pool.snapshot().proxyHealth;
  assert.equal(
    summary.records.find((record) => record.key === "socks5:192.0.2.92:1080")?.status,
    "cooling",
  );
  await send({
    proxyKey: "socks5:192.0.2.93:1080",
    proxyOutcome: "build-failed",
    changesSpent: 0,
  });
  await send({
    proxyKey: "socks5:192.0.2.94:1080",
    proxyOutcome: "build-failed",
    changesSpent: 1,
  });
  await send({
    proxyKey: "socks5:192.0.2.95:1080",
    proxyOutcome: "egress-ip-reused",
    changesSpent: 0,
  });
  summary = pool.snapshot().proxyHealth;
  assert.equal(
    summary.records.find((record) => record.key === "socks5:192.0.2.93:1080")?.status,
    "cooling",
  );
  assert.equal(
    summary.records.find((record) => record.key === "socks5:192.0.2.94:1080"),
    undefined,
    "nonzero-spend build-failed is neutral",
  );
  assert.equal(
    summary.records.find((record) => record.key === "socks5:192.0.2.95:1080")?.status,
    "cooling",
  );
  const reused = summary.records.find((record) => record.key === "socks5:192.0.2.95:1080");
  assert.ok((reused?.cooldownUntil ?? 0) > Date.now() + 86_400_000 - 2_000);
});

test("older runner reports and malformed proxy fields are still accepted without corrupting records", async () => {
  const runner = runnerSocket("slot-a");
  const fake = fakeContext(
    storedState({
      slots: { "slot-a": storedView("slot-a", { ownerSocketId: "socket-slot-a" }) },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "report", report: report("slot-a") }),
  );
  assert.deepEqual(pool.snapshot().proxyHealth, {
    counts: { knownGood: 0, cooling: 0, untested: 0 },
    total: 0,
    records: [],
    bySource: {
      tuxler: { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
      "p2p-residential": { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
      vpngate: { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
    },
  });
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        proxyKey: "socks5:user:pass@192.0.2.96:1080",
        proxyOutcome: "success",
      }),
    }),
  );
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        proxyKey: "socks5:192.0.2.97:1080",
        proxyOutcome: "unknown-outcome",
      }),
    }),
  );
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        proxyKey: 42,
        proxyOutcome: "success",
      }),
    }),
  );
  assert.equal(pool.snapshot().proxyHealth.total, 0);
});


// ---------------------------------------------------------------------------
// Hard Slot deletion and late-runner refusal (ticket 08).
// ---------------------------------------------------------------------------

test("removing a configured slot hard-deletes its exits, leases and spawn reservation", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(
    consumer,
    runner,
    {
      "198.51.100.1:30001": liveRecord({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" }),
    },
    { runId: "run-1" },
  );
  const stored = fake.state() as Record<string, unknown>;
  stored.config = {
    slots: ["slot-a"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  stored.spawnLedger = {
    day: new Date().toISOString().slice(0, 10),
    consumedMinutes: 0,
    reservations: [{ slot: "slot-a", reservedMinutes: 55, dispatchedAt: Date.now() }],
  };
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  await settle();
  const before = pool.snapshot();
  assert.equal(before.leases.length, 1);
  assert.equal(before.exits.length, 1);

  const config = { ...pool.config(), slots: [] };
  const response = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify(config),
    }),
  );
  assert.equal(response.status, 200);
  const after = pool.snapshot();
  assert.equal(after.slots.some((entry) => entry.slot === "slot-a"), false);
  assert.deepEqual(after.exits, []);
  assert.deepEqual(after.leases, []);
  assert.equal(after.config.slots.includes("slot-a"), false);
  assert.equal(
    Object.keys(fake.state().exits as Record<string, unknown>).length,
    0,
  );
  assert.equal(
    (fake.state().slots as Record<string, unknown>)["slot-a"],
    undefined,
  );
  assert.equal(
    (fake.state().desired as Record<string, unknown>)["slot-a"],
    undefined,
  );
  const ledger = fake.state().spawnLedger as { reservations: unknown[] };
  assert.deepEqual(ledger.reservations, []);
  const losses = sentLosses(consumer);
  assert.equal(losses.length, 1);
  assert.equal(losses[0]?.reason, "slot-gone");
  // The attached Runner got the existing stop Command, recorded in history.
  assert.equal(
    after.commands.some((command) => command.action === "stop" && command.slot === "slot-a"),
    true,
  );
  assert.equal(runner.closed, undefined);
});

test("a late runner socket or report for a removed slot is refused and does not recreate it", async () => {
  const config: PoolConfig = {
    slots: ["slot-a"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const runner = fakeSocket({
    role: "runner",
    slot: "slot-a",
    runId: "run-1",
    socketId: "socket-slot-a",
  });
  const fake = fakeContext(
    storedState({
      config,
      slots: { "slot-a": storedView("slot-a", { ownerSocketId: "socket-slot-a" }) },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify({ ...config, slots: [] }),
    }),
  );

  // An already-open late socket's report is refused.
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "report", report: report("slot-a") }),
  );
  const error = runner.sent
    .map((raw) => JSON.parse(raw) as { type: string; message?: string })
    .find((message) => message.type === "error");
  assert.equal(error?.message, "slot is not configured");
  assert.equal(pool.snapshot().slots.some((entry) => entry.slot === "slot-a"), false);

  // A new late runner socket is refused before upgrade.
  const refused = await pool.fetch(
    new Request("https://pool/socket", {
      headers: {
        upgrade: "websocket",
        "x-pool-role": "runner",
        "x-pool-slot": "slot-a",
      },
    }),
  );
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: "slot is not configured" });
  assert.equal(pool.snapshot().slots.some((entry) => entry.slot === "slot-a"), false);
  assert.equal(pool.snapshot().config.slots.includes("slot-a"), false);

  // A late register for the removed slot is refused and stores no exit.
  const lateRegister = await pool.fetch(
    new Request("https://pool/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        record: {
          ip: "198.51.100.99",
          relayHost: "server1.test",
          port: 30_099,
          depth: 0,
          via: [],
          country: "US",
          slot: "slot-a",
          firstSeen: NOW,
          lastSeen: NOW,
        },
      }),
    }),
  );
  assert.equal(lateRegister.status, 400);
  assert.deepEqual(await lateRegister.json(), {
    error: "register refused: slot is not configured",
  });
  assert.deepEqual(pool.snapshot().exits, []);
});

test("a configured stopped slot stays in Config and Snapshot after a config save", async () => {
  const config: PoolConfig = {
    slots: ["slot-a", "slot-b"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const fake = fakeContext(
    storedState({
      config,
      slots: { "slot-b": storedView("slot-b", { connected: false, runtime: "stopped" }) },
      desired: {
        "slot-a": { state: "running", updatedAt: NOW },
        "slot-b": { state: "stopped", updatedAt: NOW },
      },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const response = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify({ ...config, updatedAt: 0 }),
    }),
  );
  assert.equal(response.status, 200);
  const saved = pool.snapshot();
  assert.deepEqual(saved.config.slots, ["slot-a", "slot-b"]);
  const stopped = saved.slots.find((slot) => slot.slot === "slot-b");
  assert.equal(stopped?.desired, "stopped");
  assert.equal(stopped?.runtime, "stopped");
});

test("command history mentioning a removed slot stays in the server log and Snapshot", async () => {
  const oldCommand: CommandRecord = {
    id: "cmd-old",
    action: "start",
    slot: "slot-a",
    arg: "US",
    params: null,
    issuedAt: NOW - MINUTE,
    issuedBy: "ui",
    status: "delivered",
    result: "workflow dispatched",
  };
  const config: PoolConfig = {
    slots: ["slot-a"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const fake = fakeContext(
    storedState({
      config,
      commands: [
        {
          ...oldCommand,
          ackDeadlineAt: null,
          landedRuntime: "awaiting-supervisor",
          deliveredTo: null,
        },
      ],
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify({ ...config, slots: [] }),
    }),
  );
  const saved = pool.snapshot();
  assert.equal(saved.slots.some((slot) => slot.slot === "slot-a"), false);
  assert.equal(
    saved.commands.some((command) => command.id === "cmd-old" && command.slot === "slot-a"),
    true,
  );
  assert.equal(
    (fake.state().commands as CommandRecord[]).some((command) => command.id === "cmd-old"),
    true,
  );
});

// ---------------------------------------------------------------------------
// Slot removal cancels the GitHub workflow run (ticket 09).
// ---------------------------------------------------------------------------

const cancelEnv = {
  ...env,
  GITHUB_DISPATCH_TOKEN: "dispatch-token",
  GITHUB_API_BASE: "https://github.test",
};

function configWithSlots(...slots: string[]): PoolConfig {
  return {
    slots,
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
}

test("removing a connected slot cancels its correlated workflow run by run id", async () => {
  const runner = fakeSocket({
    role: "runner",
    slot: "slot-a",
    runId: "run-77",
    socketId: "socket-slot-a",
  });
  const fake = fakeContext(
    storedState({
      config: configWithSlots("slot-a"),
      slots: {
        "slot-a": storedView("slot-a", { runId: "run-77", ownerSocketId: "socket-slot-a" }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, cancelEnv as never);
  await settle();
  const calls: Array<{ url: string; method: string; auth: string | null }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      auth: new Headers(init?.headers).get("authorization"),
    });
    return new Response(null, { status: 202 });
  }) as typeof fetch;
  try {
    const response = await pool.fetch(
      new Request("https://pool/config", {
        method: "PUT",
        headers: { "content-type": "application/json", "x-pool-role": "ui" },
        body: JSON.stringify(configWithSlots()),
      }),
    );
    assert.equal(response.status, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls, [
    {
      url: "https://github.test/repos/owner/repo/actions/runs/run-77/cancel",
      method: "POST",
      auth: "Bearer dispatch-token",
    },
  ]);
  assert.equal(pool.snapshot().slots.some((slot) => slot.slot === "slot-a"), false);
  assert.equal(
    pool.snapshot().commands.some((command) => command.action === "stop" && command.slot === "slot-a"),
    true,
    "the attached runner still gets its stop command",
  );
});

test("removing an unattached slot cancels only its queued run found by display title", async () => {
  const fake = fakeContext(
    storedState({
      config: configWithSlots("slot-a", "slot-b"),
      slots: {
        "slot-a": storedView("slot-a", {
          runId: null,
          connected: false,
          runtime: "awaiting-supervisor",
          deadlineAt: NOW + 5 * MINUTE,
          ownerSocketId: null,
        }),
        "slot-b": storedView("slot-b", { runId: "run-b", connected: true }),
      },
      desired: {
        "slot-a": { state: "running", updatedAt: NOW },
        "slot-b": { state: "running", updatedAt: NOW },
      },
    }),
  );
  const pool = new PoolObject(fake.ctx, cancelEnv as never);
  await settle();
  const calls: Array<{ url: string; method: string }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.endsWith("/runs?per_page=100")) {
      return new Response(
        JSON.stringify({
          workflow_runs: [
            { id: 101, display_title: "tuxpool slot a c1", status: "queued" },
            { id: 102, display_title: "tuxpool slot b c1", status: "in_progress" },
            { id: 103, display_title: "tuxpool slot a c1", status: "completed" },
            { id: 104, display_title: "tuxpool slot ab c1", status: "in_progress" },
            { id: 105, name: "tuxpool slot a c2", status: "requested" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(null, { status: 202 });
  }) as typeof fetch;
  try {
    const response = await pool.fetch(
      new Request("https://pool/config", {
        method: "PUT",
        headers: { "content-type": "application/json", "x-pool-role": "ui" },
        body: JSON.stringify(configWithSlots("slot-b")),
      }),
    );
    assert.equal(response.status, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(
    calls.some((call) => call.url.endsWith("/actions/workflows/slot.yml/runs?per_page=100")),
    true,
  );
  const cancels = calls.filter((call) => call.url.endsWith("/cancel"));
  assert.deepEqual(
    cancels.map((call) => [call.url, call.method]),
    [
      ["https://github.test/repos/owner/repo/actions/runs/101/cancel", "POST"],
      ["https://github.test/repos/owner/repo/actions/runs/105/cancel", "POST"],
    ],
    "only live runs titled for slot a are cancelled",
  );
  const snapshot = pool.snapshot();
  assert.equal(snapshot.slots.some((slot) => slot.slot === "slot-a"), false);
  assert.equal(snapshot.slots.some((slot) => slot.slot === "slot-b"), true);
  assert.deepEqual(snapshot.config.slots, ["slot-b"]);
  assert.equal(
    snapshot.commands.some((command) => command.slot === "slot-a"),
    false,
    "an unattached removal records no stop command",
  );
});

test("cancel failures are logged safely and never block slot removal", async () => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const failures: Array<{ label: string; respond: () => Promise<Response> }> = [
    { label: "500", respond: async () => new Response("server", { status: 500 }) },
    { label: "403", respond: async () => new Response("rate", { status: 403 }) },
    { label: "404", respond: async () => new Response("missing", { status: 404 }) },
    {
      label: "network",
      respond: async () => {
        throw new Error("network down dispatch-token");
      },
    },
  ];
  try {
    for (const failure of failures) {
      const logs: string[] = [];
      console.error = (...args: unknown[]) => {
        logs.push(args.map(String).join(" "));
      };
      const fake = fakeContext(
        storedState({
          config: configWithSlots("slot-a"),
          slots: { "slot-a": storedView("slot-a", { runId: "run-fail", connected: true }) },
          desired: { "slot-a": { state: "running", updatedAt: NOW } },
        }),
      );
      const pool = new PoolObject(fake.ctx, cancelEnv as never);
      await settle();
      globalThis.fetch = (async () => failure.respond()) as typeof fetch;
      const response = await pool.fetch(
        new Request("https://pool/config", {
          method: "PUT",
          headers: { "content-type": "application/json", "x-pool-role": "ui" },
          body: JSON.stringify(configWithSlots()),
        }),
      );
      assert.equal(response.status, 200, `${failure.label}: removal succeeds`);
      assert.equal(
        pool.snapshot().slots.some((slot) => slot.slot === "slot-a"),
        false,
        `${failure.label}: no slot record remains`,
      );
      assert.equal(
        logs.some((line) => line.includes("slot-cancel-failed slot=slot-a")),
        true,
        `${failure.label}: cancel failure is logged`,
      );
      assert.equal(
        logs.some((line) => line.includes("dispatch-token")),
        false,
        `${failure.label}: token never appears in the log`,
      );
      // A late runner from the cancelled run is still refused.
      const late = await pool.fetch(
        new Request("https://pool/socket", {
          headers: {
            upgrade: "websocket",
            "x-pool-role": "runner",
            "x-pool-slot": "slot-a",
          },
        }),
      );
      assert.equal(late.status, 409, `${failure.label}: late runner refused`);
    }

    // A failed run lookup also stays safe and non-blocking.
    const logs: string[] = [];
    console.error = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    };
    const fake = fakeContext(
      storedState({
        config: configWithSlots("slot-a"),
        slots: { "slot-a": storedView("slot-a", { runId: null, connected: false }) },
        desired: { "slot-a": { state: "running", updatedAt: NOW } },
      }),
    );
    const pool = new PoolObject(fake.ctx, cancelEnv as never);
    await settle();
    globalThis.fetch = (async () => new Response("rate", { status: 429 })) as typeof fetch;
    const response = await pool.fetch(
      new Request("https://pool/config", {
        method: "PUT",
        headers: { "content-type": "application/json", "x-pool-role": "ui" },
        body: JSON.stringify(configWithSlots()),
      }),
    );
    assert.equal(response.status, 200);
    assert.equal(pool.snapshot().slots.some((slot) => slot.slot === "slot-a"), false);
    assert.equal(
      logs.some((line) => line.includes("run lookup HTTP 429")),
      true,
    );
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
});

// ---------------------------------------------------------------------------
// Auto-clean stale removed Slots (ticket 10).
// ---------------------------------------------------------------------------

function staleLease(slot: string, exit: string, socketId: string): Record<string, unknown> {
  return {
    id: `lease-${slot}`,
    slot,
    exit,
    exitIp: exit.split(":")[0],
    gateway: { host: "127.0.0.1", port: 41_000 },
    username: `lease-${slot}`,
    password: "signed-token",
    country: "US",
    issuedAt: NOW,
    expiresAt: NOW + 10 * MINUTE,
    issuedExpiresAt: NOW + 10 * MINUTE,
    consumer: "consumer-1",
    socketId,
  };
}

test("saving config auto-cleans stale slot-1 and slot-3 state while keeping configured stopped slots and history", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner1 = fakeSocket({ role: "runner", slot: "slot-1", runId: null, socketId: "socket-slot-1" });
  const runner3 = fakeSocket({ role: "runner", slot: "slot-3", runId: null, socketId: "socket-slot-3" });
  const staleExit = (ip: string, port: number, slot: string) =>
    liveRecord({ ip, port, slot });
  const oldCommand = {
    id: "cmd-stale-slot",
    action: "start",
    slot: "slot-1",
    arg: "US",
    params: null,
    issuedAt: NOW - MINUTE,
    issuedBy: "ui",
    status: "delivered",
    result: "workflow dispatched",
    ackDeadlineAt: null,
    landedRuntime: "awaiting-supervisor",
    deliveredTo: null,
  };
  const config: PoolConfig = {
    slots: ["slot-0", "slot-2"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const fake = fakeContext(
    storedState({
      config,
      slots: {
        "slot-1": storedView("slot-1", { ownerSocketId: null, connected: false }),
        "slot-3": storedView("slot-3", { ownerSocketId: "socket-slot-3" }),
        "slot-2": storedView("slot-2", { connected: false, runtime: "stopped" }),
      },
      desired: {
        "slot-1": { state: "running", updatedAt: NOW },
        "slot-3": { state: "running", updatedAt: NOW },
        "slot-2": { state: "stopped", updatedAt: NOW },
      },
      exits: {
        "198.51.100.31:30031": staleExit("198.51.100.31", 30_031, "slot-1"),
        "198.51.100.33:30033": staleExit("198.51.100.33", 30_033, "slot-3"),
      },
      leases: [
        staleLease("slot-1", "198.51.100.31:30031", "socket-consumer-1"),
        staleLease("slot-3", "198.51.100.33:30033", "socket-consumer-1"),
      ],
      spawnLedger: {
        day: new Date().toISOString().slice(0, 10),
        consumedMinutes: 0,
        reservations: [
          { slot: "slot-1", reservedMinutes: 55, dispatchedAt: NOW },
          { slot: "slot-3", reservedMinutes: 55, dispatchedAt: NOW },
          { slot: "slot-2", reservedMinutes: 55, dispatchedAt: NOW },
        ],
      },
      commands: [oldCommand],
    }),
    [consumer, runner1, runner3],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const seeded = pool.snapshot();
  assert.equal(seeded.slots.some((slot) => slot.slot === "slot-1"), true);
  assert.equal(seeded.slots.some((slot) => slot.slot === "slot-3"), true);
  assert.equal(seeded.leases.length, 2);

  const response = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify({ ...config, updatedAt: 0 }),
    }),
  );
  assert.equal(response.status, 200);
  const saved = pool.snapshot();
  assert.deepEqual(
    saved.slots.map((slot) => [slot.slot, slot.desired, slot.runtime]),
    [
      ["slot-0", "running", "awaiting-supervisor"],
      ["slot-2", "stopped", "stopped"],
    ],
  );
  assert.deepEqual(saved.exits, []);
  assert.deepEqual(saved.leases, []);
  const losses = sentLosses(consumer);
  assert.deepEqual(
    losses.map((loss) => [loss.id, loss.reason]).sort(),
    [
      ["lease-slot-1", "slot-gone"],
      ["lease-slot-3", "slot-gone"],
    ],
  );
  const ledger = fake.state().spawnLedger as { reservations: Array<{ slot: string }> };
  assert.deepEqual(ledger.reservations.map((entry) => entry.slot), ["slot-2"]);
  assert.equal(
    (fake.state().commands as Array<{ id: string }>).some((command) => command.id === "cmd-stale-slot"),
    true,
  );
  assert.equal(
    saved.commands.some((command) => command.id === "cmd-stale-slot" && command.slot === "slot-1"),
    true,
  );
  for (const runner of [runner1, runner3]) {
    assert.equal(
      runner.sent.some((raw) => {
        const message = JSON.parse(raw) as { type?: string; command?: { action?: string; slot?: string } };
        return message.type === "command" && message.command?.action === "stop";
      }),
      true,
      "an attached runner on a cleaned stale slot receives the stop command",
    );
  }
  assert.equal((fake.state().slots as Record<string, unknown>)["slot-1"], undefined);
  assert.equal((fake.state().slots as Record<string, unknown>)["slot-3"], undefined);
  assert.equal((fake.state().desired as Record<string, unknown>)["slot-1"], undefined);
  assert.equal((fake.state().desired as Record<string, unknown>)["slot-3"], undefined);
});

test("alarm reconcile auto-cleans stale slots absent from config without another config save", async () => {
  const consumer = consumerSocket("consumer-1");
  const runner = fakeSocket({
    role: "runner",
    slot: "slot-3",
    runId: null,
    socketId: "socket-slot-3",
  });
  const config: PoolConfig = {
    slots: ["slot-0"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const fake = fakeContext(
    storedState({
      config,
      slots: {
        "slot-0": storedView("slot-0", { connected: false, runtime: "stopped" }),
        "slot-3": storedView("slot-3", { ownerSocketId: null, connected: false }),
      },
      desired: {
        "slot-0": { state: "stopped", updatedAt: NOW },
        "slot-3": { state: "running", updatedAt: NOW },
      },
      exits: {
        "198.51.100.43:30043": liveRecord({ ip: "198.51.100.43", port: 30_043, slot: "slot-3" }),
      },
      leases: [staleLease("slot-3", "198.51.100.43:30043", "socket-consumer-1")],
      spawnLedger: {
        day: new Date().toISOString().slice(0, 10),
        consumedMinutes: 0,
        reservations: [{ slot: "slot-3", reservedMinutes: 55, dispatchedAt: NOW }],
      },
      commands: [
        {
          id: "cmd-mentions-slot-3",
          action: "start",
          slot: "slot-3",
          arg: "US",
          params: null,
          issuedAt: NOW - MINUTE,
          issuedBy: "ui",
          status: "delivered",
          result: "workflow dispatched",
          ackDeadlineAt: null,
          landedRuntime: "awaiting-supervisor",
          deliveredTo: null,
        },
      ],
    }),
    [consumer, runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.alarm();

  const snapshot = pool.snapshot();
  assert.deepEqual(
    snapshot.slots.map((slot) => [slot.slot, slot.desired, slot.runtime]),
    [["slot-0", "stopped", "stopped"]],
  );
  assert.deepEqual(snapshot.exits, []);
  assert.deepEqual(snapshot.leases, []);
  assert.deepEqual(sentLosses(consumer), [{ id: "lease-slot-3", reason: "slot-gone" }]);
  const ledger = fake.state().spawnLedger as { reservations: unknown[] };
  assert.deepEqual(ledger.reservations, []);
  assert.equal(
    (fake.state().slots as Record<string, unknown>)["slot-3"],
    undefined,
  );
  assert.equal(
    (fake.state().desired as Record<string, unknown>)["slot-3"],
    undefined,
  );
  assert.equal(
    snapshot.commands.some((command) => command.id === "cmd-mentions-slot-3"),
    true,
  );
  assert.equal(
    snapshot.commands.some((command) => command.action === "stop" && command.slot === "slot-3"),
    true,
    "an attached runner on an alarm-cleaned stale slot receives the stop command",
  );
  assert.equal(
    runner.sent.some((raw) => {
      const message = JSON.parse(raw) as { type?: string; command?: { action?: string } };
      return message.type === "command" && message.command?.action === "stop";
    }),
    true,
  );
});

// ---------------------------------------------------------------------------
// Source-labeled Exits and namespaced P2P identities (free-residential-exits 01).
// ---------------------------------------------------------------------------

test("a p2p residential Exit registers without a Tuxler relay chain, stays live on probe evidence and leases on its namespaced identity", async () => {
  const consumer = consumerSocket("consumer-p2p");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {});
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const response = await pool.fetch(
    registerRequest({
      ip: "198.51.100.50",
      port: 1080,
      slot: "slot-a",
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
      probedIp: "198.51.100.50",
      probeOk: true,
      lastProbeAt: NOW,
      probeExpiresAt: NOW + MINUTE,
      firstSeen: NOW,
      lastSeen: NOW,
      username: "secret-user",
      password: "secret-pass",
    }),
  );
  assert.equal(response.status, 200);

  const snapshot = pool.snapshot();
  const exit = snapshot.exits.find((record) => record.ip === "198.51.100.50");
  assert.equal(exit?.source, "p2p-residential");
  assert.equal(exit?.feed, "stormsia");
  assert.equal(exit?.protocol, "socks5");
  assert.equal(exit?.host, "proxy.example.test");
  assert.equal(exit?.live, true, "probe evidence without a relay chain still proves liveness");
  assert.equal(exit !== undefined ? exitIdentity(exit) : "", "p2p:socks5:proxy.example.test:1080");

  const lease = snapshot.leases[0];
  assert.equal(lease?.source, "p2p-residential");
  assert.equal(lease?.feed, "stormsia");
  assert.equal(lease?.exit, "p2p:socks5:proxy.example.test:1080");
  assert.equal(lease?.exitIp, "198.51.100.50");
  assert.deepEqual(parseExitIdentity(lease?.exit ?? ""), {
    source: "p2p-residential",
    protocol: "socks5",
    host: "proxy.example.test",
    port: 1080,
  });
  assert.equal(sentLeases(consumer)[0]?.source, "p2p-residential");
  assert.equal(sentLeases(consumer)[0]?.feed, "stormsia");
  const claims = await verifyLeaseToken(env.LEASE_SECRET, sentLeases(consumer)[0]?.password ?? "", {
    slot: "slot-a",
    exits: new Set([lease?.exit ?? ""]),
    username: sentLeases(consumer)[0]?.username ?? "",
  });
  assert.equal(claims?.lease, lease?.id);

  const serialized = JSON.stringify(snapshot);
  assert.ok(serialized.includes("stormsia"), "the feed attribution reaches the snapshot");
  assert.equal(serialized.includes("secret-user"), false, "credentials never reach the snapshot");
  assert.equal(serialized.includes("secret-pass"), false, "credentials never reach the snapshot");
});

test("a P2P identity and a Tuxler identity on distinct IPs coexist in leases and unregister by identity", async () => {
  const consumer = consumerSocket("consumer-both");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {});
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 2 }),
  );

  const tuxlerResponse = await pool.fetch(
    registerRequest(
      liveRecord({
        ip: "198.51.100.60",
        port: 30_060,
        slot: "slot-a",
        firstSeen: NOW,
        lastSeen: NOW,
      }),
    ),
  );
  assert.equal(tuxlerResponse.status, 200);
  const p2pResponse = await pool.fetch(
    registerRequest({
      ip: "198.51.100.61",
      port: 30_060,
      slot: "slot-a",
      source: "p2p-residential",
      protocol: "http",
      host: "proxy.example.test",
      feed: "monosans",
      country: "United States",
      city: null,
      bucket: "203.0.113.9",
      live: true,
      requestedCountry: "US",
      relayCountryIso: "US",
      registryCountry: "US",
      probedCountry: "US",
      probedIp: "198.51.100.61",
      probeOk: true,
      lastProbeAt: NOW,
      probeExpiresAt: NOW + MINUTE,
      firstSeen: NOW + 1,
      lastSeen: NOW + 1,
    }),
  );
  assert.equal(p2pResponse.status, 200);

  const snapshot = pool.snapshot();
  assert.equal(snapshot.exits.length, 2);
  assert.deepEqual(
    snapshot.leases.map((lease) => lease.exit).sort(),
    ["198.51.100.60:30060", "p2p:http:proxy.example.test:30060"],
  );
  for (const lease of snapshot.leases) {
    assert.equal(lease.source, lease.exit.startsWith("p2p:") ? "p2p-residential" : "tuxler");
    const claims = await verifyLeaseToken(env.LEASE_SECRET, sentLeases(consumer).find((sent) => sent.id === lease.id)?.password ?? "", {
      slot: "slot-a",
      exits: new Set([lease.exit]),
      username: lease.username,
    });
    assert.equal(claims?.lease, lease.id);
  }

  const removed = await pool.fetch(
    new Request("https://pool/unregister", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ip: "198.51.100.61",
        port: 30_060,
        slot: "slot-a",
        identity: "p2p:http:proxy.example.test:30060",
      }),
    }),
  );
  assert.equal(removed.status, 200);
  assert.equal(((await removed.json()) as { removed: boolean }).removed, true);
  assert.deepEqual(
    pool.snapshot().exits.map((exit) => exitIdentity(exit)),
    ["198.51.100.60:30060"],
    "removing the P2P identity leaves the Tuxler identity intact",
  );
});

test("P2P validation refuses missing protocol, credential-bearing host or feed, and legacy records load as tuxler", async () => {
  const consumer = consumerSocket("consumer-validation");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {});
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const base = {
    ip: "198.51.100.71",
    port: 1081,
    slot: "slot-a",
    source: "p2p-residential",
    country: "United States",
    requestedCountry: "US",
    relayCountryIso: "US",
    registryCountry: "US",
    probedCountry: "US",
    probeOk: true,
    lastProbeAt: NOW,
    probeExpiresAt: NOW + MINUTE,
    firstSeen: NOW,
    lastSeen: NOW,
  };
  const refused: Array<Record<string, unknown>> = [
    { ...base, host: "proxy.example.test" },
    { ...base, protocol: "socks5" },
    { ...base, protocol: "socks5", host: "user:pass@proxy.example.test" },
    { ...base, protocol: "socks5", host: "proxy.example.test", feed: "user:pass@host" },
    { ...base, protocol: "socks5", host: "proxy.example.test", registryCountry: "DE" },
    { ...base, source: "other", protocol: "socks5", host: "proxy.example.test" },
  ];
  for (const record of refused) {
    const response = await pool.fetch(registerRequest(record));
    assert.equal(response.status, 400, `must refuse ${JSON.stringify(record)}`);
  }
  assert.deepEqual(pool.snapshot().exits, []);

  const legacy = await pool.fetch(
    registerRequest({
      ip: "198.51.100.72",
      relayHost: "server53.ipsharkk.com",
      port: 30_072,
      depth: 0,
      slot: "slot-a",
      country: "United States",
      bucket: "203.0.113.9",
      live: false,
      requestedCountry: "US",
      relayCountryIso: "US",
      registryCountry: "US",
      probedCountry: "US",
      probedIp: "198.51.100.72",
      probeOk: true,
      lastProbeAt: NOW,
      probeExpiresAt: NOW + MINUTE,
      firstSeen: NOW,
      lastSeen: NOW,
    }),
  );
  assert.equal(legacy.status, 200);
  assert.equal(pool.snapshot().exits[0]?.source, "tuxler");
});

test("a VPN Gate Exit registers on its hostname identity, ignores local tunnel port changes and leases with source vpngate", async () => {
  const consumer = consumerSocket("consumer-vpngate");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = leaseFixture(consumer, runner, {}, { gateway, holdUntil: NOW + MINUTE });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );

  const first = await pool.fetch(
    registerRequest(vpngateRecord("public-vpn-1.opengw.net", "198.51.100.120", 41_001)),
  );
  assert.equal(first.status, 200);
  let snapshot = pool.snapshot();
  const exit = snapshot.exits.find((record) => record.ip === "198.51.100.120");
  assert.equal(exit?.source, "vpngate");
  assert.equal(exit?.protocol, "socks5");
  assert.equal(exit?.host, "public-vpn-1.opengw.net");
  assert.equal(exit?.port, 41_001);
  assert.equal(exit?.live, true);
  assert.equal(exit !== undefined ? exitIdentity(exit) : "", "vpngate:public-vpn-1.opengw.net");
  const lease = snapshot.leases[0];
  assert.equal(lease?.source, "vpngate");
  assert.equal(lease?.exit, "vpngate:public-vpn-1.opengw.net");
  assert.equal(lease?.exitIp, "198.51.100.120");
  assert.equal(sentLeases(consumer)[0]?.source, "vpngate");
  const claims = await verifyLeaseToken(env.LEASE_SECRET, sentLeases(consumer)[0]?.password ?? "", {
    slot: "slot-a",
    exits: new Set(["vpngate:public-vpn-1.opengw.net"]),
    username: sentLeases(consumer)[0]?.username ?? "",
  });
  assert.equal(claims?.lease, lease?.id);

  const moved = await pool.fetch(
    registerRequest(vpngateRecord("public-vpn-1.opengw.net", "198.51.100.120", 41_099)),
  );
  assert.equal(moved.status, 200);
  snapshot = pool.snapshot();
  assert.equal(snapshot.exits.length, 1, "a local tunnel port change keeps one Exit");
  assert.equal(snapshot.exits[0]?.port, 41_099);
  assert.equal(exitIdentity(snapshot.exits[0]!), "vpngate:public-vpn-1.opengw.net");
  assert.equal(snapshot.leases[0]?.exit, "vpngate:public-vpn-1.opengw.net");
});

test("a dead VPN Gate tunnel unregister records lifetime death and ends its Lease with lease-lost", async () => {
  const consumer = consumerSocket("consumer-vpngate-death");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {});
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );

  const record = vpngateRecord("dead-vpngate.opengw.net", "198.51.100.129", 41_006, {
    firstSeen: NOW - 2_000,
    lastSeen: NOW,
  });
  const registered = await pool.fetch(registerRequest(record));
  assert.equal(registered.status, 200);
  const [lease] = sentLeases(consumer);
  assert.equal(lease?.source, "vpngate");
  assert.equal(lease?.exitIp, "198.51.100.129");

  const removed = await pool.unregister({
    ip: "198.51.100.129",
    port: 41_006,
    slot: "slot-a",
    identity: "vpngate:dead-vpngate.opengw.net",
    probe: {
      probeFailure: "the VPN Gate tunnel died",
      probeOk: false,
      lastProbeAt: Date.now(),
      probeExpiresAt: Date.now(),
    },
  });
  assert.equal(removed, true);
  const snapshot = pool.snapshot();
  assert.equal(snapshot.exits.some((exit) => exit.source === "vpngate"), false);
  assert.equal(snapshot.leases.length, 0, "the dead exit's Lease is gone");
  assert.deepEqual(
    sentLosses(consumer).find((loss) => loss.id === lease?.id),
    { id: lease?.id, reason: "dead" },
    "the consumer heard lease-lost for the dead tunnel",
  );
  const summary = snapshot.proxyHealth.bySource?.vpngate;
  assert.equal(summary?.live, 0);
  assert.equal(summary?.lifetimeSamples, 1, "the death recorded one lifetime sample");
});

test("VPN Gate registration refuses malformed hostname identities and protocols", async () => {
  const consumer = consumerSocket("consumer-vpngate-invalid");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {});
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const base = vpngateRecord("public-vpn-1.opengw.net", "198.51.100.121", 41_001);
  const refused: Array<Record<string, unknown>> = [
    { ...base, host: undefined },
    { ...base, host: "" },
    { ...base, host: "bad host" },
    { ...base, host: "user@node.example.test" },
    { ...base, host: "node.example.test:1080" },
    { ...base, protocol: undefined },
    { ...base, protocol: "http" },
  ];
  for (const record of refused) {
    const response = await pool.fetch(registerRequest(record));
    assert.equal(response.status, 400, `must refuse ${JSON.stringify(record)}`);
  }
  assert.deepEqual(pool.snapshot().exits, []);
});

test("a VPN Gate Exit duplicates Tuxler, P2P and another VPN Gate record on the echoed IP", async () => {
  const fake = fakeContext(storedState());
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const tuxler = liveRecord({
    ip: "198.51.100.122",
    port: 30_122,
    slot: "slot-a",
    firstSeen: NOW - 5_000,
  });
  assert.equal((await pool.fetch(registerRequest(tuxler))).status, 200);

  const duplicate = await pool.fetch(
    registerRequest(
      vpngateRecord("duplicate-vpngate.opengw.net", "198.51.100.122", 41_001),
    ),
  );
  assert.equal(duplicate.status, 200);
  const duplicateBody = (await duplicate.json()) as RegisterResult;
  assert.equal(duplicateBody.status, "shadowed");
  assert.equal(duplicateBody.evicted[0]?.source, "vpngate");
  assert.deepEqual(
    pool.snapshot().exits.map((record) => record.source),
    ["tuxler"],
  );

  const p2pIp = "198.51.100.123";
  assert.equal(
    (
      await pool.fetch(
        registerRequest(p2pRecord("192.0.2.123", p2pIp, { firstSeen: NOW - 4_000 })),
      )
    ).status,
    200,
  );
  const vpnGateOverP2p = await pool.fetch(
    registerRequest(vpngateRecord("p2p-duplicate.opengw.net", p2pIp, 41_002)),
  );
  const vpnGateOverP2pBody = (await vpnGateOverP2p.json()) as RegisterResult;
  assert.equal(vpnGateOverP2pBody.status, "shadowed", "P2P held IP rejects a VPN Gate duplicate");

  const vpngateIp = "198.51.100.124";
  assert.equal(
    (
      await pool.fetch(
        registerRequest(
          vpngateRecord("first-vpngate.opengw.net", vpngateIp, 41_003, {
            firstSeen: NOW - 3_000,
          }),
        ),
      )
    ).status,
    200,
  );
  const secondVpnGate = await pool.fetch(
    registerRequest(vpngateRecord("second-vpngate.opengw.net", vpngateIp, 41_004)),
  );
  const secondBody = (await secondVpnGate.json()) as RegisterResult;
  assert.equal(secondBody.status, "shadowed", "another VPN Gate Exit on the IP is a duplicate");
  assert.equal(
    pool.snapshot().exits.some((record) => record.host === "second-vpngate.opengw.net"),
    false,
  );
});

test("VPN Gate lifetime, verdicts and summaries use vpngate while proxy candidates never offer it", async () => {
  const consumer = consumerSocket("consumer-vpngate-memory");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = leaseFixture(consumer, runner, {}, { gateway, holdUntil: NOW + MINUTE });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const bornAt = Date.now() - 5_000;
  const node = vpngateRecord("memory-vpngate.opengw.net", "198.51.100.125", 41_005, {
    firstSeen: bornAt,
    lastSeen: bornAt,
  });
  assert.equal((await pool.fetch(registerRequest(node))).status, 200);

  await pool.fetch(
    proxyVerdictRequest({
      verdicts: [
        proxyKeyBody("vpngate:memory-vpngate.opengw.net", {
          exitSource: "vpngate",
          country: "US",
          asnClass: "consumer",
          verdict: "unbanned",
        }),
      ],
    }),
  );
  const snapshot = pool.snapshot();
  assert.equal(snapshot.proxyHealth.bySource?.vpngate?.live, 1);
  const memory = snapshot.proxyHealth.records.find(
    (record) => record.key === "vpngate:memory-vpngate.opengw.net",
  );
  assert.equal(memory?.exitSource, "vpngate");
  assert.equal(memory?.lastVerdict, "unbanned");
  assert.equal(memory?.status, "known-good");

  const sweep = await pool.fetch(new Request("https://pool/proxy-candidates"));
  const sweepBody = (await sweep.json()) as { records: Array<{ key: string }> };
  assert.equal(
    sweepBody.records.some((record) => record.key.startsWith("vpngate:")),
    false,
  );
  const exitFill = await exitFillCandidates(pool);
  assert.equal(
    exitFill.records.some((record) => record.key.startsWith("vpngate:")),
    false,
  );

  await pool.unregister({
    ip: "198.51.100.125",
    port: 41_005,
    slot: "slot-a",
    identity: "vpngate:memory-vpngate.opengw.net",
  });
  const after = pool.snapshot().proxyHealth.bySource?.vpngate;
  assert.equal(after?.live, 0);
  assert.equal(after?.lifetimeSamples, 1);
  assert.equal(typeof after?.averageLifetimeMs, "number");
});

test("a VPN Gate node reported as running egress is not leasable or registered as an Exit", async () => {
  const consumer = consumerSocket("consumer-vpngate-egress");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = leaseFixture(consumer, runner, {}, { gateway, holdUntil: NOW + MINUTE });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const node = vpngateRecord("egress-vpngate.opengw.net", "198.51.100.126", 41_006, {
    live: false,
  });
  assert.equal((await pool.fetch(registerRequest(node))).status, 200);
  assert.equal(pool.snapshot().counts.leasable, 1);
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.equal(lease?.source, "vpngate");

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        gateway,
        holdUntil: NOW + MINUTE,
        egressProxyKey: "vpngate:egress-vpngate.opengw.net",
      }),
    }),
  );
  const exhaustion = await pool.fetch(
    registerRequest(vpngateRecord("egress-vpngate.opengw.net", "198.51.100.127", 41_007)),
  );
  assert.equal(exhaustion.status, 409, "a running egress node cannot register as another Exit");
});

test("a reported VPN Gate egress identity is refused as a Lease and exit-fill candidate while the Slot runs", async () => {
  const consumer = consumerSocket("consumer-vpngate-egress-role");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = leaseFixture(consumer, runner, {}, { gateway, holdUntil: NOW + MINUTE });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const identity = "vpngate:egress-role-vpngate.opengw.net";
  assert.equal(
    (await pool.fetch(
      registerRequest(vpngateRecord("egress-role-vpngate.opengw.net", "198.51.100.140", 41_008)),
    )).status,
    200,
  );
  assert.equal(pool.snapshot().counts.leasable, 1);

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        gateway,
        holdUntil: NOW + MINUTE,
        egressProxyKey: identity,
      }),
    }),
  );
  assert.equal(
    pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.egressProxyKey,
    identity,
  );
  assert.equal(pool.snapshot().counts.leasable, 0, "the running egress node is not leasable");
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  assert.deepEqual(sentLeases(consumer), [], "no Lease is issued for the running egress node");

  const exitFill = await exitFillCandidates(pool);
  assert.equal(
    exitFill.records.some((record) => record.key === identity),
    false,
    "exit-fill never offers the running VPN Gate egress node",
  );
  assert.equal(
    exitFill.excluded?.includes(identity),
    true,
    "the running VPN Gate egress identity is named in the exit-fill exclusions",
  );
  const refused = await pool.fetch(
    registerRequest(vpngateRecord("egress-role-vpngate.opengw.net", "198.51.100.141", 41_009)),
  );
  assert.equal(refused.status, 409);

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        gateway,
        holdUntil: NOW + MINUTE,
        egressProxyKey: null,
      }),
    }),
  );
  assert.equal(sentLeases(consumer).length, 1, "clearing the egress restores lease supply");
  assert.equal(sentLeases(consumer)[0]?.source, "vpngate");
});

test("per-source live counts and lifetime evidence update on birth and death, and survive a reload", async () => {
  const fake = fakeContext(storedState());
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const bornAt = Date.now() - 5_000;

  const tuxler = liveRecord({
    ip: "198.51.100.90",
    port: 30_090,
    slot: "slot-a",
    firstSeen: bornAt,
    lastSeen: bornAt,
  });
  assert.equal((await pool.fetch(registerRequest(tuxler))).status, 200);
  const p2p = {
    ip: "198.51.100.91",
    port: 1080,
    slot: "slot-a",
    source: "p2p-residential",
    protocol: "socks5",
    host: "lifetime.example.test",
    feed: "stormsia",
    country: "United States",
    bucket: "203.0.113.9",
    live: true,
    requestedCountry: "US",
    relayCountryIso: "US",
    registryCountry: "US",
    probedCountry: "US",
    probedIp: "198.51.100.91",
    probeOk: true,
    lastProbeAt: Date.now(),
    probeExpiresAt: Date.now() + MINUTE,
    firstSeen: bornAt,
    lastSeen: bornAt,
  };
  assert.equal((await pool.fetch(registerRequest(p2p))).status, 200);

  let summary = pool.snapshot().proxyHealth.bySource;
  assert.deepEqual(summary, {
    tuxler: { live: 1, averageLifetimeMs: null, lifetimeSamples: 0 },
    "p2p-residential": { live: 1, averageLifetimeMs: null, lifetimeSamples: 0 },
    vpngate: { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
  });
  const p2pProxy = (fake.state().proxies as Record<string, Record<string, unknown>>)[
    "socks5:lifetime.example.test:1080"
  ];
  assert.equal(p2pProxy?.bornAt, bornAt);
  assert.equal(p2pProxy?.diedAt, null);
  assert.equal(p2pProxy?.exitSource, "p2p-residential");

  await pool.unregister({ ip: "198.51.100.90", port: 30_090, slot: "slot-a" });
  const p2pKey = "p2p:socks5:lifetime.example.test:1080";
  await pool.unregister({ ip: "198.51.100.91", port: 1080, slot: "slot-a", identity: p2pKey });

  summary = pool.snapshot().proxyHealth.bySource;
  assert.deepEqual(summary?.tuxler && {
    live: summary.tuxler.live,
    samples: summary.tuxler.lifetimeSamples,
    averaged: (summary.tuxler.averageLifetimeMs ?? 0) > 0,
  }, { live: 0, samples: 1, averaged: true });
  assert.deepEqual(summary?.["p2p-residential"] && {
    live: summary["p2p-residential"].live,
    samples: summary["p2p-residential"].lifetimeSamples,
    averaged: (summary["p2p-residential"].averageLifetimeMs ?? 0) > 0,
  }, { live: 0, samples: 1, averaged: true });
  const diedProxy = (fake.state().proxies as Record<string, Record<string, unknown>>)[
    "socks5:lifetime.example.test:1080"
  ];
  assert.equal(typeof diedProxy?.diedAt, "number");

  const reloaded = new PoolObject(fake.ctx, env as never);
  await settle();
  assert.deepEqual(reloaded.snapshot().proxyHealth.bySource, summary);
});

test("legacy stored state without lifetime fields loads empty evidence defaults", async () => {
  const fake = fakeContext(storedState());
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const bySource = pool.snapshot().proxyHealth.bySource;
  assert.deepEqual(bySource, {
    tuxler: { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
    "p2p-residential": { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
    vpngate: { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
  });
  const stored = fake.state();
  assert.deepEqual(stored.exitLifetimes, {
    tuxler: { sumMs: 0, samples: 0 },
    "p2p-residential": { sumMs: 0, samples: 0 },
    vpngate: { sumMs: 0, samples: 0 },
  });
});

test("prune, duplicate eviction and slot removal each record exactly one death", async () => {
  const config: PoolConfig = {
    slots: ["slot-a", "slot-b"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const oldSeen = NOW - 31 * 60_000;
  const fake = fakeContext(
    storedState({
      config,
      exits: {
        "198.51.100.95:30095": liveRecord({
          ip: "198.51.100.95",
          port: 30_095,
          slot: "slot-a",
          firstSeen: oldSeen - 1_000,
          lastSeen: oldSeen,
        }),
        "198.51.100.96:30096": liveRecord({
          ip: "198.51.100.96",
          port: 30_096,
          slot: "slot-b",
          firstSeen: NOW - 2_000,
          lastSeen: NOW,
        }),
      },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.prune(10_000);
  let evidence = fake.state().exitLifetimes as Record<string, Record<string, number>>;
  assert.equal(evidence.tuxler?.samples, 1, "prune records one Tuxler death");

  await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(config),
    }),
  );
  evidence = fake.state().exitLifetimes as Record<string, Record<string, number>>;
  assert.equal(evidence.tuxler?.samples, 1, "saving config with the same slots records no death");

  const narrower: PoolConfig = { ...config, slots: ["slot-a"] };
  await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(narrower),
    }),
  );
  evidence = fake.state().exitLifetimes as Record<string, Record<string, number>>;
  assert.equal(evidence.tuxler?.samples, 2, "removing the slot records its held Exit once");

  await pool.fetch(
    registerRequest(
      liveRecord({
        ip: "198.51.100.97",
        port: 30_097,
        slot: "slot-a",
        firstSeen: NOW,
        lastSeen: NOW,
      }),
    ),
  );
  await pool.fetch(
    registerRequest(
      liveRecord({
        ip: "198.51.100.97",
        port: 30_098,
        slot: "slot-a",
        firstSeen: NOW - 1,
        lastSeen: NOW,
      }),
    ),
  );
  evidence = fake.state().exitLifetimes as Record<string, Record<string, number>>;
  assert.equal(evidence.tuxler?.samples, 3, "duplicate eviction records the loser once");
});

// ---------------------------------------------------------------------------
// Exit-fill candidates and two-way egress/lease exclusion (free-residential-exits 03).
// ---------------------------------------------------------------------------

function p2pRecord(
  proxyHost: string,
  exitIp: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ip: exitIp,
    port: 1080,
    slot: "slot-a",
    source: "p2p-residential",
    protocol: "socks5",
    host: proxyHost,
    feed: "stormsia",
    country: "United States",
    city: null,
    bucket: "203.0.113.9",
    live: true,
    requestedCountry: "US",
    relayCountryIso: "US",
    registryCountry: "US",
    probedCountry: "US",
    probedIp: exitIp,
    probeOk: true,
    lastProbeAt: NOW,
    probeExpiresAt: NOW + MINUTE,
    firstSeen: NOW,
    lastSeen: NOW,
    ...over,
  };
}

function vpngateRecord(
  host: string,
  exitIp: string,
  port: number,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ip: exitIp,
    port,
    slot: "slot-a",
    source: "vpngate",
    protocol: "socks5",
    host,
    country: "United States",
    city: null,
    bucket: "203.0.113.9",
    live: true,
    requestedCountry: "US",
    relayCountryIso: "US",
    registryCountry: "US",
    probedCountry: "US",
    probedIp: exitIp,
    probeOk: true,
    lastProbeAt: NOW,
    probeExpiresAt: NOW + MINUTE,
    firstSeen: NOW,
    lastSeen: NOW,
    ...over,
  };
}

function proxyKeyBody(
  key: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    key,
    verdict: "unbanned",
    username: "secret-user",
    password: "secret-pass",
    source: "stormsia",
    country: "US",
    asnOrg: "Comcast",
    asnClass: "consumer",
    ...over,
  };
}

async function exitFillCandidates(
  pool: PoolObject,
  query = "",
): Promise<{
  records: Array<{ key: string; username?: string; password?: string }>;
  cooling: Array<{ key: string; cooldownUntil: number }>;
  excluded?: string[];
}> {
  const response = await pool.fetch(
    new Request(`https://pool/exit-fill-candidates${query}`),
  );
  assert.equal(response.status, 200);
  return (await response.json()) as {
    records: Array<{ key: string; username?: string; password?: string }>;
    cooling: Array<{ key: string; cooldownUntil: number }>;
    excluded?: string[];
  };
}

test("exit-fill candidates return only US consumer records with credentials, excluding cooling, egress, own egress and active leases", async () => {
  const consumer = consumerSocket("consumer-ef");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", {
          gateway,
          ownerSocketId: "socket-slot-a",
          holdUntil: NOW + MINUTE,
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [consumer, runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.fetch(
    proxyVerdictRequest({
      verdicts: [
        proxyKeyBody("socks5:192.0.2.10:1080"),
        proxyKeyBody("socks5:192.0.2.11:1080", { asnClass: "hosting" }),
        proxyKeyBody("socks5:192.0.2.12:1080", { country: "DE" }),
        proxyKeyBody("socks5:192.0.2.13:1080", { verdict: "banned" }),
        proxyKeyBody("socks5:192.0.2.14:1080"),
        proxyKeyBody("socks5:192.0.2.15:1080"),
        proxyKeyBody("socks5:192.0.2.16:1080"),
        proxyKeyBody("socks5:192.0.2.17:1080", { country: "United States" }),
      ],
    }),
  );

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        gateway,
        holdUntil: NOW + MINUTE,
        egressProxyKey: "socks5:192.0.2.15:1080",
      }),
    }),
  );
  const registered = await pool.fetch(
    registerRequest(p2pRecord("192.0.2.14", "198.51.100.14")),
  );
  assert.equal(registered.status, 200);
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  assert.equal(sentLeases(consumer).length, 1, "the P2P proxy is leased by the consumer");
  assert.equal(pool.snapshot().leases[0]?.exit, "p2p:socks5:192.0.2.14:1080");
  assert.equal(sentLeases(consumer)[0]?.source, "p2p-residential");

  const body = await exitFillCandidates(
    pool,
    "?egress=socks5%3A192.0.2.16%3A1080",
  );
  assert.deepEqual(
    body.records.map((record) => record.key).sort(),
    ["socks5:192.0.2.10:1080", "socks5:192.0.2.17:1080"],
  );
  assert.equal(body.records[0]?.username, "secret-user");
  assert.equal(body.records[0]?.password, "secret-pass");
  assert.deepEqual(
    body.cooling.map((entry) => entry.key),
    ["socks5:192.0.2.13:1080"],
  );
  assert.deepEqual(body.excluded, [
    "socks5:192.0.2.14:1080",
    "socks5:192.0.2.15:1080",
    "socks5:192.0.2.16:1080",
  ]);
  assert.equal(JSON.stringify(body.excluded).includes("secret"), false);

  const snapshot = pool.snapshot();
  const snapshotText = JSON.stringify(snapshot);
  assert.equal(snapshotText.includes("secret-user"), false);
  assert.equal(snapshotText.includes("secret-pass"), false);
  assert.equal(snapshotText.includes("://"), false);
  assert.equal(JSON.stringify(snapshot.leases).includes("secret"), false);

  const bad = await pool.fetch(
    new Request(
      "https://pool/exit-fill-candidates?egress=socks5%3Asecret-user%3Asecret-pass%40192.0.2.16%3A1080",
    ),
  );
  assert.equal(bad.status, 400);
  const badText = await bad.text();
  assert.equal(badText.includes("secret-user"), false);
  assert.equal(badText.includes("secret-pass"), false);
});

test("a running egress proxy is excluded from exit-fill and registration and clears on new report, null report and removal", async () => {
  const consumer = consumerSocket("consumer-egress");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", {
          gateway,
          ownerSocketId: "socket-slot-a",
          holdUntil: NOW + MINUTE,
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [consumer, runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.fetch(
    proxyVerdictRequest({
      verdicts: [
        proxyKeyBody("socks5:192.0.2.40:1080"),
        proxyKeyBody("socks5:192.0.2.41:1080"),
        proxyKeyBody("socks5:192.0.2.42:1080"),
      ],
    }),
  );
  const sendReport = (egressProxyKey: string | null) =>
    pool.webSocketMessage(
      runner as unknown as WebSocket,
      JSON.stringify({
        type: "report",
        report: report("slot-a", {
          gateway,
          holdUntil: NOW + MINUTE,
          egressProxyKey,
        }),
      }),
    );

  await sendReport("socks5:192.0.2.40:1080");
  assert.equal(
    pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.egressProxyKey,
    "socks5:192.0.2.40:1080",
  );
  assert.deepEqual(
    (await exitFillCandidates(pool)).records.map((record) => record.key),
    ["socks5:192.0.2.41:1080", "socks5:192.0.2.42:1080"],
  );
  const refused = await pool.fetch(
    registerRequest(p2pRecord("192.0.2.40", "198.51.100.40")),
  );
  assert.equal(refused.status, 409);
  assert.equal(refused.ok, false);

  await sendReport("socks5:192.0.2.41:1080");
  assert.deepEqual(
    (await exitFillCandidates(pool)).records.map((record) => record.key),
    ["socks5:192.0.2.40:1080", "socks5:192.0.2.42:1080"],
    "a new report rotates the exclusion to the new egress key",
  );
  const accepted = await pool.fetch(
    registerRequest(p2pRecord("192.0.2.40", "198.51.100.40")),
  );
  assert.equal(accepted.status, 200);

  await sendReport(null);
  assert.equal(
    pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.egressProxyKey,
    null,
  );
  assert.equal(
    (await exitFillCandidates(pool)).records.some(
      (record) => record.key === "socks5:192.0.2.41:1080",
    ),
    true,
    "a null report clears the running egress exclusion",
  );

  await sendReport("socks5:192.0.2.42:1080");
  assert.equal(
    (await exitFillCandidates(pool)).records.some(
      (record) => record.key === "socks5:192.0.2.42:1080",
    ),
    false,
  );
  const config = pool.config();
  const removed = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify({ ...config, slots: [] }),
    }),
  );
  assert.equal(removed.status, 200);
  assert.equal(
    (await exitFillCandidates(pool)).records.some(
      (record) => record.key === "socks5:192.0.2.42:1080",
    ),
    true,
    "removing the egress slot clears its exclusion",
  );
});

test("a runner disconnect clears its egress proxy exclusion", async () => {
  const consumer = consumerSocket("consumer-disconnect");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = leaseFixture(
    consumer,
    runner,
    {},
    { gateway, holdUntil: NOW + MINUTE },
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.fetch(proxyVerdictRequest(proxyKeyBody("socks5:192.0.2.43:1080")));
  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        gateway,
        holdUntil: NOW + MINUTE,
        egressProxyKey: "socks5:192.0.2.43:1080",
      }),
    }),
  );
  assert.equal(
    (await exitFillCandidates(pool)).records.some(
      (record) => record.key === "socks5:192.0.2.43:1080",
    ),
    false,
  );
  runner.closed = true;
  await pool.webSocketClose(runner as unknown as WebSocket);
  assert.equal(
    pool.snapshot().slots.find((slot) => slot.slot === "slot-a")?.egressProxyKey,
    null,
  );
  assert.equal(
    (await exitFillCandidates(pool)).records.some(
      (record) => record.key === "socks5:192.0.2.43:1080",
    ),
    true,
    "the egress exclusion clears on disconnect",
  );
  const stored = (fake.state().slots as Record<string, Record<string, unknown>>)["slot-a"];
  assert.equal(stored?.egressProxyKey, null);
  const registered = await pool.fetch(
    registerRequest(p2pRecord("192.0.2.43", "198.51.100.43")),
  );
  assert.equal(registered.status, 200);
});

test("a P2P Exit whose proxy becomes a running egress is not counted leasable or leased until the egress clears", async () => {
  const consumer = consumerSocket("consumer-p2p-egress");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = leaseFixture(
    consumer,
    runner,
    {},
    { gateway, holdUntil: NOW + MINUTE },
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const registered = await pool.fetch(
    registerRequest(p2pRecord("192.0.2.44", "198.51.100.44")),
  );
  assert.equal(registered.status, 200);
  assert.equal(pool.snapshot().counts.leasable, 1);

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        gateway,
        holdUntil: NOW + MINUTE,
        egressProxyKey: "socks5:192.0.2.44:1080",
      }),
    }),
  );
  assert.equal(pool.snapshot().counts.leasable, 0, "the running egress is not leasable");
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  assert.deepEqual(sentLeases(consumer), [], "no Lease is issued while the proxy is the egress");

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({
      type: "report",
      report: report("slot-a", {
        gateway,
        holdUntil: NOW + MINUTE,
        egressProxyKey: null,
      }),
    }),
  );
  assert.equal(sentLeases(consumer).length, 1, "clearing the egress restores lease supply");
  assert.equal(pool.snapshot().leases[0]?.exit, "p2p:socks5:192.0.2.44:1080");
});

test("sweep candidates exclude an active P2P lease while non-US stays selectable, and P2P registration is refused under an active lease", async () => {
  const consumer = consumerSocket("consumer-lease-role");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = leaseFixture(
    consumer,
    runner,
    {},
    { gateway, holdUntil: NOW + MINUTE },
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.fetch(
    proxyVerdictRequest({
      verdicts: [
        proxyKeyBody("socks5:192.0.2.50:1080"),
        proxyKeyBody("socks5:192.0.2.51:1080", { country: "DE" }),
      ],
    }),
  );
  const registered = await pool.fetch(
    registerRequest(p2pRecord("192.0.2.50", "198.51.100.50")),
  );
  assert.equal(registered.status, 200);
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.equal(lease?.source, "p2p-residential");
  assert.equal(pool.snapshot().leases[0]?.exit, "p2p:socks5:192.0.2.50:1080");

  const sweep = await pool.fetch(new Request("https://pool/proxy-candidates"));
  const sweepBody = (await sweep.json()) as { records: Array<{ key: string }> };
  assert.deepEqual(
    sweepBody.records.map((record) => record.key),
    ["socks5:192.0.2.51:1080"],
    "the actively leased proxy is not offered to sweep, while the non-US proxy remains",
  );
  const exitFill = await exitFillCandidates(pool);
  assert.equal(
    exitFill.records.some((record) => record.key === "socks5:192.0.2.50:1080"),
    false,
    "exit-fill also excludes the actively leased proxy",
  );

  const refused = await pool.fetch(
    registerRequest(p2pRecord("192.0.2.50", "198.51.100.51")),
  );
  assert.equal(refused.status, 409);

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 0 }),
  );
  const afterRelease = await pool.fetch(new Request("https://pool/proxy-candidates"));
  const afterBody = (await afterRelease.json()) as { records: Array<{ key: string }> };
  assert.deepEqual(
    afterBody.records.map((record) => record.key).sort(),
    ["socks5:192.0.2.50:1080", "socks5:192.0.2.51:1080"],
    "ending the Lease clears the sweep exclusion",
  );
  assert.equal(
    (await exitFillCandidates(pool)).records.some(
      (record) => record.key === "socks5:192.0.2.50:1080",
    ),
    true,
    "ending the Lease clears the exit-fill exclusion",
  );
});

test("stored Exits and Leases written before source existed load with tuxler defaults", async () => {
  const consumer = consumerSocket("consumer-legacy");
  const runner = runnerSocket("slot-a");
  const exit = liveRecord({ ip: "198.51.100.80", port: 30_080, slot: "slot-a" });
  const lease = staleLease("slot-a", "198.51.100.80:30080", "socket-consumer-legacy");
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      exits: { "198.51.100.80:30080": exit },
      slots: {
        "slot-a": storedView("slot-a", {
          gateway: { host: "127.0.0.1", port: 41_000 },
          ownerSocketId: "socket-slot-a",
        }),
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
      leases: [lease],
    }),
    [consumer, runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const snapshot = pool.snapshot();
  assert.equal(snapshot.exits[0]?.source, "tuxler");
  assert.equal(snapshot.leases[0]?.source, "tuxler");
  assert.equal("feed" in (snapshot.leases[0] ?? {}), false);
});

test("a Slot unregister or rotation ends its held P2P Exit, loses the Lease and keeps proxy health memory", async () => {
  const consumer = consumerSocket("consumer-p2p-end");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = leaseFixture(
    consumer,
    runner,
    {},
    { gateway, holdUntil: NOW + MINUTE },
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const registered = await pool.fetch(
    registerRequest(p2pRecord("192.0.2.60", "198.51.100.60")),
  );
  assert.equal(registered.status, 200);
  const born = pool.snapshot().proxyHealth.bySource?.["p2p-residential"]?.live;
  assert.equal(born, 1);
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.equal(lease?.source, "p2p-residential");

  await pool.unregister({
    ip: "198.51.100.60",
    port: 1080,
    slot: "slot-a",
    identity: "p2p:socks5:192.0.2.60:1080",
  });
  assert.deepEqual(sentLosses(consumer), [{ id: lease?.id, reason: "unregistered" }]);
  const snapshot = pool.snapshot();
  assert.deepEqual(snapshot.exits, []);
  assert.deepEqual(snapshot.leases, []);
  const p2pSummary = snapshot.proxyHealth.bySource?.["p2p-residential"];
  assert.equal(p2pSummary?.live, 0);
  assert.equal(p2pSummary?.lifetimeSamples, 1);
  assert.equal(typeof p2pSummary?.averageLifetimeMs, "number");
  const record = snapshot.proxyHealth.records.find(
    (entry) => entry.key === "socks5:192.0.2.60:1080",
  );
  assert.equal(record?.exitSource, "p2p-residential");
  assert.equal(typeof record?.lastSeen, "number");
});

test("Slot removal and runner disconnect end held P2P Exits with lease-lost while proxy memory survives", async () => {
  for (const ending of ["removal", "disconnect"] as const) {
    const consumer = consumerSocket(`consumer-p2p-${ending}`);
    const runner = runnerSocket("slot-a");
    const gateway = { host: "127.0.0.1", port: 41_000 };
    const fake = leaseFixture(
      consumer,
      runner,
      {},
      { gateway, holdUntil: NOW + MINUTE },
    );
    const pool = new PoolObject(fake.ctx, env as never);
    await settle();
    const config = pool.config();
    const host = ending === "removal" ? "192.0.2.61" : "192.0.2.62";
    const exitIp = ending === "removal" ? "198.51.100.61" : "198.51.100.62";
    const registered = await pool.fetch(registerRequest(p2pRecord(host, exitIp)));
    assert.equal(registered.status, 200);
    await pool.webSocketMessage(
      consumer as unknown as WebSocket,
      JSON.stringify({ type: "demand", parallel: 1 }),
    );
    const [lease] = sentLeases(consumer);
    assert.equal(lease?.source, "p2p-residential");

    if (ending === "removal") {
      const removed = await pool.fetch(
        new Request("https://pool/config", {
          method: "PUT",
          headers: { "content-type": "application/json", "x-pool-role": "ui" },
          body: JSON.stringify({ ...config, slots: [] }),
        }),
      );
      assert.equal(removed.status, 200);
    } else {
      runner.closed = true;
      await pool.webSocketClose(runner as unknown as WebSocket);
    }
    assert.deepEqual(sentLosses(consumer), [{ id: lease?.id, reason: "slot-gone" }]);
    const snapshot = pool.snapshot();
    assert.deepEqual(
      snapshot.exits.filter((exit) => exit.source === "p2p-residential"),
      [],
      `${ending} ends the held P2P Exit`,
    );
    assert.deepEqual(snapshot.leases, []);
    assert.equal(
      snapshot.proxyHealth.records.some(
        (record) => record.key === `socks5:${host}:1080` && record.exitSource === "p2p-residential",
      ),
      true,
      `${ending} keeps proxy health memory`,
    );
    assert.ok(
      (snapshot.proxyHealth.bySource?.["p2p-residential"]?.lifetimeSamples ?? 0) >= 1,
      `${ending} records the P2P Exit death`,
    );
  }
});

test("mixed Tuxler and P2P residential Exits count as leasable and allocate equally under demand without a source filter", async () => {
  const consumer = consumerSocket("consumer-mixed-leasable");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = leaseFixture(consumer, runner, {}, { gateway, holdUntil: NOW + MINUTE });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const tuxler = await pool.fetch(
    registerRequest(liveRecord({ ip: "198.51.100.80", port: 30_080, slot: "slot-a" })),
  );
  assert.equal(tuxler.status, 200);
  const p2p = await pool.fetch(
    registerRequest(p2pRecord("192.0.2.80", "198.51.100.81")),
  );
  assert.equal(p2p.status, 200);

  const before = pool.snapshot();
  assert.equal(before.counts.exits, 2);
  assert.equal(before.counts.uniqueIps, 2);
  assert.equal(before.counts.leasable, 2, "both sources count in Snapshot leasable");

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    // A source field is not part of consumer demand; it must not narrow supply.
    JSON.stringify({ type: "demand", parallel: 2, country: "US", source: "tuxler" }),
  );
  const leases = sentLeases(consumer);
  assert.equal(leases.length, 2, "both sources are offered under the same demand");
  assert.deepEqual(
    leases.map((lease) => lease.source).sort(),
    ["p2p-residential", "tuxler"],
  );
  const after = pool.snapshot();
  assert.equal(after.counts.leased, 2);
  assert.equal(after.counts.leasable, 0);
});

test("country-filtered demand accepts a Tuxler Exit and a P2P Exit through the same filter", async () => {
  const consumer = consumerSocket("consumer-mixed-country");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = leaseFixture(
    consumer,
    runner,
    {},
    { gateway, holdUntil: NOW + MINUTE, country: "any" },
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const tuxler = await pool.fetch(
    registerRequest(liveRecord({ ip: "198.51.100.82", port: 30_082, slot: "slot-a" })),
  );
  assert.equal(tuxler.status, 200);
  const p2p = await pool.fetch(
    registerRequest(
      p2pRecord("192.0.2.82", "198.51.100.83", {
        country: "Germany",
        requestedCountry: "DE",
        relayCountryIso: "DE",
        registryCountry: "DE",
        probedCountry: "DE",
      }),
    ),
  );
  assert.equal(p2p.status, 200);

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1, country: "DE" }),
  );
  assert.deepEqual(sentLeases(consumer).map((lease) => lease.source), ["p2p-residential"]);
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 0, country: "DE" }),
  );
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1, country: "US" }),
  );
  assert.deepEqual(
    sentLeases(consumer).map((lease) => lease.source),
    ["p2p-residential", "tuxler"],
    "each source passes the same country and demand filters",
  );
});

test("P2P register, lease and loss leave Tuxler changesSpent and allowance unchanged", async () => {
  const consumer = consumerSocket("consumer-p2p-accounting");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = leaseFixture(
    consumer,
    runner,
    {},
    { gateway, holdUntil: NOW + MINUTE, changesSpent: 4, allowance: 6 },
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const slotAccounting = () => {
    const slot = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
    return { changesSpent: slot?.changesSpent, allowance: slot?.allowance };
  };
  assert.deepEqual(slotAccounting(), { changesSpent: 4, allowance: 6 });

  const registered = await pool.fetch(
    registerRequest(p2pRecord("192.0.2.90", "198.51.100.90")),
  );
  assert.equal(registered.status, 200);
  assert.deepEqual(slotAccounting(), { changesSpent: 4, allowance: 6 });

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  const [lease] = sentLeases(consumer);
  assert.equal(lease?.source, "p2p-residential");
  assert.deepEqual(slotAccounting(), { changesSpent: 4, allowance: 6 });

  const removed = await pool.unregister({
    ip: "198.51.100.90",
    port: 1080,
    slot: "slot-a",
    identity: "p2p:socks5:192.0.2.90:1080",
  });
  assert.equal(removed, true);
  assert.deepEqual(sentLosses(consumer), [{ id: lease?.id, reason: "unregistered" }]);
  assert.deepEqual(slotAccounting(), { changesSpent: 4, allowance: 6 });
});

test("registering a P2P residential Exit is not a Tuxler root fresh-yield observation", async () => {
  const consumer = consumerSocket("consumer-p2p-yield");
  const runner = runnerSocket("slot-a");
  const fake = leaseFixture(consumer, runner, {});
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const p2p = await pool.fetch(
    registerRequest(p2pRecord("192.0.2.91", "198.51.100.91", { depth: 0, via: [] })),
  );
  assert.equal(p2p.status, 200);
  assert.deepEqual(fake.state().recentRootIps, [], "a P2P Exit is not a Tuxler root IP");
  assert.deepEqual(
    fake.state().rootYieldObservations,
    [],
    "a P2P Exit is not a Tuxler root yield observation",
  );

  // A distinct residential IP on a Tuxler root still feeds the fresh-yield signal.
  const tuxler = await pool.fetch(
    registerRequest(liveRecord({ ip: "198.51.100.92", port: 30_092, slot: "slot-a" })),
  );
  assert.equal(tuxler.status, 200);
  const observations = fake.state().rootYieldObservations as Array<{
    outcome?: string;
  }>;
  assert.equal(observations.at(-1)?.outcome, "fresh");
  assert.ok(
    (fake.state().recentRootIps as Array<{ ip?: string }>).some(
      (entry) => entry.ip === "198.51.100.92",
    ),
  );
});

test("a P2P probe-failure unregister ends its Lease as dead while the proxy memory record remains", async () => {
  const consumer = consumerSocket("consumer-p2p-dead");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = leaseFixture(
    consumer,
    runner,
    {},
    { gateway, holdUntil: NOW + MINUTE },
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.fetch(
    proxyVerdictRequest({
      verdicts: [
        proxyKeyBody("socks5:192.0.2.70:1080", { exitSource: "p2p-residential" }),
      ],
    }),
  );
  const registered = await pool.fetch(
    registerRequest(p2pRecord("192.0.2.70", "198.51.100.70")),
  );
  assert.equal(registered.status, 200);
  const registeredBody = (await registered.json()) as { status: string };
  assert.equal(registeredBody.status, "kept");
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );
  await settle();
  const [lease] = sentLeases(consumer);
  assert.equal(lease?.source, "p2p-residential");
  assert.equal(pool.snapshot().leases[0]?.exit, "p2p:socks5:192.0.2.70:1080");

  const refreshed = await pool.fetch(
    registerRequest(
      p2pRecord("192.0.2.70", "198.51.100.70", {
        lastProbeAt: NOW + 100,
        probeExpiresAt: NOW + 2 * MINUTE,
      }),
    ),
  );
  assert.equal(refreshed.status, 200, "the owning slot may refresh its leased P2P Exit");

  const transition = await pool.fetch(
    new Request("https://pool/unregister", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ip: "198.51.100.70",
        port: 1080,
        slot: "slot-a",
        identity: "p2p:socks5:192.0.2.70:1080",
        probeFailure: "probe tunnel",
        probeOk: false,
      }),
    }),
  );
  assert.equal(transition.status, 200);
  assert.deepEqual(await transition.json(), { removed: true });
  assert.deepEqual(sentLosses(consumer), [{ id: lease?.id, reason: "dead" }]);
  const snapshot = pool.snapshot();
  assert.deepEqual(snapshot.exits, [], "the dead P2P Exit leaves leasable supply");
  assert.deepEqual(snapshot.leases, []);
  const memory = snapshot.proxyHealth.records.find(
    (record) => record.key === "socks5:192.0.2.70:1080",
  );
  assert.equal(memory?.exitSource, "p2p-residential");
  assert.equal(
    typeof (fake.state().proxies as Record<string, Record<string, unknown>>)[
      "socks5:192.0.2.70:1080"
    ]?.diedAt,
    "number",
  );
});

test("Tuxler birth and death timestamps persist in lifetime memory across a reload", async () => {
  const fake = fakeContext(storedState());
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const bornAt = Date.now() - 6_000;
  const record = liveRecord({
    ip: "198.51.100.98",
    port: 30_098,
    slot: "slot-a",
    firstSeen: bornAt,
    lastSeen: bornAt,
  });
  assert.equal((await pool.fetch(registerRequest(record))).status, 200);
  const memory = () =>
    fake.state().exitLifetimeRecords as
      | Record<string, { source?: string; bornAt?: number; diedAt?: number | null }>
      | undefined;
  assert.equal(memory()?.["198.51.100.98:30098"]?.source, "tuxler");
  assert.equal(memory()?.["198.51.100.98:30098"]?.bornAt, bornAt);
  assert.equal(memory()?.["198.51.100.98:30098"]?.diedAt, null);

  await pool.unregister({ ip: "198.51.100.98", port: 30_098, slot: "slot-a" });
  assert.equal(typeof memory()?.["198.51.100.98:30098"]?.diedAt, "number");
  const before = memory();

  const reloaded = new PoolObject(fake.ctx, env as never);
  await settle();
  assert.deepEqual(
    reloaded.snapshot().proxyHealth.bySource?.tuxler?.lifetimeSamples,
    1,
  );
  assert.deepEqual(memory(), before);
});

test("a non-live stored Exit is not counted in the per-source live total", async () => {
  const fake = fakeContext(storedState());
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const stale = liveRecord({
    ip: "198.51.100.99",
    port: 30_099,
    slot: "slot-a",
    probeExpiresAt: NOW - 1,
  });
  assert.equal((await pool.fetch(registerRequest(stale))).status, 200);
  const snapshot = pool.snapshot();
  const exit = snapshot.exits.find((entry) => entry.ip === "198.51.100.99");
  assert.equal(exit?.live, false);
  assert.equal(snapshot.proxyHealth.bySource?.tuxler?.live, 0);
});

test("a shadowed duplicate newcomer adds no lifetime birth or death sample", async () => {
  const fake = fakeContext(storedState());
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const holder = liveRecord({
    ip: "198.51.100.100",
    port: 30_100,
    slot: "slot-a",
    firstSeen: NOW - 5_000,
  });
  assert.equal((await pool.fetch(registerRequest(holder))).status, 200);
  const newcomer = liveRecord({
    ip: "198.51.100.100",
    port: 30_101,
    slot: "slot-b",
    firstSeen: NOW + 1,
  });
  const response = await pool.fetch(registerRequest(newcomer));
  const body = (await response.json()) as { status: string; evicted: unknown[] };
  assert.equal(body.status, "shadowed");
  assert.equal(body.evicted.length, 1);
  const summary = pool.snapshot().proxyHealth.bySource?.tuxler;
  assert.equal(summary?.live, 1);
  assert.equal(summary?.lifetimeSamples, 0, "the losing newcomer records no death sample");
  const records = fake.state().exitLifetimeRecords as Record<string, unknown>;
  assert.equal("198.51.100.100:30101" in records, false);
  assert.equal(
    pool.snapshot().exits.some((entry) => entry.port === 30_101),
    false,
  );
});

test("a duplicate IP across sources is shadowed so the Pool never holds both", async () => {
  const fake = fakeContext(storedState());
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  const tuxler = liveRecord({
    ip: "198.51.100.101",
    port: 30_102,
    slot: "slot-a",
    firstSeen: NOW - 5_000,
  });
  assert.equal((await pool.fetch(registerRequest(tuxler))).status, 200);
  const p2p = p2pRecord("192.0.2.101", "198.51.100.101", {
    firstSeen: NOW,
    lastSeen: NOW,
  });
  const response = await pool.fetch(registerRequest(p2p));
  const body = (await response.json()) as { status: string; evicted: Array<{ source?: string }> };
  assert.equal(body.status, "shadowed");
  assert.equal(body.evicted.length, 1);
  const exits = pool.snapshot().exits;
  assert.equal(exits.length, 1);
  assert.equal(exits[0]?.source, "tuxler");
});

test("one P2P probe failure leaves its Snapshot Exit live, leasable and leased; the second ends it dead", async () => {
  const relay = await FakeRelay.start({
    changes: Array.from({ length: 4 }, (_, index) => ({
      kind: "changed" as const,
      ip: `198.51.100.${10 + index}`,
    })),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: {
      "server1.ipsharkk.com": "forward" as const,
      "127.0.0.1": "forward" as const,
    },
  });
  const consumer = consumerSocket("consumer-p2p-heartbeat");
  const runner = runnerSocket("slot-a");
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = leaseFixture(consumer, runner, {}, { gateway, holdUntil: NOW + MINUTE });
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 1 }),
  );

  let p2pRegistrations = 0;
  const unregistered: UnregisterRequest[] = [];
  const registry: PoolRegistry = {
    async register(record: ExitRecord): Promise<RegisterResult> {
      if (record.source !== "p2p-residential") return { status: "kept", evicted: [] };
      p2pRegistrations += 1;
      const response = await pool.fetch(
        registerRequest(record as unknown as Record<string, unknown>),
      );
      assert.equal(response.status, 200);
      return (await response.json()) as RegisterResult;
    },
    async heartbeat() {},
    async prune() {
      return [];
    },
    async list() {
      const response = await pool.fetch(new Request("https://pool/list"));
      return (await response.json()) as ExitRecord[];
    },
    async unregister(request: UnregisterRequest) {
      if (request.identity?.startsWith("p2p:") !== true) return false;
      unregistered.push(request);
      const response = await pool.fetch(
        new Request("https://pool/unregister", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ip: request.ip,
            port: request.port,
            slot: request.slot,
            ...(request.identity === undefined ? {} : { identity: request.identity }),
            ...(request.probe?.probeFailure === undefined
              ? {}
              : { probeFailure: request.probe.probeFailure }),
            ...(request.probe?.probeOk === undefined
              ? {}
              : { probeOk: request.probe.probeOk }),
            ...(request.probe?.lastProbeAt === undefined
              ? {}
              : { lastProbeAt: request.probe.lastProbeAt }),
            ...(request.probe?.probeExpiresAt === undefined
              ? {}
              : { probeExpiresAt: request.probe.probeExpiresAt }),
          }),
        }),
      );
      assert.equal(response.status, 200);
      return ((await response.json()) as { removed: boolean }).removed;
    },
  };

  const candidate: ProxyCandidateRecord = {
    key: "socks5:p2p-live.example.test:26501",
    source: "stormsia",
    exitSource: null,
    protocol: "socks5",
    host: "p2p-live.example.test",
    port: 26_501,
    username: "live-user",
    password: "live-pass",
    country: "US",
    asnOrg: "Comcast",
    asnClass: "consumer",
    uptimePct: null,
    rttMs: null,
    lastSuccessAt: null,
    lastFailureReason: null,
    lastVerdict: null,
    lastSeen: Date.now(),
    cooldownUntil: null,
    status: "known-good",
  };
  let exitFillFetches = 0;
  const exitFillPool = {
    async fetchExitFillCandidates() {
      exitFillFetches += 1;
      return { records: exitFillFetches === 1 ? [candidate] : [], cooling: [] };
    },
    async reportVerdicts() {},
  };
  const pending: Array<(result: ProbeResult) => void> = [];
  const livenessProbe: ExitFillEchoFn = () =>
    new Promise<ProbeResult>((resolve) => {
      pending.push(resolve);
    });
  const inbox = new CommandInbox();
  const logs: string[] = [];
  const running = runSlot({
    email: "operator@example.test",
    password: "correct-horse-battery",
    relayHost: "127.0.0.1",
    slot: "slot-a",
    roots: 1,
    branch: 0,
    country: "any",
    holdMinutes: 0.1,
    pacingMs: 0,
    tickMs: 5,
    probeIntervalMs: 100,
    heartbeatMs: 15,
    resolveEndpoint: relay.resolve,
    bucketReader: async () => ({
      clientIp: "203.0.113.9",
      changesUsed: 0,
      changesLimit: 10,
      premium: false,
      resetAt: null,
      tier: "free",
    }),
    probe: async (input) => ({ kind: "ok", ip: input.ip, country: "US" }),
    registry,
    inbox,
    log: (line) => logs.push(line),
    exitFillPool,
    exitFillFeeds: [],
    exitFillEcho: async () => ({
      kind: "ok",
      ip: "198.51.100.88",
      country: "US",
    }),
    exitFillProbe: livenessProbe,
    exitFillLookup: (async () => ({
      asn: 7922,
      prefix: "192.0.2.0/24",
      country: "US",
      name: "Comcast",
    })) as AsnLookup,
  });
  let stop: Promise<string> | null = null;
  const p2pLogs = (): number =>
    logs.filter((line) => line.startsWith("p2p probe:")).length;
  const step = async (detail: string): Promise<void> => {
    const before = p2pLogs();
    const started = await waitUntil(() => pending.length > 0, 4_000);
    assert.equal(started, true, "a P2P liveness probe started");
    const resolve = pending.shift()!;
    resolve({ kind: "tunnel", detail });
    const completed = await waitUntil(() => p2pLogs() > before, 4_000);
    assert.equal(completed, true, "the P2P liveness round completed");
  };
  const identity = "p2p:socks5:p2p-live.example.test:26501";
  try {
    const registered = await waitUntil(
      () => pool.snapshot().exits.some((exit) => exitIdentity(exit) === identity),
      6_000,
    );
    assert.equal(registered, true, "the P2P Exit registered in the Pool");
    const leased = await waitUntil(() => sentLeases(consumer).length > 0, 4_000);
    assert.equal(leased, true, "the P2P Exit was leased");
    const lease = sentLeases(consumer)[0];
    assert.ok(lease !== undefined);

    const countBeforeFailure = p2pRegistrations;
    await step("first definitive failure");
    const heartbeatRegistered = await waitUntil(
      () => p2pRegistrations > countBeforeFailure,
      2_000,
    );
    assert.equal(heartbeatRegistered, true, "the heartbeat re-registered the held P2P Exit");
    const afterFirst = pool.snapshot();
    assert.equal(
      afterFirst.exits.find((exit) => exitIdentity(exit) === identity)?.live,
      true,
      "one failure leaves the P2P Exit live in the Snapshot",
    );
    assert.equal(
      afterFirst.leases.some((entry) => entry.id === lease.id),
      true,
      "one failure keeps the Lease active",
    );
    assert.deepEqual(sentLosses(consumer), []);

    // With no consumer demand the live P2P Exit is leasable again; demand then
    // takes a fresh Lease that the second failure must end as dead.
    await pool.webSocketMessage(
      consumer as unknown as WebSocket,
      JSON.stringify({ type: "demand", parallel: 0 }),
    );
    const released = pool.snapshot();
    assert.deepEqual(released.leases, []);
    assert.equal(released.counts.leasable, 1, "one failure leaves the P2P Exit leasable");
    consumer.sent.length = 0;
    await pool.webSocketMessage(
      consumer as unknown as WebSocket,
      JSON.stringify({ type: "demand", parallel: 1 }),
    );
    const secondLease = sentLeases(consumer)[0];
    assert.ok(secondLease !== undefined, "the live P2P Exit takes a fresh Lease");

    await step("second consecutive failure");
    const removed = await waitUntil(
      () => unregistered.some((entry) => entry.identity === identity),
      4_000,
    );
    assert.equal(removed, true, "the second failure unregistered the P2P Exit");
    const afterSecond = pool.snapshot();
    assert.deepEqual(afterSecond.exits, []);
    assert.equal(afterSecond.counts.leasable, 0);
    assert.deepEqual(afterSecond.leases, []);
    assert.deepEqual(sentLosses(consumer), [{ id: secondLease.id, reason: "dead" }]);
    assert.ok(
      logs.some((line) => line.startsWith("p2p probe:") && line.includes("1 retired")),
      "the second failure requested a P2P refill pass",
    );
    stop = inbox.push({
      id: "cmd-stop-p2p-live",
      action: "stop",
      slot: "slot-a",
      arg: null,
      params: null,
      issuedAt: Date.now(),
      issuedBy: "ui",
      status: "queued",
      result: null,
    });
    await running;
    assert.equal(await stop, "stopped");
  } finally {
    for (const resolve of pending.splice(0)) {
      resolve({ kind: "ok", ip: "198.51.100.88", country: "US" });
    }
    if (stop === null) {
      stop = inbox.push({
        id: "cmd-stop-p2p-live-fallback",
        action: "stop",
        slot: "slot-a",
        arg: null,
        params: null,
        issuedAt: Date.now(),
        issuedBy: "ui",
        status: "queued",
        result: null,
      });
    }
    await stop;
    await running;
    await relay.close();
  }
});

test("qualified P2P proxy memory survives a Slot Cycle and a Pool reload for the next Slot", async () => {
  const gateway = { host: "127.0.0.1", port: 41_000 };
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-a", "slot-b"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-a": storedView("slot-a", {
          gateway,
          ownerSocketId: "socket-slot-a",
          holdUntil: NOW + MINUTE,
        }),
      },
      desired: {
        "slot-a": { state: "running", updatedAt: NOW },
        "slot-b": { state: "running", updatedAt: NOW },
      },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();
  await pool.fetch(
    proxyVerdictRequest({
      verdicts: [
        proxyKeyBody("socks5:192.0.2.80:1080", {
          username: "cycle-user",
          password: "cycle-pass",
          exitSource: "p2p-residential",
        }),
      ],
    }),
  );
  const registered = await pool.fetch(
    registerRequest(p2pRecord("192.0.2.80", "198.51.100.80")),
  );
  assert.equal(registered.status, 200);
  await pool.unregister({
    ip: "198.51.100.80",
    port: 1080,
    slot: "slot-a",
    identity: "p2p:socks5:192.0.2.80:1080",
  });
  assert.deepEqual(pool.snapshot().exits, []);

  const reloaded = new PoolObject(fake.ctx, env as never);
  await settle();
  const candidates = await exitFillCandidates(reloaded);
  const candidate = candidates.records.find(
    (record) => record.key === "socks5:192.0.2.80:1080",
  );
  assert.ok(candidate !== undefined, "the next Slot sees the qualified proxy in memory");
  assert.equal(candidate.username, "cycle-user");
  assert.equal(candidate.password, "cycle-pass");
  assert.equal(
    reloaded.snapshot().proxyHealth.records.find(
      (record) => record.key === "socks5:192.0.2.80:1080",
    )?.status,
    "known-good",
  );

  const next = await reloaded.fetch(
    registerRequest(
      p2pRecord("192.0.2.80", "198.51.100.81", {
        slot: "slot-b",
        firstSeen: NOW + 1_000,
        lastSeen: NOW + 1_000,
        lastProbeAt: NOW + 1_000,
        probeExpiresAt: NOW + 1_000 + MINUTE,
      }),
    ),
  );
  assert.equal(next.status, 200, "the next Slot registers the remembered proxy as its P2P Exit");
  const snapshot = reloaded.snapshot();
  assert.equal(snapshot.exits[0]?.source, "p2p-residential");
  assert.equal(snapshot.exits[0]?.slot, "slot-b");
  const snapshotText = JSON.stringify(snapshot);
  assert.equal(snapshotText.includes("cycle-user"), false, "snapshot memory stays credential-free");
  assert.equal(snapshotText.includes("cycle-pass"), false, "snapshot memory stays credential-free");
});

// ---------------------------------------------------------------------------
// Auto slot runtime and seed-gated auto-spawn (vpngate 08).
// ---------------------------------------------------------------------------

function captureDispatchFetch(): {
  calls: Array<{ url: string; inputs: Record<string, string> | null }>;
  restore: () => void;
} {
  const calls: Array<{ url: string; inputs: Record<string, string> | null }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    let inputs: Record<string, string> | null = null;
    try {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        inputs?: Record<string, string>;
      };
      inputs = parsed.inputs ?? null;
    } catch {
      inputs = null;
    }
    calls.push({ url: String(input), inputs });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

interface AutoSeedFixtureOptions {
  slots?: string[];
  desired?: "running" | "stopped";
  onlineUsNodes?: number;
  lastRefreshAt?: number;
  tunnelHealth?: boolean;
  defaults?: Partial<PoolConfig["defaults"]>;
}

function autoSeedFixture(options: AutoSeedFixtureOptions = {}) {
  const slots = options.slots ?? ["slot-0"];
  const slot = slots[0] ?? "slot-0";
  const runner = runnerSocket(slot);
  const now = Date.now();
  const config: PoolConfig = {
    slots,
    defaults: {
      ...defaultPoolConfig(0).defaults,
      ...options.defaults,
    },
    updatedAt: 1,
  };
  const tunnelHealth =
    options.tunnelHealth === false
      ? undefined
      : {
          egressNode: "vpngate:egress.opengw.net",
          activeUsExitTunnels: 1,
          lastRefreshAt: options.lastRefreshAt ?? now,
          onlineUsNodes: options.onlineUsNodes ?? 32,
        };
  const fake = fakeContext(
    storedState({
      config,
      slots: {
        [slot]: storedView(slot, {
          ownerSocketId: `socket-${slot}`,
          gateway: { host: "127.0.0.1", port: 41_000 },
          ...(tunnelHealth === undefined ? {} : { tunnelHealth }),
        }),
      },
      desired: {
        [slot]: { state: options.desired ?? "running", updatedAt: now },
      },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  return { pool, fake, runner, slot };
}

test("a fresh running declared seed report dispatches auto-0 through the workflow path without touching config inventory", async () => {
  const { pool, fake, slot } = autoSeedFixture({ onlineUsNodes: 32 });
  await settle();
  const stub = captureDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }

  assert.equal(stub.calls.length, 1, "one auto slot is dispatched beyond the one declared slot");
  assert.match(stub.calls[0]?.url ?? "", /\/actions\/workflows\/[^/]+\/dispatches$/);
  assert.equal(stub.calls[0]?.inputs?.slot, "auto-0");
  assert.equal(stub.calls[0]?.inputs?.autoSpawnEnabled, "true");
  assert.equal(stub.calls[0]?.inputs?.maxTotalSlots, "8");
  assert.equal(stub.calls[0]?.inputs?.vpnTunnelCap, "32");
  const snapshot = pool.snapshot();
  assert.deepEqual(snapshot.config.slots, [slot], "auto slots never enter operator config inventory");
  const auto = snapshot.slots.find((entry) => entry.slot === "auto-0");
  assert.equal(auto?.auto, true);
  assert.equal(auto?.desired, "running");
  assert.equal(auto?.runtime, "awaiting-supervisor");
  assert.equal(auto?.spawnDecision?.outcome, "approved");
  assert.equal(auto?.spawnDecision?.reason, "auto-spawn-capacity");
  assert.equal(
    snapshot.commands.some(
      (command) => command.action === "start" && command.slot === "auto-0" && command.issuedBy === "alarm",
    ),
    true,
  );
  assert.equal(
    "auto-0" in (fake.state().slots as Record<string, unknown>),
    true,
    "the auto slot runtime view is persisted",
  );
});

test("no fresh seed from a running declared slot creates no auto slot", async () => {
  const cases: Array<{
    name: string;
    options: AutoSeedFixtureOptions;
    reason: string;
  }> = [
    {
      name: "missing report",
      options: { tunnelHealth: false },
      reason: "auto-spawn-seed-missing",
    },
    {
      name: "stale report",
      options: { lastRefreshAt: Date.now() - 6 * MINUTE },
      reason: "auto-spawn-seed-stale",
    },
    {
      name: "stopped declared seed",
      options: { desired: "stopped", onlineUsNodes: 200 },
      reason: "auto-spawn-seed-stopped",
    },
    {
      name: "disabled auto-spawn",
      options: { defaults: { autoSpawnEnabled: false }, onlineUsNodes: 200 },
      reason: "auto-spawn-disabled",
    },
  ];
  for (const entry of cases) {
    const { pool } = autoSeedFixture(entry.options);
    await settle();
    const stub = captureDispatchFetch();
    try {
      await pool.alarm();
    } finally {
      stub.restore();
    }
    assert.deepEqual(stub.calls, [], `${entry.name}: no auto slot is dispatched`);
    const snapshot = pool.snapshot();
    assert.equal(
      snapshot.slots.some((slot) => slot.slot.startsWith("auto-")),
      false,
      `${entry.name}: no auto slot exists`,
    );
    assert.equal(
      snapshot.slots.find((slot) => slot.slot === "slot-0")?.autoSpawnDecision?.reason,
      entry.reason,
      `${entry.name}: named reason`,
    );
  }
});

test("auto slot count reserves stopped declared slots and never exceeds the total ceiling", async () => {
  const now = Date.now();
  const runner = runnerSocket("slot-0");
  const config: PoolConfig = {
    slots: ["slot-0", "slot-1"],
    defaults: { ...defaultPoolConfig(0).defaults, maxTotalSlots: 8 },
    updatedAt: 1,
  };
  const fake = fakeContext(
    storedState({
      config,
      slots: {
        "slot-0": storedView("slot-0", {
          ownerSocketId: "socket-slot-0",
          tunnelHealth: {
            egressNode: "vpngate:egress.opengw.net",
            activeUsExitTunnels: 1,
            lastRefreshAt: now,
            onlineUsNodes: 100,
          },
        }),
        "slot-1": storedView("slot-1", {
          connected: false,
          runtime: "stopped",
          ownerSocketId: null,
        }),
      },
      desired: {
        "slot-0": { state: "running", updatedAt: now },
        "slot-1": { state: "stopped", updatedAt: now },
      },
    }),
    [runner],
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();
  const stub = captureDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }
  // online 100 => ceil(100/31) = 4 total slots; 2 declared (one stopped) => 2 auto.
  assert.deepEqual(
    stub.calls.map((call) => call.inputs?.slot),
    ["auto-0", "auto-1"],
  );
  assert.equal(pool.snapshot().config.slots.includes("slot-1"), true, "stopped declared slot stays declared");

  const cappedRunner = runnerSocket("slot-0");
  const capped = fakeContext(
    storedState({
      config: {
        ...config,
        defaults: { ...defaultPoolConfig(0).defaults, maxTotalSlots: 2 },
      },
      slots: {
        "slot-0": storedView("slot-0", {
          ownerSocketId: "socket-slot-0",
          tunnelHealth: {
            egressNode: "vpngate:egress.opengw.net",
            activeUsExitTunnels: 1,
            lastRefreshAt: now,
            onlineUsNodes: 200,
          },
        }),
        "slot-1": storedView("slot-1", { connected: false, runtime: "stopped" }),
      },
      desired: {
        "slot-0": { state: "running", updatedAt: now },
        "slot-1": { state: "stopped", updatedAt: now },
      },
    }),
    [cappedRunner],
  );
  const cappedPool = new PoolObject(capped.ctx, dispatchEnv as never);
  await settle();
  const cappedStub = captureDispatchFetch();
  try {
    await cappedPool.alarm();
  } finally {
    cappedStub.restore();
  }
  assert.deepEqual(cappedStub.calls, [], "two declared slots already fill the ceiling of two");
});

test("auto slots remain in snapshots across a Durable Object reload while alive", async () => {
  const { pool, fake } = autoSeedFixture({ onlineUsNodes: 32 });
  await settle();
  const stub = captureDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }
  assert.equal(pool.snapshot().slots.some((entry) => entry.slot === "auto-0" && entry.auto === true), true);

  const reloaded = new PoolObject(fake.ctx, dispatchEnv as never);
  await settle();
  const auto = reloaded.snapshot().slots.find((entry) => entry.slot === "auto-0");
  assert.equal(auto?.auto, true);
  assert.equal(auto?.desired, "running");
  assert.deepEqual(reloaded.snapshot().config.slots, ["slot-0"]);
});

test("auto-capacity dispatch bypasses demand and yield gates but paces on the runner-minutes backstop", async () => {
  const { pool } = autoSeedFixture({ onlineUsNodes: 32 });
  await settle();
  // A live Exit above zero demand plus no yield signal would refuse an ordinary Tuxler spawn.
  await pool.register(
    liveRecord({
      ip: "198.51.100.60",
      port: 30_060,
      slot: "slot-0",
      firstSeen: Date.now(),
      lastSeen: Date.now(),
      probeExpiresAt: Date.now() + MINUTE,
    }) as never,
  );
  const stub = captureDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }
  assert.equal(stub.calls.length, 1, "auto capacity ignores speculative and low-yield refusals");
  const auto = pool.snapshot().slots.find((entry) => entry.slot === "auto-0");
  assert.equal(auto?.spawnDecision?.outcome, "approved");
  assert.equal(auto?.spawnDecision?.reason, "auto-spawn-capacity");

  const today = new Date().toISOString().slice(0, 10);
  const pacedRunner = runnerSocket("slot-0");
  const now = Date.now();
  const pacedFake = fakeContext(
    storedState({
      config: {
        slots: ["slot-0"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots: {
        "slot-0": storedView("slot-0", {
          ownerSocketId: "socket-slot-0",
          gateway: { host: "127.0.0.1", port: 41_000 },
          tunnelHealth: {
            egressNode: "vpngate:egress.opengw.net",
            activeUsExitTunnels: 1,
            lastRefreshAt: now,
            onlineUsNodes: 32,
          },
        }),
      },
      desired: { "slot-0": { state: "running", updatedAt: now } },
      spawnLedger: { day: today, consumedMinutes: 700, reservations: [] },
    }),
    [pacedRunner],
  );
  const pacedPool = new PoolObject(pacedFake.ctx, dispatchEnv as never);
  await settle();
  const pacedStub = captureDispatchFetch();
  try {
    await pacedPool.alarm();
  } finally {
    pacedStub.restore();
  }
  assert.deepEqual(pacedStub.calls, [], "the daily backstop paces the auto dispatch");
  const pacedAuto = pacedPool.snapshot().slots.find((entry) => entry.slot === "auto-0");
  assert.equal(pacedAuto?.spawnDecision?.outcome, "paced");
  assert.equal(pacedAuto?.spawnDecision?.reason, "runner-minutes-backstop");
});

test("surplus auto slots drain gracefully before removal while declared slots are never auto-drained", async () => {
  const consumer = consumerSocket("consumer-1");
  const autoRunner = fakeSocket({
    role: "runner",
    slot: "auto-0",
    runId: "auto-run-1",
    socketId: "socket-auto-0",
  });
  const declaredRunner = runnerSocket("slot-0");
  const holdUntil = Date.now() + 10 * MINUTE;
  const config: PoolConfig = {
    slots: ["slot-0"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const fake = fakeContext(
    storedState({
      config,
      slots: {
        "slot-0": storedView("slot-0", {
          runtime: "stopped",
          connected: false,
          ownerSocketId: null,
        }),
        "auto-0": storedView("auto-0", {
          ownerSocketId: "socket-auto-0",
          gateway: { host: "127.0.0.1", port: 41_000 },
          holdUntil,
          runId: "auto-run-1",
        }),
      },
      desired: {
        "slot-0": { state: "stopped", updatedAt: NOW },
        "auto-0": { state: "running", updatedAt: NOW },
      },
      exits: {
        "198.51.100.70:30070": liveRecord({
          ip: "198.51.100.70",
          port: 30_070,
          slot: "auto-0",
          firstSeen: NOW,
          lastSeen: NOW,
        }),
      },
    }),
    [consumer, autoRunner, declaredRunner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "demand", parallel: 2 }),
  );
  const [lease] = sentLeases(consumer);
  assert.ok(lease !== undefined, "the auto slot supplies a lease while it is serving");

  await pool.alarm();

  const drains = autoRunner.sent
    .map((raw) => JSON.parse(raw) as { type?: string; command?: { action?: string; id?: string } })
    .filter((message) => message.type === "command" && message.command?.action === "drain");
  assert.equal(drains.length, 1, "the surplus auto slot receives a graceful drain command");
  const afterAlarm = pool.snapshot();
  assert.deepEqual(sentLosses(consumer), [], "starting the drain breaks no lease");
  assert.equal(afterAlarm.leases.some((entry) => entry.id === lease.id), true);
  const retiring = afterAlarm.slots.find((entry) => entry.slot === "auto-0");
  assert.equal(retiring?.auto, true);
  assert.equal(retiring?.retiring, true);
  assert.equal(retiring?.spawnDecision?.reason, "auto-spawn-seed-stopped");
  assert.equal(
    declaredRunner.sent.some((raw) => {
      const message = JSON.parse(raw) as { type?: string; command?: { action?: string } };
      return message.type === "command" && message.command?.action === "drain";
    }),
    false,
    "a declared slot is never auto-drained",
  );

  // A retiring slot is offered no new Lease even before the runner acknowledges.
  await pool.register(
    liveRecord({
      ip: "198.51.100.71",
      port: 30_071,
      slot: "auto-0",
      firstSeen: NOW,
      lastSeen: NOW,
    }) as never,
  );
  assert.equal(sentLeases(consumer).length, 1, "the retiring auto slot takes no new lease");

  const drainId = drains[0]?.command?.id;
  assert.ok(drainId !== undefined);
  await pool.webSocketMessage(
    autoRunner as unknown as WebSocket,
    JSON.stringify({ type: "ack", id: drainId, ok: true, result: "draining" }),
  );
  const drainingSnapshot = pool.snapshot();
  const draining = drainingSnapshot.slots.find((entry) => entry.slot === "auto-0");
  assert.equal(draining?.runtime, "draining");
  assert.equal(
    drainingSnapshot.leases.some((entry) => entry.id === lease.id),
    true,
    "the draining auto slot keeps its existing lease",
  );
  assert.deepEqual(sentLosses(consumer), []);

  await pool.webSocketMessage(
    consumer as unknown as WebSocket,
    JSON.stringify({ type: "release", id: lease.id }),
  );
  assert.equal(pool.snapshot().leases.length, 0);

  await pool.webSocketClose(autoRunner as unknown as WebSocket);
  autoRunner.closed = true;
  await pool.alarm();
  const finalSnapshot = pool.snapshot();
  assert.equal(
    finalSnapshot.slots.some((entry) => entry.slot === "auto-0"),
    false,
    "the auto slot is removed after its drain completes",
  );
  assert.equal(
    finalSnapshot.slots.some((entry) => entry.slot === "slot-0"),
    true,
    "the declared slot remains",
  );
  assert.equal(finalSnapshot.config.slots.includes("auto-0"), false);
  assert.deepEqual(sentLosses(consumer), [], "removal after the lease ended reported no lease loss");
});

test("surplus and disabled auto-spawn paths name their drain reason and stop auto-spawn", async () => {
  const auto0 = fakeSocket({
    role: "runner",
    slot: "auto-0",
    runId: "auto-run-0",
    socketId: "socket-auto-0",
  });
  const auto1 = fakeSocket({
    role: "runner",
    slot: "auto-1",
    runId: "auto-run-1",
    socketId: "socket-auto-1",
  });
  const seed = runnerSocket("slot-0");
  const now = Date.now();
  const config: PoolConfig = {
    slots: ["slot-0"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const fake = fakeContext(
    storedState({
      config,
      slots: {
        "slot-0": storedView("slot-0", {
          ownerSocketId: "socket-slot-0",
          gateway: { host: "127.0.0.1", port: 41_000 },
          tunnelHealth: {
            egressNode: "vpngate:egress.opengw.net",
            activeUsExitTunnels: 1,
            lastRefreshAt: now,
            onlineUsNodes: 32,
          },
        }),
        "auto-0": storedView("auto-0", {
          ownerSocketId: "socket-auto-0",
          gateway: { host: "127.0.0.1", port: 41_001 },
        }),
        "auto-1": storedView("auto-1", {
          ownerSocketId: "socket-auto-1",
          gateway: { host: "127.0.0.1", port: 41_002 },
        }),
      },
      desired: {
        "slot-0": { state: "running", updatedAt: now },
        "auto-0": { state: "running", updatedAt: now },
        "auto-1": { state: "running", updatedAt: now },
      },
    }),
    [seed, auto0, auto1],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.alarm();
  const first = pool.snapshot();
  const surplus = first.slots.find((entry) => entry.slot === "auto-1");
  assert.equal(surplus?.spawnDecision?.reason, "auto-spawn-surplus");
  assert.equal(
    auto1.sent.some((raw) => (JSON.parse(raw) as { type?: string }).type === "command"),
    true,
    "the surplus auto slot receives a drain",
  );
  assert.equal(
    auto0.sent.some((raw) => (JSON.parse(raw) as { type?: string }).type === "command"),
    false,
    "the wanted auto slot is left alone",
  );

  const disabled: PoolConfig = {
    ...config,
    defaults: { ...config.defaults, autoSpawnEnabled: false },
  };
  const response = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify(disabled),
    }),
  );
  assert.equal(response.status, 200);
  const afterDisable = pool.snapshot();
  assert.equal(afterDisable.config.slots.includes("auto-0"), false);
  const disabled0 = afterDisable.slots.find((entry) => entry.slot === "auto-0");
  assert.equal(disabled0?.spawnDecision?.reason, "auto-spawn-disabled");
  assert.equal(
    auto0.sent.some((raw) => (JSON.parse(raw) as { type?: string }).type === "command"),
    true,
    "disabling auto-spawn drains a live auto slot",
  );
});

// ---------------------------------------------------------------------------
// Auto-slot operator controls and auto-spawn suppression (vpngate 09).
// ---------------------------------------------------------------------------

interface AutoControlFixtureOptions {
  onlineUsNodes?: number;
  includeAuto?: boolean;
  suppression?: unknown;
}

function autoControlFixture(options: AutoControlFixtureOptions = {}) {
  const now = Date.now();
  const seedRunner = runnerSocketFor("slot-0");
  const auto0 = fakeSocket({
    role: "runner",
    slot: "auto-0",
    runId: "auto-run-0",
    socketId: "socket-auto-0",
  });
  const auto1 = fakeSocket({
    role: "runner",
    slot: "auto-1",
    runId: "auto-run-1",
    socketId: "socket-auto-1",
  });
  const includeAuto = options.includeAuto !== false;
  const slots: Record<string, unknown> = {
    "slot-0": storedView("slot-0", {
      ownerSocketId: "socket-slot-0",
      gateway: { host: "127.0.0.1", port: 41_000 },
      tunnelHealth: {
        egressNode: "vpngate:egress.opengw.net",
        activeUsExitTunnels: 1,
        lastRefreshAt: now,
        onlineUsNodes: options.onlineUsNodes ?? 64,
      },
    }),
  };
  const desired: Record<string, unknown> = {
    "slot-0": { state: "running", updatedAt: now },
  };
  if (includeAuto) {
    slots["auto-0"] = storedView("auto-0", {
      ownerSocketId: "socket-auto-0",
      gateway: { host: "127.0.0.1", port: 41_001 },
      runId: "auto-run-0",
    });
    slots["auto-1"] = storedView("auto-1", {
      ownerSocketId: "socket-auto-1",
      gateway: { host: "127.0.0.1", port: 41_002 },
      runId: "auto-run-1",
    });
    desired["auto-0"] = { state: "running", updatedAt: now };
    desired["auto-1"] = { state: "running", updatedAt: now };
  }
  const fake = fakeContext(
    storedState({
      config: {
        slots: ["slot-0"],
        defaults: defaultPoolConfig(0).defaults,
        updatedAt: 1,
      },
      slots,
      desired,
      ...(options.suppression === undefined
        ? {}
        : { autoSpawnSuppression: options.suppression }),
    }),
    includeAuto ? [seedRunner, auto0, auto1] : [seedRunner],
  );
  const pool = new PoolObject(fake.ctx, dispatchEnv as never);
  return { pool, fake, seedRunner, auto0, auto1 };
}

test("operator stop of an auto slot removes it, records suppression and leaves other live auto slots untouched", async () => {
  const { pool, fake, auto0, auto1 } = autoControlFixture();
  await settle();

  const stop = await pool.command({ action: "stop", slot: "auto-0" }, "ui");
  assert.equal(stop.status, "delivered");
  const snapshot = pool.snapshot();
  assert.equal(
    snapshot.slots.some((entry) => entry.slot === "auto-0"),
    false,
    "stopping an auto slot removes it",
  );
  assert.equal(
    snapshot.slots.some((entry) => entry.slot === "auto-1" && entry.retiring === false),
    true,
    "another live auto slot is not removed solely by the suppression",
  );
  assert.equal(
    snapshot.slots.find((entry) => entry.slot === "auto-1")?.runtime,
    "holding",
  );
  assert.equal(snapshot.config.slots.includes("auto-0"), false);
  assert.equal(snapshot.config.slots.includes("auto-1"), false);
  assert.equal(
    snapshot.slots.find((entry) => entry.slot === "slot-0")?.autoSpawnDecision?.reason,
    "auto-spawn-suppressed-operator-stop",
    "the suppression and its named reason are visible in the snapshot",
  );
  assert.deepEqual(
    (fake.state().autoSpawnSuppression as { reason?: string; slot?: string } | undefined)?.reason,
    "operator-stop",
  );
  assert.equal(
    auto0.sent.some((raw) => {
      const message = JSON.parse(raw) as {
        type?: string;
        command?: { action?: string; slot?: string };
      };
      return (
        message.type === "command" &&
        message.command?.action === "stop" &&
        message.command?.slot === "auto-0"
      );
    }),
    true,
    "the connected auto slot runner receives its stop",
  );

  const stub = captureDispatchFetch();
  let reloadedReason: string | undefined;
  try {
    await pool.alarm();
    const reloaded = new PoolObject(fake.ctx, dispatchEnv as never);
    await settle();
    reloadedReason = reloaded
      .snapshot()
      .slots.find((entry) => entry.slot === "slot-0")?.autoSpawnDecision?.reason;
  } finally {
    stub.restore();
  }
  assert.deepEqual(stub.calls, [], "no replacement auto slot is dispatched while suppressed");
  assert.equal(
    auto1.sent.some((raw) => {
      const message = JSON.parse(raw) as { type?: string };
      return message.type === "command";
    }),
    false,
    "other live auto slots receive no drain from suppression alone",
  );
  assert.equal(
    reloadedReason,
    "auto-spawn-suppressed-operator-stop",
    "suppression persists across a Durable Object reload",
  );
});

test("operator drain of an auto slot drains it, records suppression and creates no replacement", async () => {
  const { pool, auto0, auto1 } = autoControlFixture();
  await settle();

  const drain = await pool.command({ action: "drain", slot: "auto-0" }, "ui");
  assert.equal(drain.status, "delivered");
  const afterDrain = pool.snapshot();
  const draining = afterDrain.slots.find((entry) => entry.slot === "auto-0");
  assert.equal(draining?.retiring, true);
  assert.equal(draining?.spawnDecision?.reason, "auto-spawn-suppressed-operator-drain");
  assert.equal(
    afterDrain.slots.find((entry) => entry.slot === "slot-0")?.autoSpawnDecision?.reason,
    "auto-spawn-suppressed-operator-drain",
  );
  assert.equal(
    afterDrain.slots.find((entry) => entry.slot === "auto-1")?.retiring,
    false,
    "the other live auto slot is untouched",
  );
  const auto0Commands = auto0.sent
    .map((raw) => JSON.parse(raw) as { type?: string; command?: { action?: string; id?: string } })
    .filter((message) => message.type === "command");
  assert.equal(auto0Commands.length, 1);
  assert.equal(auto0Commands[0]?.command?.action, "drain");
  assert.equal(
    auto1.sent.some((raw) => (JSON.parse(raw) as { type?: string }).type === "command"),
    false,
  );

  const stub = captureDispatchFetch();
  try {
    await pool.alarm();
  } finally {
    stub.restore();
  }
  assert.deepEqual(stub.calls, [], "drain suppression blocks a replacement auto slot");

  const drainId = auto0Commands[0]?.command?.id;
  assert.ok(drainId !== undefined);
  await pool.webSocketMessage(
    auto0 as unknown as WebSocket,
    JSON.stringify({ type: "ack", id: drainId, ok: true, result: "draining" }),
  );
  auto0.closed = true;
  await pool.alarm();
  const finalSnapshot = pool.snapshot();
  assert.equal(
    finalSnapshot.slots.some((entry) => entry.slot === "auto-0"),
    false,
    "the drained auto slot is removed after the runner leaves",
  );
  assert.equal(
    finalSnapshot.slots.some((entry) => entry.slot === "auto-1" && entry.retiring === false),
    true,
  );
  assert.equal(finalSnapshot.config.slots.includes("auto-0"), false);
  assert.equal(finalSnapshot.config.slots.includes("auto-1"), false);
});

test("operator rotate is accepted for an auto slot without setting suppression", async () => {
  const { pool, fake, auto0 } = autoControlFixture();
  await settle();

  const rotate = await pool.command(
    { action: "rotate", slot: "auto-0", arg: "198.51.100.7" },
    "ui",
  );
  assert.equal(rotate.status, "delivered");
  assert.equal(
    auto0.sent.some((raw) => {
      const message = JSON.parse(raw) as {
        type?: string;
        command?: { action?: string; slot?: string; arg?: string };
      };
      return (
        message.type === "command" &&
        message.command?.action === "rotate" &&
        message.command?.slot === "auto-0" &&
        message.command?.arg === "198.51.100.7"
      );
    }),
    true,
  );
  assert.equal(fake.state().autoSpawnSuppression ?? null, null);
  const snapshot = pool.snapshot();
  assert.equal(snapshot.slots.some((entry) => entry.slot === "auto-0" && entry.auto === true), true);
  assert.equal(snapshot.config.slots.includes("auto-0"), false);
  assert.equal(
    snapshot.slots.find((entry) => entry.slot === "slot-0")?.autoSpawnDecision?.reason,
    "auto-spawn-capacity",
  );
});

test("toggling auto-spawn off and on or changing max total slots clears suppression and reconciles again", async () => {
  const { pool } = autoControlFixture({
    onlineUsNodes: 64,
    includeAuto: false,
    suppression: { reason: "operator-stop", slot: "auto-0", at: NOW },
  });
  await settle();

  const stub = captureDispatchFetch();
  try {
    await pool.alarm();
    assert.equal(stub.calls.length, 0, "suppressed auto-spawn creates nothing");

    const current = pool.config();
    const disable = await pool.fetch(
      new Request("https://pool/config", {
        method: "PUT",
        headers: { "content-type": "application/json", "x-pool-role": "ui" },
        body: JSON.stringify({
          ...current,
          defaults: { ...current.defaults, autoSpawnEnabled: false },
        }),
      }),
    );
    assert.equal(disable.status, 200);
    await pool.alarm();
    assert.equal(stub.calls.length, 0, "disabled auto-spawn creates nothing");

    const enable = await pool.fetch(
      new Request("https://pool/config", {
        method: "PUT",
        headers: { "content-type": "application/json", "x-pool-role": "ui" },
        body: JSON.stringify({
          ...current,
          defaults: { ...current.defaults, autoSpawnEnabled: true },
        }),
      }),
    );
    assert.equal(enable.status, 200);
    await pool.alarm();
    assert.deepEqual(
      stub.calls.map((call) => call.inputs?.slot),
      ["auto-0", "auto-1"],
      "toggling auto-spawn off and on clears suppression and reconciliation creates auto slots again",
    );
    assert.deepEqual(pool.snapshot().config.slots, ["slot-0"]);

    const stop = await pool.command({ action: "stop", slot: "auto-0" }, "ui");
    assert.equal(stop.status, "acked");
    await pool.alarm();
    assert.equal(
      pool.snapshot().slots.find((entry) => entry.slot === "slot-0")?.autoSpawnDecision?.reason,
      "auto-spawn-suppressed-operator-stop",
    );
    const callsBeforeCeiling = stub.calls.length;
    await pool.alarm();
    assert.equal(stub.calls.length, callsBeforeCeiling, "no replacement while suppressed");

    const ceiling = await pool.fetch(
      new Request("https://pool/config", {
        method: "PUT",
        headers: { "content-type": "application/json", "x-pool-role": "ui" },
        body: JSON.stringify({
          ...current,
          defaults: {
            ...current.defaults,
            autoSpawnEnabled: true,
            maxTotalSlots: 9,
          },
        }),
      }),
    );
    assert.equal(ceiling.status, 200);
    await pool.alarm();
    assert.equal(stub.calls.length, callsBeforeCeiling + 1);
    assert.equal(stub.calls[callsBeforeCeiling]?.inputs?.slot, "auto-0");
    const snapshot = pool.snapshot();
    assert.equal(
      snapshot.slots.find((entry) => entry.slot === "slot-0")?.autoSpawnDecision?.reason ===
        "auto-spawn-suppressed-operator-stop",
      false,
      "changing max total slots clears suppression",
    );
    assert.equal(snapshot.config.slots.includes("auto-0"), false);
    assert.equal(snapshot.config.slots.includes("auto-1"), false);
  } finally {
    stub.restore();
  }
});
