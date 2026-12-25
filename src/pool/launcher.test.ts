/**
 * The Slot launcher seam: fake-launcher core behaviour through Slot state,
 * Commands and the Snapshot, plus env selection of the GitHub launcher.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { defaultPoolConfig, type PoolConfig } from "./config.ts";
import { PoolCore, type PoolCoreEnv } from "./core.ts";
import type {
  SlotCancelRequest,
  SlotLaunchRequest,
  SlotLaunchResult,
  SlotLauncher,
} from "./launcher.ts";
import type { CommandRecord } from "./protocol.ts";
import type { PoolRuntimeAdapter, PoolSocket } from "./runtime.ts";

const MINUTE = 60_000;
const NOW = Date.now();

interface FakeSocket extends PoolSocket {
  attachment: unknown;
  sent: string[];
  closed?: boolean;
  send(data: string): void;
  deserializeAttachment(): unknown;
  serializeAttachment(value: unknown): void;
}

function fakeSocket(): FakeSocket {
  return {
    attachment: null,
    sent: [],
    send(data: string) {
      this.sent.push(data);
    },
    deserializeAttachment() {
      return this.attachment;
    },
    serializeAttachment(value: unknown) {
      this.attachment = value;
    },
  };
}

function fakeRuntime(initial: unknown) {
  let stored: unknown = initial;
  let alarm: number | null = null;
  const puts: unknown[] = [];
  const alarms: number[] = [];
  const sockets: FakeSocket[] = [];
  const runtime: PoolRuntimeAdapter = {
    storage: {
      getPool: async () => stored,
      putPool: async (value) => {
        stored = value;
        puts.push(value);
      },
      getAlarm: async () => alarm,
      setAlarm: async (at) => {
        alarm = at;
        alarms.push(at);
      },
    },
    runExclusive: async (fn) => await fn(),
    acceptWebSocket: (socket) => {
      sockets.push(socket as FakeSocket);
    },
    getWebSockets: () => sockets.filter((socket) => socket.closed !== true),
    createWebSocketPair: () => {
      const client = fakeSocket();
      const server = fakeSocket();
      return { client, server };
    },
    webSocketResponse: () =>
      new Response(null, {
        status: 200,
        headers: { "x-test-upgrade": "accepted" },
      }),
  };
  return { runtime, puts, alarms, state: () => stored, sockets };
}

class FakeLauncher implements SlotLauncher {
  readonly name = "fake";
  configured = true;
  starts: SlotLaunchRequest[] = [];
  evidenceCalls: string[][] = [];
  cancels: SlotCancelRequest[] = [];
  liveSlots: ReadonlySet<string> | null = null;
  startError: Error | null = null;
  cancelError: Error | null = null;
  result = "runner started";
  runId: string | null = "local-run-1";
  ref: string | null = "container-1";

  isConfigured(): boolean {
    return this.configured;
  }

  unconfiguredReason(): string {
    return "fake launcher is not configured";
  }

  async start(request: SlotLaunchRequest): Promise<SlotLaunchResult> {
    this.starts.push(request);
    if (this.startError !== null) throw this.startError;
    return { result: this.result, runId: this.runId, ref: this.ref };
  }

  async readRunEvidence(slots: readonly string[]): Promise<ReadonlySet<string> | null> {
    this.evidenceCalls.push([...slots]);
    return this.liveSlots;
  }

  async cancel(request: SlotCancelRequest): Promise<void> {
    this.cancels.push(request);
    if (this.cancelError !== null) throw this.cancelError;
  }
}

const baseEnv: PoolCoreEnv = {
  POOL_TOKEN: "test-token",
  LEASE_SECRET: "test-lease-secret",
  GITHUB_REPO: "owner/repo",
};

function config(slots = ["slot-a"]): PoolConfig {
  return {
    slots,
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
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

async function configuredPool(
  launcher: FakeLauncher,
  slots = ["slot-a"],
  env: Partial<PoolCoreEnv> = {},
) {
  const fake = fakeRuntime(undefined);
  const pool = new PoolCore(fake.runtime, { ...baseEnv, ...env }, undefined, { launcher });
  await pool.ready();
  const response = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify(config(slots)),
    }),
  );
  assert.equal(response.status, 200);
  return { fake, pool };
}

async function connectRunner(
  pool: PoolCore,
  fake: ReturnType<typeof fakeRuntime>,
  slot: string,
  runId: string,
): Promise<FakeSocket> {
  const response = await pool.fetch(
    new Request("https://pool/socket", {
      headers: {
        upgrade: "websocket",
        "x-pool-role": "runner",
        "x-pool-slot": slot,
        "x-pool-run-id": runId,
        "x-pool-bucket": "203.0.113.9",
        "x-pool-country": "US",
      },
    }),
  );
  assert.equal(response.status, 200);
  const socket = fake.sockets[fake.sockets.length - 1];
  assert.ok(socket !== undefined, "the runner socket was accepted");
  return socket;
}

async function reportHolding(
  pool: PoolCore,
  socket: FakeSocket,
  slot: string,
  runId: string,
): Promise<void> {
  await pool.webSocketMessage(
    socket,
    JSON.stringify({
      type: "report",
      report: {
        slot,
        bucket: "203.0.113.9",
        country: "US",
        phase: "holding",
        leasable: 1,
        uniqueIps: 1,
        changesSpent: 0,
        allowance: 10,
        runId,
        gateway: { host: "127.0.0.1", port: 41_000 },
        holdUntil: Date.now() + 30 * MINUTE,
        supplyReason: "filling",
      },
    }),
  );
}

function deliveredCommand(socket: FakeSocket, action: string): CommandRecord {
  const message = socket.sent
    .map((raw) => JSON.parse(raw) as { type?: string; command?: CommandRecord })
    .find((entry) => entry.type === "command" && entry.command?.action === action);
  assert.ok(message?.command !== undefined, `runner received the ${action} command`);
  return message.command;
}

async function ack(
  pool: PoolCore,
  socket: FakeSocket,
  command: CommandRecord,
  result: string,
): Promise<void> {
  await pool.webSocketMessage(
    socket,
    JSON.stringify({ type: "ack", id: command.id, ok: true, result }),
  );
}

test("fake launcher start records Slot state, Command and Snapshot", async () => {
  const launcher = new FakeLauncher();
  const { fake, pool } = await configuredPool(launcher, ["slot-a"], {
    TUXPOOL_SLOT_LAUNCHER: "docker",
  });

  const started = await pool.command(
    { action: "start", slot: "slot-a", arg: "US", params: { roots: 4, branch: 3 } },
    "ui",
  );

  assert.equal(started.status, "delivered");
  assert.equal(started.result, "runner started");
  assert.equal(launcher.starts.length, 1);
  const request = launcher.starts[0];
  assert.equal(request?.slot, "slot-a");
  assert.equal(request?.arg, "US");
  assert.deepEqual(request?.params, { roots: 4, branch: 3 });
  assert.equal(request?.defaults.country, "US");
  assert.equal(request?.effective.autoSpawnEnabled.value, true);
  assert.equal(request?.inputs.slot, "a");
  assert.equal(request?.inputs.country, "US");
  assert.equal(request?.inputs.roots, "4");
  assert.equal(request?.inputs.branch, "3");

  const snapshot = pool.snapshot();
  const slot = snapshot.slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.desired, "running");
  assert.equal(slot?.runtime, "awaiting-supervisor");
  assert.equal(slot?.runId, "local-run-1");
  assert.equal(typeof slot?.runtimeDeadlineAt, "number");
  const command = snapshot.commands.find((entry) => entry.id === started.id);
  assert.equal(command?.status, "delivered");
  assert.equal(command?.result, "runner started");
  const stored = (fake.state() as Record<string, unknown>).slots as Record<
    string,
    Record<string, unknown>
  >;
  assert.equal(stored["slot-a"]?.launcherRef, "container-1");
});

test("fake launcher stop reaches the connected Runner and settles the Slot stopped", async () => {
  const launcher = new FakeLauncher();
  const { fake, pool } = await configuredPool(launcher);
  await pool.command({ action: "start", slot: "slot-a" }, "ui");
  const runner = await connectRunner(pool, fake, "slot-a", "local-run-1");
  await reportHolding(pool, runner, "slot-a", "local-run-1");
  assert.equal(
    pool.snapshot().slots.find((entry) => entry.slot === "slot-a")?.runtime,
    "holding",
  );

  const stop = await pool.command({ action: "stop", slot: "slot-a" }, "ui");
  assert.equal(stop.status, "delivered");
  assert.equal(
    pool.snapshot().slots.find((entry) => entry.slot === "slot-a")?.runtime,
    "stopping",
  );
  assert.deepEqual(
    launcher.cancels.filter((entry) => entry.slot === "slot-a"),
    [],
    "stop cancels only after the Runner acks",
  );
  const delivered = deliveredCommand(runner, "stop");
  await ack(pool, runner, delivered, "stopped");
  assert.deepEqual(
    launcher.cancels.filter((entry) => entry.slot === "slot-a"),
    [{ slot: "slot-a", runId: "local-run-1", ref: "container-1", reason: "stop" }],
  );

  const snapshot = pool.snapshot();
  const slot = snapshot.slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.desired, "stopped");
  assert.equal(slot?.runtime, "stopped");
  assert.equal(slot?.runtimeDeadlineAt, null);
  const settled = snapshot.commands.find((entry) => entry.id === stop.id);
  assert.equal(settled?.status, "acked");
  assert.equal(settled?.result, "stopped");
  assert.equal(launcher.starts.length, 1, "stop did not start another Runner");
});

test("fake launcher drain retires the Runner and the alarm starts its replacement", async () => {
  const launcher = new FakeLauncher();
  const { fake, pool } = await configuredPool(launcher);
  await pool.command({ action: "start", slot: "slot-a" }, "ui");
  const runner = await connectRunner(pool, fake, "slot-a", "local-run-1");
  await reportHolding(pool, runner, "slot-a", "local-run-1");

  const drain = await pool.command({ action: "drain", slot: "slot-a" }, "ui");
  assert.equal(drain.status, "delivered");
  assert.deepEqual(
    launcher.cancels.filter((entry) => entry.slot === "slot-a"),
    [],
    "drain cancels only after the Runner acks",
  );
  const delivered = deliveredCommand(runner, "drain");
  await ack(pool, runner, delivered, "draining");
  assert.deepEqual(
    launcher.cancels.filter((entry) => entry.slot === "slot-a"),
    [{ slot: "slot-a", runId: "local-run-1", ref: "container-1", reason: "drain" }],
  );
  assert.equal(
    pool.snapshot().slots.find((entry) => entry.slot === "slot-a")?.runtime,
    "draining",
  );

  runner.closed = true;
  await pool.webSocketClose(runner);
  const left = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(left?.runtime, "awaiting-supervisor");
  assert.equal(left?.runtimeDeadlineAt, null, "no dispatch window guards a drained Slot");

  await pool.alarm();

  assert.equal(launcher.starts.length, 2, "the alarm started the drained Slot's replacement");
  assert.equal(launcher.starts[1]?.slot, "slot-a");
  const snapshot = pool.snapshot();
  const slot = snapshot.slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.runtime, "awaiting-supervisor");
  assert.equal(typeof slot?.runtimeDeadlineAt, "number");
  const replacement = snapshot.commands.find(
    (entry) => entry.action === "start" && entry.issuedBy === "alarm",
  );
  assert.equal(replacement?.status, "delivered");
  assert.equal(replacement?.result, "runner started");
});

test("fake launcher rotate is delivered and acked without changing Slot runtime or starting", async () => {
  const launcher = new FakeLauncher();
  const { fake, pool } = await configuredPool(launcher);
  await pool.command({ action: "start", slot: "slot-a" }, "ui");
  const runner = await connectRunner(pool, fake, "slot-a", "local-run-1");
  await reportHolding(pool, runner, "slot-a", "local-run-1");

  const rotate = await pool.command(
    { action: "rotate", slot: "slot-a", arg: "203.0.113.10" },
    "ui",
  );
  assert.equal(rotate.status, "delivered");
  const delivered = deliveredCommand(runner, "rotate");
  assert.equal(delivered.arg, "203.0.113.10");
  await ack(pool, runner, delivered, "rotated");

  const snapshot = pool.snapshot();
  const slot = snapshot.slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.runtime, "holding");
  const settled = snapshot.commands.find((entry) => entry.id === rotate.id);
  assert.equal(settled?.status, "acked");
  assert.equal(settled?.result, "rotated");
  assert.equal(launcher.starts.length, 1, "rotate did not start another Runner");
});

test("a failed launcher start is a named failed Command and lost Slot in the Snapshot", async () => {
  const launcher = new FakeLauncher();
  launcher.startError = new Error("container start failed");
  const { pool } = await configuredPool(launcher);

  const started = await pool.command({ action: "start", slot: "slot-a" }, "ui");

  assert.equal(started.status, "failed");
  assert.equal(started.result, "slot launcher failed (container start failed)");
  const failed = pool.snapshot();
  const slot = failed.slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.desired, "running");
  assert.equal(slot?.runtime, "lost");
  assert.equal(slot?.runtimeDeadlineAt, null);
  const command = failed.commands.find((entry) => entry.id === started.id);
  assert.equal(command?.status, "failed");
  assert.equal(command?.result, "slot launcher failed (container start failed)");

  launcher.startError = null;
  await pool.alarm();
  assert.equal(launcher.starts.length, 2, "the alarm retried the lost Slot");
  const retried = pool.snapshot().slots.find((entry) => entry.slot === "slot-a");
  assert.equal(retried?.runtime, "awaiting-supervisor");
  assert.equal(typeof retried?.runtimeDeadlineAt, "number");
});

test("missing Runner evidence marks the Slot lost before replacement on the next alarm", async () => {
  const launcher = new FakeLauncher();
  launcher.liveSlots = new Set();
  const fake = fakeRuntime(
    storedState({
      config: config(),
      slots: {
        "slot-a": {
          slot: "slot-a",
          runtime: "awaiting-supervisor",
          runtimeSince: NOW - 2 * MINUTE,
          deadlineAt: NOW + 5 * MINUTE,
          connected: false,
          lastSeen: NOW - 2 * MINUTE,
          ownerSocketId: null,
        },
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const pool = new PoolCore(fake.runtime, baseEnv, undefined, { launcher });
  await pool.ready();

  await pool.alarm();

  const lost = pool.snapshot();
  assert.deepEqual(launcher.evidenceCalls, [["slot-a"]], "evidence was read once for the pass");
  assert.equal(lost.slots.find((entry) => entry.slot === "slot-a")?.runtime, "lost");
  assert.equal(lost.slots.find((entry) => entry.slot === "slot-a")?.runtimeDeadlineAt, null);
  assert.equal(launcher.starts.length, 0, "the loss is visible before replacement");
  assert.equal(lost.commands.length, 0);

  await pool.alarm();

  assert.equal(launcher.starts.length, 1, "the next alarm starts the missing Runner");
  const replaced = pool.snapshot();
  assert.equal(replaced.slots.find((entry) => entry.slot === "slot-a")?.runtime, "awaiting-supervisor");
  assert.equal(
    replaced.commands.some((entry) => entry.action === "start" && entry.status === "delivered"),
    true,
  );
});

test("an unsupported launcher name fails start visibly instead of stalling", async () => {
  const fake = fakeRuntime(undefined);
  const pool = new PoolCore(fake.runtime, {
    ...baseEnv,
    TUXPOOL_SLOT_LAUNCHER: "nomad",
  });
  await pool.ready();
  await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify(config()),
    }),
  );

  const started = await pool.command({ action: "start", slot: "slot-a" }, "ui");

  assert.equal(started.status, "failed");
  assert.equal(started.result, 'slot launcher "nomad" is not configured');
  const snapshot = pool.snapshot();
  const slot = snapshot.slots.find((entry) => entry.slot === "slot-a");
  assert.equal(slot?.runtime, "lost");
  assert.equal(slot?.runtimeDeadlineAt, null);
  assert.equal(snapshot.commands.find((entry) => entry.id === started.id)?.status, "failed");
});

test("env selects the GitHub launcher and reuses its repository, ref, workflow and API settings", async () => {
  const fake = fakeRuntime(undefined);
  const pool = new PoolCore(fake.runtime, {
    ...baseEnv,
    TUXPOOL_SLOT_LAUNCHER: "github",
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_REPO: "owner/repo",
    GITHUB_REF: "release/train",
    SLOT_WORKFLOW: "custom-slot.yml",
    GITHUB_API_BASE: "https://github.test/",
  });
  await pool.ready();
  await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify(config()),
    }),
  );

  const calls: Array<{
    url: string;
    method: string;
    auth: string | null;
    body: { ref?: string; inputs?: Record<string, string> };
  }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      auth: new Headers(init?.headers).get("authorization"),
      body: JSON.parse(String(init?.body ?? "{}")) as {
        ref?: string;
        inputs?: Record<string, string>;
      },
    });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  try {
    const started = await pool.command({ action: "start", slot: "slot-a", arg: "DE" }, "ui");
    assert.equal(started.status, "delivered");
    assert.equal(started.result, "workflow dispatched");
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(calls.length, 1);
  assert.equal(
    calls[0]?.url,
    "https://github.test/repos/owner/repo/actions/workflows/custom-slot.yml/dispatches",
  );
  assert.equal(calls[0]?.method, "POST");
  assert.equal(calls[0]?.auth, "Bearer dispatch-token");
  assert.equal(calls[0]?.body.ref, "release/train");
  assert.equal(calls[0]?.body.inputs?.slot, "a");
  assert.equal(calls[0]?.body.inputs?.country, "DE");
  assert.equal(
    pool.snapshot().slots.find((entry) => entry.slot === "slot-a")?.runtime,
    "awaiting-supervisor",
  );
});

test("slot removal cancels through the launcher and never blocks on a cancel failure", async () => {
  const launcher = new FakeLauncher();
  const { pool } = await configuredPool(launcher, ["slot-a"], {
    TUXPOOL_SLOT_LAUNCHER: "github",
  });
  await pool.command({ action: "start", slot: "slot-a" }, "ui");
  const removed = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify(config([])),
    }),
  );
  assert.equal(removed.status, 200);
  const slotCancels = launcher.cancels.filter((entry) => entry.slot === "slot-a");
  assert.deepEqual(slotCancels, [
    { slot: "slot-a", runId: "local-run-1", ref: "container-1", reason: "removed" },
  ]);
  assert.equal(
    pool.snapshot().slots.some((entry) => entry.slot === "slot-a"),
    false,
  );

  const failing = new FakeLauncher();
  failing.cancelError = new Error("cancel failed dispatch-token");
  const logs: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    const setup = await configuredPool(failing);
    await setup.pool.command({ action: "start", slot: "slot-a" }, "ui");
    const response = await setup.pool.fetch(
      new Request("https://pool/config", {
        method: "PUT",
        headers: { "content-type": "application/json", "x-pool-role": "ui" },
        body: JSON.stringify(config([])),
      }),
    );
    assert.equal(response.status, 200, "removal succeeds despite a cancel failure");
    assert.equal(
      logs.some((line) => line.includes("slot-cancel-failed slot=slot-a")),
      true,
    );
    assert.equal(
      logs.some((line) => line.includes("dispatch-token")),
      false,
      "raw launcher error detail never reaches the log",
    );
    const snapshot = setup.pool.snapshot();
    assert.equal(snapshot.slots.some((entry) => entry.slot === "slot-a"), false);
    const failedCleanup = snapshot.commands.find(
      (entry) =>
        entry.slot === "slot-a" &&
        entry.action === "stop" &&
        entry.status === "failed" &&
        entry.result === "slot launcher failed (cancel failed dispatch-token)",
    );
    assert.ok(
      failedCleanup !== undefined,
      "a failed removal cleanup is a named failed Command in the Snapshot",
    );
  } finally {
    console.error = originalError;
  }
});
