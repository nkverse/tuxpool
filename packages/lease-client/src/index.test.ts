/**
 * The consumer's lease client, driven through a fake socket and a fake ticket
 * endpoint. No network and no real WebSocket.
 *
 * What matters here: a Lease reaches the caller unchanged and once, an empty
 * feed is a timeout rather than an error, and a close ends the wait quietly.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { Lease } from "@tuxpool/protocol";

import {
  LeaseFeedClosedError,
  connectLeaseClient,
  type LeaseClientOptions,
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
}

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

interface Harness {
  options: LeaseClientOptions;
  sockets: FakeSocket[];
  fetchCalls: FetchCall[];
}

function harness(over: Partial<LeaseClientOptions> = {}): Harness {
  const sockets: FakeSocket[] = [];
  const fetchCalls: FetchCall[] = [];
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
  };
  return { options, sockets, fetchCalls };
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
    exit: "198.51.100.1:30000",
    exitIp: "198.51.100.1",
    gateway: { host: "127.0.0.1", port: 45000 },
    username: "lease",
    password: "signed-token",
    country: "US",
    issuedAt: 1_000,
    expiresAt: 61_000,
    ...over,
  };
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
    const second = lease({ id: "lease-2", exit: "198.51.100.2:30001" });
    socket.receive({ type: "lease", lease: first });
    socket.receive({ type: "lease", lease: second });

    assert.deepEqual(await client.next(50), { kind: "lease", lease: first });
    assert.deepEqual(await client.next(50), { kind: "lease", lease: second });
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
    assert.deepEqual(await client.next(50), { kind: "lease", lease: held });

    client.release(held.id);
    assert.deepEqual(socket.messages.at(-1), { type: "release", id: held.id });
    client.release(held.id);
    assert.equal(
      socket.messages.filter((message) => message.type === "release").length,
      1,
      "a second release is ignored",
    );

    socket.receive({ type: "lease", lease: held });
    assert.deepEqual(await client.next(20), { kind: "timeout" });
  } finally {
    client.close();
  }
});

test("a loss yields once and removes the Lease", async () => {
  const { client, socket } = await connect();
  try {
    const held = lease({ id: "lease-1" });
    socket.receive({ type: "lease", lease: held });
    assert.deepEqual(await client.next(50), { kind: "lease", lease: held });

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
