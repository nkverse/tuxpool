/**
 * Presentation decisions for one command-log row.
 *
 * Kept out of the component so the honesty rules are cheap to test without a
 * browser: the order is exactly the snapshot's (newest last), a status is the
 * server's own word, and a missing result or slot is a visible dash rather than
 * an invented value.
 */

import type { CommandRecord, CommandStatus } from "./protocol.ts";

export type CommandStatusTone = "success" | "warning" | "error" | "accent";

export type CommandRowModel = {
  id: string;
  /** `HH:MM:SS` on a fixed 24-hour clock. */
  timeLabel: string;
  /** The action exactly as the server recorded it. */
  actionLabel: string;
  slotLabel: string;
  issuerLabel: string;
  /** The exact status word, never a paraphrase. */
  statusLabel: CommandStatus;
  statusTone: CommandStatusTone;
  /** Spoken context for the status dot; the word itself stays visible. */
  statusDescription: string;
  /** The runner's result, or `—` until one arrives. */
  resultLabel: string;
  /** True when the result is the missing-value dash, for quieter styling. */
  hasResult: boolean;
};

const NONE = "—";

const TONE: Record<CommandStatus, CommandStatusTone> = {
  queued: "warning",
  delivered: "accent",
  acked: "success",
  failed: "error",
};

const DESCRIPTION: Record<CommandStatus, string> = {
  queued: "queued — not handed to a runner yet",
  delivered: "delivered — waiting for the runner to ack",
  acked: "acked — the runner confirmed it",
  failed: "failed — no runner completed it",
};

/** Build the display model for one command; the caller keeps snapshot order. */
export function commandRowModel(command: CommandRecord): CommandRowModel {
  return {
    id: command.id,
    timeLabel: formatCommandTime(command.issuedAt),
    actionLabel: command.action,
    slotLabel: command.slot ?? NONE,
    issuerLabel: command.issuedBy,
    statusLabel: command.status,
    statusTone: TONE[command.status],
    statusDescription: DESCRIPTION[command.status],
    resultLabel: command.result ?? NONE,
    hasResult: command.result !== null,
  };
}

/**
 * Map the snapshot's command list in place. `snapshot.commands` is already
 * ordered newest last and bounded by the Durable Object; sorting or reversing
 * here would break the one honest ordering the operator is told to expect.
 */
export function commandRowModels(
  commands: CommandRecord[],
): CommandRowModel[] {
  return commands.map(commandRowModel);
}

/** Local wall-clock time as `HH:MM:SS`; a bad timestamp is a dash. */
export function formatCommandTime(at: number): string {
  if (!Number.isFinite(at)) return NONE;
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(
    date.getSeconds(),
  )}`;
}
