/**
 * The Router's one seam: a real SOCKS5 client, the stable address, and a fake
 * Gateway behind a registered loopback port.
 *
 * The tests never start a Pool or a Durable Object. They prove the handshake
 * order pinned in the spec: the Router answers the greeting, replays the client's
 * greeting and auth bytes unchanged, discards the Gateway's duplicate method
 * selection, forwards the verdict and then splices. Every refusal path ends in a
 * readable SOCKS reply and a close, and the route table is driven only through
 * `POST /v1/route`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import net from "node:net";
import { once } from "node:events";
import test from "node:test";

import { LEASE_TOKEN_VERSION, signLeaseToken, type LeaseClaims } from "@tuxpool/protocol";
import { startRouter } from "./router";
import { routerConfigFromEnv, type RouterConfig } from "./router-config";

const TOKEN = "route-token";
const ADMIN_TOKEN_HEADER = "authorization";

function testConfig(overrides: Partial<RouterConfig> = {}): RouterConfig {
  return {
    ...routerConfigFromEnv({ RELAY_TOKEN: TOKEN }),
    bindPort: 0,
    adminPort: 0,
    // The fake Gateway listens on an ephemeral loopback port, so the test's
    // range spans the wire's whole port space. The range test overrides it.
    routePortMin: 1,
    routePortMax: 65_535,
    ...overrides,
  };
}

function greetingFrame(): Buffer {
  return Buffer.from([0x05, 0x01, 0x02]);
}

function authFrame(username: string, password: string): Buffer {
  const user = Buffer.from(username, "latin1");
  const pass = Buffer.from(password, "latin1");
  return Buffer.concat([
    Buffer.from([0x01, user.length]),
    user,
    Buffer.from([pass.length]),
    pass,
  ]);
}

function claims(slot: string, lease: string, exit = "exit-1"): LeaseClaims {
  return {
    version: LEASE_TOKEN_VERSION,
    lease,
    slot,
    exit,
    expiresAt: Date.now() + 60_000,
  };
}

/** A real signed token, so the Router is exercised with the wire a consumer has. */
function tokenFor(slot: string, lease: string, exit = "exit-1", secret = "gateway-secret") {
  return signLeaseToken(secret, claims(slot, lease, exit));
}

async function connectTo(port: number): Promise<net.Socket> {
  const socket = net.connect({ host: "127.0.0.1", port });
  socket.setNoDelay(true);
  socket.on("error", () => {});
  await once(socket, "connect");
  return socket;
}

function readExactly(socket: net.Socket, size: number, timeoutMs = 3_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const finish = (error?: Error): void => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("close", onClose);
      socket.off("error", onError);
      if (error === undefined) resolve(buffer.subarray(0, size));
      else reject(error);
    };
    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length >= size) finish();
    };
    const onClose = (): void => {
      finish(new Error(`socket closed after ${buffer.length} of ${size} bytes`));
    };
    const onError = (error: Error): void => finish(error);
    const timer = setTimeout(() => finish(new Error(`timed out reading ${size} bytes`)), timeoutMs);
    socket.on("data", onData);
    socket.once("close", onClose);
    socket.once("error", onError);
  });
}

function whenClosed(socket: net.Socket, timeoutMs = 3_000): Promise<void> {
  if (socket.destroyed) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the socket did not close")), timeoutMs);
    socket.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition was not met in time");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Greet and authenticate; returns the socket positioned after the verdict. */
async function openLease(routerPort: number, username: string, token: string): Promise<net.Socket> {
  const socket = await connectTo(routerPort);
  socket.write(greetingFrame());
  assert.deepEqual([...(await readExactly(socket, 2))], [0x05, 0x02]);
  socket.write(authFrame(username, token));
  assert.deepEqual([...(await readExactly(socket, 2))], [0x01, 0x00]);
  return socket;
}

/** Complete the greeting, then send auth and read the refusal that follows. */
async function refuseAuth(routerPort: number, username: string, token: string): Promise<Buffer> {
  const socket = await connectTo(routerPort);
  socket.write(greetingFrame());
  assert.deepEqual([...(await readExactly(socket, 2))], [0x05, 0x02]);
  socket.write(authFrame(username, token));
  const reply = await readExactly(socket, 2);
  await whenClosed(socket);
  return reply;
}

async function rawGreeting(routerPort: number, bytes: Buffer): Promise<Buffer> {
  const socket = await connectTo(routerPort);
  socket.write(bytes);
  const reply = await readExactly(socket, 2);
  await whenClosed(socket);
  return reply;
}

async function register(
  adminPort: number,
  body: unknown,
  token = TOKEN,
): Promise<Response> {
  return fetch(`http://127.0.0.1:${adminPort}/v1/route`, {
    method: "POST",
    headers: { "content-type": "application/json", [ADMIN_TOKEN_HEADER]: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

async function routes(adminPort: number): Promise<Array<{ slot: string; port: number }>> {
  const response = await fetch(`http://127.0.0.1:${adminPort}/v1/routes`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { routes: Array<{ slot: string; port: number }> };
  return body.routes;
}

function packageVersion(): string {
  const raw = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  return raw.version;
}

async function versionReport(adminPort: number, token: string | null = TOKEN): Promise<Response> {
  const headers: Record<string, string> =
    token === null ? {} : { authorization: `Bearer ${token}` };
  return fetch(`http://127.0.0.1:${adminPort}/v1/version`, { headers });
}

/** A Gateway stand-in: records the exact greeting and auth bytes, then echoes. */
class FakeGateway {
  readonly sockets = new Set<net.Socket>();
  greeting: Buffer | null = null;
  auth: Buffer | null = null;
  afterAuth = Buffer.alloc(0);
  connections = 0;
  private server!: net.Server;
  private readonly verdict: "accept" | "reject";

  private constructor(verdict: "accept" | "reject") {
    this.verdict = verdict;
  }

  static async start(verdict: "accept" | "reject" = "accept"): Promise<FakeGateway> {
    const gateway = new FakeGateway(verdict);
    gateway.server = net.createServer((socket) => gateway.handle(socket));
    gateway.server.listen(0, "127.0.0.1");
    await once(gateway.server, "listening");
    const address = gateway.server.address();
    if (address === null || typeof address === "string") throw new Error("fake gateway has no port");
    gateway.port = address.port;
    return gateway;
  }

  port = 0;

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private handle(socket: net.Socket): void {
    this.connections += 1;
    this.sockets.add(socket);
    socket.on("close", () => this.sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    socket.setNoDelay(true);

    let buffer = Buffer.alloc(0);
    let stage: "greeting" | "auth" | "open" = "greeting";
    socket.on("data", (chunk: Buffer) => {
      if (stage === "open") {
        this.afterAuth = Buffer.concat([this.afterAuth, chunk]);
        socket.write(chunk);
        return;
      }
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === "greeting") {
        if (buffer.length < 2) return;
        const needed = 2 + buffer[1];
        if (buffer.length < needed) return;
        this.greeting = Buffer.from(buffer.subarray(0, needed));
        buffer = buffer.subarray(needed);
        socket.write(Buffer.from([0x05, 0x02]));
        stage = "auth";
      }
      if (stage === "auth") {
        if (buffer.length < 2) return;
        const passwordAt = 2 + buffer[1];
        if (buffer.length < passwordAt + 1) return;
        const needed = passwordAt + 1 + buffer[passwordAt];
        if (buffer.length < needed) return;
        this.auth = Buffer.from(buffer.subarray(0, needed));
        buffer = buffer.subarray(needed);
        socket.write(Buffer.from([0x01, this.verdict === "accept" ? 0x00 : 0x01]));
        stage = "open";
        if (buffer.length > 0) {
          this.afterAuth = Buffer.concat([this.afterAuth, buffer]);
          socket.write(buffer);
          buffer = Buffer.alloc(0);
        }
      }
    });
  }
}

/**
 * A local port that accepts once and then closes, so a route can name a real
 * listener that the Router can dial. Returning the port after close makes it a
 * refused dial for a different test.
 */
async function closedPort(min: number, max: number): Promise<number> {
  for (let port = min; port <= max; port += 1) {
    const server = net.createServer();
    server.listen(port, "127.0.0.1");
    try {
      await once(server, "listening");
      await new Promise<void>((resolve) => server.close(() => resolve()));
      return port;
    } catch {
      server.close();
    }
  }
  throw new Error("no free port in range");
}

test("a real SOCKS5 client reaches the fake Gateway and the auth bytes arrive unchanged", async () => {
  const gateway = await FakeGateway.start("accept");
  const logs: string[] = [];
  const savedLeaseSecret = process.env["LEASE_SECRET"];
  process.env["LEASE_SECRET"] = "router-must-never-read-this";
  const config = testConfig();
  const router = await startRouter(config, { log: (line) => logs.push(line) });
  try {
    assert.equal(
      JSON.stringify(config).includes("router-must-never-read-this"),
      false,
      "the Router's configuration holds no signing secret",
    );
    const token = await tokenFor("slot-3", "lease-visible", "payload-marker-exit");
    const registration = await register(router.adminPort, { slot: "slot-3", port: gateway.port });
    assert.equal(registration.status, 200);

    const socket = await openLease(router.socksPort, "lease-visible", token);
    const request = Buffer.from([
      0x05, 0x01, 0x00, 0x03, 0x0b,
      ...Buffer.from("echo.test", "latin1"),
      0x00, 0x50,
    ]);
    socket.write(request);
    assert.deepEqual(await readExactly(socket, request.length), request);
    socket.end();
    await whenClosed(socket);

    assert.deepEqual(gateway.greeting, greetingFrame(), "the greeting arrived unchanged");
    assert.deepEqual(gateway.auth, authFrame("lease-visible", token), "the auth bytes arrived unchanged");

    await waitFor(() => logs.some((line) => line.includes("slot=slot-3")));
    const line = logs.find((entry) => entry.includes("slot=slot-3")) ?? "";
    assert.match(line, /lease=lease-visible/);
    assert.match(line, /bytes-in=[1-9]\d*/);
    assert.match(line, /bytes-out=[1-9]\d*/);
    assert.equal(line.includes(token), false, "the token is never logged");
    assert.equal(line.includes(token.split(".")[0] ?? "never"), false, "the payload is never logged");
    assert.equal(line.includes("payload-marker-exit"), false, "payload fields are never logged");
    assert.equal(line.includes("router-must-never-read-this"), false);
  } finally {
    await router.close();
    await gateway.close();
    if (savedLeaseSecret === undefined) delete process.env["LEASE_SECRET"];
    else process.env["LEASE_SECRET"] = savedLeaseSecret;
  }
});

test("each handshake refusal is a readable SOCKS failure and a close", async () => {
  const gateway = await FakeGateway.start("accept");
  const router = await startRouter(testConfig());
  try {
    assert.deepEqual([...(await rawGreeting(router.socksPort, Buffer.from([0x04, 0x01, 0x02])))], [0x05, 0xff]);
    assert.deepEqual([...(await rawGreeting(router.socksPort, Buffer.from([0x05, 0x01, 0x00])))], [0x05, 0xff]);
    assert.deepEqual(
      [...(await rawGreeting(router.socksPort, Buffer.from([0x05, 0x00])))],
      [0x05, 0xff],
    );

    const badAuth = await connectTo(router.socksPort);
    badAuth.write(greetingFrame());
    assert.deepEqual([...(await readExactly(badAuth, 2))], [0x05, 0x02]);
    badAuth.write(Buffer.from([0x02, 0x01, 0x61, 0x01, 0x62]));
    assert.deepEqual([...(await readExactly(badAuth, 2))], [0x01, 0x01]);
    await whenClosed(badAuth);

    const undecodable = await refuseAuth(router.socksPort, "lease-1", "not-a-token");
    assert.deepEqual([...undecodable], [0x01, 0x01]);

    const unknown = await tokenFor("slot-unknown", "lease-1");
    assert.deepEqual([...await refuseAuth(router.socksPort, "lease-1", unknown)], [0x01, 0x01]);

    const refusedPort = await closedPort(39000, 39999);
    assert.equal((await register(router.adminPort, { slot: "slot-dead", port: refusedPort })).status, 200);
    const deadToken = await tokenFor("slot-dead", "lease-1");
    assert.deepEqual([...await refuseAuth(router.socksPort, "lease-1", deadToken)], [0x01, 0x01]);
    assert.deepEqual(await routes(router.adminPort), [], "a refused dial evicts the route");
    assert.equal(gateway.connections, 0);
  } finally {
    await router.close();
    await gateway.close();
  }
});

test("a stale route is refused and dropped from the list", async () => {
  const router = await startRouter(testConfig({ routeDeadlineMs: 50 }));
  try {
    const port = await closedPort(39000, 39999);
    assert.equal((await register(router.adminPort, { slot: "slot-stale", port })).status, 200);
    assert.equal((await routes(router.adminPort)).length, 1);
    await new Promise((resolve) => setTimeout(resolve, 90));
    const token = await tokenFor("slot-stale", "lease-1");
    assert.deepEqual([...await refuseAuth(router.socksPort, "lease-1", token)], [0x01, 0x01]);
    assert.deepEqual(await routes(router.adminPort), []);
  } finally {
    await router.close();
  }
});

test("registration needs the route token and a port inside the configured range", async () => {
  const router = await startRouter(testConfig({ routePortMin: 39100, routePortMax: 39110 }));
  try {
    assert.equal((await register(router.adminPort, { slot: "slot-1", port: 39100 }, "wrong")).status, 401);
    const leaseToken = await tokenFor("slot-1", "lease-0001", "exit-1", "the-lease-secret");
    assert.equal(
      (await register(router.adminPort, { slot: "slot-1", port: 39100 }, leaseToken)).status,
      401,
      "a Lease token cannot register a route",
    );
    assert.equal(
      (await register(router.adminPort, { slot: "slot-1", port: 39100 }, "the-pool-token")).status,
      401,
      "a Pool token cannot register a route",
    );
    const missing = await fetch(`http://127.0.0.1:${router.adminPort}/v1/route`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slot: "slot-1", port: 39100 }),
    });
    assert.equal(missing.status, 401);

    for (const body of [
      { slot: "slot-1", port: 39099 },
      { slot: "slot-1", port: 39111 },
      { slot: "slot-1", port: "39100" },
      { slot: "", port: 39100 },
    ]) {
      assert.equal((await register(router.adminPort, body)).status, 400, JSON.stringify(body));
    }
    assert.deepEqual(await routes(router.adminPort), []);
  } finally {
    await router.close();
  }
});

test("registration is idempotent, and a replacement stops the old port being dialable", async () => {
  const first = await FakeGateway.start("accept");
  const second = await FakeGateway.start("accept");
  const router = await startRouter(testConfig());
  try {
    const one = await register(router.adminPort, { slot: "slot-1", port: first.port });
    const firstBody = (await one.json()) as { expiresAt: number };
    const again = await register(router.adminPort, { slot: "slot-1", port: first.port });
    const secondBody = (await again.json()) as { expiresAt: number };
    assert.equal(again.status, 200);
    assert.ok(secondBody.expiresAt >= firstBody.expiresAt);
    assert.equal((await routes(router.adminPort)).length, 1, "the same slot is one route");

    const token = await tokenFor("slot-1", "lease-1");
    (await openLease(router.socksPort, "lease-1", token)).end();
    await waitFor(() => first.connections === 1);

    assert.equal((await register(router.adminPort, { slot: "slot-1", port: second.port })).status, 200);
    assert.deepEqual((await routes(router.adminPort)).map((route) => route.port), [second.port]);
    (await openLease(router.socksPort, "lease-1", token)).end();
    await waitFor(() => second.connections === 1);
    assert.equal(first.connections, 1, "the replaced port is no longer dialled");
  } finally {
    await router.close();
    await first.close();
    await second.close();
  }
});

test("two leases from one slot share a port and two slots route independently", async () => {
  const first = await FakeGateway.start("accept");
  const second = await FakeGateway.start("accept");
  const router = await startRouter(testConfig());
  try {
    await register(router.adminPort, { slot: "slot-1", port: first.port });
    await register(router.adminPort, { slot: "slot-2", port: second.port });
    const leaseA = await tokenFor("slot-1", "lease-a");
    const leaseB = await tokenFor("slot-1", "lease-b");
    const other = await tokenFor("slot-2", "lease-c");

    (await openLease(router.socksPort, "lease-a", leaseA)).end();
    (await openLease(router.socksPort, "lease-b", leaseB)).end();
    (await openLease(router.socksPort, "lease-c", other)).end();

    await waitFor(() => first.connections === 2 && second.connections === 1);
    assert.equal(first.connections, 2, "both leases of one slot use the slot's port");
    assert.equal(second.connections, 1, "the other slot routes separately");
  } finally {
    await router.close();
    await first.close();
    await second.close();
  }
});

test("the total and per-source caps refuse the connection after the limit", async () => {
  const total = await startRouter(testConfig({ maxConnections: 1, maxConnectionsPerSource: 10 }));
  const perSource = await startRouter(testConfig({ maxConnections: 10, maxConnectionsPerSource: 1 }));
  try {
    const first = await connectTo(total.socksPort);
    const overTotal = await connectTo(total.socksPort);
    assert.deepEqual([...(await readExactly(overTotal, 2))], [0x05, 0xff]);
    await whenClosed(overTotal);
    first.destroy();

    const only = await connectTo(perSource.socksPort);
    const overSource = await connectTo(perSource.socksPort);
    assert.deepEqual([...(await readExactly(overSource, 2))], [0x05, 0xff]);
    await whenClosed(overSource);
    only.destroy();

    const metrics = await fetch(`http://127.0.0.1:${total.adminPort}/metrics`);
    assert.match(await metrics.text(), /tuxpool_relay_refusals_total [1-9]/);
  } finally {
    await total.close();
    await perSource.close();
  }
});

test("the admin listener is loopback only and reports routes and counters", async () => {
  await assert.rejects(
    startRouter(testConfig({ adminHost: "0.0.0.0" })),
    /admin.*loopback/i,
  );

  const gateway = await FakeGateway.start("accept");
  const router = await startRouter(testConfig());
  try {
    assert.match(router.adminUrl, /^http:\/\/127\.0\.0\.1:/);
    assert.deepEqual(await routes(router.adminPort), []);
    await register(router.adminPort, { slot: "slot-live", port: gateway.port });
    assert.deepEqual(
      (await routes(router.adminPort)).map((route) => [route.slot, route.port]),
      [["slot-live", gateway.port]],
    );

    const token = await tokenFor("slot-live", "lease-1");
    const socket = await openLease(router.socksPort, "lease-1", token);
    socket.write(Buffer.from("hello", "latin1"));
    assert.equal((await readExactly(socket, 5)).toString("latin1"), "hello");
    socket.end();
    await whenClosed(socket);

    const metrics = await (await fetch(`http://127.0.0.1:${router.adminPort}/metrics`)).text();
    assert.match(metrics, /tuxpool_relay_bytes_in_total [1-9]\d*/);
    assert.match(metrics, /tuxpool_relay_bytes_out_total [1-9]\d*/);
    assert.match(metrics, /tuxpool_relay_connections_total [1-9]\d*/);
    assert.match(metrics, /tuxpool_relay_connections_active 0/);
    assert.match(metrics, /tuxpool_relay_routes_live 1/);
    assert.deepEqual(
      router.metrics().slotBytes["slot-live"],
      { bytesIn: 5, bytesOut: 5 },
      "bytes are attributed to the Slot the token named",
    );
    assert.match(metrics, /tuxpool_relay_slot_bytes_in_total\{slot="slot-live"\} 5/);
    assert.match(metrics, /tuxpool_relay_slot_bytes_out_total\{slot="slot-live"\} 5/);
  } finally {
    await router.close();
    await gateway.close();
  }
});

test("refusals are counted per stage and reason beside the unlabeled total", async () => {
  const gateway = await FakeGateway.start("reject");
  const router = await startRouter(testConfig());
  try {
    // greeting/version: a SOCKS4 greeting.
    assert.deepEqual([...(await rawGreeting(router.socksPort, Buffer.from([0x04, 0x01, 0x02])))], [0x05, 0xff]);
    // auth/token: a password that is not a readable lease token.
    assert.deepEqual([...(await refuseAuth(router.socksPort, "lease-1", "not-a-token"))], [0x01, 0x01]);
    // auth/route: a readable token naming a Slot with no live route.
    const unknown = await tokenFor("slot-unknown", "lease-1");
    assert.deepEqual([...await refuseAuth(router.socksPort, "lease-1", unknown)], [0x01, 0x01]);
    // auth/dial: a registered route whose port refuses the dial (and is evicted).
    const refusedPort = await closedPort(39000, 39999);
    assert.equal((await register(router.adminPort, { slot: "slot-dead", port: refusedPort })).status, 200);
    const deadToken = await tokenFor("slot-dead", "lease-1");
    assert.deepEqual([...await refuseAuth(router.socksPort, "lease-1", deadToken)], [0x01, 0x01]);
    // auth/gateway-verdict: the Gateway behind the route rejects the token.
    assert.equal((await register(router.adminPort, { slot: "slot-reject", port: gateway.port })).status, 200);
    const rejectToken = await tokenFor("slot-reject", "lease-1");
    assert.deepEqual([...await refuseAuth(router.socksPort, "lease-1", rejectToken)], [0x01, 0x01]);

    const metrics = await (await fetch(`http://127.0.0.1:${router.adminPort}/metrics`)).text();
    assert.match(metrics, /tuxpool_relay_refusals_total 5\n/, "the unlabeled total is unchanged");
    for (const [stage, reason] of [
      ["greeting", "version"],
      ["auth", "token"],
      ["auth", "route"],
      ["auth", "dial"],
      ["auth", "gateway-verdict"],
    ] as const) {
      assert.match(
        metrics,
        new RegExp(`tuxpool_relay_refusals_total\\{reason="${reason}",stage="${stage}"\\} 1`),
        `${stage}/${reason} is counted once`,
      );
    }
    assert.deepEqual(router.metrics().refusalsByReason, {
      "greeting:version": 1,
      "auth:token": 1,
      "auth:route": 1,
      "auth:dial": 1,
      "auth:gateway-verdict": 1,
    });
    assert.equal(router.metrics().refusals, 5, "the programmatic total agrees with the labeled series");
  } finally {
    await router.close();
    await gateway.close();
  }

  const capped = await startRouter(testConfig({ maxConnections: 1, maxConnectionsPerSource: 10 }));
  try {
    const first = await connectTo(capped.socksPort);
    const over = await connectTo(capped.socksPort);
    assert.deepEqual([...(await readExactly(over, 2))], [0x05, 0xff]);
    await whenClosed(over);
    first.destroy();

    const metrics = await (await fetch(`http://127.0.0.1:${capped.adminPort}/metrics`)).text();
    assert.match(metrics, /tuxpool_relay_refusals_total 1\n/);
    assert.match(
      metrics,
      /tuxpool_relay_refusals_total\{reason="caps",stage="connect"\} 1/,
      "a connection-cap refusal is counted as connect/caps",
    );
    assert.deepEqual(capped.metrics().refusalsByReason, { "connect:caps": 1 });
  } finally {
    await capped.close();
  }
});

test("the version report names the product, the package version, the commit and the start", async () => {
  const router = await startRouter(testConfig());
  try {
    assert.equal(
      (await versionReport(router.adminPort, null)).status,
      401,
      "the version report needs the bearer token",
    );
    assert.equal((await versionReport(router.adminPort, "wrong")).status, 401);

    const response = await versionReport(router.adminPort);
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.equal(text.includes(TOKEN), false, "the version report never carries the token");
    const body = JSON.parse(text) as {
      product?: unknown;
      version?: unknown;
      commit?: unknown;
      startedAt?: unknown;
    };
    assert.equal(body.product, "tuxpool-relay");
    assert.equal(body.version, packageVersion());
    assert.match(String(body.commit), /^(unknown|[0-9a-f]{7,40})$/, "the commit is read or unknown");
    assert.equal(typeof body.startedAt, "string");
    assert.equal(new Date(String(body.startedAt)).toISOString(), body.startedAt);
  } finally {
    await router.close();
  }
});

test("the SOCKS listener refuses a public bind unless public mode is enabled", async () => {
  await assert.rejects(
    startRouter(testConfig({ bindHost: "0.0.0.0", publicBind: false })),
    /RELAY_PUBLIC|public bind/i,
  );

  const allowed = await startRouter(testConfig({ bindHost: "0.0.0.0", publicBind: true }));
  try {
    assert.ok(allowed.socksPort > 0);
  } finally {
    await allowed.close();
  }
});
