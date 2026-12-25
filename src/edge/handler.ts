/**
 * The runtime-agnostic public edge for the pool.
 *
 * Authentication stops here: a bearer token for the HTTP API, a signed ticket
 * for the WebSocket. The Pool core trusts the role and slot headers this edge
 * adds, so nothing downstream ever sees a credential.
 *
 * The edge is a thin proxy on purpose. Routing, CORS, and the ticket trade are
 * all it knows; the registry rules stay in one place, the Pool core. Both the
 * Cloudflare Worker entry and the self-hosted Node server call this same
 * module, so auth, headers, CORS and the built Cockpit fallback cannot drift
 * between runtimes.
 */
import {
  SESSION_COOKIE,
  bearerMatches,
  clearSessionCookie,
  issueSession,
  issueTicket,
  originAllowed,
  readCookie,
  sessionCookie,
  tokenMatches,
  verifySession,
  verifyTicket,
} from "./auth.ts";
import type { PoolCoreEnv } from "../pool/core.ts";

export interface EdgeBindings extends PoolCoreEnv {
  /**
   * Signs consumer, runner and operator tickets, including the UI session
   * cookie. There is no fallback: a blank value refuses to mint or verify any.
   */
  TICKET_SECRET?: string;
  /**
   * The consumer's standing credential. It may mint only a `consumer` ticket:
   * it can read snapshots and take Leases, never command Slots or change config.
   */
  CONSUMER_TOKEN?: string;
}

/** The two bindings the edge needs from its host runtime. */
export interface EdgeRuntime {
  pool: { fetch(request: Request): Promise<Response> };
  /** The built cockpit (`web/dist`), served as a single-page application. */
  assets: { fetch(request: Request): Promise<Response> };
}

const SERVICE = "tuxpool-edge";
const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
  "access-control-max-age": "600",
};

/** Headers the Pool core may see from a proxied HTTP request. */
const FORWARD_HEADERS = ["content-type", "accept"] as const;

/** The claim headers the Pool core reads; client values are discarded. */
const CLAIM_HEADERS = [
  "x-pool-role",
  "x-pool-slot",
  "x-pool-run-id",
  "x-pool-bucket",
  "x-pool-country",
] as const;

/** `/v1` proxy route to Pool core path. */
const PROXY_ROUTES: Record<string, string> = {
  "/v1/register": "/register",
  "/v1/heartbeat": "/heartbeat",
  "/v1/prune": "/prune",
  "/v1/unregister": "/unregister",
  "/v1/command": "/command",
  "/v1/list": "/list",
  "/v1/snapshot": "/snapshot",
  "/v1/config": "/config",
  "/v1/proxy-candidates": "/proxy-candidates",
  "/v1/proxy-verdicts": "/proxy-verdicts",
  "/v1/proxies/candidates": "/proxies/candidates",
  "/v1/proxies/verdicts": "/proxies/verdicts",
};

export async function handleEdgeRequest(
  request: Request,
  env: EdgeBindings,
  runtime: EdgeRuntime,
): Promise<Response> {
  const url = new URL(request.url);
  try {
    return secure(await route(request, env, runtime), url);
  } catch {
    // Never echo an exception: it may quote a header or a ticket.
    return secure(json({ error: "internal error" }, 500), url);
  }
}

async function route(
  request: Request,
  env: EdgeBindings,
  runtime: EdgeRuntime,
): Promise<Response> {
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

  if (path === "/v1/session") {
    if (request.method === "POST") return createSession(request, env);
    if (request.method === "GET") return readSession(request, env);
    if (request.method === "DELETE") return deleteSession(request, url, env);
  }

  if (request.method === "GET" && path === "/v1/socket") {
    return socket(request, url, env, runtime);
  }

  if (request.method === "GET" && path === "/v1/exit-fill-candidates") {
    return exitFillCandidates(request, url, env, runtime);
  }

  const target = PROXY_ROUTES[path];
  if (target !== undefined) {
    return proxy(request, url, env, runtime, target);
  }

  // An unknown API path is still an API response, never the SPA shell.
  if (path === "/v1" || path.startsWith("/v1/")) {
    return json({ error: "not found" }, 404);
  }

  // Everything else is the cockpit. The assets binding applies the
  // single-page-application fallback, so deep links such as /slots return the
  // shell too.
  return runtime.assets.fetch(request);
}

/** How a request proved it may act: the token, or the browser's session cookie. */
interface Auth {
  viaCookie: boolean;
}

/**
 * A request is authenticated by `Authorization: Bearer <pool token>` or by a
 * valid `tuxpool_session` cookie. Nothing downstream sees the credential.
 */
async function authenticate(request: Request, env: EdgeBindings): Promise<Auth | null> {
  if (bearerMatches(request.headers.get("authorization"), env.POOL_TOKEN)) {
    return { viaCookie: false };
  }

  const value = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  const secret = ticketSecret(env);
  if (value === null || secret === "") return null;
  const claims = await verifySession(secret, value);
  return claims === null ? null : { viaCookie: true };
}

/** Trade the pool token for the HttpOnly session cookie. */
async function createSession(request: Request, env: EdgeBindings): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid body" }, 400);
  }

  const token = (body as { token?: unknown } | null)?.token;
  if (typeof token !== "string" || !tokenMatches(token, env.POOL_TOKEN)) {
    // No cookie and no echo: a paste mistake must not leak the attempt.
    return json({ error: "unauthorized" }, 401);
  }

  const secret = ticketSecret(env);
  if (secret === "") return json({ error: "internal error" }, 500);
  const value = await issueSession(secret);
  return jsonWithCookie({ ok: true }, sessionCookie(value));
}

/** Report whether the browser currently holds a valid session. */
async function readSession(request: Request, env: EdgeBindings): Promise<Response> {
  const value = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  const secret = ticketSecret(env);
  const claims =
    value === null || secret === "" ? null : await verifySession(secret, value);
  return json({ valid: claims !== null });
}

/** Clear the cookie; the session value itself is stateless and expires. */
async function deleteSession(
  request: Request,
  url: URL,
  env: EdgeBindings,
): Promise<Response> {
  // Authenticate first so a cookie-driven DELETE is held to the same origin
  // rule as every other cookie mutation, even though clearing is idempotent.
  const auth = await authenticate(request, env);
  if (originRefused(auth, request, url)) return json({ error: "forbidden" }, 403);
  return jsonWithCookie({ ok: true }, clearSessionCookie());
}

async function issue(request: Request, env: EdgeBindings): Promise<Response> {
  const consumer = consumerMatches(request.headers.get("authorization"), env);
  const auth = consumer ? { viaCookie: false } : await authenticate(request, env);
  if (auth === null) {
    return json({ error: "unauthorized" }, 401);
  }
  if (originRefused(auth, request, new URL(request.url))) {
    return json({ error: "forbidden" }, 403);
  }

  const secret = ticketSecret(env);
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
  if (role !== "runner" && role !== "ui" && role !== "consumer") {
    return json({ error: "role required" }, 400);
  }

  // Each credential mints only its own role: the consumer cannot become a
  // runner or a cockpit, and neither the pool token nor a UI cookie can become
  // a consumer.
  if (consumer !== (role === "consumer")) {
    return json({ error: "forbidden" }, 403);
  }

  // Read access must not silently become write access: a browser session may
  // only mint the UI ticket it already is.
  if (auth.viaCookie && role === "runner") {
    return json({ error: "forbidden" }, 403);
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

  // A cockpit and a consumer see the whole pool, so neither holds a slot or
  // runner identity.
  const ticket = await issueTicket(secret, {
    role,
    slot: null,
    runId: null,
    bucket: null,
    country: null,
  });
  return json(ticket);
}

/** The ticket key, trimmed; blank means ticketing is misconfigured. */
function ticketSecret(env: EdgeBindings): string {
  return (env.TICKET_SECRET ?? "").trim();
}

/** A consumer bearer is a separate credential from the operator's pool token. */
function consumerMatches(header: string | null, env: EdgeBindings): boolean {
  const token = env.CONSUMER_TOKEN;
  return token !== undefined && token !== "" && bearerMatches(header, token);
}

async function socket(
  request: Request,
  url: URL,
  env: EdgeBindings,
  runtime: EdgeRuntime,
): Promise<Response> {
  const ticket = url.searchParams.get("ticket");
  if (ticket === null) return json({ error: "unauthorized" }, 401);

  const secret = ticketSecret(env);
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
  return runtime.pool.fetch(forwarded);
}

/**
 * Credentialed exit-fill candidates are for the authenticated Runner bearer
 * only. A cockpit session cookie is a valid read credential elsewhere but must
 * never see proxy credentials, so it is refused before anything is forwarded.
 */
async function exitFillCandidates(
  request: Request,
  url: URL,
  env: EdgeBindings,
  runtime: EdgeRuntime,
): Promise<Response> {
  if (!bearerMatches(request.headers.get("authorization"), env.POOL_TOKEN)) {
    const auth = await authenticate(request, env);
    if (auth?.viaCookie === true) return json({ error: "forbidden" }, 403);
    return json({ error: "unauthorized" }, 401);
  }

  const headers = new Headers();
  const accept = request.headers.get("accept");
  if (accept !== null) headers.set("accept", accept);
  headers.set("x-pool-role", "runner");

  const response = await runtime.pool.fetch(
    new Request(`https://pool/exit-fill-candidates${url.search}`, {
      method: "GET",
      headers,
    }),
  );
  return withCors(response);
}

async function proxy(
  request: Request,
  url: URL,
  env: EdgeBindings,
  runtime: EdgeRuntime,
  target: string,
): Promise<Response> {
  const auth = await authenticate(request, env);
  if (auth === null) {
    return json({ error: "unauthorized" }, 401);
  }

  if (originRefused(auth, request, url)) {
    return json({ error: "forbidden" }, 403);
  }

  const headers = new Headers();
  for (const name of FORWARD_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  // The claims are ours to set; any client-supplied values were left behind
  // with `Headers` built from the allowlist above.
  headers.set("x-pool-role", "ui");

  const init: RequestInit = { method: request.method, headers };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = await request.arrayBuffer();
  }

  const response = await runtime.pool.fetch(
    new Request(`https://pool${target}${url.search}`, init),
  );
  return withCors(response);
}

function json(body: unknown, status = 200): Response {
  return withCors(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    }),
  );
}

function jsonWithCookie(body: unknown, cookie: string): Response {
  return withCors(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "set-cookie": cookie,
      },
    }),
  );
}

/** Methods a browser can use to change state, so a cookie needs an Origin. */
function isUnsafe(method: string): boolean {
  return method === "POST" || method === "PUT" || method === "DELETE";
}

/**
 * A cookie rides a browser request automatically, so a cross-origin write must
 * prove it came from this origin. Bearer requests carry no such risk, and a
 * missing Origin is allowed (it is not a browser cross-origin request).
 */
function originRefused(auth: Auth | null, request: Request, url: URL): boolean {
  return (
    auth?.viaCookie === true &&
    isUnsafe(request.method) &&
    !originAllowed(request.headers.get("origin"), url)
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

/** An upgrade response a non-Cloudflare runtime can carry without rebuilding. */
interface ReheaderableResponse {
  webSocket?: unknown;
  withHeaders?: (headers: Headers) => Response;
}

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
  // drop the upgrade. Node's Response refuses status 101, so a non-Cloudflare
  // runtime supplies an upgrade object that re-headers itself.
  if (response.status === 101) {
    const upgradable = response as unknown as ReheaderableResponse;
    if (upgradable.webSocket === undefined || upgradable.webSocket === null) return response;
    if (typeof upgradable.withHeaders === "function") return upgradable.withHeaders(headers);
    return new Response(null, {
      status: 101,
      webSocket: upgradable.webSocket,
      headers,
    } as ResponseInit & { webSocket: unknown });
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
