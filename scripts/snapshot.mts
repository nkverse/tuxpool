/**
 * Read the live pool snapshot from a running pool.
 *
 *   node --import tsx scripts/snapshot.mts
 *   node --import tsx scripts/snapshot.mts --json
 *
 * It reads `TUXPOOL_POOL_URL` and `TUXPOOL_POOL_TOKEN` from the environment,
 * falling back to the repo-root `.env` when a value is absent. It logs in with
 * `POST /v1/session` to get the session cookie, then reads `GET /v1/snapshot`
 * with that cookie. The default output is a readable table of the slots, the
 * active leases and per-source Exit and lifetime stats. `--json` prints the raw
 * snapshot body unchanged.
 *
 * The token and cookie are never printed. An HTTP failure exits non-zero with
 * the status line, with any secret-bearing text redacted.
 */
import type { PoolSnapshot } from "../packages/protocol/src/index.ts";

import { formatSnapshot } from "./lib/pool-format.mts";
import {
  TIMEOUT_MS,
  loadEnvFile,
  loginPoolSession,
  poolConnection,
  redactSecrets,
  sessionCookieHeader,
} from "./lib/pool-session.mts";

function fail(label: string, detail: string): never {
  console.error(`FAIL ${label}: ${detail}`);
  process.exit(1);
}

function usage(): never {
  console.error("usage: node --import tsx scripts/snapshot.mts [--json]");
  process.exit(2);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let json = false;
  for (const arg of args) {
    if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log("usage: node --import tsx scripts/snapshot.mts [--json]");
      return;
    } else {
      usage();
    }
  }

  loadEnvFile();

  let base: string;
  let token: string;
  try {
    ({ base, token } = poolConnection());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail("configuration", message);
  }

  let cookie: string;
  try {
    cookie = await loginPoolSession(base, token, TIMEOUT_MS);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail("session login", redactSecrets(message, [token]));
  }

  let response: Response;
  try {
    response = await fetch(`${base}/v1/snapshot`, {
      headers: {
        cookie: sessionCookieHeader(cookie),
        accept: "application/json",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail(
      "snapshot request",
      `${base}/v1/snapshot could not be reached: ${redactSecrets(message, [token, cookie])}`,
    );
  }

  if (!response.ok) {
    const body = redactSecrets(await response.text(), [token, cookie]).trim();
    const detail = body === "" ? "" : `: ${body.slice(0, 300)}`;
    return fail(
      "snapshot request",
      `HTTP ${response.status} ${response.statusText}${detail}`,
    );
  }

  const text = await response.text();
  if (json) {
    console.log(text);
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail("snapshot body", "expected JSON, got a different content type or malformed body");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("snapshot body", "expected a JSON object");
  }
  const snapshot = parsed as PoolSnapshot;
  if (!Array.isArray(snapshot.slots)) fail("snapshot body", "slots is not an array");
  if (!Array.isArray(snapshot.leases)) fail("snapshot body", "leases is not an array");
  if (typeof snapshot.schema !== "number") fail("snapshot body", "schema is missing");

  console.log(formatSnapshot(snapshot));
}

await main();
