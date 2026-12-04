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
 * The latest command matching `match`, with a snapshot record beating this
 * tab's immediate response for the same id. The snapshot is authoritative; the
 * local copy only fills the gap before the next broadcast arrives.
 */
function latestCommand(
  snapshotCommands: CommandRecord[],
  localCommands: CommandRecord[],
  match: (command: CommandRecord) => boolean = () => true,
): CommandRecord | null {
  const byId = new Map<string, CommandRecord>();
  for (const command of localCommands) byId.set(command.id, command);
  for (const command of snapshotCommands) byId.set(command.id, command);

  let latest: CommandRecord | null = null;
  for (const command of byId.values()) {
    if (!match(command)) continue;
    if (latest === null || command.issuedAt >= latest.issuedAt) latest = command;
  }
  return latest;
}

/**
 * The latest command for one slot — or for any slot when `slot` is `null` —
 * optionally narrowed to one action. `latestSlotCommand` is the shared merge
 * both the per-slot controls and the exit table's rotate status use.
 */
export function latestSlotCommand(
  snapshotCommands: CommandRecord[],
  localCommands: CommandRecord[],
  slot: string | null,
  action?: CommandAction,
): CommandRecord | null {
  return latestCommand(
    snapshotCommands,
    localCommands,
    (command) =>
      (slot === null || command.slot === slot) &&
      (action === undefined || command.action === action),
  );
}
