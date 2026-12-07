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
 *   - the pool of leasable Exits is smaller than the shape the operator asked for.
 *
 * This module is the whole policy as a pure function: no I/O, no clock, no relay
 * knowledge. The supply tracker owns the cooldown figures; time is passed in, so
 * the cooldown-versus-hold comparison is testable without waiting one out.
 *
 * `dry` is any of:
 *
 *   - `exhausted` — the ledger or the relay says the Bucket is spent;
 *   - two cooldowns used — the Bucket re-saturated after its first cooldown, which
 *     requires an actual post-cooldown purchase that came back metered-empty. A
 *     cooldown that merely expired is not a re-saturation;
 *   - a first cooldown that would end after the hold — waiting for it protects
 *     nothing, so this is the one deliberate case where a first cooldown rotates.
 *
 * A first cooldown that fits inside the hold is not dry: the Slot holds, spends
 * nothing, and retries when it elapses. An unmetered Bucket has a null ledger, so
 * its ledger can never mark it exhausted, and it holds.
 */
import { MAX_ROOTS } from "./limits.ts";
import type { SupplyState } from "./supply.ts";

/** The widest explicit threshold accepted; above the maximum forest it means "always rotate when dry". */
const ROTATE_BELOW_MAX = 1000;

export interface RotationInput {
  /** The runner's own Bucket: `filling`, `saturated` or `exhausted`. */
  supply: SupplyState;
  /** Cooldowns this Bucket has entered; two means it re-saturated. */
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
}

export interface RotationDecision {
  rotate: boolean;
  /** Names the Bucket condition, the leasable count and the threshold. */
  detail: string;
}

export function decideRotation(input: RotationInput): RotationDecision {
  const reSaturated = input.cooldownsUsed >= 2;
  // Comparing what is left of each, rather than raw instants, keeps the one
  // time-shaped exception explicit: a cooldown that cannot finish inside the hold
  // protects nothing. A cooldown ending exactly at the hold end still fits.
  const cooldownRemainingMs = Math.max(0, input.cooldownEndsAt - input.now);
  const holdRemainingMs = Math.max(0, input.holdEndsAt - input.now);
  const cooldownOutlastsHold =
    input.supply === "saturated" && cooldownRemainingMs > holdRemainingMs;

  const dry = input.supply === "exhausted" || reSaturated || cooldownOutlastsHold;
  const below = input.leasable < input.rotateBelow;
  const condition =
    input.supply === "exhausted"
      ? "exhausted"
      : reSaturated
        ? "re-saturated"
        : cooldownOutlastsHold
          ? "cooldown outlasts hold"
          : input.supply;
  return {
    rotate: !input.draining && input.rotateBelow > 0 && dry && below,
    detail:
      `own Bucket ${condition}, ${input.leasable} leasable ` +
      `${below ? "under" : "at or above"} ${input.rotateBelow}`,
  };
}

/**
 * The threshold a Slot actually uses.
 *
 * The default is the configured `roots` — the shape the operator asked for, not
 * the size the forest has since grown to — clamped like the floor itself. An
 * explicit value is clamped to `0..1000`: `0` disables rotation, `1` rotates only
 * on an empty pool, and a value above the maximum forest rotates whenever the
 * Bucket is dry. A non-finite value (an unset or malformed override) falls back to
 * the default rather than behaving like `0`.
 */
export function rotateBelowFor(configured: number | undefined, roots: number): number {
  const fallback = Math.max(1, Math.min(roots, MAX_ROOTS));
  if (configured === undefined || !Number.isFinite(configured)) return fallback;
  return Math.max(0, Math.min(configured, ROTATE_BELOW_MAX));
}
