/**
 * The early-rotation policy.
 *
 * A Slot cannot acquire a new Bucket while it holds: a Bucket is `(account, egress
 * IP)`, so a new one needs a new runner. Rotation is therefore "end this Cycle now
 * so the workflow dispatches the next one", and it is worth doing only when the
 * Slot can no longer grow:
 *
 *   - the runner's own Bucket — the one named by its egress IP, and the only
 *     source of new Roots — is dry (the relay or its ledger says it is spent), and
 *   - the pool of leasable Exits has fallen below the rotation floor: seven Roots
 *     for the default shape, or the shape itself when the operator asked for
 *     fewer than seven.
 *
 * This module is the whole policy as a pure function: no I/O, no clock, no relay
 * knowledge. The supply tracker owns the cooldown figures; time is passed in, so
 * the cooldown-versus-hold comparison is testable without waiting one out.
 *
 * `dry` is any of:
 *
 *   - `exhausted` — the ledger or the relay says the Bucket is spent;
 *   - re-saturated — the Bucket is `saturated` again after it has used more than
 *     one cooldown since its last productive purchase. A productive purchase ends
 *     the episode and resets the figure, so a Bucket that recovered is healthy;
 *     a cooldown that merely expired is not a re-saturation either;
 *   - a first cooldown that would end after the hold — waiting for it protects
 *     nothing, so this is the one deliberate case where a first cooldown rotates.
 *
 * A first cooldown that fits inside the hold is not dry: the Slot holds, spends
 * nothing, and retries when it elapses. An unmetered Bucket has a null ledger, so
 * its ledger can never mark it exhausted, and it holds.
 */
import { MAX_ROTATE_BELOW } from "./limits.ts";
import type { SupplyState } from "./supply.ts";

/**
 * The rotation floor for the documented start shape: a cycle ends early once
 * fewer than seven Roots are leasable. Higher than a bare "empty pool" (which
 * squats on capacity until nothing is left) and lower than the ten the slot
 * started with (which would rotate on the first lost Child).
 */
const DEFAULT_ROTATE_BELOW = 7;

export interface RotationInput {
  /** The runner's own Bucket: `filling`, `saturated` or `exhausted`. */
  supply: SupplyState;
  /** Cooldowns this Bucket has used since its last productive purchase. */
  cooldownsUsed: number;
  /** Epoch ms at which the current cooldown ends, or `0` when none is running. */
  cooldownEndsAt: number;
  /** Exits a consumer can be handed right now. */
  leasable: number;
  /** The pool size below which a dry Bucket ends the Cycle. */
  rotateBelow: number;
  /** Epoch ms at which the hold ends. */
  holdEndsAt: number;
  /** The tick's clock, passed in so this module never reads one. */
  now: number;
  /** Drain finishes its hold: it is never silently converted into a recycle. */
  draining: boolean;
  /**
   * Whether current pool demand exceeds leasable exits. Explicitly false (demand
   * met) keeps a dry minimal slot from rotating solely for its low exit count;
   * undefined keeps the supply-only policy.
   */
  demandExceedsLeasable?: boolean;
}

export interface RotationDecision {
  rotate: boolean;
  /** Names the Bucket condition, the leasable count and the threshold. */
  detail: string;
}

export function decideRotation(input: RotationInput): RotationDecision {
  // Comparing what is left of each, rather than raw instants, keeps the one
  // time-shaped exception explicit: a cooldown that cannot finish inside the hold
  // protects nothing. A cooldown ending exactly at the hold end still fits.
  const cooldownRemainingMs = Math.max(0, input.cooldownEndsAt - input.now);
  const holdRemainingMs = Math.max(0, input.holdEndsAt - input.now);
  const cooldownOutlastsHold =
    input.supply === "saturated" && cooldownRemainingMs > holdRemainingMs;

  // One ordered list answers both questions: is the Bucket dry, and what is that
  // condition called. The first match wins, so the decision and the log line can
  // never name different conditions.
  const dryConditions: ReadonlyArray<readonly [boolean, string]> = [
    [input.supply === "exhausted", "exhausted"],
    [input.supply === "saturated" && input.cooldownsUsed >= 2, "re-saturated"],
    [cooldownOutlastsHold, "cooldown outlasts hold"],
  ];
  const dry = dryConditions.find(([matches]) => matches);
  const below = input.leasable < input.rotateBelow;
  const demandMet = input.demandExceedsLeasable === false;
  return {
    rotate: !input.draining && !demandMet && input.rotateBelow > 0 && dry !== undefined && below,
    detail:
      `own Bucket ${dry?.[1] ?? input.supply}, ${input.leasable} leasable ` +
      `${below ? "under" : "at or above"} ${input.rotateBelow}`,
  };
}

/**
 * The threshold a Slot actually uses.
 *
 * The default is seven Roots — the point at which enough of the starting shape
 * is gone that a fresh cycle buys more than it costs — capped by the shape the
 * operator asked for, so a slot configured for four roots rotates below four
 * rather than immediately. An explicit value is clamped to `0..MAX_ROTATE_BELOW`:
 * `0` disables rotation, `1` rotates only on an empty pool, and a value above the
 * maximum forest rotates whenever the Bucket is dry. A non-finite value (an unset
 * or malformed override) falls back to the default rather than behaving like `0`.
 */
export function rotateBelowFor(configured: number | undefined, roots: number): number {
  const fallback = Math.max(1, Math.min(roots, DEFAULT_ROTATE_BELOW));
  if (configured === undefined || !Number.isFinite(configured)) return fallback;
  return Math.max(0, Math.min(configured, MAX_ROTATE_BELOW));
}
