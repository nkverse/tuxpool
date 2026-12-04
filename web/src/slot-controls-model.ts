/**
 * Presentation decisions for the command log beside a slot's controls.
 *
 * The server owns which actions are enabled and why, so this module only keeps
 * the command helpers shared by the slot controls and the exit table. Pure so
 * the honesty rules (an ack only ever comes from the snapshot) are cheap to test
 * without a browser.
 */

import type { CommandAction, CommandRecord } from "@tuxpool/protocol";

const ACTION_WORD: Record<CommandAction, string> = {
  start: "Start",
  stop: "Stop",
  rotate: "Rotate",
  drain: "Drain",
};

export function actionWord(action: CommandAction): string {
  return ACTION_WORD[action];
}

const ACTION_PROGRESS: Record<CommandAction, string> = {
  start: "Starting…",
  stop: "Stopping…",
  rotate: "Rotating…",
  drain: "Draining…",
};

/**
 * The trigger's own wording while its request is in flight. The confirm control
 * inside the dialog uses the same request, so the trigger must show the same
 * waiting state instead of asking the operator to click it twice.
 */
export function actionProgressLabel(action: CommandAction): string {
  return ACTION_PROGRESS[action];
}

/**
 * The one line a command result renders as. `acked` is included only when the
 * snapshot actually carries an ack; nothing here upgrades `delivered`.
 */
export function commandStatusText(command: CommandRecord): string {
  switch (command.status) {
    case "failed":
      return command.result === null
        ? "failed"
        : `failed: ${command.result}`;
    case "acked":
      return command.result === null ? "acked" : `acked: ${command.result}`;
    case "delivered":
      return command.result === null
        ? "delivered"
        : `delivered: ${command.result}`;
    case "queued":
      return "queued";
  }
}

/**
 * The latest command for one slot — or for any slot when `slot` is `null` —
 * optionally narrowed to one action. The snapshot is the only command source:
 * the cockpit never merges a local HTTP reply into this log.
 */
export function latestSlotCommand(
  snapshotCommands: readonly CommandRecord[],
  slot: string | null,
  action?: CommandAction,
): CommandRecord | null {
  let latest: CommandRecord | null = null;
  for (const command of snapshotCommands) {
    if (slot !== null && command.slot !== slot) continue;
    if (action !== undefined && command.action !== action) continue;
    if (latest === null || command.issuedAt >= latest.issuedAt) latest = command;
  }
  return latest;
}
