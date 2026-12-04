/**
 * Presentation and request decisions for the config editor.
 *
 * Every save is a complete replacement of the pool document, so the slots and
 * the start defaults always travel together. Kept out of the component so the
 * words the operator reads — and the fact that a refused edit writes nothing —
 * are cheap to test without a browser. The server stays authoritative: these
 * checks mirror its messages so a typo is answered immediately, and any edit
 * that passes them is still validated again by `PUT /v1/config`.
 */

import type { PoolConfig } from "@tuxpool/protocol";
import { boundsError } from "./validation-bounds.ts";

export const MAX_SLOTS = 50;

/** Mirrors `SLOT_NAME_PATTERN` in `src/pool/config.ts`. */
const SLOT_NAME_PATTERN = /^slot-[a-z0-9-]{1,24}$/;

export interface DefaultsDraft {
  country: string;
  roots: number | null;
  branch: number | null;
  holdMinutes: number | null;
  maxCycles: number | null;
}

/** The body of `PUT /v1/config`; the server owns `updatedAt`. */
export interface ConfigWrite {
  slots: string[];
  defaults: DefaultsDraft;
}

export type SlotChange =
  | { ok: true; write: ConfigWrite }
  | { ok: false; message: string };

/** A complete replacement body with the draft defaults as they stand. */
export function configWrite(
  config: PoolConfig,
  defaults: DefaultsDraft,
): ConfigWrite {
  return {
    slots: [...config.slots],
    defaults: {
      country: defaults.country,
      roots: defaults.roots,
      branch: defaults.branch,
      holdMinutes: defaults.holdMinutes,
      maxCycles: defaults.maxCycles,
    },
  };
}

/**
 * The first out-of-range default, in the server's own words, or `null` when
 * every numeric field is storable. This mirrors `validatePoolConfig` so a typo
 * is answered immediately instead of on the round trip.
 */
export function defaultsError(defaults: DefaultsDraft): string | null {
  return boundsError("defaults", defaults);
}

/**
 * Append one slot to the inventory. Refusals use the server's wording so the
 * operator sees one vocabulary whichever layer caught the typo.
 */
export function addSlot(
  config: PoolConfig,
  defaults: DefaultsDraft,
  rawName: string,
): SlotChange {
  const name = rawName.trim();

  if (!SLOT_NAME_PATTERN.test(name)) {
    return {
      ok: false,
      message: `invalid slot name "${name}": must match slot-[a-z0-9-]{1,24}`,
    };
  }
  if (config.slots.includes(name)) {
    return { ok: false, message: `duplicate slot name "${name}"` };
  }
  if (config.slots.length >= MAX_SLOTS) {
    return {
      ok: false,
      message: `slots must hold at most ${MAX_SLOTS} entries`,
    };
  }

  return {
    ok: true,
    write: {
      ...configWrite(config, defaults),
      slots: [...config.slots, name],
    },
  };
}

/**
 * Drop one slot from the inventory. The server keeps the stopped intent and
 * stops a connected runner; this body only removes the name.
 */
export function removeSlot(
  config: PoolConfig,
  defaults: DefaultsDraft,
  slot: string,
): ConfigWrite {
  return {
    ...configWrite(config, defaults),
    slots: config.slots.filter(name => name !== slot),
  };
}

/** The defaults as an editable draft. */
export function defaultsDraft(config: PoolConfig): DefaultsDraft {
  return {
    country: config.defaults.country,
    roots: config.defaults.roots,
    branch: config.defaults.branch,
    holdMinutes: config.defaults.holdMinutes,
    maxCycles: config.defaults.maxCycles,
  };
}
