/**
 * The pool registry over HTTP.
 *
 * What matters here is the transport contract: the exact endpoint, bearer auth,
 * and body each call sends, the decoded result the caller sees, and that a
 * transient failure is retried while a rejected credential is not. Backoff is
 * shrunk to 1 ms through the test hook, so the suite has no real waits.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { ExitRecord } from "./registry.ts";
import {
  RemoteRegistry,
  RemoteRegistryError,
  type RemoteRegistryOptions,
} from "./remote-registry.ts";

const BASE_URL = "https://tuxpool-edge.test";
const TOKEN = "secret-token";

function exit(over: Partial<ExitRecord> = {}): ExitRecord {
  return {
    ip: "1.1.1.1",
    port: 30_000,
    country: "United States",
    city: "Springfield",
    slot: "slot-0",
    bucket: "203.0.113.9",
    live: true,
    source: "tuxler",
    firstSeen: 1_000,
    lastSeen: 1_000,
    ...over,
  };
}

interface RecordedCall {
  method: string;
  url: string;
  path: string;
  headers: Headers;
  body: Record<string, unknown> | undefined;
  rawBody: string | null;
}

type Handler = (call: RecordedCall) => Response | Promise<Response>;

function createServer(handler: Handler) {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const rawBody = typeof init?.body === "string" ? init.body : null;
    const call: RecordedCall = {
      method: (init?.method ?? "GET").toUpperCase(),
      url: href,
      path: new URL(href).pathname,
      headers: new Headers(init?.headers),
      body: rawBody === null ? undefined : (JSON.parse(rawBody) as Record<string, unknown>),
      rawBody,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

type Server = ReturnType<typeof createServer>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function registryOn(server: Server, overrides: Partial<RemoteRegistryOptions> = {}): RemoteRegistry {
  return new RemoteRegistry({
    url: BASE_URL,
    token: TOKEN,
    fetchImpl: server.fetchImpl,
    retryBaseMs: 1,
    ...overrides,
  });
}

test("register POSTs the record and decodes kept plus evicted", async () => {
  const winner = exit({ ip: "9.9.9.9", slot: "slot-0", firstSeen: 100 });
  const loser = exit({ ip: "9.9.9.9", port: 30_001, slot: "slot-1", firstSeen: 200 });
  const server = createServer(() => json({ status: "kept", evicted: [loser] }));
  // A trailing slash is trimmed, so the path is still /v1/register.
  const registry = registryOn(server, { url: `${BASE_URL}/` });

  const result = await registry.register(winner, 1_234);

  assert.equal(server.calls.length, 1);
  const [call] = server.calls;
  assert.equal(call.method, "POST");
  assert.equal(call.url, `${BASE_URL}/v1/register`);
  assert.equal(call.headers.get("authorization"), `Bearer ${TOKEN}`);
  assert.equal(call.headers.get("content-type"), "application/json");
  assert.deepEqual(call.body, { record: winner, now: 1_234 });

  assert.equal(result.status, "kept");
  assert.deepEqual(result.evicted, [loser]);
});

test("a 503 is retried and the next response succeeds", async () => {
  const server = createServer(() =>
    server.calls.length === 1
      ? json({ error: "temporarily unavailable" }, 503)
      : json({ status: "kept", evicted: [] }),
  );
  const registry = registryOn(server);

  const result = await registry.register(exit(), 1_000);

  assert.equal(server.calls.length, 2);
  assert.equal(result.status, "kept");
});

test("a 401 is not retried, fails as RemoteRegistryError, and hides the token", async () => {
  const server = createServer(() => json({ error: `invalid credential ${TOKEN}` }, 401));
  const registry = registryOn(server);

  let caught: unknown;
  try {
    await registry.register(exit(), 1_000);
  } catch (error) {
    caught = error;
  }

  assert.ok(caught instanceof RemoteRegistryError);
  assert.equal(caught.status, 401);
  assert.equal(server.calls.length, 1);
  assert.match(caught.message, /401/);
  assert.ok(!caught.message.includes(TOKEN), "the message must not leak the bearer token");
});

test("heartbeat sends the slot and timestamp and resolves on 204", async () => {
  const server = createServer(() => new Response(null, { status: 204 }));
  const registry = registryOn(server);

  await registry.heartbeat("slot-3", 5_000);

  assert.equal(server.calls.length, 1);
  const [call] = server.calls;
  assert.equal(call.method, "POST");
  assert.equal(call.path, "/v1/heartbeat");
  assert.deepEqual(call.body, { slot: "slot-3", now: 5_000 });
});

test("prune and list decode arrays, and undefined now is omitted from the body", async () => {
  const record = exit({ ip: "1.1.1.1" });
  const other = exit({ ip: "2.2.2.2", slot: "slot-1" });
  const server = createServer((call) => {
    if (call.path === "/v1/prune") return json([record]);
    if (call.path === "/v1/list") return json([record, other]);
    if (call.path === "/v1/register") return json({ status: "shadowed", evicted: [] });
    return json({ error: `unhandled ${call.path}` }, 500);
  });
  const registry = registryOn(server);

  const pruned = await registry.prune(60_000);
  assert.equal(server.calls[0].method, "POST");
  assert.equal(server.calls[0].path, "/v1/prune");
  assert.deepEqual(server.calls[0].body, { ttlMs: 60_000 });
  assert.equal(Object.hasOwn(server.calls[0].body!, "now"), false);
  assert.deepEqual(pruned.map((value) => value.ip), ["1.1.1.1"]);

  const listed = await registry.list();
  assert.equal(server.calls[1].method, "GET");
  assert.equal(server.calls[1].path, "/v1/list");
  assert.equal(server.calls[1].rawBody, null);
  assert.deepEqual(listed.map((value) => value.ip), ["1.1.1.1", "2.2.2.2"]);

  const registered = await registry.register(record);
  assert.equal(server.calls[2].path, "/v1/register");
  assert.equal(Object.hasOwn(server.calls[2].body!, "now"), false);
  assert.equal(registered.status, "shadowed");
});

test("unregister posts ip, port and slot and decodes the removed flag", async () => {
  const server = createServer((call) =>
    call.path === "/v1/unregister" ? json({ removed: true }) : json({ error: "unexpected" }, 500),
  );
  const registry = registryOn(server);

  assert.equal(
    await registry.unregister({
      ip: "7.7.7.7",
      port: 30_000,
      slot: "slot-2",
      now: 9_000,
    }),
    true,
  );
  assert.equal(server.calls.length, 1);
  assert.equal(server.calls[0].method, "POST");
  assert.equal(server.calls[0].path, "/v1/unregister");
  assert.deepEqual(server.calls[0].body, {
    ip: "7.7.7.7",
    port: 30_000,
    slot: "slot-2",
    now: 9_000,
  });
});

test("unregister sends an optional namespaced identity when provided", async () => {
  const server = createServer(() => json({ removed: true }));
  const registry = registryOn(server);

  assert.equal(
    await registry.unregister({
      ip: "7.7.7.7",
      port: 30_000,
      slot: "slot-2",
      identity: "p2p:socks5:proxy.example.test:30000",
    }),
    true,
  );
  assert.deepEqual(server.calls[0].body, {
    ip: "7.7.7.7",
    port: 30_000,
    slot: "slot-2",
    identity: "p2p:socks5:proxy.example.test:30000",
  });
});

test("unregister sends probe-failure liveness evidence when retiring a dead Exit", async () => {
  const server = createServer(() => json({ removed: true }));
  const registry = registryOn(server);

  assert.equal(
    await registry.unregister({
      ip: "7.7.7.7",
      port: 30_000,
      slot: "slot-2",
      identity: "p2p:socks5:proxy.example.test:30000",
      probe: {
        probeFailure: "probe tunnel",
        probeOk: false,
        lastProbeAt: 9_500,
        probeExpiresAt: 10_500,
      },
    }),
    true,
  );
  assert.deepEqual(server.calls[0].body, {
    ip: "7.7.7.7",
    port: 30_000,
    slot: "slot-2",
    identity: "p2p:socks5:proxy.example.test:30000",
    probeFailure: "probe tunnel",
    probeOk: false,
    lastProbeAt: 9_500,
    probeExpiresAt: 10_500,
  });
});

test("prune and list reject a response that is not an array", async () => {
  const server = createServer(() => json({ exits: [] }));

  for (const call of [() => registryOn(server).prune(1_000), () => registryOn(server).list()]) {
    let caught: unknown;
    try {
      await call();
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof RemoteRegistryError);
  }
});
