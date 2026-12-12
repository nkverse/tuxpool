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
  DEFAULT_RUNNER_MINUTES_CEILING,
  DEFAULT_RUNNER_MINUTES_RESERVE,
  HARD_MAX_CONCURRENT_RUNNERS,
} from "./config.ts";
import type {
  FreshYieldView,
  PoolDefaults,
  RunnerMinutesQuotaView,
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

/** The pool facts one spawn decision is made from. */
export interface SpawnPolicyInput {
  concurrentRunners: number;
  inventory: number;
  demand: number;
  freshYield?: FreshYieldView;
  consumedMinutes: number;
  reservedMinutes: number;
  config: SpawnPolicyConfig;
}

/** Effective caps for a pool document; the maximum can never pass the hard five. */
export function spawnPolicyConfig(defaults: PoolDefaults): SpawnPolicyConfig {
  const max = Math.min(
    HARD_MAX_CONCURRENT_RUNNERS,
    Math.max(1, defaults.maxConcurrentRunners ?? HARD_MAX_CONCURRENT_RUNNERS),
  );
  return {
    baselineConcurrentRunners: Math.min(BASELINE_CONCURRENT_RUNNERS, max),
    maxConcurrentRunners: max,
    runnerMinutesCeilingMinutes:
      defaults.runnerMinutesCeilingMinutes ?? DEFAULT_RUNNER_MINUTES_CEILING,
    runnerMinutesReserveMinutes:
      defaults.runnerMinutesReserveMinutes ?? DEFAULT_RUNNER_MINUTES_RESERVE,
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

/** How long a reservation may outlive its dispatch day before it is stale. */
const STALE_RESERVATION_MS = 2 * 60 * 60_000;

function ledgerDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function emptyRunnerMinutesLedger(now: number): RunnerMinutesLedger {
  return { day: ledgerDay(now), consumedMinutes: 0, reservations: [] };
}

/**
 * The ledger as of `now`: a new UTC day zeroes consumption. Reservations
 * from the last two hours carry over (a legitimate cycle crossing midnight);
 * older ones are stale holds whose cycle is certainly over.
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
      (reservation) => reservation.dispatchedAt > now - STALE_RESERVATION_MS,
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
  if (input.inventory > input.demand) {
    return { outcome: "refused", reason: "speculative-spawn-refused", ...base };
  }
  let approvalReason: string;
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

  // The backstop last: it paces an approved spawn whose new reserve would
  // breach the ceiling, and never decides on minutes alone.
  const wouldExceed =
    input.consumedMinutes + input.reservedMinutes + config.runnerMinutesReserveMinutes >
    config.runnerMinutesCeilingMinutes;
  if (wouldExceed) {
    return { outcome: "paced", reason: "runner-minutes-backstop", ...base };
  }
  return { outcome: "approved", reason: approvalReason, ...base };
}
