/**
 * The pool config document: which slots exist and how a start should look.
 *
 * The document is stored in the Durable Object beside intent so inventory and
 * operator intent have one writer. It is a pure data shape with pure validators,
 * which keeps the ranges in one place for the config endpoint and, later, the
 * start popover.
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
  autoSpawnEnabledError,
  type EffectivePoolDefaults,
  type EffectiveSetting,
  type PoolConfig,
  type PoolDefaults,
  type ProxySettings,
  type SettingSource,
} from "@tuxpool/protocol";
import { DAILY_ROOT_CHANGES, MAX_BRANCH } from "../limits.ts";

export type { PoolConfig, PoolDefaults, ProxySettings };
export {
  DEFAULT_MAX_TOTAL_SLOTS,
  DEFAULT_REFILL_BUDGET,
  DEFAULT_RUNNER_MINUTES_CEILING,
  DEFAULT_RUNNER_MINUTES_RESERVE,
  MAX_TOTAL_SLOTS_MAX,
  MAX_TOTAL_SLOTS_MIN,
};

const SLOT_NAME_PATTERN = /^slot-[a-z0-9-]{1,24}$/;
export const MAX_SLOTS = 50;

/** The baseline inventory: two concurrent runners need no yield confidence. */
const DEFAULT_SLOTS = 2;

/** The pool every fresh Durable Object reports until the operator writes a config. */
export function defaultPoolConfig(updatedAt = 0): PoolConfig {
  return {
    slots: Array.from({ length: DEFAULT_SLOTS }, (_, index) => `slot-${index}`),
    defaults: {
      country: "US",
      roots: 10,
      branch: 2,
      holdMinutes: 30,
      maxCycles: 500,
      autoSpawnEnabled: DEFAULT_AUTO_SPAWN_ENABLED,
      maxTotalSlots: DEFAULT_MAX_TOTAL_SLOTS,
      vpnTunnelCap: DEFAULT_VPN_TUNNEL_CAP,
      runnerMinutesCeilingMinutes: DEFAULT_RUNNER_MINUTES_CEILING,
      runnerMinutesReserveMinutes: DEFAULT_RUNNER_MINUTES_RESERVE,
      refillBudget: DEFAULT_REFILL_BUDGET,
      allowPartiallySpentBucket: false,
      demandDrivenGrowth: false,
      branchFloor: 0,
    },
    proxies: { ...DEFAULT_PROXY_SETTINGS },
    updatedAt,
  };
}

const PROXY_NUMBER_FIELDS: ReadonlyArray<{
  field: keyof ProxySettings;
  min: number;
  max: number;
}> = [
  { field: "knownGoodTtlMs", min: PROXY_TIME_MS_MIN, max: PROXY_KNOWN_GOOD_TTL_MS_MAX },
  { field: "hardCooldownMs", min: PROXY_TIME_MS_MIN, max: PROXY_COOLDOWN_MS_MAX },
  { field: "softCooldownMs", min: PROXY_TIME_MS_MIN, max: PROXY_COOLDOWN_MS_MAX },
  { field: "runnerFailureCooldownMs", min: PROXY_TIME_MS_MIN, max: PROXY_COOLDOWN_MS_MAX },
  { field: "retentionMs", min: PROXY_TIME_MS_MIN, max: PROXY_RETENTION_MS_MAX },
  { field: "maxRecords", min: PROXY_MAX_RECORDS_MIN, max: PROXY_MAX_RECORDS_MAX },
];

/** Fill every missing proxy setting from the documented defaults. */
export function normalizeProxySettings(value: unknown): ProxySettings {
  const record =
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const settings: ProxySettings = { ...DEFAULT_PROXY_SETTINGS };
  for (const { field, min, max } of PROXY_NUMBER_FIELDS) {
    const raw = record[field];
    if (typeof raw === "number" && Number.isInteger(raw) && raw >= min && raw <= max) {
      settings[field] = raw;
    }
  }
  return settings;
}

/** One refusal for the proxies block, or `null` when absent or valid. */
function validateProxySettings(value: unknown): string | null {
  if (value === undefined) return null;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return "proxies must be an object";
  }
  const record = value as Record<string, unknown>;
  for (const { field, min, max } of PROXY_NUMBER_FIELDS) {
    if (record[field] === undefined) continue;
    const error = rangeError(`proxies.${field}`, record[field], min, max);
    if (error !== null) return error;
  }
  return null;
}

/** A document loaded from storage or returned by the API always carries proxies. */
export function withProxyDefaults(config: PoolConfig): PoolConfig {
  return { ...config, proxies: normalizeProxySettings(config.proxies) };
}

/** Fill the spawn-cap fields a document written before them never carried. */
export function withSpawnDefaults(defaults: PoolDefaults): PoolDefaults {
  return {
    ...defaults,
    autoSpawnEnabled: defaults.autoSpawnEnabled ?? DEFAULT_AUTO_SPAWN_ENABLED,
    maxTotalSlots: defaults.maxTotalSlots ?? DEFAULT_MAX_TOTAL_SLOTS,
    vpnTunnelCap: defaults.vpnTunnelCap ?? DEFAULT_VPN_TUNNEL_CAP,
    runnerMinutesCeilingMinutes:
      defaults.runnerMinutesCeilingMinutes ?? DEFAULT_RUNNER_MINUTES_CEILING,
    runnerMinutesReserveMinutes:
      defaults.runnerMinutesReserveMinutes ?? DEFAULT_RUNNER_MINUTES_RESERVE,
    refillBudget: defaults.refillBudget ?? DEFAULT_REFILL_BUDGET,
    allowPartiallySpentBucket: defaults.allowPartiallySpentBucket ?? false,
    demandDrivenGrowth: defaults.demandDrivenGrowth ?? false,
    branchFloor: defaults.branchFloor ?? 0,
  };
}

/**
 * The pre-spawn-caps default document, fingerprint and all: the one-slot
 * inventory with the original start defaults and none of the later fields.
 * A stored document matching it exactly was never deliberately shaped by an
 * operator, so loading it raises the inventory to the two-slot baseline.
 * Any other field, or any spawn-cap field (the version marker every later
 * write carries), marks the document operator-set and it loads unchanged.
 */
const LEGACY_DEFAULT_SLOTS: readonly string[] = ["slot-0"];
const LEGACY_DEFAULTS: PoolDefaults = {
  country: "US",
  roots: 10,
  branch: 10,
  holdMinutes: 30,
  maxCycles: 500,
};

/** Raise a stored legacy default document to the baseline; touch nothing else. */
export function migrateLegacyDefaultPoolConfig(config: PoolConfig): PoolConfig {
  const defaults = config.defaults;
  const rawDefaults = defaults as unknown as Record<string, unknown>;
  const isLegacyDefault =
    config.slots.length === LEGACY_DEFAULT_SLOTS.length &&
    config.slots.every((slot, index) => slot === LEGACY_DEFAULT_SLOTS[index]) &&
    defaults.country === LEGACY_DEFAULTS.country &&
    defaults.roots === LEGACY_DEFAULTS.roots &&
    defaults.branch === LEGACY_DEFAULTS.branch &&
    defaults.holdMinutes === LEGACY_DEFAULTS.holdMinutes &&
    defaults.maxCycles === LEGACY_DEFAULTS.maxCycles &&
    rawDefaults.maxConcurrentRunners === undefined &&
    defaults.autoSpawnEnabled === undefined &&
    defaults.maxTotalSlots === undefined &&
    defaults.vpnTunnelCap === undefined &&
    defaults.runnerMinutesCeilingMinutes === undefined &&
    defaults.runnerMinutesReserveMinutes === undefined &&
    defaults.refillBudget === undefined &&
    defaults.allowPartiallySpentBucket === undefined &&
    defaults.demandDrivenGrowth === undefined &&
    defaults.branchFloor === undefined &&
    config.proxies === undefined;
  if (!isLegacyDefault) return config;
  return {
    ...config,
    slots: Array.from({ length: DEFAULT_SLOTS }, (_, index) => `slot-${index}`),
    defaults: { ...defaults },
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
    autoSpawnEnabledError(fields.autoSpawnEnabled, { optional: true }) ??
    rangeError(
      "defaults.maxTotalSlots",
      fields.maxTotalSlots,
      MAX_TOTAL_SLOTS_MIN,
      MAX_TOTAL_SLOTS_MAX,
      true,
    ) ??
    rangeError(
      "defaults.vpnTunnelCap",
      fields.vpnTunnelCap,
      VPN_TUNNEL_CAP_MIN,
      VPN_TUNNEL_CAP_MAX,
      true,
    ) ??
    rangeError(
      "defaults.runnerMinutesCeilingMinutes",
      fields.runnerMinutesCeilingMinutes,
      1,
      RUNNER_MINUTES_CEILING_MAX,
      true,
    ) ??
    rangeError(
      "defaults.runnerMinutesReserveMinutes",
      fields.runnerMinutesReserveMinutes,
      1,
      RUNNER_MINUTES_RESERVE_MAX,
      true,
    ) ??
    rangeError("defaults.refillBudget", fields.refillBudget, 1, REFILL_BUDGET_MAX, true) ??
    booleanError("defaults.allowPartiallySpentBucket", fields.allowPartiallySpentBucket) ??
    booleanError("defaults.demandDrivenGrowth", fields.demandDrivenGrowth) ??
    rangeError("defaults.branchFloor", fields.branchFloor, 0, 1, true) ??
    validateProxySettings(config.proxies)
  );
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

/** Environment override variables for the three effective pool settings. */
export interface PoolSettingsEnv {
  TUXPOOL_AUTO_SPAWN_ENABLED?: string;
  TUXPOOL_AUTO_SPAWN_MAX_SLOTS?: string;
  TUXPOOL_VPN_TUNNEL_CAP?: string;
}

export function readEnvBoolean(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const value = raw.trim().toLowerCase();
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return undefined;
}

export function readEnvInteger(
  raw: string | undefined,
  min: number,
  max: number,
): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

/** Read one dispatch-provenance env value, or fall back to the local env default. */
export function readSettingSource(
  raw: string | undefined,
  fallback: SettingSource,
): SettingSource {
  const value = raw?.trim();
  return value === "config" || value === "environment" || value === "default"
    ? value
    : fallback;
}

function effectiveSetting<T>(
  envValue: T | undefined,
  configuredValue: T | undefined,
  fallback: T,
  baseSource: SettingSource,
): EffectiveSetting<T> {
  if (envValue !== undefined) return { value: envValue, source: "environment" };
  if (configuredValue !== undefined) return { value: configuredValue, source: baseSource };
  return { value: fallback, source: "default" };
}

/**
 * Resolve the effective auto-spawn, total-slot ceiling and tunnel-cap settings:
 * a valid environment override wins, then the stored config, then the default.
 * A missing stored config or a legacy document without a field reports the
 * default source rather than config.
 */
export function resolveEffectiveDefaults(
  config: PoolConfig | null,
  env: PoolSettingsEnv = {},
): EffectivePoolDefaults {
  const defaults = config?.defaults;
  const baseSource: SettingSource = config === null ? "default" : "config";
  return {
    autoSpawnEnabled: effectiveSetting(
      readEnvBoolean(env.TUXPOOL_AUTO_SPAWN_ENABLED),
      defaults?.autoSpawnEnabled,
      DEFAULT_AUTO_SPAWN_ENABLED,
      baseSource,
    ),
    maxTotalSlots: effectiveSetting(
      readEnvInteger(env.TUXPOOL_AUTO_SPAWN_MAX_SLOTS, MAX_TOTAL_SLOTS_MIN, MAX_TOTAL_SLOTS_MAX),
      defaults?.maxTotalSlots,
      DEFAULT_MAX_TOTAL_SLOTS,
      baseSource,
    ),
    vpnTunnelCap: effectiveSetting(
      readEnvInteger(env.TUXPOOL_VPN_TUNNEL_CAP, VPN_TUNNEL_CAP_MIN, VPN_TUNNEL_CAP_MAX),
      defaults?.vpnTunnelCap,
      DEFAULT_VPN_TUNNEL_CAP,
      baseSource,
    ),
  };
}

/**
 * The workflow input for a slot: declared `slot-<name>` strips its prefix,
 * while an ephemeral `auto-<n>` name rides unchanged.
 */
export function workflowSlotName(slot: string): string {
  return slot.startsWith("slot-") ? slot.slice("slot-".length) : slot;
}

/** The workflow inputs a start should send, with config defaults filling any gap. */
export function buildDispatchInputs(
  slot: string,
  arg: string | null,
  params: { roots?: number; branch?: number; holdMinutes?: number; maxCycles?: number } | null,
  defaults: PoolDefaults,
  effective: EffectivePoolDefaults = resolveEffectiveDefaults({
    slots: [],
    defaults,
    updatedAt: 0,
  }),
): Record<string, string> {
  return {
    slot: workflowSlotName(slot),
    country: arg ?? defaults.country,
    roots: String(params?.roots ?? defaults.roots),
    branch: String(params?.branch ?? defaults.branch),
    holdMinutes: String(params?.holdMinutes ?? defaults.holdMinutes),
    maxCycles: String(params?.maxCycles ?? defaults.maxCycles),
    refillBudget: String(defaults.refillBudget ?? DEFAULT_REFILL_BUDGET),
    allowPartiallySpentBucket: String(defaults.allowPartiallySpentBucket ?? false),
    demandDrivenGrowth: String(defaults.demandDrivenGrowth ?? false),
    branchFloor: String(defaults.branchFloor ?? 0),
    autoSpawnEnabled: String(effective.autoSpawnEnabled.value),
    maxTotalSlots: String(effective.maxTotalSlots.value),
    vpnTunnelCap: String(effective.vpnTunnelCap.value),
    autoSpawnEnabledSource: effective.autoSpawnEnabled.source,
    maxTotalSlotsSource: effective.maxTotalSlots.source,
    vpnTunnelCapSource: effective.vpnTunnelCap.source,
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

/** One message for an optional boolean field, or `null` when absent/valid. */
function booleanError(label: string, value: unknown): string | null {
  if (value === undefined) return null;
  return typeof value === "boolean" ? null : `${label} must be a boolean`;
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
