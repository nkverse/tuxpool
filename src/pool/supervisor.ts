/**
 * The supervisor's decision logic, shared by the pool's alarm and the manual script.
 *
 * The supervisor fills the configured inventory and nothing else. It is the only
 * actor that could resurrect a slot the operator stopped on purpose, so intent is
 * checked before liveness and the snapshot is validated before any decision is
 * made. Everything here is pure: the Pool server and the supervisor script do
 * the HTTP and `gh` I/O.
 */
import {
  DEFAULT_REFILL_BUDGET,
  validatePoolConfig,
  workflowSlotName,
  type PoolConfig,
} from "./config.ts";
import {
  MAX_TOTAL_SLOTS_MAX,
  MAX_TOTAL_SLOTS_MIN,
  VPN_TUNNEL_CAP_MAX,
  VPN_TUNNEL_CAP_MIN,
  type EffectivePoolDefaults,
  type FreshYieldView,
  type SettingSource,
} from "./protocol.ts";
import {
  decideSpawn,
  effectiveRunnerMinutesReserve,
  spawnPolicyConfig,
} from "./spawn-policy.ts";

type DesiredState = "running" | "stopped";

/**
 * The pool's current spawn-decision facts, lifted from a snapshot: how many
 * runners are already concurrent, usable inventory against consumer demand,
 * the recent fresh-yield signal, and the runner-minutes ledger view. The
 * manual path gates on these; the alarm path re-decides inside the pool.
 */
export interface SupervisorSpawnState {
  concurrentRunners: number;
  inventory: number;
  demand: number;
  freshYield?: FreshYieldView;
  consumedMinutes: number;
  reservedMinutes: number;
}

/** The slice of a snapshot the supervisor relies on. */
export interface SupervisorSnapshot {
  config: PoolConfig;
  slots: Array<{ slot: string; desired: DesiredState }>;
  /** Present only when the snapshot carried the pool's spawn facts. */
  spawn?: SupervisorSpawnState;
  /** Effective settings with provenance, when the snapshot carried them. */
  effectiveDefaults?: EffectivePoolDefaults;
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
  /** `stopped`/`alive` from intent and liveness, else the spawn policy's named reason. */
  reason: string;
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
 * Refuse anything that is not the snapshot shape the Pool server promises.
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

  const entries = slots.map((slot) => {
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
    return entry;
  });
  const spawn = readSpawnState(document, entries);
  const effectiveDefaults = readEffectiveDefaults(document.effectiveDefaults);
  return {
    config: config as PoolConfig,
    slots: entries.map((entry) => ({
      slot: entry.slot as string,
      desired: entry.desired as DesiredState,
    })),
    ...(spawn === undefined ? {} : { spawn }),
    ...(effectiveDefaults === undefined ? {} : { effectiveDefaults }),
  };
}

function readSettingSource(value: unknown): SettingSource | null {
  return value === "config" || value === "environment" || value === "default" ? value : null;
}

function readEffectiveSetting<T>(
  value: unknown,
  read: (raw: unknown) => T | null,
): { value: T; source: SettingSource } | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const readValue = read(record.value);
  const source = readSettingSource(record.source);
  return readValue === null || source === null ? null : { value: readValue, source };
}

/** Read the effective settings block; an older or malformed block is ignored. */
function readEffectiveDefaults(value: unknown): EffectivePoolDefaults | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const autoSpawnEnabled = readEffectiveSetting(record.autoSpawnEnabled, (raw) =>
    typeof raw === "boolean" ? raw : null,
  );
  const maxTotalSlots = readEffectiveSetting(record.maxTotalSlots, (raw) =>
    typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= MAX_TOTAL_SLOTS_MIN &&
    raw <= MAX_TOTAL_SLOTS_MAX
      ? raw
      : null,
  );
  const vpnTunnelCap = readEffectiveSetting(record.vpnTunnelCap, (raw) =>
    typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= VPN_TUNNEL_CAP_MIN &&
    raw <= VPN_TUNNEL_CAP_MAX
      ? raw
      : null,
  );
  if (autoSpawnEnabled === null || maxTotalSlots === null || vpnTunnelCap === null) {
    return undefined;
  }
  return { autoSpawnEnabled, maxTotalSlots, vpnTunnelCap };
}

/** A finite stored/report count, floored; null when not one. */
function readSpawnCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : null;
}

/**
 * The pool's spawn facts from a snapshot document, or undefined when the
 * document does not carry them (an older pool). Concurrent runners are the
 * connected slots plus any dispatch still inside its awaiting window;
 * inventory is the snapshot's leasable count; minutes and the yield signal
 * come from the first slot view that carries them, since the pool publishes
 * one ledger view and one latest decision shape across slots.
 */
function readSpawnState(
  document: Record<string, unknown>,
  entries: Array<Record<string, unknown>>,
): SupervisorSpawnState | undefined {
  const counts = document.counts;
  const inventory =
    counts !== null && typeof counts === "object" && !Array.isArray(counts)
      ? readSpawnCount((counts as Record<string, unknown>).leasable)
      : null;
  if (inventory === null) return undefined;
  const now =
    typeof document.now === "number" && Number.isFinite(document.now)
      ? document.now
      : Date.now();
  let concurrentRunners = 0;
  let consumedMinutes: number | null = null;
  let reservedMinutes: number | null = null;
  let demand: number | null = null;
  let freshYield: FreshYieldView | undefined;
  for (const entry of entries) {
    const deadlineAt = entry.runtimeDeadlineAt;
    if (
      entry.connected === true ||
      (entry.runtime === "awaiting-supervisor" &&
        typeof deadlineAt === "number" &&
        deadlineAt > now)
    ) {
      concurrentRunners += 1;
    }
    if (consumedMinutes === null) {
      const minutes = entry.runnerMinutes;
      if (minutes !== null && typeof minutes === "object" && !Array.isArray(minutes)) {
        const view = minutes as Record<string, unknown>;
        const consumed = readSpawnCount(view.consumedMinutes);
        const reserved = readSpawnCount(view.reservedMinutes);
        if (consumed !== null && reserved !== null) {
          consumedMinutes = consumed;
          reservedMinutes = reserved;
        }
      }
    }
    if (demand === null) {
      const decision = entry.spawnDecision;
      if (decision !== null && typeof decision === "object" && !Array.isArray(decision)) {
        const view = decision as Record<string, unknown>;
        const read = readSpawnCount(view.demand);
        if (read !== null) {
          demand = read;
          freshYield = readFreshYieldView(view.freshYield);
        }
      }
    }
  }
  if (consumedMinutes === null || reservedMinutes === null) return undefined;
  return {
    concurrentRunners,
    inventory,
    demand: demand ?? 0,
    consumedMinutes,
    reservedMinutes,
    ...(freshYield === undefined ? {} : { freshYield }),
  };
}

function readFreshYieldView(value: unknown): FreshYieldView | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const view = value as Record<string, unknown>;
  const recentRoots = readSpawnCount(view.recentRoots);
  const freshIps = readSpawnCount(view.freshIps);
  const duplicateIps = readSpawnCount(view.duplicateIps);
  if (recentRoots === null || freshIps === null || duplicateIps === null) return undefined;
  return {
    recentRoots,
    freshIps,
    duplicateIps,
    healthy: view.healthy === true,
    lastFreshAt:
      typeof view.lastFreshAt === "number" && Number.isFinite(view.lastFreshAt)
        ? view.lastFreshAt
        : null,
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

/**
 * The manual path's plan: the same intent and liveness planner, then every
 * candidate through the pool's spawn policy against the snapshot's current
 * spawn state. Approvals update the hypothetical concurrency and reserved
 * minutes as they accumulate, so one manual run can never approve past the
 * configured total slot ceiling, breach the ceiling on derived reserves, or spawn
 * speculatively. A snapshot without spawn state fails closed: the manual
 * path dispatches nothing rather than guessing. The pool re-decides
 * authoritatively when it receives each start, so this gate is the manual
 * path's refusal, never a second authority.
 */
export function planManualSupervisor(
  snapshot: SupervisorSnapshot,
  runs: readonly LiveRun[],
): SupervisorPlan {
  const base = planSupervisor(snapshot, runs);
  const spawn = snapshot.spawn;
  if (spawn === undefined) {
    return {
      dispatches: [],
      skipped: [
        ...base.skipped,
        ...base.dispatches.map((job) => ({ slot: job.slot, reason: "spawn-state-unavailable" })),
      ],
    };
  }
  const config = spawnPolicyConfig(
    snapshot.config.defaults,
    snapshot.effectiveDefaults?.maxTotalSlots.value,
  );
  let concurrentRunners = spawn.concurrentRunners;
  let reservedMinutes = spawn.reservedMinutes;
  const dispatches: SupervisorDispatch[] = [];
  const skipped: SupervisorSkip[] = [...base.skipped];
  for (const job of base.dispatches) {
    const reserveMinutes = effectiveRunnerMinutesReserve(
      job.holdMinutes,
      config.runnerMinutesReserveMinutes,
    );
    const decision = decideSpawn({
      concurrentRunners,
      inventory: spawn.inventory,
      demand: spawn.demand,
      freshYield: spawn.freshYield,
      consumedMinutes: spawn.consumedMinutes,
      reservedMinutes,
      config,
      holdMinutes: job.holdMinutes,
      reserveMinutes,
    });
    if (decision.outcome !== "approved") {
      skipped.push({ slot: job.slot, reason: decision.reason });
      continue;
    }
    dispatches.push(job);
    concurrentRunners += 1;
    reservedMinutes += reserveMinutes;
  }
  return { dispatches, skipped };
}
