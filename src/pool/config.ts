/**
 * The pool config document: which slots exist and how a start should look.
 *
 * The document is stored in the Durable Object beside intent so inventory and
 * operator intent have one writer. It is a pure data shape with pure validators,
 * which keeps the ranges in one place for the config endpoint and, later, the
 * start popover.
 */

export interface PoolDefaults {
  /** ISO-2 country code, or `any`. */
  country: string;
  roots: number;
  branch: number;
  holdMinutes: number;
  maxCycles: number;
}

export interface PoolConfig {
  /** Ordered inventory; the supervisor fills exactly these slots. */
  slots: string[];
  defaults: PoolDefaults;
  /** Server-set when the document is written; `0` means the defaults were never stored. */
  updatedAt: number;
}

export const SLOT_NAME_PATTERN = /^slot-[a-z0-9-]{1,24}$/;
export const MAX_SLOTS = 50;

const DEFAULT_SLOTS = 10;

/** The pool every fresh Durable Object reports until the operator writes a config. */
export function defaultPoolConfig(updatedAt = 0): PoolConfig {
  return {
    slots: Array.from({ length: DEFAULT_SLOTS }, (_, index) => `slot-${index}`),
    defaults: {
      country: "US",
      roots: 10,
      branch: 5,
      holdMinutes: 60,
      maxCycles: 50,
    },
    updatedAt,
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

  const country = fields.country;
  if (typeof country !== "string" || (country !== "any" && !/^[A-Za-z]{2}$/.test(country))) {
    return 'defaults.country must be "any" or a two-letter code';
  }
  const range =
    (field: string, value: unknown, min: number, max: number): string | null =>
      typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
        ? null
        : `defaults.${field} must be an integer between ${min} and ${max}`;

  return (
    range("roots", fields.roots, 1, 20) ??
    range("branch", fields.branch, 1, 10) ??
    range("holdMinutes", fields.holdMinutes, 1, 180) ??
    range("maxCycles", fields.maxCycles, 1, 500)
  );
}

/**
 * Start parameters for one slot: every field is optional, and a present one uses
 * the same range as the pool default it replaces.
 */
export function validateStartParams(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return "params must be an object";
  const params = value as Record<string, unknown>;

  if (params.country !== undefined) {
    const country = params.country;
    if (typeof country !== "string" || (country !== "any" && !/^[A-Za-z]{2}$/.test(country))) {
      return 'params.country must be "any" or a two-letter code';
    }
  }

  const range =
    (field: string, min: number, max: number): string | null => {
      const fieldValue = params[field];
      if (fieldValue === undefined) return null;
      return typeof fieldValue === "number" &&
        Number.isInteger(fieldValue) &&
        fieldValue >= min &&
        fieldValue <= max
        ? null
        : `params.${field} must be an integer between ${min} and ${max}`;
    };

  return (
    range("roots", 1, 20) ??
    range("branch", 1, 10) ??
    range("holdMinutes", 1, 180) ??
    range("maxCycles", 1, 500)
  );
}
