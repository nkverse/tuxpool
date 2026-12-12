/**
 * The supervisor's decision logic, shared by the pool's alarm and the manual script.
 *
 * The supervisor fills the configured inventory and nothing else. It is the only
 * actor that could resurrect a slot the operator stopped on purpose, so intent is
 * checked before liveness and the snapshot is validated before any decision is
 * made. Everything here is pure: the Durable Object and the workflow script do
 * the HTTP and `gh` I/O.
 */
import {
  DEFAULT_REFILL_BUDGET,
  validatePoolConfig,
  type PoolConfig,
} from "./config.ts";

type DesiredState = "running" | "stopped";

/** The slice of a snapshot the supervisor relies on. */
export interface SupervisorSnapshot {
  config: PoolConfig;
  slots: Array<{ slot: string; desired: DesiredState }>;
}

/** One `gh run list` row; only the title and status matter. */
export interface LiveRun {
  displayTitle: string;
  status: string;
}

export interface SupervisorDispatch {
  /** Config slot name, e.g. `slot-0`. */
  slot: string;
  /** The workflow input, e.g. `0` (the `slot-` prefix removed). */
  workflowSlot: string;
  roots: number;
  branch: number;
  country: string;
  holdMinutes: number;
  maxCycles: number;
  refillBudget: number;
  cycle: 1;
}

interface SupervisorSkip {
  slot: string;
  reason: "stopped" | "alive";
}

export interface SupervisorPlan {
  dispatches: SupervisorDispatch[];
  skipped: SupervisorSkip[];
}

const LIVE_STATUSES = new Set([
  "in_progress",
  "queued",
  "requested",
  "waiting",
  "pending",
]);

/**
 * Refuse anything that is not the snapshot shape the worker promises.
 *
 * A malformed read is treated like a failed read: dispatching from a half-parsed
 * document is how a stopped slot comes back, so the caller fails closed.
 */
export function parseSupervisorSnapshot(value: unknown): SupervisorSnapshot {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("snapshot is not an object");
  }
  const document = value as Record<string, unknown>;

  const config = document.config;
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("snapshot.config is missing");
  }
  const invalid = validatePoolConfig(config);
  if (invalid !== null) throw new Error(`snapshot.config is invalid: ${invalid}`);

  const slots = document.slots;
  if (!Array.isArray(slots)) throw new Error("snapshot.slots is not an array");

  return {
    config: config as PoolConfig,
    slots: slots.map((slot) => {
      if (slot === null || typeof slot !== "object" || Array.isArray(slot)) {
        throw new Error("snapshot.slots entry is not an object");
      }
      const entry = slot as Record<string, unknown>;
      if (typeof entry.slot !== "string") {
        throw new Error("snapshot.slots entry has no slot name");
      }
      if (entry.desired !== "running" && entry.desired !== "stopped") {
        throw new Error(`snapshot.slots entry "${entry.slot}" has an invalid desired state`);
      }
      return { slot: entry.slot, desired: entry.desired };
    }),
  };
}

/** A run named `tuxpool slot <input> c<n>` that is still live for this slot. */
export function isSlotRunAlive(run: LiveRun, workflowSlot: string): boolean {
  if (!LIVE_STATUSES.has(run.status)) return false;
  return run.displayTitle.startsWith(`tuxpool slot ${workflowSlot} `);
}

/**
 * The run-shaped fact for a slot the pool can already see is alive: an attached
 * runner, or a dispatch still inside its window. The alarm and the script must
 * agree on this shape, so the title `isSlotRunAlive` matches lives only here.
 */
export function aliveRun(slot: string, status = "in_progress"): LiveRun {
  return { displayTitle: `tuxpool slot ${workflowSlotName(slot)} c1`, status };
}

/** Strip the `slot-` prefix so `slot-a` becomes the workflow input `a`. */
function workflowSlotName(slot: string): string {
  return slot.startsWith("slot-") ? slot.slice("slot-".length) : slot;
}

/**
 * Decide what to dispatch. Iteration follows config order, so the inventory is
 * the source of truth and a slot that is not in it is never considered.
 */
export function planSupervisor(
  snapshot: SupervisorSnapshot,
  runs: readonly LiveRun[],
): SupervisorPlan {
  const desiredBySlot = new Map(snapshot.slots.map((slot) => [slot.slot, slot.desired]));
  const { defaults } = snapshot.config;
  const dispatches: SupervisorDispatch[] = [];
  const skipped: SupervisorSkip[] = [];

  for (const slot of snapshot.config.slots) {
    // No intent entry means running: a config slot is meant to be filled.
    if (desiredBySlot.get(slot) === "stopped") {
      skipped.push({ slot, reason: "stopped" });
      continue;
    }

    const workflowSlot = workflowSlotName(slot);
    if (runs.some((run) => isSlotRunAlive(run, workflowSlot))) {
      skipped.push({ slot, reason: "alive" });
      continue;
    }

    dispatches.push({
      slot,
      workflowSlot,
      roots: defaults.roots,
      branch: defaults.branch,
      country: defaults.country,
      holdMinutes: defaults.holdMinutes,
      maxCycles: defaults.maxCycles,
      refillBudget: defaults.refillBudget ?? DEFAULT_REFILL_BUDGET,
      cycle: 1,
    });
  }

  return { dispatches, skipped };
}
