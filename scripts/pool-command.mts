/**
 * Issue one authenticated Pool command for a slot.
 *
 *   npm run pool:command -- <action> <slot> [arg]
 *
 * This is a write tool: it changes pool intent or asks a connected runner to
 * act. Read-only status lives in `npm run pool:snapshot`. It reads
 * `TUXPOOL_POOL_URL` and `TUXPOOL_POOL_TOKEN` from the environment, falling
 * back to the repo-root `.env` when a value is absent, logs in with
 * `POST /v1/session` and posts `/v1/command` with the session cookie and a
 * same-origin Origin header.
 *
 * The token and cookie are never printed. The JSON response is sanitized for
 * credential-bearing keys and strings, and a failed command exits non-zero.
 */
import { pathToFileURL } from "node:url";

import type {
  CommandAction,
  CommandRequest,
} from "../packages/protocol/src/index.ts";

import {
  TIMEOUT_MS,
  loadEnvFile,
  loginPoolSession,
  poolConnection,
  redactSecrets,
  sessionCookieHeader,
} from "./lib/pool-session.mts";
import { isAutoSlotName } from "../src/pool/spawn-policy.ts";

const SLOT_PATTERN = /^slot-[a-z0-9-]{1,24}$/;
const COUNTRY_PATTERN = /^(?:any|[A-Za-z]{2})$/;
const EXIT_IP_PATTERN = /^[0-9A-Fa-f:.]+$/;
const ACTIONS: readonly CommandAction[] = ["start", "stop", "drain", "rotate"];
const CREDENTIAL_KEYS = new Set([
  "password",
  "pass",
  "username",
  "user",
  "token",
  "cookie",
  "set-cookie",
  "authorization",
  "proxyurl",
  "proxyusername",
  "proxypassword",
]);

export const USAGE = `usage: npm run pool:command -- <action> <slot> [arg]

Write: issue an authenticated Pool command for one slot.
Read-only status is \`npm run pool:snapshot\`.

Actions:
  start <slot> [country]    dispatch a start; country is "any" or a two-letter code
  stop <slot>               stop the slot
  drain <slot>              drain the slot
  rotate <slot> [exitIp]    rotate one held exit, or a leaf when no IP is given

Reads TUXPOOL_POOL_URL and TUXPOOL_POOL_TOKEN from the environment, falling back
to the repo-root .env. Logs in via POST /v1/session and sends the command with
the session cookie and a same-origin Origin header. The token and cookie are
never printed; the JSON response is sanitized. Exits non-zero on failure.

  --help, -h                show this message`;

export interface PoolCommand {
  action: CommandAction;
  slot: string;
  arg?: string;
}

export type ParseResult =
  | { kind: "run"; command: PoolCommand }
  | { kind: "help" }
  | { kind: "error"; message: string };

export function parseCommandArgs(args: readonly string[]): ParseResult {
  if (args.some(arg => arg === "--help" || arg === "-h")) return { kind: "help" };
  if (args.length === 0) return { kind: "error", message: "missing action and slot" };

  const [actionRaw, slot, arg, ...extra] = args;
  if (!ACTIONS.includes(actionRaw as CommandAction)) {
    return {
      kind: "error",
      message: `unknown action "${actionRaw ?? ""}" (expected start, stop, drain or rotate)`,
    };
  }
  const action = actionRaw as CommandAction;
  if (slot === undefined || slot === "") {
    return { kind: "error", message: "slot is required" };
  }
  if (!SLOT_PATTERN.test(slot) && !isAutoSlotName(slot)) {
    return {
      kind: "error",
      message: `invalid slot name "${slot}": must match slot-[a-z0-9-]{1,24} or auto-<n>`,
    };
  }
  if (extra.length > 0) {
    return { kind: "error", message: "too many arguments; usage is <action> <slot> [arg]" };
  }

  if (action === "start") {
    if (arg !== undefined && !COUNTRY_PATTERN.test(arg)) {
      return {
        kind: "error",
        message: `start arg must be "any" or a two-letter country code, got "${arg}"`,
      };
    }
    return {
      kind: "run",
      command: { action, slot, ...(arg === undefined ? {} : { arg }) },
    };
  }

  if (action === "rotate") {
    if (arg !== undefined && !EXIT_IP_PATTERN.test(arg)) {
      return {
        kind: "error",
        message: `rotate arg must be an exit IP address, got "${arg}"`,
      };
    }
    return {
      kind: "run",
      command: { action, slot, ...(arg === undefined ? {} : { arg }) },
    };
  }

  if (arg !== undefined) {
    return { kind: "error", message: `${action} takes no arg` };
  }
  return { kind: "run", command: { action, slot } };
}

/** Redact a string for output: explicit secrets plus URL and user:pass@ forms. */
export function redactCredentialText(text: string, secrets: readonly string[]): string {
  return redactSecrets(text, secrets)
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^@\s/]+@/g, "$1[redacted]@")
    .replace(/\b[^\s:@/]+:[^\s@/]+@/g, "[redacted]@");
}

/** Sanitize a parsed JSON value so no token, cookie or credential field remains. */
export function sanitizeForOutput(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") return redactCredentialText(value, secrets);
  if (Array.isArray(value)) return value.map(item => sanitizeForOutput(item, secrets));
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).map(
      ([key, child]): [string, unknown] => {
        if (CREDENTIAL_KEYS.has(key.toLowerCase())) return [key, "[redacted]"];
        return [key, sanitizeForOutput(child, secrets)];
      },
    );
    return Object.fromEntries(entries);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function main(args: readonly string[] = process.argv.slice(2)): Promise<number> {
  const parsed = parseCommandArgs(args);
  if (parsed.kind === "help") {
    console.log(USAGE);
    return 0;
  }
  if (parsed.kind === "error") {
    console.error(`FAIL arguments: ${parsed.message}`);
    console.error("");
    console.error(USAGE);
    return 2;
  }

  loadEnvFile();

  let connection: ReturnType<typeof poolConnection>;
  try {
    connection = poolConnection();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`FAIL configuration: ${message}`);
    return 1;
  }
  const { base, origin, token } = connection;

  let cookie: string;
  try {
    cookie = await loginPoolSession(base, token, TIMEOUT_MS);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`FAIL session login: ${redactSecrets(message, [token])}`);
    return 1;
  }

  const body: CommandRequest = {
    action: parsed.command.action,
    slot: parsed.command.slot,
    ...(parsed.command.arg === undefined ? {} : { arg: parsed.command.arg }),
  };

  let response: Response;
  try {
    response = await fetch(`${base}/v1/command`, {
      method: "POST",
      headers: {
        cookie: sessionCookieHeader(cookie),
        origin,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(body),
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `FAIL command request: ${base}/v1/command could not be reached: ${redactSecrets(message, [token, cookie])}`,
    );
    return 1;
  }

  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`FAIL command response: could not be read: ${redactSecrets(message, [token, cookie])}`);
    return 1;
  }

  if (text.trim() === "") {
    console.error(
      `FAIL command response: HTTP ${response.status} ${response.statusText} with an empty body`.trim(),
    );
    return 1;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    const safe = redactCredentialText(text, [token, cookie]).slice(0, 300);
    console.error(`FAIL command response: HTTP ${response.status}, expected JSON: ${safe}`);
    return 1;
  }

  console.log(JSON.stringify(sanitizeForOutput(payload, [token, cookie]), null, 2));

  if (!response.ok) {
    console.error(
      `FAIL command request: HTTP ${response.status} ${response.statusText}`.trim(),
    );
    return 1;
  }
  if (isRecord(payload) && payload.status === "failed") {
    const result =
      typeof payload.result === "string" && payload.result !== ""
        ? redactCredentialText(payload.result, [token, cookie])
        : "command failed";
    console.error(`FAIL command request: ${result}`);
    return 1;
  }
  return 0;
}

function isEntrypoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && pathToFileURL(entry).href === import.meta.url;
}

if (isEntrypoint()) {
  process.exitCode = await main();
}
