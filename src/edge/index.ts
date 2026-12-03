/**
 * The public edge for the pool.
 *
 * Authentication stops here: a bearer token for the HTTP API, a signed ticket
 * for the WebSocket. The Durable Object trusts the role and slot headers this
 * worker adds, so nothing downstream ever sees a credential.
 *
 * The worker is a thin proxy on purpose. Routing, CORS, and the ticket trade are
 * all it knows; the registry rules stay in one place, the Durable Object.
 */
import { bearerMatches, issueTicket, verifyTicket } from "./auth.ts";
import type { PoolEnv } from "./pool-object.ts";

export interface Env extends PoolEnv {
  /** Ticket-signing secret. Falls back to `POOL_TOKEN` when absent. */
  TICKET_SECRET?: string;
}

export { PoolObject } from "./pool-object.ts";

const SERVICE = "tuxpool-edge";
const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-max-age": "600",
};

/** Headers the Durable Object may see from a proxied HTTP request. */
const FORWARD_HEADERS = ["content-type", "accept"] as const;

/** The claim headers the Durable Object reads; client values are discarded. */
const CLAIM_HEADERS = [
  "x-pool-role",
  "x-pool-slot",
  "x-pool-run-id",
  "x-pool-bucket",
  "x-pool-country",
] as const;

/** `/v1` proxy route to Durable Object path. */
const PROXY_ROUTES: Record<string, string> = {
  "/v1/register": "/register",
  "/v1/heartbeat": "/heartbeat",
  "/v1/prune": "/prune",
  "/v1/unregister": "/unregister",
  "/v1/command": "/command",
  "/v1/list": "/list",
  "/v1/snapshot": "/snapshot",
};

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      return await route(request, env);
    } catch {
      // Never echo an exception: it may quote a header or a ticket.
      return json({ error: "internal error" }, 500);
    }
  },
};

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (request.method === "GET" && (path === "/" || path === "/health")) {
    return json({ ok: true, service: SERVICE, version: 1 });
  }

  if (request.method === "POST" && path === "/v1/ticket") {
    return issue(request, env);
  }

  if (request.method === "GET" && path === "/v1/socket") {
    return socket(request, url, env);
  }

  const target = PROXY_ROUTES[path];
  if (target !== undefined) {
    return proxy(request, url, env, target);
  }

  return json({ error: "not found" }, 404);
}

async function issue(request: Request, env: Env): Promise<Response> {
  if (!bearerMatches(request.headers.get("authorization"), env.POOL_TOKEN)) {
    return json({ error: "unauthorized" }, 401);
  }

  const secret = env.TICKET_SECRET ?? env.POOL_TOKEN;
  if (secret === "") return json({ error: "internal error" }, 500);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid body" }, 400);
  }
  if (body === null || typeof body !== "object") {
    return json({ error: "invalid body" }, 400);
  }

  const input = body as Record<string, unknown>;
  const role = input.role;
  if (role !== "runner" && role !== "ui") {
    return json({ error: "role required" }, 400);
  }

  if (role === "runner") {
    if (typeof input.slot !== "string" || input.slot === "") {
      return json({ error: "slot required" }, 400);
    }
    const ticket = await issueTicket(secret, {
      role,
      slot: input.slot,
      runId: optionalString(input.runId),
      bucket: optionalString(input.bucket),
      country: optionalString(input.country),
    });
    return json(ticket);
  }

  // A cockpit sees the whole pool, so it holds no slot or runner identity.
  const ticket = await issueTicket(secret, {
    role,
    slot: null,
    runId: null,
    bucket: null,
    country: null,
  });
  return json(ticket);
}

async function socket(request: Request, url: URL, env: Env): Promise<Response> {
  const ticket = url.searchParams.get("ticket");
  if (ticket === null) return json({ error: "unauthorized" }, 401);

  const secret = env.TICKET_SECRET ?? env.POOL_TOKEN;
  const claims = secret === "" ? null : await verifyTicket(secret, ticket);
  if (claims === null) return json({ error: "unauthorized" }, 401);

  const forwarded = new Request("https://pool/socket", request);
  for (const name of CLAIM_HEADERS) forwarded.headers.delete(name);
  forwarded.headers.set("x-pool-role", claims.role);
  if (claims.slot !== null) forwarded.headers.set("x-pool-slot", claims.slot);
  if (claims.runId !== null) forwarded.headers.set("x-pool-run-id", claims.runId);
  if (claims.bucket !== null) forwarded.headers.set("x-pool-bucket", claims.bucket);
  if (claims.country !== null) forwarded.headers.set("x-pool-country", claims.country);

  // 101 carries a webSocket handle; rebuilding the Response would drop it.
  return stub(env).fetch(forwarded);
}

async function proxy(
  request: Request,
  url: URL,
  env: Env,
  target: string,
): Promise<Response> {
  if (!bearerMatches(request.headers.get("authorization"), env.POOL_TOKEN)) {
    return json({ error: "unauthorized" }, 401);
  }

  const headers = new Headers();
  for (const name of FORWARD_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  // The proxy is the browser's write path, so the role is the server's to say.
  // Any client-supplied claim header was never copied above; this is the only one.
  headers.set("x-pool-role", "ui");

  const init: RequestInit = { method: request.method, headers };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = await request.arrayBuffer();
  }

  const response = await stub(env).fetch(new Request(`https://pool${target}${url.search}`, init));
  return withCors(response);
}

function stub(env: Env): DurableObjectStub {
  return env.POOL.get(env.POOL.idFromName("pool"));
}

function json(body: unknown, status = 200): Response {
  return withCors(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    }),
  );
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CORS_HEADERS)) headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}
