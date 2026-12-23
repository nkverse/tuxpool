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

import {
  DEFAULT_AUTO_SPAWN_ENABLED,
  DEFAULT_MAX_TOTAL_SLOTS,
  DEFAULT_PROXY_SETTINGS,
  DEFAULT_REFILL_BUDGET,
  DEFAULT_RUNNER_MINUTES_CEILING,
  DEFAULT_RUNNER_MINUTES_RESERVE,
  DEFAULT_VPN_TUNNEL_CAP,
  MAX_TOTAL_SLOTS_MAX,
  MAX_TOTAL_SLOTS_MIN,
  PROXY_COOLDOWN_MS_MAX,
  PROXY_KNOWN_GOOD_TTL_MS_MAX,
  PROXY_MAX_RECORDS_MAX,
  PROXY_MAX_RECORDS_MIN,
  PROXY_RETENTION_MS_MAX,
  PROXY_TIME_MS_MIN,
  REFILL_BUDGET_MAX,
  RUNNER_MINUTES_CEILING_MAX,
  RUNNER_MINUTES_RESERVE_MAX,
  VPN_TUNNEL_CAP_MAX,
  VPN_TUNNEL_CAP_MIN,
  type PoolConfig,
  type ProxySettings,
} from "@tuxpool/protocol";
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
  autoSpawnEnabled: boolean;
  maxTotalSlots: number | null;
  vpnTunnelCap: number | null;
  runnerMinutesCeilingMinutes: number | null;
  runnerMinutesReserveMinutes: number | null;
  refillBudget: number | null;
}

/** The spawn-policy caps the editor owns beyond the start defaults. */
export type SpawnCapField =
  | "maxTotalSlots"
  | "vpnTunnelCap"
  | "runnerMinutesCeilingMinutes"
  | "runnerMinutesReserveMinutes"
  | "refillBudget";

const SPAWN_CAP_FIELDS: readonly SpawnCapField[] = [
  "maxTotalSlots",
  "vpnTunnelCap",
  "runnerMinutesCeilingMinutes",
  "runnerMinutesReserveMinutes",
  "refillBudget",
];

const SPAWN_CAP_BOUNDS: Record<SpawnCapField, { min: number; max: number }> = {
  maxTotalSlots: { min: MAX_TOTAL_SLOTS_MIN, max: MAX_TOTAL_SLOTS_MAX },
  vpnTunnelCap: { min: VPN_TUNNEL_CAP_MIN, max: VPN_TUNNEL_CAP_MAX },
  runnerMinutesCeilingMinutes: { min: 1, max: RUNNER_MINUTES_CEILING_MAX },
  runnerMinutesReserveMinutes: { min: 1, max: RUNNER_MINUTES_RESERVE_MAX },
  refillBudget: { min: 1, max: REFILL_BUDGET_MAX },
};

/** The operator-facing range for one spawn cap, for example `1–5`. */
export function spawnCapBoundsText(field: SpawnCapField): string {
  const { min, max } = SPAWN_CAP_BOUNDS[field];
  return `${min}–${max}`;
}

/** One spawn cap's refusal in the server's own words, or `null` when storable. */
export function spawnCapFieldError(field: SpawnCapField, value: number | null): string | null {
  const { min, max } = SPAWN_CAP_BOUNDS[field];
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
    ? null
    : `defaults.${field} must be an integer between ${min} and ${max}`;
}

/** The first out-of-range spawn cap, in field order, or `null`. */
function spawnCapsError(defaults: DefaultsDraft): string | null {
  for (const field of SPAWN_CAP_FIELDS) {
    const error = spawnCapFieldError(field, defaults[field]);
    if (error !== null) return error;
  }
  return null;
}

export type ProxyField = keyof ProxySettings;

export interface ProxySettingsDraft {
  knownGoodTtlMs: number | null;
  hardCooldownMs: number | null;
  softCooldownMs: number | null;
  runnerFailureCooldownMs: number | null;
  retentionMs: number | null;
  maxRecords: number | null;
}

export const PROXY_FIELD_ORDER: readonly ProxyField[] = [
  "knownGoodTtlMs",
  "hardCooldownMs",
  "softCooldownMs",
  "runnerFailureCooldownMs",
  "retentionMs",
  "maxRecords",
];

export const PROXY_FIELD_BOUNDS: Readonly<Record<ProxyField, { min: number; max: number }>> = {
  knownGoodTtlMs: { min: PROXY_TIME_MS_MIN, max: PROXY_KNOWN_GOOD_TTL_MS_MAX },
  hardCooldownMs: { min: PROXY_TIME_MS_MIN, max: PROXY_COOLDOWN_MS_MAX },
  softCooldownMs: { min: PROXY_TIME_MS_MIN, max: PROXY_COOLDOWN_MS_MAX },
  runnerFailureCooldownMs: { min: PROXY_TIME_MS_MIN, max: PROXY_COOLDOWN_MS_MAX },
  retentionMs: { min: PROXY_TIME_MS_MIN, max: PROXY_RETENTION_MS_MAX },
  maxRecords: { min: PROXY_MAX_RECORDS_MIN, max: PROXY_MAX_RECORDS_MAX },
};

/** Operator-facing range for one proxy health field. */
export function proxyBoundsText(field: ProxyField): string {
  const { min, max } = PROXY_FIELD_BOUNDS[field];
  return `${min}–${max}`;
}

/** The server's exact refusal for one proxy health field, or `null` when storable. */
export function proxyFieldError(field: ProxyField, value: number | null): string | null {
  const { min, max } = PROXY_FIELD_BOUNDS[field];
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
    ? null
    : `proxies.${field} must be an integer between ${min} and ${max}`;
}

/** The first invalid proxy health field in field order, or `null`. */
export function proxySettingsError(draft: ProxySettingsDraft): string | null {
  for (const field of PROXY_FIELD_ORDER) {
    const error = proxyFieldError(field, draft[field]);
    if (error !== null) return error;
  }
  return null;
}

/** The proxy health settings as an editable draft; legacy configs fill defaults. */
export function proxySettingsDraft(config: PoolConfig): ProxySettingsDraft {
  const settings = config.proxies ?? DEFAULT_PROXY_SETTINGS;
  return {
    knownGoodTtlMs: settings.knownGoodTtlMs,
    hardCooldownMs: settings.hardCooldownMs,
    softCooldownMs: settings.softCooldownMs,
    runnerFailureCooldownMs: settings.runnerFailureCooldownMs,
    retentionMs: settings.retentionMs,
    maxRecords: settings.maxRecords,
  };
}

/** The body of `PUT /v1/config`; the server owns `updatedAt`. */
export interface ConfigWrite {
  slots: string[];
  defaults: DefaultsDraft;
  proxies: ProxySettingsDraft;
}

/**
 * A complete replacement body with the draft defaults and proxy settings as
 * they stand.
 */
export function configWrite(
  config: PoolConfig,
  defaults: DefaultsDraft,
  proxies: ProxySettingsDraft = proxySettingsDraft(config),
): ConfigWrite {
  return {
    slots: [...config.slots],
    defaults: {
      country: defaults.country,
      roots: defaults.roots,
      branch: defaults.branch,
      holdMinutes: defaults.holdMinutes,
      maxCycles: defaults.maxCycles,
      autoSpawnEnabled: defaults.autoSpawnEnabled,
      maxTotalSlots: defaults.maxTotalSlots,
      vpnTunnelCap: defaults.vpnTunnelCap,
      runnerMinutesCeilingMinutes: defaults.runnerMinutesCeilingMinutes,
      runnerMinutesReserveMinutes: defaults.runnerMinutesReserveMinutes,
      refillBudget: defaults.refillBudget,
    },
    proxies: {
      knownGoodTtlMs: proxies.knownGoodTtlMs,
      hardCooldownMs: proxies.hardCooldownMs,
      softCooldownMs: proxies.softCooldownMs,
      runnerFailureCooldownMs: proxies.runnerFailureCooldownMs,
      retentionMs: proxies.retentionMs,
      maxRecords: proxies.maxRecords,
    },
  };
}

/**
 * The first out-of-range default, in the server's own words, or `null` when
 * every numeric field is storable. This mirrors `validatePoolConfig` so a typo
 * is answered immediately instead of on the round trip.
 */
export function defaultsError(defaults: DefaultsDraft): string | null {
  if (typeof defaults.autoSpawnEnabled !== "boolean") {
    return "defaults.autoSpawnEnabled must be a boolean";
  }
  return boundsError("defaults", defaults) ?? spawnCapsError(defaults);
}

export type SlotChange =
  | { ok: true; write: ConfigWrite }
  | { ok: false; message: string };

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

/** Confirmation text for permanent Slot removal, including Runner stop and run cancel. */
export function removeSlotConfirmation(slot: string): string {
  return `Removing ${slot} permanently removes it from inventory and its Snapshot row disappears. An attached Runner is stopped and its queued or running GitHub workflow run is cancelled. Add it back and start it to bring it up again.`;
}

/** Success toast for permanent Slot removal. */
export function removeSlotToast(slot: string): string {
  return `${slot} removed permanently. Its Snapshot row is gone, an attached Runner is stopped, and its workflow run is cancelled.`;
}

/**
 * Drop one slot from the inventory. The server hard-deletes the Slot, stops
 * an attached Runner and cancels its workflow run; this body only removes the
 * name from the complete replacement document.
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

/** The defaults as an editable draft; spawn caps a legacy document never carried are filled. */
export function defaultsDraft(config: PoolConfig): DefaultsDraft {
  return {
    country: config.defaults.country,
    roots: config.defaults.roots,
    branch: config.defaults.branch,
    holdMinutes: config.defaults.holdMinutes,
    maxCycles: config.defaults.maxCycles,
    autoSpawnEnabled: config.defaults.autoSpawnEnabled ?? DEFAULT_AUTO_SPAWN_ENABLED,
    maxTotalSlots: config.defaults.maxTotalSlots ?? DEFAULT_MAX_TOTAL_SLOTS,
    vpnTunnelCap: config.defaults.vpnTunnelCap ?? DEFAULT_VPN_TUNNEL_CAP,
    runnerMinutesCeilingMinutes:
      config.defaults.runnerMinutesCeilingMinutes ?? DEFAULT_RUNNER_MINUTES_CEILING,
    runnerMinutesReserveMinutes:
      config.defaults.runnerMinutesReserveMinutes ?? DEFAULT_RUNNER_MINUTES_RESERVE,
    refillBudget: config.defaults.refillBudget ?? DEFAULT_REFILL_BUDGET,
  };
}
