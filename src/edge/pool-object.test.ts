/**
 * Durable Object behaviour that the HTTP/WebSocket harness cannot force without
 * waiting half an hour or restarting a worker.
 *
 * The fake state is deliberately minimal: just storage, the alarm, and the
 * socket set the object reads. These tests pin the observable rules — a deleted
 * slot view is persisted and broadcast, a removed slot with no runner records no
 * stop command, and only the owning runner can ack a command.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { defaultPoolConfig, type PoolConfig } from "../pool/config.ts";
import type { CommandRecord } from "../pool/protocol.ts";
import { PoolObject } from "./pool-object.ts";

const NOW = Date.now();
const MINUTE = 60_000;

interface FakeSocket {
  attachment: unknown;
  sent: string[];
  send(data: string): void;
  deserializeAttachment(): unknown;
}

function fakeSocket(attachment: unknown): FakeSocket {
  return {
    attachment,
    sent: [],
    send(data: string) {
      this.sent.push(data);
    },
    deserializeAttachment() {
      return this.attachment;
    },
  };
}

interface FakeEnv {
  POOL: DurableObjectNamespace;
  POOL_TOKEN: string;
  GITHUB_REPO: string;
}

function storedView(slot: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    slot,
    bucket: "203.0.113.9",
    country: "US",
    phase: "holding",
    connected: true,
    leasable: 2,
    uniqueIps: 2,
    changesSpent: 1,
    allowance: 50,
    runId: "run-1",
    connectedAt: NOW - MINUTE,
    lastSeen: NOW,
    ...over,
  };
}

function fakeContext(initial: unknown, sockets: FakeSocket[] = []) {
  let stored: unknown = initial;
  let puts = 0;
  const ctx = {
    storage: {
      get: async (key: string) => (key === "pool" ? stored : undefined),
      put: async (key: string, value: unknown) => {
        if (key === "pool") {
          stored = value;
          puts += 1;
        }
      },
      getAlarm: async () => null,
      setAlarm: async () => {},
    },
    blockConcurrencyWhile: async (fn: () => Promise<void>) => {
      await fn();
    },
    acceptWebSocket: () => {},
    getWebSockets: () => sockets as unknown as WebSocket[],
  };
  return {
    ctx: ctx as unknown as DurableObjectState,
    sockets,
    puts: () => puts,
    state: () => stored as Record<string, unknown>,
  };
}

function storedState(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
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
  GITHUB_REPO: "owner/repo",
};

const settle = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

test("prune persists and broadcasts a deleted slot view even when no exit drops", async () => {
  const stale = storedView("slot-stale", { lastSeen: NOW - 31 * MINUTE });
  const ui = fakeSocket({ role: "ui", slot: null, runId: null });
  const fake = fakeContext(storedState({ slots: { "slot-stale": stale } }), [ui]);
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const dropped = await pool.prune(10_000);

  assert.deepEqual(dropped, []);
  assert.equal("slot-stale" in (fake.state().slots as Record<string, unknown>), false);
  assert.ok(fake.puts() > 0, "the pruned view must be persisted");
  assert.equal(ui.sent.length, 1, "the pruned view must be broadcast");
  const message = JSON.parse(ui.sent[0] ?? "{}") as { type?: string; snapshot?: { slots?: unknown[] } };
  assert.equal(message.type, "snapshot");
  assert.equal((message.snapshot?.slots ?? []).length, 0);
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
  assert.equal(desired["slot-a"]?.state, "stopped");
  assert.equal(typeof desired["slot-a"]?.updatedAt, "number");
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
  assert.equal(runner.sent.length, 1);
});

test("snapshot derives connected from live sockets, not the stored flag", async () => {
  const fake = fakeContext(
    storedState({
      slots: { "slot-a": storedView("slot-a", { connected: true, phase: "holding" }) },
      desired: { "slot-a": { state: "stopped", updatedAt: NOW } },
    }),
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  const offline = pool.snapshot();
  assert.equal(offline.slots[0]?.connected, false);
  assert.equal(offline.slots[0]?.phase, "stopped");
  assert.equal(offline.counts.connectedSlots, 0);

  fake.sockets.push(fakeSocket({ role: "runner", slot: "slot-a", runId: null }));
  const online = pool.snapshot();
  assert.equal(online.slots[0]?.connected, true);
  assert.equal(online.slots[0]?.phase, "holding");
  assert.equal(online.counts.connectedSlots, 1);
});

test("only the runner owning the command's slot can ack it", async () => {
  const command: CommandRecord = {
    id: "cmd-1",
    action: "stop",
    slot: "slot-a",
    arg: null,
    params: null,
    issuedAt: NOW,
    issuedBy: "ui",
    status: "delivered",
    result: null,
  };
  const ui = fakeSocket({ role: "ui", slot: null, runId: null });
  const wrongRunner = fakeSocket({ role: "runner", slot: "slot-b", runId: null });
  const runner = fakeSocket({ role: "runner", slot: "slot-a", runId: null });
  const fake = fakeContext(
    storedState({
      commands: [command],
      slots: { "slot-a": storedView("slot-a") },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
    [ui, wrongRunner, runner],
  );
  const pool = new PoolObject(fake.ctx, env as never);
  await settle();

  await pool.webSocketMessage(
    ui as unknown as WebSocket,
    JSON.stringify({ type: "ack", id: "cmd-1", ok: true, result: "ui ack" }),
  );
  await pool.webSocketMessage(
    wrongRunner as unknown as WebSocket,
    JSON.stringify({ type: "ack", id: "cmd-1", ok: true, result: "wrong slot" }),
  );

  let current = (fake.state().commands as CommandRecord[])[0];
  assert.equal(current?.status, "delivered");
  assert.equal(current?.result, null);
  assert.equal((fake.state().slots as Record<string, { phase: string }>)["slot-a"]?.phase, "holding");

  await pool.webSocketMessage(
    runner as unknown as WebSocket,
    JSON.stringify({ type: "ack", id: "cmd-1", ok: true, result: "stopped by runner" }),
  );

  current = (fake.state().commands as CommandRecord[])[0];
  assert.equal(current?.status, "acked");
  assert.equal(current?.result, "stopped by runner");
  assert.equal((fake.state().slots as Record<string, { phase: string }>)["slot-a"]?.phase, "stopped");
});
