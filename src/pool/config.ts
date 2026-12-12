/**
 * The pool config document: which slots exist and how a start should look.
 *
 * The document is stored in the Durable Object beside intent so inventory and
 * operator intent have one writer. It is a pure data shape with pure validators,
 * which keeps the ranges in one place for the config endpoint and, later, the
 * start popover.
 */

import type { PoolConfig, PoolDefaults } from "@tuxpool/protocol";
import { DAILY_ROOT_CHANGES, MAX_BRANCH } from "../limits.ts";

export type { PoolConfig, PoolDefaults };

const SLOT_NAME_PATTERN = /^slot-[a-z0-9-]{1,24}$/;
export const MAX_SLOTS = 50;

/** The baseline inventory: two concurrent runners need no yield confidence. */
const DEFAULT_SLOTS = 2;
/** The hard concurrent-runner maximum no configuration may exceed. */
export const HARD_MAX_CONCURRENT_RUNNERS = 5;
/** Provisional daily runner-minutes backstop ceiling. */
export const DEFAULT_RUNNER_MINUTES_CEILING = 720;
/** Provisional per-cycle runner-minutes reserve. */
export const DEFAULT_RUNNER_MINUTES_RESERVE = 55;
/** Raised refill pass budget: trees one refill pass may buy. */
export const DEFAULT_REFILL_BUDGET = 10;

/** The pool every fresh Durable Object reports until the operator writes a config. */
export function defaultPoolConfig(updatedAt = 0): PoolConfig {
  return {
    slots: Array.from({ length: DEFAULT_SLOTS }, (_, index) => `slot-${index}`),
    defaults: {
      country: "US",
      roots: 10,
      branch: 10,
      holdMinutes: 30,
      maxCycles: 500,
      maxConcurrentRunners: HARD_MAX_CONCURRENT_RUNNERS,
      runnerMinutesCeilingMinutes: DEFAULT_RUNNER_MINUTES_CEILING,
      runnerMinutesReserveMinutes: DEFAULT_RUNNER_MINUTES_RESERVE,
      refillBudget: DEFAULT_REFILL_BUDGET,
    },
    updatedAt,
  };
}

/** Fill the spawn-cap fields a document written before them never carried. */
export function withSpawnDefaults(defaults: PoolDefaults): PoolDefaults {
  return {
    ...defaults,
    maxConcurrentRunners: defaults.maxConcurrentRunners ?? HARD_MAX_CONCURRENT_RUNNERS,
    runnerMinutesCeilingMinutes:
      defaults.runnerMinutesCeilingMinutes ?? DEFAULT_RUNNER_MINUTES_CEILING,
    runnerMinutesReserveMinutes:
      defaults.runnerMinutesReserveMinutes ?? DEFAULT_RUNNER_MINUTES_RESERVE,
    refillBudget: defaults.refillBudget ?? DEFAULT_REFILL_BUDGET,
  };
}

/** One message for the whole document, or `null` when it is storable. */
export function validatePoolConfig(value: unknown): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return "config must be an object";
  }
  const config = value as Record<string, unknown>;
  const slots = config.slots;
  if (!Array.isArray(slots)) return "slots must be an array";
  if (slots.length > MAX_SLOTS) return `slots must hold at most ${MAX_SLOTS} entries`;

  const seen = new Set<string>();
  for (const [index, slot] of slots.entries()) {
    if (typeof slot !== "string") return `slots[${index}] must be a string`;
    if (!SLOT_NAME_PATTERN.test(slot)) {
      return `invalid slot name "${slot}": must match slot-[a-z0-9-]{1,24}`;
    }
    if (seen.has(slot)) return `duplicate slot name "${slot}"`;
    seen.add(slot);
  }

  const defaults = config.defaults;
  if (defaults === null || typeof defaults !== "object" || Array.isArray(defaults)) {
    return "defaults must be an object";
  }
  const fields = defaults as Record<string, unknown>;

  const countryError = validateCountry(fields.country, "defaults.country");
  if (countryError !== null) return countryError;

  return (
    rootsAllowanceError("defaults.roots", fields.roots) ??
    rangeError("defaults.roots", fields.roots, 1, DAILY_ROOT_CHANGES) ??
    rangeError("defaults.branch", fields.branch, 1, MAX_BRANCH) ??
    rangeError("defaults.holdMinutes", fields.holdMinutes, 1, 180) ??
    rangeError("defaults.maxCycles", fields.maxCycles, 1, 500) ??
    maxConcurrentError(fields.maxConcurrentRunners) ??
    rangeError(
      "defaults.runnerMinutesCeilingMinutes",
      fields.runnerMinutesCeilingMinutes,
      1,
      10080,
      true,
    ) ??
    rangeError(
      "defaults.runnerMinutesReserveMinutes",
      fields.runnerMinutesReserveMinutes,
      1,
      1440,
      true,
    ) ??
    rangeError("defaults.refillBudget", fields.refillBudget, 1, 50, true)
  );
}

/**
 * The hard-portion refusal for the concurrent-runner maximum: above five is
 * not a range slip but the owner's hard ceiling, so it is named as such.
 */
function maxConcurrentError(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value === "number" && Number.isInteger(value) && value > HARD_MAX_CONCURRENT_RUNNERS) {
    return `defaults.maxConcurrentRunners must be no more than the hard maximum of ${HARD_MAX_CONCURRENT_RUNNERS} concurrent runners`;
  }
  return rangeError("defaults.maxConcurrentRunners", value, 1, HARD_MAX_CONCURRENT_RUNNERS, true);
}

/** One message for a country code, or `null` when it is `any`/a two-letter code. */
export function validateCountry(value: unknown, label = "country"): string | null {
  if (typeof value !== "string" || (value !== "any" && !/^[A-Za-z]{2}$/.test(value))) {
    return `${label} must be "any" or a two-letter code`;
  }
  return null;
}

/**
 * Start parameters for one slot: every field is optional, and a present one uses
 * the same range as the pool default it replaces. Country is not a parameter:
 * it rides in `arg` so it cannot be silently dropped by the dispatcher.
 */
export function validateStartParams(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return "params must be an object";
  const params = value as Record<string, unknown>;

  if (params.country !== undefined) {
    return "params.country is not a start parameter; send country in arg";
  }

  return (
    rootsAllowanceError("params.roots", params.roots, true) ??
    rangeError("params.roots", params.roots, 1, DAILY_ROOT_CHANGES, true) ??
    rangeError("params.branch", params.branch, 1, MAX_BRANCH, true) ??
    rangeError("params.holdMinutes", params.holdMinutes, 1, 180, true) ??
    rangeError("params.maxCycles", params.maxCycles, 1, 500, true)
  );
}

/** The workflow inputs a start should send, with config defaults filling any gap. */
export function buildDispatchInputs(
  slot: string,
  arg: string | null,
  params: { roots?: number; branch?: number; holdMinutes?: number; maxCycles?: number } | null,
  defaults: PoolDefaults,
): Record<string, string> {
  return {
    slot: slot.replace(/^slot-/, ""),
    country: arg ?? defaults.country,
    roots: String(params?.roots ?? defaults.roots),
    branch: String(params?.branch ?? defaults.branch),
    holdMinutes: String(params?.holdMinutes ?? defaults.holdMinutes),
    maxCycles: String(params?.maxCycles ?? defaults.maxCycles),
    refillBudget: String(defaults.refillBudget ?? DEFAULT_REFILL_BUDGET),
  };
}

/**
 * The refusal for a roots value above the daily change allowance: a Bucket has
 * ten metered changes, an oversized start would spend the day and then report
 * "budget exhausted" hours later. Naming the allowance keeps the reason at the
 * boundary where the operator can fix it.
 */
function rootsAllowanceError(
  label: string,
  value: unknown,
  isOptional = false,
): string | null {
  if (isOptional && value === undefined) return null;
  if (typeof value === "number" && Number.isInteger(value) && value > DAILY_ROOT_CHANGES) {
    return `${label} must not exceed the ${DAILY_ROOT_CHANGES} changes a bucket has per day`;
  }
  return null;
}

/** The single range message both the config and start-parameter validators use. */
function rangeError(
  label: string,
  value: unknown,
  min: number,
  max: number,
  isOptional = false,
): string | null {
  if (isOptional && value === undefined) return null;
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
    ? null
    : `${label} must be an integer between ${min} and ${max}`;
}
