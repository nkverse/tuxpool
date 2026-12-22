/**
 * The runner's channel to the pool Durable Object, driven through a fake socket
 * and a fake ticket endpoint. No network, no real WebSocket.
 *
 * What matters here: a command always gets an answer (even when the handler
 * throws), a dropped socket is replaced, and a stopped channel stays stopped.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { CommandRecord, PoolSnapshot, RunnerReport, ServerMessage } from "./protocol.ts";
import { SNAPSHOT_SCHEMA } from "./protocol.ts";
import { SlotChannel, type SlotChannelOptions, type WebSocketLike } from "./slot-channel.ts";

class FakeSocket implements WebSocketLike {
  readonly url: string;
  readonly sent: string[] = [];
  closed = false;
  readonly #listeners = new Map<string, Array<(event: any) => void>>();

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    if (this.closed) throw new Error("send after close");
    this.sent.push(data);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.emit("close", {});
  }

  addEventListener(type: string, listener: (event: any) => void): void {
    const bucket = this.#listeners.get(type) ?? [];
    bucket.push(listener);
    this.#listeners.set(type, bucket);
  }

  emit(type: string, event: any = {}): void {
    for (const listener of [...(this.#listeners.get(type) ?? [])]) listener(event);
  }

  open(): void {
    this.emit("open", {});
  }

  receive(message: unknown): void {
    this.emit("message", { data: JSON.stringify(message) });
  }

  get messages(): any[] {
    return this.sent.map((line) => JSON.parse(line));
  }
}

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

interface FakeFetch {
  impl: typeof fetch;
  calls: FetchCall[];
}

/** A ticket endpoint that hands out `ticket-1`, `ticket-2`, ... unless overridden. */
function fakeFetch(handler?: (call: FetchCall, index: number) => { status?: number; body?: unknown }): FakeFetch {
  const calls: FetchCall[] = [];
  const impl = (async (input: unknown, init?: RequestInit) => {
    const call: FetchCall = { url: String(input), init };
    calls.push(call);
    const result = handler?.(call, calls.length - 1) ?? { body: { ticket: `ticket-${calls.length}`, expiresAt: 1 } };
    const status = result.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => result.body,
    } as unknown as Response;
  }) as typeof fetch;
  return { impl, calls };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function command(over: Partial<CommandRecord> = {}): CommandRecord {
  return {
    id: "cmd-1",
    action: "rotate",
    slot: "slot-0",
    arg: null,
    params: null,
    issuedAt: 1_000,
    issuedBy: "ui",
    status: "delivered",
    result: null,
    ...over,
  };
}

function report(over: Partial<RunnerReport> = {}): RunnerReport {
  return {
    slot: "slot-0",
    bucket: "203.0.113.9",
    country: "US",
    phase: "holding",
    leasable: 3,
    uniqueIps: 3,
    changesSpent: 1,
    allowance: 10,
    runId: "42",
    ...over,
  };
}

function snapshot(): PoolSnapshot {
  return {
    version: 1,
    schema: SNAPSHOT_SCHEMA,
    now: 2_000,
    exits: [],
    slots: [],
    leases: [],
    counts: { exits: 0, uniqueIps: 0, leasable: 0, demand: 0, slots: 0, connectedSlots: 0, leased: 0, leaseErrors: 0, duplicatesRemoved: 0, leasesIssued: 0, leasesExpiredWhileHeld: 0, leasesEndedByDemandReduction: 0, leasesEndedByLoss: 0, leasesReleased: 0 },
    commands: [],
    config: {
      slots: [],
      defaults: { country: "US", roots: 10, branch: 10, holdMinutes: 30, maxCycles: 500 },
      updatedAt: 0,
    },
    proxyHealth: { counts: { knownGood: 0, cooling: 0, untested: 0 }, total: 0, records: [] },
    repo: "owner/repo",
  };
}

interface Harness {
  channel: SlotChannel;
  sockets: FakeSocket[];
  fetch: FakeFetch;
}

function harness(
  over: Partial<SlotChannelOptions> = {},
  ticketHandler?: Parameters<typeof fakeFetch>[0],
): Harness {
  const sockets: FakeSocket[] = [];
  const fetch = fakeFetch(ticketHandler);
  const channel = new SlotChannel({
    url: "https://pool.example",
    token: "secret-token",
    slot: "slot-0",
    runId: "42",
    bucket: "203.0.113.9",
    country: "US",
    onCommand: () => undefined,
    reconnect: { minMs: 1, maxMs: 5 },
    fetchImpl: fetch.impl,
    connect: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    ...over,
  });
  return { channel, sockets, fetch };
}

test("start fetches a ticket with the bearer header and dials the encoded ticket", async () => {
  const { channel, sockets, fetch } = harness({
    url: "https://pool.example/",
    token: "secret-token",
    onCommand: () => undefined,
  });
  try {
    const started = channel.start();
    await waitFor(() => sockets.length === 1);

    assert.equal(fetch.calls.length, 1);
    const [call] = fetch.calls;
    assert.equal(call.url, "https://pool.example/v1/ticket");
    assert.equal(call.init?.method, "POST");
    assert.equal((call.init?.headers as Record<string, string>).authorization, "Bearer secret-token");
    assert.deepEqual(JSON.parse(String(call.init?.body)), {
      role: "runner",
      slot: "slot-0",
      runId: "42",
      bucket: "203.0.113.9",
      country: "US",
    });

    const socket = sockets[0]!;
    assert.equal(socket.url, `wss://pool.example/v1/socket?ticket=${encodeURIComponent("ticket-1")}`);

    assert.equal(channel.isOpen, false);
    socket.open();
    await started;

    assert.equal(channel.isOpen, true);
    assert.deepEqual(socket.messages, [{ type: "hello", role: "runner" }]);
  } finally {
    channel.stop();
  }
});

test("a command runs onCommand and is acked with its result", async () => {
  const seen: CommandRecord[] = [];
  const { channel, sockets } = harness({
    onCommand: (received) => {
      seen.push(received);
      return "rotated";
    },
  });
  try {
    const started = channel.start();
    await waitFor(() => sockets.length === 1);
    const socket = sockets[0]!;
    socket.open();
    await started;

    socket.receive({ type: "command", command: command() });
    await waitFor(() => socket.messages.length === 2);

    assert.deepEqual(seen.map((c) => c.id), ["cmd-1"]);
    assert.deepEqual(socket.messages[1], { type: "ack", id: "cmd-1", ok: true, result: "rotated" });
  } finally {
    channel.stop();
  }
});

test("a throwing onCommand is acked as a failure and leaves the socket open", async () => {
  const { channel, sockets } = harness({
    onCommand: () => {
      throw new Error("boom");
    },
  });
  try {
    const started = channel.start();
    await waitFor(() => sockets.length === 1);
    const socket = sockets[0]!;
    socket.open();
    await started;

    socket.receive({ type: "command", command: command({ id: "cmd-2" }) });
    await waitFor(() => socket.messages.length === 2);

    assert.deepEqual(socket.messages[1], { type: "ack", id: "cmd-2", ok: false, result: "boom" });
    assert.equal(channel.isOpen, true);
    assert.equal(socket.closed, false);
  } finally {
    channel.stop();
  }
});

test("report sends when open, is retained while closed, and is delivered on connect", async () => {
  const { channel, sockets } = harness();
  const healthy = {
    status: "connected",
    firstDialFailed: false,
    attempts: 1,
    retrying: false,
    lastError: null,
    nextRetryAt: null,
  } as const;
  try {
    // Produced before the channel ever connects: retained, not dropped.
    channel.report(report());
    assert.equal(sockets.length, 0);

    const started = channel.start();
    await waitFor(() => sockets.length === 1);
    const socket = sockets[0]!;
    socket.open();
    await started;

    assert.deepEqual(socket.messages[1], {
      type: "report",
      report: { ...report(), channel: healthy },
    });

    channel.report(report({ phase: "draining" }));
    assert.deepEqual(socket.messages[2], {
      type: "report",
      report: { ...report({ phase: "draining" }), channel: healthy },
    });

    channel.stop();
    const sentBefore = socket.sent.length;
    channel.report(report({ phase: "stopped" }));
    assert.equal(socket.sent.length, sentBefore);
  } finally {
    channel.stop();
  }
});

test("a close reconnects with a fresh ticket, and stop prevents any further reconnect", async () => {
  const { channel, sockets, fetch } = harness();
  try {
    const started = channel.start();
    await waitFor(() => sockets.length === 1);
    const first = sockets[0]!;
    first.open();
    await started;

    first.close();
    await waitFor(() => sockets.length === 2);

    assert.equal(fetch.calls.length, 2);
    const second = sockets[1]!;
    assert.notEqual(second.url, first.url);
    assert.ok(second.url.includes(encodeURIComponent("ticket-2")));

    channel.stop();
    assert.equal(second.closed, true);

    // Anything the server or the network does after stop() must be ignored.
    second.emit("close", {});
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(sockets.length, 2);
    assert.equal(channel.isOpen, false);
  } finally {
    channel.stop();
  }
});

test("a first dial that fails before opening is retried and eventually connects", async () => {
  const { channel, sockets, fetch } = harness();
  try {
    const started = channel.start();
    const rejection = assert.rejects(started, /socket closed/);
    await waitFor(() => sockets.length === 1);
    const first = sockets[0]!;

    // The first dial dies before opening: start() settles, but the channel
    // must not go permanently silent — it retries on its own.
    first.close();
    await rejection;

    await waitFor(() => sockets.length === 2);
    assert.equal(fetch.calls.length, 2);
    const second = sockets[1]!;
    assert.ok(second.url.includes(encodeURIComponent("ticket-2")));

    second.open();
    assert.equal(channel.isOpen, true);
    assert.deepEqual(second.messages, [{ type: "hello", role: "runner" }]);
  } finally {
    channel.stop();
  }
});

test("a ticket failure on the first attempt is retried until a dial connects", async () => {
  const { channel, sockets, fetch } = harness({}, (_call, index) =>
    index === 0 ? { status: 500 } : { body: { ticket: "ticket-2", expiresAt: 1 } },
  );
  try {
    const started = channel.start();
    const rejection = assert.rejects(started, /ticket request failed: 500/);

    await waitFor(() => sockets.length === 1);
    await rejection;
    assert.equal(fetch.calls.length, 2);

    const socket = sockets[0]!;
    socket.open();
    assert.equal(channel.isOpen, true);
    assert.deepEqual(socket.messages, [{ type: "hello", role: "runner" }]);
  } finally {
    channel.stop();
  }
});

test("a failed first dial is observable as retrying health, and reports carry it once connected", async () => {
  const clock = 1_700_000_000_000;
  const { channel, sockets } = harness({ now: () => clock });
  try {
    const started = channel.start();
    const rejection = assert.rejects(started, /dial refused/);
    await waitFor(() => sockets.length === 1);

    assert.deepEqual(channel.channelHealth, {
      status: "connecting",
      firstDialFailed: false,
      attempts: 1,
      retrying: false,
      lastError: null,
      nextRetryAt: null,
    });

    sockets[0]!.emit("error", { error: new Error("dial refused") });
    await rejection;

    // Observable while the retry is pending: named error, attempt count,
    // and exactly when the next dial is due (500→1ms harness backoff base).
    assert.deepEqual(channel.channelHealth, {
      status: "retrying",
      firstDialFailed: true,
      attempts: 1,
      retrying: true,
      lastError: "dial refused",
      nextRetryAt: clock + 1,
    });

    await waitFor(() => sockets.length === 2);
    assert.deepEqual(channel.channelHealth, {
      status: "retrying",
      firstDialFailed: true,
      attempts: 2,
      retrying: true,
      lastError: "dial refused",
      nextRetryAt: null,
    });

    const second = sockets[1]!;
    second.open();
    assert.deepEqual(channel.channelHealth, {
      status: "connected",
      firstDialFailed: true,
      attempts: 2,
      retrying: false,
      lastError: null,
      nextRetryAt: null,
    });

    channel.report(report());
    const sent = second.messages.at(-1);
    assert.equal(sent.type, "report");
    assert.deepEqual(sent.report.channel, {
      status: "connected",
      firstDialFailed: true,
      attempts: 2,
      retrying: false,
      lastError: null,
      nextRetryAt: null,
    });
  } finally {
    channel.stop();
  }
});

test("a clean first dial reports connected health with one attempt and no failure", async () => {
  const { channel, sockets } = harness();
  try {
    const started = channel.start();
    await waitFor(() => sockets.length === 1);
    sockets[0]!.open();
    await started;

    assert.deepEqual(channel.channelHealth, {
      status: "connected",
      firstDialFailed: false,
      attempts: 1,
      retrying: false,
      lastError: null,
      nextRetryAt: null,
    });
  } finally {
    channel.stop();
  }
});

test("the latest report produced while disconnected is delivered on reconnect, superseding earlier ones", async () => {
  const { channel, sockets } = harness();
  try {
    const started = channel.start();
    await waitFor(() => sockets.length === 1);
    const first = sockets[0]!;
    first.open();
    await started;

    first.close();
    // Produced while the channel is down: neither may vanish silently, and
    // only the newest survives — reports are superseding snapshots.
    channel.report(report({ phase: "draining", leasable: 7 }));
    channel.report(report({ phase: "stopped", leasable: 0 }));

    await waitFor(() => sockets.length === 2);
    const second = sockets[1]!;
    assert.deepEqual(second.messages, []);
    assert.deepEqual(
      first.messages.filter((m) => m.type === "report"),
      [],
    );

    second.open();
    assert.equal(second.messages.length, 2);
    assert.deepEqual(second.messages[0], { type: "hello", role: "runner" });
    const delivered: any = second.messages[1];
    assert.equal(delivered.type, "report");
    assert.equal(delivered.report.phase, "stopped");
    assert.equal(delivered.report.leasable, 0);
    assert.deepEqual(delivered.report.channel, {
      status: "connected",
      firstDialFailed: false,
      attempts: 2,
      retrying: false,
      lastError: null,
      nextRetryAt: null,
    });
  } finally {
    channel.stop();
  }
});

test("repeated first-dial failures back off by doubling to the cap, like post-open reconnects", async () => {
  const clock = 1_700_000_000_000;
  const { channel, sockets } = harness({ now: () => clock });
  try {
    const started = channel.start();
    const rejection = assert.rejects(started, /dial refused/);

    // Delays: min 1ms doubling 1, 2, 4 then capped at max 5ms — the same
    // schedule a post-open drop uses, starting from the first failed dial.
    const expectedDelays = [1, 2, 4, 5];
    for (const [index, delay] of expectedDelays.entries()) {
      await waitFor(() => sockets.length === index + 1);
      sockets[index]!.emit("error", { error: new Error("dial refused") });
      if (index === 0) await rejection;
      const health = channel.channelHealth;
      assert.equal(health.status, "retrying");
      assert.equal(health.attempts, index + 1);
      assert.equal(health.nextRetryAt, clock + delay);
    }
  } finally {
    channel.stop();
  }
});

test("a snapshot message reaches onSnapshot", async () => {
  const received: PoolSnapshot[] = [];
  const { channel, sockets } = harness({ onSnapshot: (value) => received.push(value) });
  try {
    const started = channel.start();
    await waitFor(() => sockets.length === 1);
    const socket = sockets[0]!;
    socket.open();
    await started;

    const message: ServerMessage = { type: "snapshot", snapshot: snapshot() };
    socket.receive(message);
    await waitFor(() => received.length === 1);

    assert.deepEqual(received[0], snapshot());
  } finally {
    channel.stop();
  }
});

test("a hello snapshot reaches onSnapshot", async () => {
  const received: PoolSnapshot[] = [];
  const { channel, sockets } = harness({ onSnapshot: (value) => received.push(value) });
  try {
    const started = channel.start();
    await waitFor(() => sockets.length === 1);
    const socket = sockets[0]!;
    socket.open();
    await started;

    const message: ServerMessage = {
      type: "hello",
      role: "runner",
      slot: "slot-0",
      snapshot: snapshot(),
    };
    socket.receive(message);
    await waitFor(() => received.length === 1);

    assert.deepEqual(received[0], snapshot());
  } finally {
    channel.stop();
  }
});
