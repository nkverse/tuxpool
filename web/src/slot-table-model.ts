/**
 * Presentation decisions for one slot inventory row.
 *
 * Kept out of the component so the honesty rules (offline is never hidden,
 * unmetered is not a number, no stale allowance) are cheap to test without a
 * browser. Pure: the caller passes the snapshot's `now` for deterministic ages.
 */

import type { SlotView } from "./protocol.ts";

export type SlotPhaseTone = "success" | "warning" | "error" | "neutral";

export type SlotRowModel = {
  slot: string;
  /** The snapshot's raw phase, for control decisions. */
  phase: SlotView["phase"];
  /** Visible phase. `waiting for supervisor` replaces a missing runner. */
  phaseLabel: string;
  phaseTone: SlotPhaseTone;
  /** Spoken phase description; carries connectivity so colour is not alone. */
  phaseDescription: string;
  connected: boolean;
  desiredLabel: "running" | "stopped";
  bucketLabel: string;
  countryLabel: string;
  spentLabel: string;
  /** `unmetered`, a number, or `—` when no runner is connected. */
  allowanceLabel: string;
  ageLabel: string;
  runHref: string | null;
  runLabel: string;
}

const NONE = "—";

const TONE: Record<SlotView["phase"], SlotPhaseTone> = {
  building: "warning",
  holding: "success",
  draining: "warning",
  stopped: "neutral",
  offline: "neutral",
};

/** Build the display model for one slot. */
export function slotRowModel(
  slot: SlotView,
  now: number,
  repo = "",
): SlotRowModel {
  const isWaiting = !slot.connected && slot.desired === "running";
  const phaseLabel = isWaiting ? "waiting for supervisor" : slot.phase;
  const phaseDescription = isWaiting
    ? "Waiting for supervisor — slot is not connected"
    : slot.connected
      ? `Phase ${slot.phase}`
      : `Offline — slot is not connected`;

  const since = slot.connected
    ? (slot.connectedAt ?? slot.lastSeen)
    : slot.lastSeen;

  return {
    slot: slot.slot,
    phase: slot.phase,
    phaseLabel,
    phaseTone: isWaiting ? "warning" : TONE[slot.phase],
    phaseDescription,
    connected: slot.connected,
    desiredLabel: slot.desired,
    bucketLabel: slot.bucket ?? NONE,
    countryLabel: slot.country ?? NONE,
    spentLabel: String(slot.changesSpent),
    allowanceLabel: !slot.connected
      ? NONE
      : slot.allowance === null
        ? "unmetered"
        : String(slot.allowance),
    ageLabel: formatAge(now - since),
    runHref: runHref(repo, slot.runId),
    runLabel: slot.runId ?? NONE,
  };
}

/** `owner/repo` + run id → the run page; `null` when either is missing. */
export function runHref(repo: string, runId: string | null): string | null {
  if (repo.trim() === "" || runId === null || runId === "") return null;
  return `https://github.com/${repo}/actions/runs/${runId}`;
}

/** Compact relative duration: `45s`, `12m`, `3h`, `2d`. */
export function formatAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return NONE;
  const seconds = Math.floor(ms / 1_000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
