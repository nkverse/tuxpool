/**
 * Read-only post-deploy check of the live pool.
 *
 *   npm run prod:check
 *
 * It reads `TUXPOOL_POOL_URL` and `TUXPOOL_POOL_TOKEN` from the environment,
 * falling back to the repo-root `.env` when a value is absent. Nothing here
 * mutates pool state: it logs in, reads the snapshot, logs out, and asserts the
 * hardening headers, the session cookie flags and the API shapes along the way.
 *
 * The token and the cookie are never printed. A failed check names the check and
 * the observed value; it exits non-zero so the deployment gate fails visibly.
 *
 * Sessions are stateless HMAC tickets signed with the pool token. `DELETE` only
 * clears the browser cookie; a replayed cookie remains valid until it expires.
 * This check therefore does not assert revocation. Token rotation is the only
 * global revocation.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { SNAPSHOT_SCHEMA } from "../packages/protocol/src/index.ts";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SESSION_COOKIE = "tuxpool_session";
const COOKIE_FLAGS = [
  "HttpOnly",
  "Secure",
  "SameSite=Strict",
  "Path=/",
  "Max-Age=604800",
];
const TIMEOUT_MS = 20_000;

let passed = 0;

function loadEnvFile(): void {
  let contents: string;
  try {
    contents = readFileSync(join(ROOT, ".env"), "utf8");
  } catch {
    return;
  }
  for (const raw of contents.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const assignment = line.startsWith("export ") ? line.slice(7) : line;
    const equals = assignment.indexOf("=");
    if (equals <= 0) continue;
    const key = assignment.slice(0, equals).trim();
    let value = assignment.slice(equals + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined || process.env[key] === "") {
      process.env[key] = value;
    }
  }
}

function fail(label: string, detail: string): never {
  console.error(`FAIL ${label}: ${detail}`);
  console.error(`\n${passed} check(s) passed before this failure.`);
  process.exit(1);
}

function ok(label: string, detail = ""): void {
  passed += 1;
  console.log(`ok ${passed} - ${label}${detail === "" ? "" : ` (${detail})`}`);
}

async function get(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail("request", `${url} could not be reached: ${message}`);
  }
}

/**
 * Retry a read that can briefly see the previous deployment. A fresh session
 * right after a deploy once returned 401 on /v1/snapshot, then passed minutes
 * later. Retrying keeps a green gate trustworthy without hiding a real 401,
 * which still fails after the deadline.
 */
async function getWithRetry(
  url: string,
  init: RequestInit,
  label: string,
  deadlineMs = 10_000,
): Promise<Response> {
  const deadline = Date.now() + deadlineMs;
  let response = await get(url, init);
  while (
    (response.status === 401 || response.status === 403 || response.status >= 500) &&
    Date.now() < deadline
  ) {
    await delay(500);
    response = await get(url, init);
  }
  if (response.status !== 200) {
    console.log(`note: ${label} still not ready after ${deadlineMs} ms of retries`);
  }
  return response;
}

async function bodyText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail("response body", `could not be read: ${message}`);
  }
}

async function jsonBody(response: Response, label: string): Promise<Record<string, unknown>> {
  const text = await bodyText(response);
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return fail(label, "expected a JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    return fail(label, "expected JSON, got a different content type or malformed body");
  }
}

function headerValue(response: Response, name: string, label: string): string {
  const value = response.headers.get(name);
  if (value === null) return fail(label, `missing ${name} header`);
  return value;
}

function expectStatus(response: Response, expected: number, label: string): void {
  if (response.status !== expected) {
    return fail(label, `expected HTTP ${expected}, got ${response.status}`);
  }
}

/** The cookie value only, never echoed. */
function sessionValue(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (setCookie === null) return fail("session cookie", "response set no cookie");
  const match = new RegExp(`(?:^|,\\s*)${SESSION_COOKIE}=([^;]*)`).exec(setCookie);
  if (match === null || match[1] === undefined || match[1] === "") {
    return fail("session cookie", `response did not set ${SESSION_COOKIE}`);
  }
  return match[1];
}

function cookieHeader(value: string): string {
  return `${SESSION_COOKIE}=${value}`;
}

const delay = (ms: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, ms));

async function main(): Promise<void> {
  loadEnvFile();

  const base = (process.env.TUXPOOL_POOL_URL ?? "").replace(/\/$/, "");
  const token = process.env.TUXPOOL_POOL_TOKEN ?? "";
  if (base === "") fail("configuration", "TUXPOOL_POOL_URL is not set");
  if (token === "") fail("configuration", "TUXPOOL_POOL_TOKEN is not set");

  let origin: string;
  try {
    origin = new URL(base).origin;
  } catch {
    return fail("configuration", "TUXPOOL_POOL_URL is not a valid URL");
  }

  // 1. Health.
  const healthResponse = await get(`${base}/health`);
  expectStatus(healthResponse, 200, "health status");
  const health = await jsonBody(healthResponse, "health JSON");
  if (health.ok !== true) fail("health JSON", "ok is not true");
  if (health.service !== "tuxpool-edge") {
    fail("health JSON", `service is ${JSON.stringify(health.service)}, expected tuxpool-edge`);
  }
  if (health.version !== 1) {
    fail("health JSON", `version is ${JSON.stringify(health.version)}, expected 1`);
  }
  ok("health is JSON and names tuxpool-edge v1");

  // 2. The cockpit shell, at the root and on a deep link.
  const rootResponse = await get(`${base}/`);
  expectStatus(rootResponse, 200, "root shell status");
  const rootType = headerValue(rootResponse, "content-type", "root shell");
  if (!rootType.toLowerCase().includes("text/html")) {
    fail("root shell", `content-type is ${rootType}, expected HTML`);
  }
  const rootHtml = await bodyText(rootResponse);
  if (!/<div id="root"/.test(rootHtml) && !/<div id="app"/.test(rootHtml)) {
    fail("root shell", "response is not the cockpit HTML shell");
  }
  ok("root returns the cockpit HTML shell");

  const deepResponse = await get(`${base}/slots`);
  expectStatus(deepResponse, 200, "deep link status");
  const deepType = headerValue(deepResponse, "content-type", "deep link");
  if (!deepType.toLowerCase().includes("text/html")) {
    fail("deep link", `content-type is ${deepType}, expected HTML`);
  }
  const deepHtml = await bodyText(deepResponse);
  if (!/<div id="root"/.test(deepHtml) && !/<div id="app"/.test(deepHtml)) {
    fail("deep link", "/slots did not return the cockpit HTML shell");
  }
  ok("deep link /slots returns the HTML shell");

  // 3. Unknown API paths stay JSON.
  const missingResponse = await get(`${base}/v1/definitely-not-a-route`);
  expectStatus(missingResponse, 404, "unknown API status");
  const missingType = headerValue(missingResponse, "content-type", "unknown API");
  if (!missingType.toLowerCase().includes("application/json")) {
    fail("unknown API", `content-type is ${missingType}, expected JSON`);
  }
  const missing = await jsonBody(missingResponse, "unknown API JSON");
  if (missing.error !== "not found") {
    fail("unknown API JSON", `error is ${JSON.stringify(missing.error)}, expected not found`);
  }
  ok("unknown /v1/* returns a JSON 404");

  // 4. Browser-hardening headers, on the root response.
  const frameOptions = headerValue(rootResponse, "x-frame-options", "hardening headers");
  if (frameOptions !== "DENY") {
    fail("hardening headers", `x-frame-options is ${frameOptions}, expected DENY`);
  }
  const referrer = headerValue(rootResponse, "referrer-policy", "hardening headers");
  if (referrer !== "no-referrer") {
    fail("hardening headers", `referrer-policy is ${referrer}, expected no-referrer`);
  }
  const nosniff = headerValue(rootResponse, "x-content-type-options", "hardening headers");
  if (nosniff !== "nosniff") {
    fail("hardening headers", `x-content-type-options is ${nosniff}, expected nosniff`);
  }
  const csp = headerValue(rootResponse, "content-security-policy", "hardening headers");
  if (csp.includes("*")) fail("hardening headers", "CSP contains a wildcard source");
  if (!csp.includes("default-src 'self'")) {
    fail("hardening headers", "CSP has no default-src 'self'");
  }
  if (!csp.includes("frame-ancestors 'none'")) {
    fail("hardening headers", "CSP has no frame-ancestors 'none'");
  }
  ok("X-Frame-Options, Referrer-Policy, nosniff and a wildcard-free CSP are set");

  // 5. A wrong token is rejected and sets no cookie.
  const wrongToken = token === "prod-check-wrong-token" ? "prod-check-wrong-token-2" : "prod-check-wrong-token";
  const wrongResponse = await get(`${base}/v1/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: wrongToken }),
  });
  expectStatus(wrongResponse, 401, "wrong token status");
  if (wrongResponse.headers.get("set-cookie") !== null) {
    fail("wrong token", "rejected login still set a cookie");
  }
  ok("wrong token returns 401 with no cookie");

  // 6. The right token sets the exact session cookie.
  const loginResponse = await get(`${base}/v1/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  expectStatus(loginResponse, 200, "login status");
  const setCookie = headerValue(loginResponse, "set-cookie", "login");
  if (!setCookie.includes(`${SESSION_COOKIE}=`)) {
    fail("login", `cookie is not named ${SESSION_COOKIE}`);
  }
  for (const flag of COOKIE_FLAGS) {
    if (!setCookie.includes(flag)) fail("login", `session cookie is missing ${flag}`);
  }
  const cookie = sessionValue(loginResponse);
  ok("right token sets tuxpool_session with HttpOnly, Secure, SameSite=Strict, Path=/ and Max-Age=604800");

  // 7. The cookie is a valid session and reads the snapshot.
  const sessionResponse = await getWithRetry(
    `${base}/v1/session`,
    { headers: { cookie: cookieHeader(cookie) } },
    "session report",
  );
  expectStatus(sessionResponse, 200, "session report status");
  const session = await jsonBody(sessionResponse, "session report JSON");
  if (session.valid !== true) fail("session report", "cookie is not a valid session");
  ok("the cookie reports a valid session");

  const snapshotResponse = await getWithRetry(
    `${base}/v1/snapshot`,
    { headers: { cookie: cookieHeader(cookie) } },
    "snapshot",
  );
  expectStatus(snapshotResponse, 200, "snapshot status");
  let snapshot = await jsonBody(snapshotResponse, "snapshot JSON");
  // An immediate code update restarts the object lazily on its next request,
  // so a correct deploy can answer from the old class for a few seconds. Wait
  // the restart out before treating a schema mismatch as a release failure.
  const schemaDeadline = Date.now() + 30_000;
  while (snapshot.schema !== SNAPSHOT_SCHEMA && Date.now() < schemaDeadline) {
    await delay(1_000);
    const retryResponse = await get(`${base}/v1/snapshot`, {
      headers: { cookie: cookieHeader(cookie) },
    });
    expectStatus(retryResponse, 200, "snapshot status while waiting for the object");
    snapshot = await jsonBody(retryResponse, "snapshot JSON");
  }
  if (snapshot.version !== 1) {
    fail("snapshot JSON", `version is ${JSON.stringify(snapshot.version)}, expected protocol 1`);
  }
  // A deploy can leave the Durable Object on the previous class while the
  // Worker in front of it updates. The schema is the one fact only the pool's
  // own code publishes, so a stale object fails this gate instead of passing it.
  if (snapshot.schema !== SNAPSHOT_SCHEMA) {
    fail(
      "snapshot JSON",
      `schema is ${JSON.stringify(snapshot.schema)}, expected ${SNAPSHOT_SCHEMA}; the Durable Object is serving an older contract (redeploy with --durable-objects-code-update-mode immediate)`,
    );
  }
  if (
    snapshot.config === null ||
    typeof snapshot.config !== "object" ||
    Array.isArray(snapshot.config)
  ) {
    fail("snapshot JSON", "config is missing");
  }
  if (typeof snapshot.repo !== "string" || snapshot.repo === "") {
    fail("snapshot JSON", "repo is missing or empty");
  }
  const config = snapshot.config as Record<string, unknown>;
  if (!Array.isArray(config.slots)) fail("snapshot JSON", "config.slots is not an array");
  ok(
    `the cookie reads /v1/snapshot at protocol 1, schema ${SNAPSHOT_SCHEMA}, with config and repo`,
  );

  // 8. DELETE clears the cookie, and no cookie means no access.
  const logoutResponse = await get(`${base}/v1/session`, {
    method: "DELETE",
    headers: { cookie: cookieHeader(cookie), origin },
  });
  expectStatus(logoutResponse, 200, "logout status");
  const cleared = headerValue(logoutResponse, "set-cookie", "logout");
  if (!cleared.includes("Max-Age=0")) {
    fail("logout", "clearing cookie does not carry Max-Age=0");
  }
  ok("DELETE /v1/session clears the cookie with Max-Age=0");

  const anonymous = await get(`${base}/v1/snapshot`);
  expectStatus(anonymous, 401, "cookie-less snapshot status");
  ok("a cookie-less request is unauthenticated");

  console.log(`\nprod:check passed ${passed} check(s) against ${origin}`);
}

await main();
