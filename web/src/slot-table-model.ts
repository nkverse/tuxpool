/**
 * Presentation decisions for one slot inventory row.
 *
 * The server publishes the runtime label and tone, so this module only copies
 * them into the row shape the table renders. Kept out of the component so the
 * honesty rules (unmetered is not a number, no stale allowance) are cheap to test
 * without a browser. Pure: the caller passes the snapshot's `now` for ages.
 */

import { formatAge } from "./format.ts";
import {
  runtimePresentation,
  type RuntimeState,
  type SlotTone,
  type SlotView,
} from "@tuxpool/protocol";

export type SlotRowModel = {
  slot: string;
  /** The snapshot's raw runtime, for the table and the filter. */
  runtime: RuntimeState;
  /** The server's wording for `runtime`; never decided here. */
  runtimeLabel: string;
  /** The server's tone for `runtime`; never decided here. */
  runtimeTone: SlotTone;
  /** Spoken runtime description; carries connectivity so colour is not alone. */
  runtimeDescription: string;
  connected: boolean;
  /** The raw durable intent. */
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
  /** How long the slot has been in this runtime state. */
  waitedLabel: string;
  /** Time remaining on the published runtime window, or `null` when it has none. */
  deadlineLabel: string | null;
  ageLabel: string;
  runHref: string | null;
  runLabel: string;
}

const NONE = "—";

/** Build the display model for one slot. */
export function slotRowModel(
  slot: SlotView,
  now: number,
  repo = "",
): SlotRowModel {
  const runtimeDescription = slot.connected
    ? `Runtime ${slot.runtimeLabel}`
    : `Runtime ${slot.runtimeLabel} — slot is not connected`;

  const since = slot.connected
    ? (slot.connectedAt ?? slot.lastSeen)
    : slot.lastSeen;

  return {
    slot: slot.slot,
    runtime: slot.runtime,
    runtimeLabel: slot.runtimeLabel,
    runtimeTone: slot.runtimeTone,
    runtimeDescription,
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
    waitedLabel: formatAge(now - slot.runtimeSince),
    deadlineLabel:
      slot.runtimeDeadlineAt === null
        ? null
        : formatAge(Math.max(0, slot.runtimeDeadlineAt - now)),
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
 * still holds. A configured slot the server has not sent a view for is desired
 * running and waiting for the supervisor: no runtime window, no counts and no
 * published actions. Only an empty config *and* empty runtime means no rows.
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
      connected: false,
      leasable: 0,
      uniqueIps: 0,
      changesSpent: 0,
      allowance: null,
      runId: null,
      gateway: null,
      holdUntil: null,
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
