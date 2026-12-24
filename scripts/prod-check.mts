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

import {
  EXIT_SOURCES,
  SNAPSHOT_SCHEMA,
  isExitSource,
  isProxyProtocol,
  isValidProxyHost,
} from "../packages/protocol/src/index.ts";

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
// An immediate code update restarts the Durable Object lazily on its next
// request, so a correct deploy can answer from the old class for a while.
// Production once needed more than 30 seconds after deploy, so allow 90 seconds
// for the restart lag before treating a schema mismatch as a release failure.
const SCHEMA_CONVERGENCE_DEADLINE_MS = 90_000;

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

const CREDENTIAL_KEYS = new Set(["username", "password", "proxyurl"]);

/** Find credential-bearing fields or @-style credential strings without echoing them. */
function credentialIssue(value: unknown, path: string): string | null {
  if (typeof value === "string") {
    return value.includes("@") ? `${path} carries an @ credential` : null;
  }
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const issue = credentialIssue(item, `${path}[${index}]`);
      if (issue !== null) return issue;
    }
    return null;
  }
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (CREDENTIAL_KEYS.has(key.toLowerCase())) {
        return `${path}.${key} is a credential-bearing field`;
      }
      const issue = credentialIssue(child, `${path}.${key}`);
      if (issue !== null) return issue;
    }
  }
  return null;
}

function forbiddenKeyIssue(value: unknown, keyName: string, path: string): string | null {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const issue = forbiddenKeyIssue(item, keyName, `${path}[${index}]`);
      if (issue !== null) return issue;
    }
    return null;
  }
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (key.toLowerCase() === keyName) return `${path}.${key} is present`;
      const issue = forbiddenKeyIssue(child, keyName, `${path}.${key}`);
      if (issue !== null) return issue;
    }
  }
  return null;
}

function validateSnapshotSources(snapshot: Record<string, unknown>): void {
  const exits = snapshot.exits;
  if (!Array.isArray(exits)) fail("snapshot sources", "exits is not an array");
  const leases = snapshot.leases;
  if (!Array.isArray(leases)) fail("snapshot sources", "leases is not an array");

  for (const [index, exit] of exits.entries()) {
    if (!isRecord(exit)) fail("snapshot sources", `exits[${index}] is not an object`);
    if (!isExitSource(exit.source)) {
      fail("snapshot sources", `exits[${index}].source is not a known Exit source`);
    }
    if (exit.feed !== undefined && exit.feed !== null && typeof exit.feed !== "string") {
      fail("snapshot sources", `exits[${index}].feed is not a string or null`);
    }
    if (exit.source === "p2p-residential" || exit.source === "vpngate") {
      if (!isProxyProtocol(exit.protocol)) {
        fail("snapshot sources", `exits[${index}].protocol is not socks5 or http`);
      }
      if (typeof exit.host !== "string" || !isValidProxyHost(exit.host)) {
        fail("snapshot sources", `exits[${index}].host is not a credential-free host`);
      }
    }
  }

  for (const [index, lease] of leases.entries()) {
    if (!isRecord(lease)) fail("snapshot sources", `leases[${index}] is not an object`);
    if (!isExitSource(lease.source)) {
      fail("snapshot sources", `leases[${index}].source is not a known Exit source`);
    }
    if (lease.feed !== undefined && lease.feed !== null && typeof lease.feed !== "string") {
      fail("snapshot sources", `leases[${index}].feed is not a string or null`);
    }
    if (typeof lease.exit !== "string" || lease.exit === "" || /[@\s]/.test(lease.exit)) {
      fail("snapshot sources", `leases[${index}].exit is not a credential-free identity`);
    }
  }
}

function validateSnapshotBySource(snapshot: Record<string, unknown>): void {
  const health = snapshot.proxyHealth;
  if (!isRecord(health)) fail("snapshot lifetime stats", "proxyHealth is not an object");
  if (!Array.isArray(health.records)) {
    fail("snapshot lifetime stats", "proxyHealth.records is not an array");
  }
  const bySource = health.bySource;
  if (!isRecord(bySource)) {
    fail("snapshot lifetime stats", "proxyHealth.bySource is not an object");
  }
  for (const source of EXIT_SOURCES) {
    const entry = bySource[source];
    if (!isRecord(entry)) {
      fail("snapshot lifetime stats", `proxyHealth.bySource.${source} is not an object`);
    }
    if (!isNonNegativeNumber(entry.live)) {
      fail("snapshot lifetime stats", `proxyHealth.bySource.${source}.live is not a non-negative number`);
    }
    if (
      entry.averageLifetimeMs !== null &&
      !isNonNegativeNumber(entry.averageLifetimeMs)
    ) {
      fail(
        "snapshot lifetime stats",
        `proxyHealth.bySource.${source}.averageLifetimeMs is not null or a non-negative number`,
      );
    }
    if (!isNonNegativeNumber(entry.lifetimeSamples)) {
      fail(
        "snapshot lifetime stats",
        `proxyHealth.bySource.${source}.lifetimeSamples is not a non-negative number`,
      );
    }
  }
}

function validateSnapshotSchema10(snapshot: Record<string, unknown>): void {
  const label = "snapshot schema 10";
  const config = snapshot.config;
  if (!isRecord(config)) fail(label, "config is not an object");
  const defaults = config.defaults;
  if (!isRecord(defaults)) fail(label, "config.defaults is not an object");
  if (typeof defaults.autoSpawnEnabled !== "boolean") {
    fail(label, "config.defaults.autoSpawnEnabled is not a boolean");
  }
  if (!Number.isInteger(defaults.maxTotalSlots)) {
    fail(label, "config.defaults.maxTotalSlots is not an integer");
  }
  if (!Number.isInteger(defaults.vpnTunnelCap)) {
    fail(label, "config.defaults.vpnTunnelCap is not an integer");
  }
  if (!Array.isArray(config.slots)) fail(label, "config.slots is not an array");

  const effective = snapshot.effectiveDefaults;
  if (!isRecord(effective)) fail(label, "effectiveDefaults is not an object");
  for (const [name, kind] of [
    ["autoSpawnEnabled", "boolean"],
    ["maxTotalSlots", "number"],
    ["vpnTunnelCap", "number"],
  ] as const) {
    const setting = effective[name];
    if (!isRecord(setting)) {
      fail(label, `effectiveDefaults.${name} is not an object`);
    }
    const validValue =
      kind === "boolean"
        ? typeof setting.value === "boolean"
        : typeof setting.value === "number" && Number.isFinite(setting.value);
    if (!validValue) {
      fail(label, `effectiveDefaults.${name}.value is not a ${kind}`);
    }
    if (
      setting.source !== "config" &&
      setting.source !== "environment" &&
      setting.source !== "default"
    ) {
      fail(label, `effectiveDefaults.${name}.source is not config, environment or default`);
    }
  }

  const slots = snapshot.slots;
  if (!Array.isArray(slots)) fail(label, "slots is not an array");
  const declared = new Set(config.slots.filter((name): name is string => typeof name === "string"));
  for (const [index, slot] of slots.entries()) {
    if (!isRecord(slot)) fail(label, `slots[${index}] is not an object`);
    if (typeof slot.auto !== "boolean") {
      fail(label, `slots[${index}].auto is not a boolean`);
    }
    if (slot.retiring !== undefined && typeof slot.retiring !== "boolean") {
      fail(label, `slots[${index}].retiring is not a boolean`);
    }
    if (slot.auto === true) {
      if (typeof slot.slot !== "string" || !/^auto-\d+$/.test(slot.slot)) {
        fail(label, `slots[${index}].slot is not an auto-<n> name`);
      }
      if (declared.has(slot.slot)) {
        fail(label, `slots[${index}] is an auto slot present in config.slots`);
      }
    }
    const health = slot.tunnelHealth;
    if (!isRecord(health)) {
      fail(label, `slots[${index}].tunnelHealth is not an object`);
    }
    if (health.egressNode !== null && typeof health.egressNode !== "string") {
      fail(label, `slots[${index}].tunnelHealth.egressNode is not a string or null`);
    }
    if (!isNonNegativeNumber(health.activeUsExitTunnels)) {
      fail(label, `slots[${index}].tunnelHealth.activeUsExitTunnels is not a non-negative number`);
    }
    if (health.lastRefreshAt !== null && typeof health.lastRefreshAt !== "number") {
      fail(label, `slots[${index}].tunnelHealth.lastRefreshAt is not a number or null`);
    }
    if (!isNonNegativeNumber(health.onlineUsNodes)) {
      fail(label, `slots[${index}].tunnelHealth.onlineUsNodes is not a non-negative number`);
    }
    if (typeof health.stale !== "boolean") {
      fail(label, `slots[${index}].tunnelHealth.stale is not a boolean`);
    }
    if (
      typeof health.cap !== "number" ||
      !Number.isInteger(health.cap) ||
      health.cap < 2 ||
      health.cap > 64
    ) {
      fail(label, `slots[${index}].tunnelHealth.cap is not an integer between 2 and 64`);
    }
    if (!isNonNegativeNumber(health.usExitCapacity)) {
      fail(label, `slots[${index}].tunnelHealth.usExitCapacity is not a non-negative number`);
    }
    if (health.status !== null) {
      if (!isRecord(health.status)) {
        fail(label, `slots[${index}].tunnelHealth.status is not an object or null`);
      } else if (
        !isNonNegativeNumber(health.status.active) ||
        !isNonNegativeNumber(health.status.usExits) ||
        typeof health.status.stopped !== "boolean" ||
        !isRecord(health.status.cleanup)
      ) {
        fail(label, `slots[${index}].tunnelHealth.status is malformed`);
      }
    }
    if (health.skip !== null && !isRecord(health.skip)) {
      fail(label, `slots[${index}].tunnelHealth.skip is not an object or null`);
    }
    if (health.lastFailure !== null && !isRecord(health.lastFailure)) {
      fail(label, `slots[${index}].tunnelHealth.lastFailure is not an object or null`);
    }
  }
}

function validateSnapshotCredentials(snapshot: Record<string, unknown>): void {
  const exitIssue = credentialIssue(snapshot.exits, "exits");
  if (exitIssue !== null) fail("snapshot credentials", exitIssue);
  const healthIssue = credentialIssue(snapshot.proxyHealth, "proxyHealth");
  if (healthIssue !== null) fail("snapshot credentials", healthIssue);
  const passwordIssue = forbiddenKeyIssue(snapshot, "password", "snapshot");
  if (passwordIssue !== null) fail("snapshot credentials", passwordIssue);
}

async function assertCredentialFreeBody(
  response: Response,
  label: string,
  secrets: readonly string[],
): Promise<void> {
  const text = await bodyText(response);
  for (const secret of secrets) {
    if (secret !== "" && text.includes(secret)) {
      fail(label, `response body carried a credential at HTTP ${response.status}`);
    }
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  const leaked =
    parsed === null ? text.includes("@") : credentialIssue(parsed, "body") !== null;
  if (leaked) {
    fail(
      label,
      `response body carried credential-like data at HTTP ${response.status}`,
    );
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
  // Wait out the immediate-restart lag before treating a schema mismatch as a
  // release failure: a deploy can briefly serve the previous object class.
  const schemaDeadline = Date.now() + SCHEMA_CONVERGENCE_DEADLINE_MS;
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

  validateSnapshotSources(snapshot);
  ok("Snapshot exits and leases carry valid source labels and feed shapes");
  validateSnapshotBySource(snapshot);
  ok("Snapshot proxyHealth.bySource covers every Exit source with lifetime stats");
  validateSnapshotSchema10(snapshot);
  ok("Snapshot schema 10 carries config defaults, effective settings, auto markers and tunnel health");
  validateSnapshotCredentials(snapshot);
  ok("Snapshot exits and proxyHealth expose no credentials and leases omit password");

  // 8. Candidate endpoints fail closed without credentials, and a UI session
  // cookie never reads the credentialed exit-fill candidates.
  const anonFillResponse = await get(`${base}/v1/exit-fill-candidates`);
  expectStatus(anonFillResponse, 401, "unauthenticated exit-fill candidates status");
  await assertCredentialFreeBody(
    anonFillResponse,
    "unauthenticated exit-fill candidates body",
    [token],
  );

  const anonProxyResponse = await get(`${base}/v1/proxy-candidates`);
  expectStatus(anonProxyResponse, 401, "unauthenticated proxy candidates status");
  await assertCredentialFreeBody(
    anonProxyResponse,
    "unauthenticated proxy candidates body",
    [token],
  );
  ok("unauthenticated candidate requests return 401 without credentials");

  const cookieFillResponse = await get(`${base}/v1/exit-fill-candidates`, {
    headers: { cookie: cookieHeader(cookie) },
  });
  expectStatus(cookieFillResponse, 403, "cookie exit-fill candidates status");
  await assertCredentialFreeBody(
    cookieFillResponse,
    "cookie exit-fill candidates body",
    [token, cookie],
  );
  ok("a UI session cookie is refused (403) by exit-fill candidates without credentials");

  // Every other HTTP route accepts the UI cookie, including the sweep candidate
  // endpoint. Its body can carry server-side proxy credentials, so read it
  // without printing or logging it.
  const cookieProxyResponse = await get(`${base}/v1/proxy-candidates`, {
    headers: { cookie: cookieHeader(cookie) },
  });
  expectStatus(cookieProxyResponse, 200, "cookie proxy candidates status");
  const cookieProxyBody = await jsonBody(cookieProxyResponse, "cookie proxy candidates JSON");
  if (!Array.isArray(cookieProxyBody.records) || !Array.isArray(cookieProxyBody.cooling)) {
    fail(
      "cookie proxy candidates JSON",
      "expected records and cooling arrays at HTTP 200",
    );
  }
  ok("a UI session cookie is accepted by /v1/proxy-candidates as documented");

  // 9. DELETE clears the cookie, and no cookie means no access.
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
