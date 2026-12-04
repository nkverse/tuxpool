/**
 * Presentation decisions for a slot's start/stop controls.
 *
 * Pure so the honesty rules (a disabled action names why, an ack only ever comes
 * from the snapshot) are cheap to test without a browser. The component keeps
 * only transient request state; this module owns every word the operator reads.
 */

import type { CommandAction, CommandRecord, SlotView } from "@tuxpool/protocol";

export interface ActionResult {
  enabled: boolean;
  label: string;
  /** Non-null exactly when the action is disabled. */
  reason: string | null;
}

type ActionSlot = Pick<SlotView, "desired" | "connected">;

/**
 * A connected runner refuses `start` server-side, so the control is disabled.
 * No runner at all means a dispatch is possible: on a stopped slot it is the
 * ordinary start, and on a running slot it is the "waiting for supervisor"
 * start-now shortcut (same command, already-running intent).
 */
export function startAction(slot: ActionSlot): ActionResult {
  if (slot.connected) {
    return { enabled: false, label: "Start", reason: "slot is connected" };
  }
  if (slot.desired === "stopped") {
    return { enabled: true, label: "Start", reason: null };
  }
  return { enabled: true, label: "Start now", reason: null };
}

/** Stop is meaningful only while the operator's intent is still running. */
export function stopAction(slot: ActionSlot): ActionResult {
  if (slot.desired === "running") {
    return { enabled: true, label: "Stop", reason: null };
  }
  return { enabled: false, label: "Stop", reason: "slot is already stopped" };
}

type DrainSlot = Pick<SlotView, "connected" | "phase">;

/**
 * Drain needs a live runner to receive it, and draining an already-draining
 * slot would be a no-op dressed up as an action.
 */
export function drainAction(slot: DrainSlot): ActionResult {
  if (!slot.connected) {
    return { enabled: false, label: "Drain", reason: "slot is not connected" };
  }
  if (slot.phase === "draining") {
    return { enabled: false, label: "Drain", reason: "slot is already draining" };
  }
  return { enabled: true, label: "Drain", reason: null };
}

export interface RotateTarget {
  connected: boolean;
  /** The exit's own `live` flag: only a leasable exit can be replaced. */
  live: boolean;
  /** `null` is unmetered, which is deliberately not the same as zero. */
  allowance: number | null;
}

/**
 * One change funds a rotate. The runner refuses at zero too, but disabling the
 * control is what stops the operator spending a click on a known refusal.
 */
export function rotateAction(target: RotateTarget): ActionResult {
  if (!target.connected) {
    return { enabled: false, label: "Rotate", reason: "slot is not connected" };
  }
  if (!target.live) {
    return { enabled: false, label: "Rotate", reason: "exit is not leasable" };
  }
  if (target.allowance === 0) {
    return {
      enabled: false,
      label: "Rotate",
      reason: "no change allowance left on this bucket",
    };
  }
  return { enabled: true, label: "Rotate", reason: null };
}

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
