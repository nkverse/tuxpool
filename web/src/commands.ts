/**
 * Control commands are HTTP POSTs, deliberately independent of the live feed.
 *
 * A broken WebSocket never blocks an action: the request still goes out with the
 * session cookie. The response is returned as-is; the durable status (including
 * any later `acked`) only ever arrives in a snapshot.
 */

import type { CommandAction, CommandRecord, StartParams } from "./protocol.ts";
import { SESSION_EXPIRED_EVENT } from "./session.ts";

export interface CommandRequest {
  action: CommandAction;
  slot: string;
  /** Start only: the country argument (`any` or a two-letter code). */
  arg?: string;
  /** Start only: the numeric start parameters. */
  params?: StartParams;
}

export type CommandSendResult =
  | { record: CommandRecord; error: null }
  | { record: null; error: string };

const UNREACHABLE = "Could not reach the pool; the command may not have been sent.";

/** POST one command and return exactly what the server said. */
export async function sendCommand(
  body: CommandRequest,
): Promise<CommandSendResult> {
  let response: Response;
  try {
    response = await fetch("/v1/command", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return { record: null, error: UNREACHABLE };
  }

  if (response.status === 401) {
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    return { record: null, error: "Your session ended. Log in again." };
  }

  const parsed = await readJson(response);
  const record = asCommandRecord(parsed);
  if (record !== null) return { record, error: null };

  const message =
    parsed !== null && typeof parsed === "object"
      ? (parsed as { error?: unknown }).error
      : null;
  return {
    record: null,
    error:
      typeof message === "string"
        ? message
        : `Command failed (${response.status}).`,
  };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

function asCommandRecord(value: unknown): CommandRecord | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    typeof record.action !== "string" ||
    typeof record.status !== "string" ||
    typeof record.issuedAt !== "number"
  ) {
    return null;
  }
  return value as CommandRecord;
}
