/**
 * The spawn policy: whether one more runner may exist, and the named reason.
 *
 * The primary guard is concurrency plus fresh-yield confidence, never
 * minutes: a spawn inside the baseline of two needs usable inventory at or
 * below demand, and a spawn beyond it additionally needs recent roots
 * observably yielding fresh, non-duplicate IPs. Runner-minutes are a
 * backstop only — an otherwise-approved spawn is paced when its reserve
 * would breach the daily ceiling. Pure: callers pass the pool's current
 * facts in and store the decision for the cockpit.
 */
import {
  DEFAULT_MAX_TOTAL_SLOTS,
  DEFAULT_RUNNER_MINUTES_CEILING,
  DEFAULT_RUNNER_MINUTES_RESERVE,
  MAX_TOTAL_SLOTS_MAX,
  MAX_TOTAL_SLOTS_MIN,
} from "./config.ts";
import type {
  FreshYieldView,
  PoolDefaults,
  RunnerMinutesQuotaView,
  SlotTunnelHealthView,
  SpawnDecisionView,
  SupplyReason,
} from "./protocol.ts";

/** Concurrent runners that need no yield confidence while inventory is short. */
const BASELINE_CONCURRENT_RUNNERS = 2;
/** How far back root observations count as the recent fresh-yield signal. */
export const FRESH_YIELD_WINDOW_MS = 30 * 60_000;
/** Minimum recent roots before yield evidence can justify scaling. */
const MIN_RECENT_ROOTS_FOR_HEALTHY_YIELD = 3;
/** Minimum fresh roots in the window before yield counts as healthy. */
const MIN_FRESH_IPS_FOR_HEALTHY_YIELD = 2;
/** Fresh share of observed roots at or above which duplicates stop blocking scale. */
const MIN_FRESH_SHARE_FOR_HEALTHY_YIELD = 0.7;

/** The effective spawn caps, with stored-config gaps filled by the defaults. */
export interface SpawnPolicyConfig {
  baselineConcurrentRunners: number;
  maxConcurrentRunners: number;
  runnerMinutesCeilingMinutes: number;
  runnerMinutesReserveMinutes: number;
}

/** Build window reserved per cycle: the building deadline, worst case. */
const BUILD_WINDOW_MINUTES = 20;
/** Setup and teardown allowance reserved per cycle, on top of build and hold. */
const SETUP_ALLOWANCE_MINUTES = 5;
/**
 * Slack past a reservation's own minutes before a day roll may drop it as
 * stale. A legitimate cycle is build (at most the window above) plus hold
 * (at most the configured cap), so derived reserve plus this buffer is the
 * longest a real reservation can live.
 */
const RESERVATION_BUFFER_MINUTES = 30;

/** The reserve a cycle with this hold can burn: build window + hold + setup. */
export function derivedRunnerMinutesReserve(holdMinutes: number): number {
  return BUILD_WINDOW_MINUTES + holdMinutes + SETUP_ALLOWANCE_MINUTES;
}

/**
 * The reserve actually held for one dispatch: the derived estimate for its
 * hold, floored at the operator-configured reserve. At the raised defaults
 * (30-minute hold) the derived figure is the familiar 55; at a 180-minute
 * hold it is 205, so no reachable hold can outrun the ceiling check.
 */
export function effectiveRunnerMinutesReserve(
  holdMinutes: number | undefined,
  configuredReserveMinutes?: number,
): number {
  const floor = configuredReserveMinutes ?? DEFAULT_RUNNER_MINUTES_RESERVE;
  if (holdMinutes === undefined || !Number.isFinite(holdMinutes)) return floor;
  return Math.max(floor, derivedRunnerMinutesReserve(holdMinutes));
}

/** The pool facts one spawn decision is made from. */
export interface SpawnPolicyInput {
  concurrentRunners: number;
  inventory: number;
  demand: number;
  freshYield?: FreshYieldView;
  consumedMinutes: number;
  reservedMinutes: number;
  config: SpawnPolicyConfig;
  /** The dispatch's hold; when present the reserve derives from it. */
  holdMinutes?: number;
  /** An already-derived per-dispatch reserve, when the caller computed one. */
  reserveMinutes?: number;
  /**
   * Auto-spawn capacity dispatch: bypass the Tuxler demand and fresh-yield
   * gates, while keeping the total ceiling and the runner-minutes backstop.
   */
  autoCapacity?: boolean;
}

/** Whether a slot name is an ephemeral auto slot (`auto-<n>`). */
export function isAutoSlotName(slot: string): boolean {
  return /^auto-(?:0|[1-9]\d*)$/.test(slot);
}

/** Build the canonical ephemeral auto slot name for one index. */
export function autoSlotName(index: number): string {
  return `auto-${Math.max(0, Math.trunc(index))}`;
}

/** Inputs to the auto-spawn capacity formula. */
export interface AutoSlotDemandInput {
  autoSpawnEnabled: boolean;
  seedFresh: boolean;
  /** Why a non-fresh seed failed: missing (default), stale or stopped. */
  seedReason?: "missing" | "stale" | "stopped";
  declaredSlotCount: number;
  onlineUsNodes: number;
  vpnTunnelCap: number;
  maxTotalSlots: number;
}

/** The computed auto-spawn target with its named reason. */
export interface AutoSlotDemand {
  desiredTotalSlots: number;
  desiredAutoSlots: number;
  reason: string;
}

/**
 * Desired auto capacity: `ceil(online US nodes / (tunnel cap - 1))` total
 * slots, with every declared slot reserved even when stopped, minus the declared
 * count, clamped at zero and capped so declared plus auto never exceeds the
 * configured maximum total slots.
 */
export function desiredAutoSlots(input: AutoSlotDemandInput): AutoSlotDemand {
  const declared = Math.max(0, Math.trunc(input.declaredSlotCount));
  if (!input.autoSpawnEnabled) {
    return { desiredTotalSlots: 0, desiredAutoSlots: 0, reason: "auto-spawn-disabled" };
  }
  if (!input.seedFresh) {
    return {
      desiredTotalSlots: 0,
      desiredAutoSlots: 0,
      reason: `auto-spawn-seed-${input.seedReason ?? "missing"}`,
    };
  }
  const capacityPerSlot = Math.max(1, Math.trunc(input.vpnTunnelCap) - 1);
  const online = Math.max(0, Math.trunc(input.onlineUsNodes));
  const desiredTotalSlots = Math.ceil(online / capacityPerSlot);
  const maxTotal = Math.max(0, Math.trunc(input.maxTotalSlots));
  const autoCeiling = Math.max(0, maxTotal - declared);
  const wanted = Math.max(0, desiredTotalSlots - declared);
  const desired = Math.min(wanted, autoCeiling);
  const reason =
    wanted === 0
      ? desiredTotalSlots <= declared
        ? "auto-spawn-declared-capacity"
        : "auto-spawn-ceiling-limited"
      : wanted > autoCeiling
        ? "auto-spawn-ceiling-limited"
        : "auto-spawn-capacity";
  return { desiredTotalSlots, desiredAutoSlots: desired, reason };
}

/** One declared slot's facts for evaluating whether auto-spawn has a fresh seed. */
export interface AutoSeedSlotFact {
  declared: boolean;
  desiredRunning: boolean;
  connected: boolean;
  tunnelHealth: SlotTunnelHealthView | null;
  lastSeen: number;
}

export interface AutoSeedEvaluation {
  status: "fresh" | "missing" | "stale" | "stopped";
  onlineUsNodes: number;
}

/**
 * Whether at least one operator-declared Slot with running intent has
 * registered and reported a fresh VPN Gate inventory summary. The report and
 * its list refresh must both be fresh according to the server staleness flag.
 */
export function evaluateAutoSeed(
  facts: readonly AutoSeedSlotFact[],
  _now: number,
): AutoSeedEvaluation {
  const declared = facts.filter((fact) => fact.declared);
  const running = declared.filter((fact) => fact.desiredRunning);
  if (running.length === 0) {
    return { status: "stopped", onlineUsNodes: 0 };
  }
  const fresh = running.filter(
    (fact) =>
      fact.connected &&
      fact.tunnelHealth !== null &&
      !fact.tunnelHealth.stale &&
      fact.tunnelHealth.lastRefreshAt !== null,
  );
  if (fresh.length > 0) {
    return {
      status: "fresh",
      onlineUsNodes: Math.max(...fresh.map((fact) => fact.tunnelHealth?.onlineUsNodes ?? 0)),
    };
  }
  const reportedStale = running.some(
    (fact) => fact.tunnelHealth !== null && fact.tunnelHealth.stale,
  );
  return { status: reportedStale ? "stale" : "missing", onlineUsNodes: 0 };
}

/**
 * Effective caps for a pool document. The concurrency ceiling is the configured
 * total slot ceiling (environment override passed in when present), clamped to
 * the declared-inventory limit's 1..50 range.
 */
export function spawnPolicyConfig(
  defaults: PoolDefaults,
  effectiveMaxTotalSlots?: number,
): SpawnPolicyConfig {
  const configured = effectiveMaxTotalSlots ?? defaults.maxTotalSlots ?? DEFAULT_MAX_TOTAL_SLOTS;
  const max = Math.min(MAX_TOTAL_SLOTS_MAX, Math.max(MAX_TOTAL_SLOTS_MIN, configured));
  return {
    baselineConcurrentRunners: Math.min(BASELINE_CONCURRENT_RUNNERS, max),
    maxConcurrentRunners: max,
    runnerMinutesCeilingMinutes:
      defaults.runnerMinutesCeilingMinutes ?? DEFAULT_RUNNER_MINUTES_CEILING,
    runnerMinutesReserveMinutes: effectiveRunnerMinutesReserve(
      defaults.holdMinutes,
      defaults.runnerMinutesReserveMinutes,
    ),
  };
}

/** One rooted purchase outcome the pool observed at register time. */
export interface RootYieldObservation {
  at: number;
  outcome: "fresh" | "duplicate";
}

/**
 * The recent fresh-yield signal from root observations in the window.
 * Healthy needs evidence, not hope: at least three recent roots, at least
 * two of them fresh, a fresh share of at least seventy percent, and a
 * healthy supply signal from a connected slot.
 */
export function deriveFreshYield(
  observations: readonly RootYieldObservation[],
  supplyHealthy: boolean,
  now: number,
  windowMs: number = FRESH_YIELD_WINDOW_MS,
): FreshYieldView {
  let freshIps = 0;
  let duplicateIps = 0;
  let lastFreshAt: number | null = null;
  for (const observation of observations) {
    if (observation.at > now || now - observation.at > windowMs) continue;
    if (observation.outcome === "fresh") {
      freshIps += 1;
      lastFreshAt = lastFreshAt === null ? observation.at : Math.max(lastFreshAt, observation.at);
    } else {
      duplicateIps += 1;
    }
  }
  const recentRoots = freshIps + duplicateIps;
  const freshShare = recentRoots === 0 ? 0 : freshIps / recentRoots;
  return {
    recentRoots,
    freshIps,
    duplicateIps,
    healthy:
      supplyHealthy &&
      recentRoots >= MIN_RECENT_ROOTS_FOR_HEALTHY_YIELD &&
      freshIps >= MIN_FRESH_IPS_FOR_HEALTHY_YIELD &&
      freshShare >= MIN_FRESH_SHARE_FOR_HEALTHY_YIELD,
    lastFreshAt,
  };
}

/**
 * Whether any connected slot can still buy fresh roots: it is filling, or it
 * predates the named reason and still reports allowance. Saturated, cooling
 * down and exhausted slots are supply evidence against scaling.
 */
export function isSupplyHealthy(
  slots: readonly { connected: boolean; allowance: number | null; supplyReason?: SupplyReason | null }[],
): boolean {
  return slots.some(
    (slot) =>
      slot.connected &&
      (slot.supplyReason === "filling" ||
        (slot.supplyReason == null && slot.allowance !== null && slot.allowance > 0)),
  );
}

/** One dispatched cycle's hold against the daily ceiling. */
interface RunnerMinuteReservation {
  slot: string;
  reservedMinutes: number;
  dispatchedAt: number;
}

/** The runner-minutes ledger for one UTC day; stored by the pool. */
export interface RunnerMinutesLedger {
  day: string;
  consumedMinutes: number;
  reservations: RunnerMinuteReservation[];
}

function ledgerDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function emptyRunnerMinutesLedger(now: number): RunnerMinutesLedger {
  return { day: ledgerDay(now), consumedMinutes: 0, reservations: [] };
}

/**
 * The ledger as of `now`: a new UTC day zeroes consumption. A reservation
 * carries over while its own lifetime runs: its derived minutes (build +
 * hold + setup, at least the configured floor) plus a buffer. A legitimate
 * long cycle crossing midnight (build at most 20 minutes, hold at most
 * 180) therefore still reserves after the roll, so headroom is never
 * overstated by dropping it; only a reservation older than any cycle it
 * could belong to is stale.
 */
export function rollRunnerMinutesLedger(
  ledger: RunnerMinutesLedger,
  now: number,
): RunnerMinutesLedger {
  const day = ledgerDay(now);
  if (ledger.day === day) return ledger;
  return {
    day,
    consumedMinutes: 0,
    reservations: ledger.reservations.filter(
      (reservation) =>
        reservation.dispatchedAt >
        now - (reservation.reservedMinutes + RESERVATION_BUFFER_MINUTES) * 60_000,
    ),
  };
}

/** The cockpit quota view: consumed, reserved, ceiling and clamped headroom. */
export function runnerMinutesView(
  ledger: RunnerMinutesLedger,
  ceilingMinutes: number,
  now: number,
): RunnerMinutesQuotaView {
  const rolled = rollRunnerMinutesLedger(ledger, now);
  const reservedMinutes = rolled.reservations.reduce(
    (sum, reservation) => sum + reservation.reservedMinutes,
    0,
  );
  return {
    consumedMinutes: rolled.consumedMinutes,
    reservedMinutes,
    ceilingMinutes,
    headroomMinutes: Math.max(
      0,
      ceilingMinutes - rolled.consumedMinutes - reservedMinutes,
    ),
  };
}

/** Hold `reserveMinutes` for one slot before its dispatch; re-reserving replaces. */
export function reserveRunnerMinutes(
  ledger: RunnerMinutesLedger,
  slot: string,
  reserveMinutes: number,
  now: number,
): RunnerMinutesLedger {
  const rolled = rollRunnerMinutesLedger(ledger, now);
  return {
    ...rolled,
    reservations: [
      ...rolled.reservations.filter((reservation) => reservation.slot !== slot),
      { slot, reservedMinutes: reserveMinutes, dispatchedAt: now },
    ],
  };
}

/**
 * Settle one slot's reservation to its actual elapsed minutes (rounded up,
 * as runners bill whole minutes) and return the unused reserve to headroom.
 */
export function reconcileRunnerMinutes(
  ledger: RunnerMinutesLedger,
  slot: string,
  now: number,
): { ledger: RunnerMinutesLedger; actualMinutes: number } {
  const rolled = rollRunnerMinutesLedger(ledger, now);
  const reservation = rolled.reservations.find((entry) => entry.slot === slot);
  if (reservation === undefined) return { ledger: rolled, actualMinutes: 0 };
  const actualMinutes = Math.ceil(Math.max(0, now - reservation.dispatchedAt) / 60_000);
  return {
    ledger: {
      ...rolled,
      consumedMinutes: rolled.consumedMinutes + actualMinutes,
      reservations: rolled.reservations.filter((entry) => entry.slot !== slot),
    },
    actualMinutes,
  };
}

/** Drop a reservation without consuming: the dispatch never ran. */
export function releaseRunnerMinutes(
  ledger: RunnerMinutesLedger,
  slot: string,
  now: number,
): RunnerMinutesLedger {
  const rolled = rollRunnerMinutesLedger(ledger, now);
  return {
    ...rolled,
    reservations: rolled.reservations.filter((entry) => entry.slot !== slot),
  };
}

const EMPTY_YIELD: FreshYieldView = {
  recentRoots: 0,
  freshIps: 0,
  duplicateIps: 0,
  healthy: false,
  lastFreshAt: null,
};

/**
 * Decide one spawn. Reasons are named for the cockpit: an approval says what
 * justified it, a refusal says which guard stopped it, and a pacing says the
 * backstop deferred it until reservations reconcile or the day rolls over.
 */
export function decideSpawn(input: SpawnPolicyInput): SpawnDecisionView {
  const { config } = input;
  const freshYield = input.freshYield ?? EMPTY_YIELD;
  const base = {
    concurrentRunners: input.concurrentRunners,
    baselineConcurrentRunners: config.baselineConcurrentRunners,
    maxConcurrentRunners: config.maxConcurrentRunners,
    inventory: input.inventory,
    demand: input.demand,
    freshYield,
  };

  if (input.concurrentRunners >= config.maxConcurrentRunners) {
    return { outcome: "refused", reason: "concurrency-cap-reached", ...base };
  }
  let approvalReason: string;
  if (input.autoCapacity === true) {
    approvalReason = "auto-spawn-capacity";
  } else {
    if (input.inventory > input.demand) {
      return { outcome: "refused", reason: "speculative-spawn-refused", ...base };
    }
    if (input.concurrentRunners >= config.baselineConcurrentRunners) {
      if (!freshYield.healthy) {
        const duplicateProne =
          freshYield.duplicateIps > 0 && freshYield.duplicateIps >= freshYield.freshIps;
        return {
          outcome: "refused",
          reason: duplicateProne ? "duplicate-prone-yield" : "yield-too-low",
          ...base,
        };
      }
      approvalReason = "fresh-yield-healthy";
    } else {
      approvalReason = "inventory-below-demand";
    }
  }

  // The backstop last: it paces an approved spawn whose new reserve would
  // breach the ceiling, and never decides on minutes alone. The reserve is
  // the dispatch's own derived figure (its hold projected), so a long hold
  // paces now instead of blowing the ceiling at reconciliation.
  const reserveMinutes =
    input.reserveMinutes ??
    effectiveRunnerMinutesReserve(input.holdMinutes, config.runnerMinutesReserveMinutes);
  const wouldExceed =
    input.consumedMinutes + input.reservedMinutes + reserveMinutes >
    config.runnerMinutesCeilingMinutes;
  if (wouldExceed) {
    return { outcome: "paced", reason: "runner-minutes-backstop", ...base };
  }
  return { outcome: "approved", reason: approvalReason, ...base };
}
