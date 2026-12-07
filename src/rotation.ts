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
 * knowledge. Time-shaped rules (a cooldown that outlasts the hold, re-saturation
 * after a used cooldown) belong to the supply tracker and are added by passing
 * more of its state in; the threshold and drain rules here do not change for them.
 *
 * `dry` is deliberately only `exhausted`. A `saturated` Bucket is in its cooldown
 * and gets its second chance; an unmetered Bucket has a null ledger, so its ledger
 * can never mark it exhausted, and it holds.
 */
import { MAX_ROOTS } from "./limits.ts";
import type { SupplyState } from "./supply.ts";

/** The widest explicit threshold accepted; above the maximum forest it means "always rotate when dry". */
const ROTATE_BELOW_MAX = 1000;

export interface RotationInput {
  /** The runner's own Bucket: `filling`, `saturated` or `exhausted`. */
  supply: SupplyState;
  /** Exits a consumer can be handed right now. */
  leasable: number;
  /** The pool size below which a dry Bucket ends the Cycle. */
  rotateBelow: number;
  /** Drain finishes its hold: it is never silently converted into a recycle. */
  draining: boolean;
}

export interface RotationDecision {
  rotate: boolean;
  /** Names the Bucket condition, the leasable count and the threshold. */
  detail: string;
}

export function decideRotation(input: RotationInput): RotationDecision {
  const dry = input.supply === "exhausted";
  const below = input.leasable < input.rotateBelow;
  return {
    rotate: !input.draining && input.rotateBelow > 0 && dry && below,
    detail:
      `own Bucket ${input.supply}, ${input.leasable} leasable ` +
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
