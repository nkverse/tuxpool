/**
 * The consumer's lease client, driven through a fake socket, a fake ticket
 * endpoint and a fake clock. No network and no real WebSocket.
 *
 * What matters here: a Lease reaches the caller once with a session, an empty
 * feed is a timeout rather than an error, the local expiry stops dialling at the
 * skew and releases once, a Pool loss is not also an expiry, demand can be
 * lowered without ending a Lease, and a close clears every timer.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { Lease } from "./types.ts";

import {
  DEFAULT_EXPIRY_SKEW_MS,
  LeaseFeedClosedError,
  connectLeaseClient,
  type LeaseClientOptions,
  type LeaseClock,
  type LeaseNextResult,
  type WebSocketLike,
} from "./index.ts";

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

  receive(message: unknown): void {
    this.emit("message", { data: JSON.stringify(message) });
  }

  get messages(): any[] {
    return this.sent.map((line) => JSON.parse(line));
  }

  releases(): any[] {
    return this.messages.filter((message) => message.type === "release");
  }
}

/** A controllable clock: timers run only when the test advances time. */
class FakeClock implements LeaseClock {
  #time: number;
  #next = 1;
  readonly #timers = new Map<number, { at: number; callback: () => void }>();

  constructor(start = 1_000) {
    this.#time = start;
  }

  now = (): number => this.#time;

  setTimeout = (callback: () => void, delayMs: number): unknown => {
    const id = this.#next++;
    this.#timers.set(id, { at: this.#time + delayMs, callback });
    return id;
  };

  clearTimeout = (handle: unknown): void => {
    this.#timers.delete(handle as number);
  };

  /** Advance time and run every timer that came due, earliest first. */
  advance(ms: number): void {
    this.#time += ms;
    for (;;) {
      let next: { id: number; at: number; callback: () => void } | null = null;
      for (const [id, timer] of this.#timers) {
        if (timer.at > this.#time) continue;
        if (next === null || timer.at < next.at) {
          next = { id, at: timer.at, callback: timer.callback };
        }
      }
      if (next === null) return;
      this.#timers.delete(next.id);
      next.callback();
    }
  }

  get pending(): number {
    return this.#timers.size;
  }
}

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

interface Harness {
  options: LeaseClientOptions;
  sockets: FakeSocket[];
  fetchCalls: FetchCall[];
  clock: FakeClock;
}

function harness(over: Partial<LeaseClientOptions> = {}): Harness {
  const sockets: FakeSocket[] = [];
  const fetchCalls: FetchCall[] = [];
  const clock = over.clock instanceof FakeClock ? over.clock : new FakeClock();
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    fetchCalls.push({ url: String(input), init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ ticket: "ticket-1", expiresAt: 1 }),
    } as unknown as Response;
  }) as typeof fetch;
  const options: LeaseClientOptions = {
    url: "https://pool.example/",
    token: "consumer-token",
    parallel: 3,
    country: "US",
    fetch: fetchImpl,
    socketFactory: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    ...over,
    clock: over.clock ?? clock,
  };
  return { options, sockets, fetchCalls, clock };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setImmediate(resolve));
  }
}

interface Connected extends Harness {
  client: Awaited<ReturnType<typeof connectLeaseClient>>;
  socket: FakeSocket;
}

async function connect(over: Partial<LeaseClientOptions> = {}): Promise<Connected> {
  const base = harness(over);
  const connecting = connectLeaseClient(base.options);
  await waitFor(() => base.sockets.length === 1);
  const socket = base.sockets[0]!;
  socket.receive({ type: "hello", role: "consumer", slot: null, snapshot: null });
  const client = await connecting;
  return { ...base, client, socket };
}

function lease(over: Partial<Lease> = {}): Lease {
  return {
    id: "lease-1",
    slot: "slot-0",
    exitIp: "198.51.100.1",
    gateway: { host: "127.0.0.1", port: 45000 },
    username: "lease-1",
    password: "signed-token",
    country: "US",
    source: "tuxler",
    issuedAt: 1_000,
    expiresAt: 61_000,
    ...over,
  };
}

/** A lease result: unlike a bare deep equal, this tolerates the live session. */
function assertLease(result: LeaseNextResult, expected: Lease): void {
  assert.equal(result.kind, "lease");
  if (result.kind !== "lease") return;
  assert.deepEqual(result.lease, expected);
  assert.equal(typeof result.session.proxyUrl, "string");
}

test("connect trades the token for a consumer ticket and declares demand once", async () => {
  const { client, socket, sockets, fetchCalls } = await connect();
  try {
    assert.equal(fetchCalls.length, 1);
    const [call] = fetchCalls;
    assert.equal(call.url, "https://pool.example/v1/ticket");
    assert.equal(call.init?.method, "POST");
    assert.equal(
      (call.init?.headers as Record<string, string>).authorization,
      "Bearer consumer-token",
    );
    assert.deepEqual(JSON.parse(String(call.init?.body)), { role: "consumer" });
    assert.equal(
      sockets[0]!.url,
      `wss://pool.example/v1/socket?ticket=${encodeURIComponent("ticket-1")}`,
    );

    assert.deepEqual(socket.messages, [{ type: "demand", parallel: 3, country: "US" }]);
    socket.receive({ type: "hello", role: "consumer", slot: null, snapshot: null });
    assert.equal(socket.messages.length, 1, "a repeated hello does not re-declare demand");
  } finally {
    client.close();
  }
});

test("leases are yielded in the order the feed sends them, unchanged", async () => {
  const { client, socket } = await connect();
  try {
    const first = lease({ id: "lease-1" });
    const second = lease({ id: "lease-2", exitIp: "198.51.100.2" });
    socket.receive({ type: "lease", lease: first });
    socket.receive({ type: "lease", lease: second });

    assertLease(await client.next(50), first);
    assertLease(await client.next(50), second);
    assert.deepEqual(await client.next(20), { kind: "timeout" });
  } finally {
    client.close();
  }
});

test("an empty feed yields a timeout result instead of throwing", async () => {
  const { client } = await connect({ timeoutMs: 10 });
  try {
    assert.deepEqual(await client.next(), { kind: "timeout" }, "the option is the default");
    assert.deepEqual(await client.next(5), { kind: "timeout" }, "a per-call limit wins");
  } finally {
    client.close();
  }
});

test("release sends one release and never yields that Lease again", async () => {
  const { client, socket } = await connect();
  try {
    const held = lease({ id: "lease-1" });
    socket.receive({ type: "lease", lease: held });
    const result = await client.next(50);
    assertLease(result, held);

    client.release(held.id);
    assert.deepEqual(socket.releases(), [{ type: "release", id: held.id }]);
    client.release(held.id);
    assert.equal(socket.releases().length, 1, "a second release is ignored");

    socket.receive({ type: "lease", lease: held });
    assert.deepEqual(await client.next(20), { kind: "timeout" });
  } finally {
    client.close();
  }
});

test("the session exposes the proxy URL and an idempotent release", async () => {
  const { client, socket } = await connect();
  try {
    const held = lease({
      id: "lease-7",
      username: "lease-7",
      password: "token-with.dots-and_underscores",
    });
    socket.receive({ type: "lease", lease: held });
    const result = await client.next(50);
    assert.equal(result.kind, "lease");
    if (result.kind !== "lease") return;

    assert.equal(
      result.session.proxyUrl,
      "socks5://lease-7:token-with.dots-and_underscores@127.0.0.1:45000",
    );
    result.session.release();
    result.session.release();
    assert.deepEqual(socket.releases(), [{ type: "release", id: "lease-7" }]);

    // A caller may still hold the handle after the Pool ends the Lease.
    socket.receive({ type: "lease-lost", id: "lease-7", reason: "dead" });
    result.session.release();
    assert.equal(socket.releases().length, 1, "release after a loss is harmless");
  } finally {
    client.close();
  }
});

test("a loss yields once and removes the Lease", async () => {
  const { client, socket } = await connect();
  try {
    const held = lease({ id: "lease-1" });
    socket.receive({ type: "lease", lease: held });
    assertLease(await client.next(50), held);

    socket.receive({ type: "lease-lost", id: held.id, reason: "unregistered" });
    assert.deepEqual(await client.next(50), {
      kind: "lost",
      id: held.id,
      reason: "unregistered",
    });

    socket.receive({ type: "lease-lost", id: held.id, reason: "unregistered" });
    assert.deepEqual(await client.next(20), { kind: "timeout" }, "a loss is yielded once");
  } finally {
    client.close();
  }
});

test("close is quiet and idempotent, releasing the socket and a pending next", async () => {
  const { client, socket } = await connect();
  const pending = client.next(1_000);
  try {
    client.close();
    client.close();
    assert.equal(socket.closed, true);
    assert.deepEqual(await pending, { kind: "timeout" });
    assert.deepEqual(await client.next(5), { kind: "timeout" });
  } finally {
    client.close();
  }
});

test("an unexpected socket close rejects a pending next with a typed error", async () => {
  const { client, socket } = await connect();
  const pending = client.next(1_000);
  try {
    socket.emit("close", {});
    await assert.rejects(pending, LeaseFeedClosedError);
    await assert.rejects(client.next(5), LeaseFeedClosedError);
  } finally {
    client.close();
  }
});

test("a loss for a queued Lease replaces it before the caller sees it", async () => {
  const { client, socket } = await connect();
  try {
    socket.receive({ type: "lease", lease: lease({ id: "lease-1" }) });
    socket.receive({ type: "lease-lost", id: "lease-1", reason: "dead" });
    assert.deepEqual(await client.next(50), { kind: "lost", id: "lease-1", reason: "dead" });
    assert.deepEqual(await client.next(20), { kind: "timeout" });
  } finally {
    client.close();
  }
});

test("an unknown loss is ignored", async () => {
  const { client, socket } = await connect();
  try {
    socket.receive({ type: "lease-lost", id: "not-a-lease", reason: "expired" });
    assert.deepEqual(await client.next(20), { kind: "timeout" });
  } finally {
    client.close();
  }
});

test("the client stops at the skew, opens nothing, releases once and expires once", async () => {
  let dials = 0;
  const clock = new FakeClock(1_000);
  const { client, socket } = await connect({
    clock,
    probeDial: () => {
      dials += 1;
      throw new Error("a probe after the skew must not dial");
    },
  });
  try {
    assert.equal(DEFAULT_EXPIRY_SKEW_MS, 30_000);
    const held = lease({ id: "lease-expiring", expiresAt: 101_000 });
    socket.receive({ type: "lease", lease: held });
    const result = await client.next(50);
    assertLease(result, held);
    if (result.kind !== "lease") return;

    clock.advance(69_999);
    assert.deepEqual(socket.releases(), [], "inside the window nothing is released");

    clock.advance(1);
    assert.deepEqual(socket.releases(), [{ type: "release", id: held.id }]);
    assert.deepEqual(await client.next(50), {
      kind: "lost",
      id: held.id,
      reason: "expired",
    });

    const probe = await result.session.probe();
    assert.deepEqual(probe, { ok: false, kind: "expired", expiresAt: held.expiresAt });
    assert.equal(dials, 0, "no new connection is opened after the skew");

    clock.advance(60_000);
    assert.deepEqual(await client.next(20), { kind: "timeout" }, "expired is delivered once");
    assert.equal(socket.releases().length, 1, "exactly one release is sent");
  } finally {
    client.close();
  }
});

test("a Lease already inside the skew is released and never offered", async () => {
  const { client, socket } = await connect();
  try {
    const held = lease({ id: "lease-late", expiresAt: 20_000 });
    socket.receive({ type: "lease", lease: held });
    assert.deepEqual(await client.next(50), {
      kind: "lost",
      id: held.id,
      reason: "expired",
    });
    assert.deepEqual(socket.releases(), [{ type: "release", id: held.id }]);
  } finally {
    client.close();
  }
});

test("a Pool loss before the skew does not also produce a local expired", async () => {
  const clock = new FakeClock(1_000);
  const { client, socket } = await connect({ clock });
  try {
    const held = lease({ id: "lease-moved", expiresAt: 101_000 });
    socket.receive({ type: "lease", lease: held });
    const result = await client.next(50);
    assertLease(result, held);
    if (result.kind !== "lease") return;

    clock.advance(1_000);
    socket.receive({ type: "lease-lost", id: held.id, reason: "gateway-changed" });
    assert.deepEqual(await client.next(50), {
      kind: "lost",
      id: held.id,
      reason: "gateway-changed",
    });

    clock.advance(60_000);
    assert.deepEqual(await client.next(20), { kind: "timeout" }, "the timer was cleared");
    assert.deepEqual(socket.releases(), [], "the Pool already ended the Lease");
  } finally {
    client.close();
  }
});

test("demand-reduced arrives unchanged and an unknown reason does not throw", async () => {
  const { client, socket } = await connect();
  try {
    socket.receive({ type: "lease", lease: lease({ id: "lease-1" }) });
    socket.receive({ type: "lease-lost", id: "lease-1", reason: "demand-reduced" });
    assert.deepEqual(await client.next(50), {
      kind: "lost",
      id: "lease-1",
      reason: "demand-reduced",
    });

    socket.receive({ type: "lease", lease: lease({ id: "lease-2" }) });
    socket.receive({
      type: "lease-lost",
      id: "lease-2",
      reason: "a-reason-from-a-newer-pool" as never,
    });
    const unknown = await client.next(50);
    assert.equal(unknown.kind, "lost");
    if (unknown.kind !== "lost") return;
    assert.equal(unknown.reason, "a-reason-from-a-newer-pool");
  } finally {
    client.close();
  }
});

test("a lower demand sends a second demand and keeps the held Lease", async () => {
  const { client, socket } = await connect();
  try {
    const held = lease({ id: "lease-1" });
    socket.receive({ type: "lease", lease: held });
    client.setDemand(1);
    assert.deepEqual(socket.messages, [
      { type: "demand", parallel: 3, country: "US" },
      { type: "demand", parallel: 1, country: "US" },
    ]);

    assertLease(await client.next(50), held);
    client.setDemand(0, "DE");
    assert.deepEqual(socket.messages.at(-1), {
      type: "demand",
      parallel: 0,
      country: "DE",
    });
    assert.equal(socket.releases().length, 0, "existing Leases are not marked done");
  } finally {
    client.close();
  }
});

test("closing the client clears every expiry timer and releases nothing twice", async () => {
  const clock = new FakeClock(1_000);
  const { client, socket } = await connect({ clock });
  try {
    socket.receive({ type: "lease", lease: lease({ id: "lease-1", expiresAt: 101_000 }) });
    socket.receive({ type: "lease", lease: lease({ id: "lease-2", expiresAt: 201_000 }) });
    assert.equal(clock.pending, 2);

    client.close();
    assert.equal(clock.pending, 0, "every expiry timer is cleared");
    assert.deepEqual(socket.releases(), [], "close sends no release");
    assert.equal(socket.closed, true);

    clock.advance(300_000);
    assert.deepEqual(socket.releases(), [], "a stale timer never releases");
    assert.deepEqual(await client.next(5), { kind: "timeout" });
  } finally {
    client.close();
  }
});
