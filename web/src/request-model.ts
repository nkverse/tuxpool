/**
 * The pure decisions shared by every request actor binding.
 *
 * The request machine owns the lifecycle; this module only turns a snapshot
 * command into the machine event that resolves it and gives the cockpit the
 * wording for the three outcomes an operator can see.
 */

import type { CommandAction, CommandRecord } from "@tuxpool/protocol";
import type { RequestEvent, RequestState } from "@tuxpool/protocol/machines";

import { actionWord } from "./slot-controls-model.ts";

export const REQUEST_TIMED_OUT_REASON =
  "The pool did not answer this request; it timed out.";

/** The server's own refusal wording, with a neutral fallback when it gave none. */
export function failureReason(record: CommandRecord): string {
  return record.result ?? "The pool refused this action.";
}

/**
 * The event that resolves the submission named by `commandId`. A failed
 * snapshot record is the refusal; every other status means the pool accepted
 * the action, even when the runner has not acknowledged it yet.
 */
export function snapshotRequestEvent(
  record: CommandRecord,
  commandId: string,
): RequestEvent {
  return record.status === "failed"
    ? { type: "REJECT", reason: failureReason(record) }
    : { type: "ACCEPT", commandId };
}

/** The error treatment for a resolved request, or `null` while it is not an error. */
export function requestErrorText(state: RequestState): string | null {
  if (state.status === "rejected") {
    return state.reason ?? "The pool refused this action.";
  }
  if (state.status === "timed-out") return REQUEST_TIMED_OUT_REASON;
  return null;
}

/** The per-slot line while a submitted request has not reached the snapshot. */
export function requestProgressText(action: CommandAction): string {
  return `Sending ${actionWord(action)}…`;
}
