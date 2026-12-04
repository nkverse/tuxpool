/**
 * Presentation decisions for one slot inventory row.
 *
 * Kept out of the component so the honesty rules (offline is never hidden,
 * unmetered is not a number, no stale allowance) are cheap to test without a
 * browser. Pure: the caller passes the snapshot's `now` for deterministic ages.
 */

import { formatAge } from "./format.ts";
import { runtimePresentation, type SlotView } from "@tuxpool/protocol";

type SlotPhaseTone = "success" | "warning" | "error" | "neutral";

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
  /** The raw durable intent, for control decisions. */
  desired: "running" | "stopped";
  bucketLabel: string;
  countryLabel: string;
  spentLabel: string;
  /** The numeric spend, so sorting never parses the visible label. */
  spentValue: number;
  /** `unmetered`, a number, or `—` when no runner is connected. */
  allowanceLabel: string;
  /** Numeric allowance rank: real numbers first, then unmetered, then none. */
  allowanceRankValue: number;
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
    desired: slot.desired,
    bucketLabel: slot.bucket ?? NONE,
    countryLabel: slot.country ?? NONE,
    spentLabel: String(slot.changesSpent),
    spentValue: slot.changesSpent,
    allowanceLabel: !slot.connected
      ? NONE
      : slot.allowance === null
        ? "unmetered"
        : String(slot.allowance),
    allowanceRankValue: !slot.connected
      ? Number.MAX_SAFE_INTEGER
      : slot.allowance === null
        ? Number.MAX_SAFE_INTEGER - 1
        : slot.allowance,
    ageLabel: formatAge(now - since),
    runHref: runHref(repo, slot.runId),
    runLabel: slot.runId ?? NONE,
  };
}

/** `owner/repo` + run id → the run page; `null` when either is missing. */
function runHref(repo: string, runId: string | null): string | null {
  if (repo.trim() === "" || runId === null || runId === "") return null;
  return `https://github.com/${repo}/actions/runs/${runId}`;
}

/**
 * The table's rows are the configured inventory plus any runtime slot the pool
 * still holds. A configured slot with no runtime view is desired running and
 * waiting for the supervisor: offline, disconnected, zero counts and no
 * allowance. Only an empty config *and* empty runtime means no rows at all.
 */
export function deriveSlotRows(
  configSlots: readonly string[],
  runtimeSlots: readonly SlotView[],
  now: number,
): SlotView[] {
  const runtime = new Map(runtimeSlots.map((slot) => [slot.slot, slot]));
  const names = new Set<string>([...configSlots, ...runtimeSlots.map((slot) => slot.slot)]);
  return [...names].sort((a, b) => a.localeCompare(b)).map((name) => {
    const view = runtime.get(name);
    if (view !== undefined) return view;
    const presentation = runtimePresentation("awaiting-supervisor");
    return {
      slot: name,
      desired: "running",
      bucket: null,
      country: null,
      phase: "offline",
      connected: false,
      leasable: 0,
      uniqueIps: 0,
      changesSpent: 0,
      allowance: null,
      runId: null,
      connectedAt: null,
      lastSeen: now,
      runtime: "awaiting-supervisor",
      runtimeLabel: presentation.label,
      runtimeTone: presentation.tone,
      runtimeSince: now,
      runtimeDeadlineMs: null,
      runtimeDeadlineAt: null,
      actions: [],
    };
  });
}
