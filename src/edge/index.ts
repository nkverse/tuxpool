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
  /** The built cockpit (`web/dist`), served as a single-page application. */
  ASSETS: Fetcher;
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
    const url = new URL(request.url);
    try {
      return secure(await route(request, env), url);
    } catch {
      // Never echo an exception: it may quote a header or a ticket.
      return secure(json({ error: "internal error" }, 500), url);
    }
  },
};

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  // `/health` replaced the old `/` JSON response; `/` is the cockpit shell now.
  if (request.method === "GET" && path === "/health") {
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

  // An unknown API path is still an API response, never the SPA shell.
  if (path === "/v1" || path.startsWith("/v1/")) {
    return json({ error: "not found" }, 404);
  }

  // Everything else is the cockpit. The assets binding applies the
  // single-page-application fallback, so deep links such as /slots return the
  // shell too.
  return env.ASSETS.fetch(request);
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

/**
 * The directives the built cockpit needs: its own scripts, styles and fonts,
 * `data:` images from the Astryx template, and the same-origin WebSocket.
 * `style-src` needs `'unsafe-inline'` because Astryx injects `<style>` elements
 * at runtime; that is an inline allowance, not a host wildcard.
 */
const BASE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'self'",
].join("; ");

/**
 * Add the browser-hardening headers to every response, including the shell and
 * its hashed assets. The WebSocket source is derived from the request origin, so
 * no wildcard is needed and a non-`'self'` engine still matches.
 */
function secure(response: Response, url: URL): Response {
  const headers = new Headers(response.headers);
  headers.set("x-frame-options", "DENY");
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  const ws = `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`;
  headers.set("content-security-policy", `connect-src 'self' ${ws}; ${BASE_CSP}`);

  // A 101 carries a webSocket handle; rebuilding the Response without it would
  // drop the upgrade.
  if (response.status === 101) {
    if (response.webSocket === null) return response;
    return new Response(null, { status: 101, webSocket: response.webSocket, headers });
  }

  const body = response.status === 204 || response.status === 304 ? null : response.body;
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}
