/**
 * The live-proof command, driven against a fake Pool feed and a fake SOCKS
 * Gateway, so the whole proof runs without a network.
 *
 * What matters here: one stable evidence line, a release on every exit path, a
 * named failure for each way a Lease can fail to serve, and a credential that
 * never reaches an output stream.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import net from "node:net";
import test from "node:test";
import { once } from "node:events";
import { Duplex } from "node:stream";

import {
  LeaseClient,
  type LeaseClientOptions,
  type WebSocketLike,
} from "@tuxpool/lease-client";

import { startSocksServer, type SocksServer } from "../src/tuxler/socks.ts";
import {
  EXIT_CONNECT_REFUSED,
  EXIT_INTERRUPTED,
  EXIT_NO_SUPPLY,
  EXIT_PROBE_FAILED,
  EXIT_WRONG_PASSWORD,
  EXIT_WRONG_USERNAME,
  formatEvidence,
  formatSupply,
  main,
  type ConnectFeed,
  type ProbeLease,
} from "./live-proof.mts";

const TOKEN = "lease-token-9f3c2a";
const EXIT_IP = "198.51.100.7";

/** The consumer socket the client sees; the Pool feed is scripted through it. */
class FakeSocket implements WebSocketLike {
  readonly sent: string[] = [];
  closed = false;
  readonly #listeners = new Map<string, Array<(event: any) => void>>();

  send(data: string): void {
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

interface FakeFeed {
  connectFeed: ConnectFeed;
  socket: FakeSocket;
}

/** A real lease client over a scripted socket, so releases reach the wire. */
function fakeFeed(leases: ProbeLease[], over: Partial<LeaseClientOptions> = {}): FakeFeed {
  const socket = new FakeSocket();
  const connectFeed: ConnectFeed = async () => {
    const client = new LeaseClient(socket, { parallel: 1, ...over });
    socket.receive({ type: "hello", role: "consumer", slot: null, snapshot: null });
    await client.ready;
    for (const lease of leases) socket.receive({ type: "lease", lease });
    return client;
  };
  return { connectFeed, socket };
}

function lease(over: Partial<ProbeLease> = {}): ProbeLease {
  return {
    id: "lease-1",
    slot: "slot-3",
    exitIp: EXIT_IP,
    gateway: { host: "127.0.0.1", port: 1 },
    username: "lease-1",
    password: TOKEN,
    expiresAt: Date.now() + 60_000,
    ...over,
  };
}

interface Echo {
  url: string;
  close: () => Promise<void>;
}

/** The echo endpoint, served over loopback and reached through the fake Gateway. */
async function startEcho(ip = EXIT_IP): Promise<Echo> {
  const server: Server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ip, success: true }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

type GatewayMode = "ok" | "refuse" | "hang";

interface FakeGateway {
  server: SocksServer;
  /** Resolves when the client's CONNECT reaches the authenticated dialer. */
  connected: Promise<void>;
}

/** A fake Gateway that checks the v2 credential: username equals Lease id. */
async function startFakeGateway(options: {
  lease: ProbeLease;
  echo: Echo;
  mode: GatewayMode;
}): Promise<FakeGateway> {
  let noteConnected: () => void = () => {};
  const connected = new Promise<void>((resolve) => {
    noteConnected = resolve;
  });
  const target = new URL(options.echo.url);
  const server = await startSocksServer({
    refusalWindowMs: 60,
    dial: async () => {
      throw new Error("an unauthenticated client must not be served");
    },
    auth: (username, password) => {
      if (username !== options.lease.id || password !== options.lease.password) return null;
      return async () => {
        noteConnected();
        if (options.mode === "refuse") throw new Error("the destination refused");
        if (options.mode === "hang") {
          return new Duplex({
            read() {},
            write(_chunk, _encoding, callback) {
              callback();
            },
          });
        }
        return net.connect({ host: target.hostname, port: Number(target.port) });
      };
    },
  });
  return { server, connected };
}

interface Run {
  code: number;
  stdout: string[];
  stderr: string[];
}

async function run(options: {
  feed: FakeFeed;
  env: Record<string, string | undefined>;
  signal?: AbortSignal;
  fetch?: typeof fetch;
}): Promise<Run> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main({
    env: options.env,
    connectFeed: options.feed.connectFeed,
    fetch: options.fetch,
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
    signal: options.signal,
  });
  return { code, stdout, stderr };
}

function baseEnv(echo: Echo): Record<string, string | undefined> {
  return {
    TUXPOOL_POOL_URL: "https://pool.example",
    TUXPOOL_CONSUMER_TOKEN: "consumer-token",
    EXIT_PROBE_URL: echo.url,
    TUXPOOL_SUPPLY_TIMEOUT_MS: "2000",
    TUXPOOL_PROBE_TIMEOUT_MS: "2000",
  };
}

interface SnapshotOptions {
  consumers?: string[];
  slots?: number;
  connected?: number;
  leasable?: number;
  status?: number;
}

/** A snapshot response with the counts the supply line reads. */
function snapshotFetch(options: SnapshotOptions = {}): typeof fetch {
  const consumers = options.consumers ?? [];
  return async () =>
    new Response(
      JSON.stringify({
        counts: {
          slots: options.slots ?? 1,
          connectedSlots: options.connected ?? 1,
          leasable: options.leasable ?? consumers.length,
        },
        leases: consumers.map((consumer) => ({ consumer })),
      }),
      { status: options.status ?? 200 },
    );
}

/** The one line a tester pastes into a ticket comment. */
function assertEvidenceLine(run: Run, expected: string): void {
  assert.deepEqual(run.stdout, [expected], "exactly one evidence line is printed");
}

function assertNoToken(run: Run): void {
  for (const line of [...run.stdout, ...run.stderr]) {
    assert.equal(line.includes(TOKEN), false, `the token appeared in: ${line}`);
  }
}

/** The consumer token is a header only; no output stream may echo it. */
function assertNoConsumerToken(run: Run): void {
  for (const line of [...run.stdout, ...run.stderr]) {
    assert.equal(line.includes("consumer-token"), false, `the consumer token appeared in: ${line}`);
  }
}

test("formatSupply names slots, leasable exits and per-consumer holders", () => {
  assert.equal(
    formatSupply({
      ok: true,
      slots: 1,
      connected: 1,
      leasable: 3,
      leases: [
        { consumer: "consumer-1" },
        { consumer: "consumer-1" },
        { consumer: "consumer-1" },
      ],
    }),
    "supply: slots=1 connected=1 leasable=3 leases=3 holders=consumer-1:3",
  );
});

test("formatSupply sorts holders and reports an empty pool", () => {
  assert.equal(
    formatSupply({ ok: true, slots: 2, connected: 1, leasable: 0, leases: [] }),
    "supply: slots=2 connected=1 leasable=0 leases=0 holders=none",
  );
  assert.equal(
    formatSupply({
      ok: true,
      slots: 2,
      connected: 2,
      leasable: 4,
      leases: [{ consumer: "b" }, { consumer: "a" }, { consumer: "a" }],
    }),
    "supply: slots=2 connected=2 leasable=4 leases=3 holders=a:2,b:1",
  );
});

test("formatSupply keeps a failed read to one short reason", () => {
  assert.equal(formatSupply({ ok: false, reason: "HTTP 401" }), "supply: unavailable (HTTP 401)");
});

async function withStack(
  options: { mode?: GatewayMode; echoIp?: string; lease?: ProbeLease },
  run: (context: {
    echo: Echo;
    gateway: FakeGateway;
    gatewayLease: ProbeLease;
    feed: FakeFeed;
  }) => Promise<void>,
): Promise<void> {
  const echo = await startEcho(options.echoIp ?? EXIT_IP);
  const gatewayLease = options.lease ?? lease();
  let gateway: FakeGateway | null = null;
  try {
    gateway = await startFakeGateway({
      lease: { ...gatewayLease, password: TOKEN },
      echo,
      mode: options.mode ?? "ok",
    });
    const feed = fakeFeed([{ ...gatewayLease, gateway: { host: "127.0.0.1", port: gateway.server.port } }]);
    await run({ echo, gateway, gatewayLease, feed });
  } finally {
    await gateway?.server.close();
    await echo.close();
  }
}

test("success prints one evidence line, then releases the Lease", async () => {
  await withStack({}, async ({ echo, gateway, gatewayLease, feed }) => {
    const result = await run({ feed, env: baseEnv(echo) });
    const expected = formatEvidence(
      { ...gatewayLease, gateway: { host: "127.0.0.1", port: gateway.server.port } },
      EXIT_IP,
      { host: "127.0.0.1", port: Number(new URL(echo.url).port), path: "/" },
    );
    assert.equal(result.code, 0);
    assert.equal(expected, `live-proof lease=lease-1 slot=slot-3 exit=${EXIT_IP} gateway=127.0.0.1:${gateway.server.port} observed=${EXIT_IP} echo=${echo.url}`);
    assertEvidenceLine(result, expected);
    assert.deepEqual(result.stderr, []);
    assert.deepEqual(feed.socket.messages.at(-1), { type: "release", id: "lease-1" });
    assert.equal(feed.socket.closed, true, "the feed is closed after the proof");
    assertNoToken(result);
  });
});

test("a wrong username exits non-zero with its own message and still releases", async () => {
  const wrong = lease({ id: "lease-1", username: "root" });
  await withStack({ lease: wrong }, async ({ echo, feed }) => {
    const result = await run({ feed, env: baseEnv(echo) });
    assert.equal(result.code, EXIT_WRONG_USERNAME);
    assert.match(result.stderr.join("\n"), /^wrong-username: /);
    assert.match(result.stderr.join("\n"), /root/);
    assert.deepEqual(feed.socket.messages.at(-1), { type: "release", id: "lease-1" });
    assertNoToken(result);
  });
});

test("a wrong password exits non-zero with its own message and still releases", async () => {
  const bad = lease({ password: "not-the-token" });
  await withStack({ lease: bad }, async ({ echo, feed }) => {
    const result = await run({ feed, env: baseEnv(echo) });
    assert.equal(result.code, EXIT_WRONG_PASSWORD);
    assert.match(result.stderr.join("\n"), /^wrong-password: /);
    assert.deepEqual(feed.socket.messages.at(-1), { type: "release", id: "lease-1" });
    assertNoToken(result);
  });
});

test("a refused CONNECT exits non-zero with its own message and still releases", async () => {
  await withStack({ mode: "refuse" }, async ({ echo, feed }) => {
    const result = await run({ feed, env: baseEnv(echo) });
    assert.equal(result.code, EXIT_CONNECT_REFUSED);
    assert.match(result.stderr.join("\n"), /^connect-refused: /);
    assert.match(
      result.stderr.join("\n"),
      new RegExp(`127\\.0\\.0\\.1:${new URL(echo.url).port}`),
    );
    assert.deepEqual(feed.socket.messages.at(-1), { type: "release", id: "lease-1" });
    assertNoToken(result);
  });
});

test("an empty Pool is a distinct no-supply result and names the supply", async () => {
  const feed = fakeFeed([]);
  const echo = await startEcho();
  try {
    const started = Date.now();
    const result = await run({
      feed,
      env: { ...baseEnv(echo), TUXPOOL_SUPPLY_TIMEOUT_MS: "20" },
      fetch: snapshotFetch({
        consumers: ["consumer-1", "consumer-1", "consumer-1"],
        leasable: 3,
      }),
    });
    assert.equal(result.code, EXIT_NO_SUPPLY);
    assert.match(result.stderr.join("\n"), /^no-supply: /);
    assert.equal(
      result.stderr[1],
      "supply: slots=1 connected=1 leasable=3 leases=3 holders=consumer-1:3",
    );
    assert.ok(Date.now() - started < 2_000, "a bounded wait, not a hang");
    assert.deepEqual(
      feed.socket.messages.filter((message) => message.type === "release"),
      [],
      "no Lease means nothing to release",
    );
    assert.equal(feed.socket.closed, true);
    assertNoToken(result);
    assertNoConsumerToken(result);
  } finally {
    await echo.close();
  }
});

test("the supply line prefers TUXPOOL_SNAPSHOT_TOKEN over the feed token", async () => {
  const feed = fakeFeed([]);
  const echo = await startEcho();
  const seen: string[] = [];
  try {
    const result = await run({
      feed,
      env: { ...baseEnv(echo), TUXPOOL_SNAPSHOT_TOKEN: "pool-token" },
      fetch: async (_url: string | URL | Request, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get("authorization") ?? "");
        return new Response(
          JSON.stringify({
            counts: { slots: 1, connectedSlots: 1, leasable: 0 },
            leases: [],
          }),
          { status: 200 },
        );
      },
    });
    assert.equal(result.code, EXIT_NO_SUPPLY);
    assert.deepEqual(seen, ["Bearer pool-token"]);
    assert.equal(
      result.stderr[1],
      "supply: slots=1 connected=1 leasable=0 leases=0 holders=none",
    );
  } finally {
    await echo.close();
  }
});

test("a failed snapshot read keeps the no-supply exit code and prints a short reason", async () => {
  const feed = fakeFeed([]);
  const echo = await startEcho();
  try {
    const result = await run({
      feed,
      env: { ...baseEnv(echo), TUXPOOL_SUPPLY_TIMEOUT_MS: "20" },
      fetch: async () => {
        throw new Error("the network is down");
      },
    });
    assert.equal(result.code, EXIT_NO_SUPPLY);
    assert.match(result.stderr[0] ?? "", /^no-supply: /);
    assert.equal(result.stderr[1], "supply: unavailable (request failed)");
    assertNoConsumerToken(result);
  } finally {
    await echo.close();
  }
});

test("a mismatched echo is a failed probe, not evidence", async () => {
  await withStack({ echoIp: "203.0.113.9" }, async ({ echo, feed }) => {
    const result = await run({ feed, env: baseEnv(echo) });
    assert.equal(result.code, EXIT_PROBE_FAILED);
    assert.match(result.stderr.join("\n"), /^probe-failed: .*203\.0\.113\.9/);
    assert.equal(result.stdout.length, 1, "the observed address is still printed once");
    assert.match(result.stdout[0]!, /observed=203\.0\.113\.9/);
    assert.deepEqual(feed.socket.messages.at(-1), { type: "release", id: "lease-1" });
    assertNoToken(result);
  });
});

test("a keep-alive echo with Content-Length completes promptly without waiting for close", async () => {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("data", (chunk) => {
      if (!chunk.toString("latin1").includes("\r\n\r\n")) return;
      const body = JSON.stringify({ ip: EXIT_IP });
      socket.write(
        "HTTP/1.1 200 OK\r\n" +
          "Content-Type: application/json\r\n" +
          `Content-Length: ${Buffer.byteLength(body)}\r\n` +
          "Connection: keep-alive\r\n\r\n" +
          body,
      );
      // Deliberately no end: the client must stop at Content-Length.
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  const echo: Echo = {
    url: `http://127.0.0.1:${address.port}/`,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };

  const gatewayLease = lease({ password: TOKEN });
  let gateway: FakeGateway | null = null;
  try {
    gateway = await startFakeGateway({ lease: gatewayLease, echo, mode: "ok" });
    const feed = fakeFeed([
      { ...gatewayLease, gateway: { host: "127.0.0.1", port: gateway.server.port } },
    ]);
    const started = Date.now();
    const result = await run({
      feed,
      env: { ...baseEnv(echo), TUXPOOL_PROBE_TIMEOUT_MS: "1000" },
    });
    assert.equal(result.code, 0);
    assert.ok(Date.now() - started < 900, "the body length ends the read, not the timeout");
    assert.match(result.stdout[0]!, new RegExp(`observed=${EXIT_IP.replace(/\./g, "\\.")}`));
    assertNoToken(result);
  } finally {
    await gateway?.server.close();
    await echo.close();
  }
});

test("SIGINT during the probe exits non-zero, names the interruption and still releases", async () => {
  const controller = new AbortController();
  await withStack({ mode: "hang" }, async ({ echo, gateway, feed }) => {
    const pending = run({ feed, env: baseEnv(echo), signal: controller.signal });
    await gateway.connected;
    controller.abort();
    const result = await pending;
    assert.equal(result.code, EXIT_INTERRUPTED);
    assert.match(result.stderr.join("\n"), /^interrupted: /);
    assert.deepEqual(feed.socket.messages.at(-1), { type: "release", id: "lease-1" });
    assertNoToken(result);
  });
});
