/**
 * The one set of numeric bounds the cockpit shows and enforces for start
 * defaults: roots, branch, hold minutes and max cycles.
 *
 * Mirrors the ranges in `src/pool/config.ts`. The server stays authoritative;
 * both the start popover's input limits and the config editor's descriptions
 * and client-side rejections read these values, so the three can never drift
 * apart. Rejection wording matches the server's own message exactly.
 */

export interface FieldBounds {
  readonly min: number;
  readonly max: number;
}

/**
 * The metered changes a fresh Bucket has in a day. Mirrors
 * `DAILY_ROOT_CHANGES` in `src/limits.ts`: a Slot's Roots cost one change each,
 * so the allowance — not the forest's growth ceiling — caps `roots`.
 */
const DAILY_ROOT_CHANGES = 10;

/** Validation order, matching `validatePoolConfig` in `src/pool/config.ts`. */
export const FIELD_ORDER = ["roots", "branch", "holdMinutes", "maxCycles"] as const;

export type BoundsField = (typeof FIELD_ORDER)[number];

export const FIELD_BOUNDS: Readonly<Record<BoundsField, FieldBounds>> = {
  roots: { min: 1, max: DAILY_ROOT_CHANGES },
  branch: { min: 1, max: 10 },
  holdMinutes: { min: 1, max: 180 },
  maxCycles: { min: 1, max: 500 },
};

/** The operator-facing description, for example `1–10`. */
export function boundsText(field: BoundsField): string {
  const { min, max } = FIELD_BOUNDS[field];
  return `${min}–${max}`;
}

/** Where the value came from, and therefore how the server names the field. */
export type BoundsScope = "defaults" | "params";

/** The server's exact range message for one field. */
export function boundsMessage(scope: BoundsScope, field: BoundsField): string {
  const { min, max } = FIELD_BOUNDS[field];
  return `${scope}.${field} must be an integer between ${min} and ${max}`;
}

/** The server's exact refusal for a roots value above the daily change allowance. */
export function rootsAllowanceMessage(scope: BoundsScope): string {
  return `${scope}.roots must not exceed the ${DAILY_ROOT_CHANGES} changes a bucket has per day`;
}

/**
 * The first out-of-range field's message, or `null` when every present value
 * is an integer inside its bounds. An absent value is skipped; `null` is a
 * value (an empty input) and is refused.
 */
export function boundsError(
  scope: BoundsScope,
  values: Partial<Record<BoundsField, number | null>>,
): string | null {
  for (const field of FIELD_ORDER) {
    const value = values[field];
    if (value === undefined) continue;
    const { min, max } = FIELD_BOUNDS[field];
    if (
      typeof value === "number" &&
      Number.isInteger(value) &&
      value > max &&
      field === "roots"
    ) {
      return rootsAllowanceMessage(scope);
    }
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < min ||
      value > max
    ) {
      return boundsMessage(scope, field);
    }
  }
  return null;
}
