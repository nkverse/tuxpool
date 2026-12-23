/**
 * Shared Pool HTTP session helper for repo scripts.
 *
 * It reads repo-root `.env` values only when the environment does not already
 * provide them, exchanges `TUXPOOL_POOL_TOKEN` for the browser session cookie
 * with `POST /v1/session`, and provides safe redaction for error output.
 *
 * The token and the session cookie are never printed by this module. Callers
 * should still pass them as secrets when printing response text from a Pool
 * request.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const SESSION_COOKIE = "tuxpool_session";
export const TIMEOUT_MS = 20_000;

/** Parse one `.env` file body without touching the process environment. */
export function parseEnvFile(contents: string): Record<string, string> {
  const values: Record<string, string> = {};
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
    values[key] = value;
  }
  return values;
}

/** Load repo-root `.env` values into `env` when a value is absent or empty. */
export function loadEnvFile(
  root: string = ROOT,
  env: NodeJS.ProcessEnv = process.env,
): void {
  let contents: string;
  try {
    contents = readFileSync(join(root, ".env"), "utf8");
  } catch {
    return;
  }
  const values = parseEnvFile(contents);
  for (const [key, value] of Object.entries(values)) {
    if (env[key] === undefined || env[key] === "") {
      env[key] = value;
    }
  }
}

/** Replace every occurrence of a secret so a failure line never echoes it. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let output = text;
  for (const secret of secrets) {
    if (secret === "") continue;
    output = output.split(secret).join("[redacted]");
  }
  return output;
}

/** Pull the session cookie value from a Set-Cookie header, or `null`. */
export function sessionCookieFromSetCookie(setCookie: string | null): string | null {
  if (setCookie === null) return null;
  const match = new RegExp(`(?:^|,\\s*)${SESSION_COOKIE}=([^;]*)`).exec(setCookie);
  if (match === null || match[1] === undefined || match[1] === "") return null;
  return match[1];
}

export function sessionCookieHeader(cookie: string): string {
  return `${SESSION_COOKIE}=${cookie}`;
}

export interface PoolConnection {
  base: string;
  origin: string;
  token: string;
}

/** Read and validate the Pool connection settings against an environment. */
export function poolConnection(env: NodeJS.ProcessEnv = process.env): PoolConnection {
  const base = (env.TUXPOOL_POOL_URL ?? "").trim().replace(/\/$/, "");
  const token = (env.TUXPOOL_POOL_TOKEN ?? "").trim();
  if (base === "") throw new Error("TUXPOOL_POOL_URL is not set");
  if (token === "") throw new Error("TUXPOOL_POOL_TOKEN is not set");
  let origin: string;
  try {
    origin = new URL(base).origin;
  } catch {
    throw new Error("TUXPOOL_POOL_URL is not a valid URL");
  }
  return { base, origin, token };
}

/**
 * Exchange the owner token for the session cookie. Failure messages carry the
 * HTTP status or transport message only, with the token redacted.
 */
export async function loginPoolSession(
  base: string,
  token: string,
  timeoutMs: number = TIMEOUT_MS,
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${base}/v1/session`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ token }),
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `POST ${base}/v1/session could not be reached: ${redactSecrets(message, [token])}`,
    );
  }
  if (!response.ok) {
    throw new Error(`session login failed: HTTP ${response.status} ${response.statusText}`.trim());
  }
  const cookie = sessionCookieFromSetCookie(response.headers.get("set-cookie"));
  if (cookie === null) {
    throw new Error(`session login response did not set ${SESSION_COOKIE}`);
  }
  return cookie;
}
