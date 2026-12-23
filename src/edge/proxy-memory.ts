/**
 * Credential-free proxy identity and health memory for the Pool.
 *
 * Records are keyed by `protocol:host:port`. Credentials, when present, live
 * only inside the Durable Object's stored record and are returned only to the
 * authenticated sweep endpoint; snapshots, summaries and logs never see them.
 */
import {
  EXIT_SOURCES,
  exitIdentity,
  exitProxyKey,
  isExitSource,
  isValidProxyHost,
  parseExitIdentity,
  type ExitRecord,
  type ExitSource,
  type ExitSourceSummary,
  type ProxyCandidateRecord,
  type ProxyHealthSummary,
  type ProxyProtocol,
  type ProxyRecordView,
  type ProxySettings,
  type ProxyStatus,
  type ProxyVerdict,
} from "@tuxpool/protocol";

/** Completed lifetime sums kept per Exit source across Cycle boundaries. */
interface ExitLifetimeCounter {
  sumMs: number;
  samples: number;
}

export type ExitLifetimeEvidence = Record<ExitSource, ExitLifetimeCounter>;

/** One Exit's born and died timestamps, retained across Cycle boundaries. */
interface ExitLifetimeRecord {
  identity: string;
  source: ExitSource;
  ip: string;
  port: number;
  bornAt: number;
  diedAt: number | null;
}

export type ExitLifetimeRecords = Record<string, ExitLifetimeRecord>;

const MAX_EXIT_LIFETIME_RECORDS = 1_000;

export function emptyExitLifetimeRecords(): ExitLifetimeRecords {
  return {};
}

export function emptyExitLifetimeEvidence(): ExitLifetimeEvidence {
  return {
    tuxler: { sumMs: 0, samples: 0 },
    "p2p-residential": { sumMs: 0, samples: 0 },
    vpngate: { sumMs: 0, samples: 0 },
  };
}

/** Load completed lifetime evidence, defaulting legacy or malformed entries to zero. */
export function readExitLifetimeEvidence(value: unknown): ExitLifetimeEvidence {
  const evidence = emptyExitLifetimeEvidence();
  if (value === null || typeof value !== "object" || Array.isArray(value)) return evidence;
  const raw = value as Record<string, unknown>;
  for (const source of EXIT_SOURCES) {
    const entry = raw[source];
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
    const fields = entry as Record<string, unknown>;
    const sumMs = finiteNumber(fields.sumMs);
    const samples = finiteNumber(fields.samples);
    if (sumMs !== null && sumMs >= 0) {
      evidence[source].sumMs = sumMs;
    }
    if (samples !== null && samples >= 0) {
      evidence[source].samples = Math.floor(samples);
    }
  }
  return evidence;
}

/** Record one completed Exit lifetime; a clock skew clamps the duration at zero. */
export function recordExitLifetime(
  evidence: ExitLifetimeEvidence,
  source: ExitSource,
  bornAt: number,
  diedAt: number,
): void {
  const duration = Math.max(0, diedAt - bornAt);
  evidence[source].sumMs += duration;
  evidence[source].samples += 1;
}

/** Keep the most recently active Exit timestamp records, bounded in storage. */
function trimExitLifetimeRecords(records: ExitLifetimeRecords): void {
  const entries = Object.values(records);
  if (entries.length <= MAX_EXIT_LIFETIME_RECORDS) return;
  entries.sort(
    (left, right) =>
      (right.diedAt ?? right.bornAt) - (left.diedAt ?? left.bornAt) ||
      right.bornAt - left.bornAt ||
      left.identity.localeCompare(right.identity),
  );
  for (const record of entries.slice(MAX_EXIT_LIFETIME_RECORDS)) {
    delete records[record.identity];
  }
}

/** Load persistent per-Exit born/died timestamps; malformed or legacy entries are dropped. */
export function readExitLifetimeRecords(value: unknown): ExitLifetimeRecords {
  const records: ExitLifetimeRecords = {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) return records;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    if (entry.identity !== key || typeof entry.identity !== "string" || entry.identity === "") {
      continue;
    }
    if (!isExitSource(entry.source)) continue;
    if (typeof entry.ip !== "string" || entry.ip === "") continue;
    const port = finiteNumber(entry.port);
    const bornAt = finiteNumber(entry.bornAt);
    if (port === null || !Number.isInteger(port) || port < 1 || port > 65_535) continue;
    if (bornAt === null) continue;
    const diedAt = entry.diedAt === null ? null : finiteNumber(entry.diedAt);
    if (entry.diedAt !== null && diedAt === null) continue;
    records[key] = {
      identity: key,
      source: entry.source,
      ip: entry.ip,
      port,
      bornAt,
      diedAt,
    };
  }
  trimExitLifetimeRecords(records);
  return records;
}

function ensureExitLifetimeRecord(
  records: ExitLifetimeRecords,
  exit: Pick<ExitRecord, "ip" | "port" | "source" | "protocol" | "host"> & {
    firstSeen?: number;
  },
  fallbackBornAt: number,
): ExitLifetimeRecord {
  const identity = exitIdentity(exit);
  const existing = records[identity];
  if (existing !== undefined) return existing;
  const record: ExitLifetimeRecord = {
    identity,
    source: isExitSource(exit.source) ? exit.source : "tuxler",
    ip: exit.ip,
    port: exit.port,
    bornAt: typeof exit.firstSeen === "number" ? exit.firstSeen : fallbackBornAt,
    diedAt: null,
  };
  records[identity] = record;
  trimExitLifetimeRecords(records);
  return record;
}

/** Record the born timestamp for any Exit source; returns its stored identity key. */
export function noteExitLifetimeBorn(
  records: ExitLifetimeRecords,
  exit: Pick<ExitRecord, "ip" | "port" | "source" | "protocol" | "host"> & {
    firstSeen?: number;
  },
  bornAt: number,
): string {
  const record = ensureExitLifetimeRecord(records, exit, bornAt);
  record.source = isExitSource(exit.source) ? exit.source : "tuxler";
  record.ip = exit.ip;
  record.port = exit.port;
  record.bornAt = bornAt;
  record.diedAt = null;
  return record.identity;
}

/** Record the died timestamp for any Exit source; returns its stored identity key. */
export function noteExitLifetimeDied(
  records: ExitLifetimeRecords,
  exit: Pick<ExitRecord, "ip" | "port" | "source" | "protocol" | "host"> & {
    firstSeen?: number;
  },
  diedAt: number,
): string {
  const record = ensureExitLifetimeRecord(records, exit, diedAt);
  record.diedAt = diedAt;
  return record.identity;
}

/** Per-source live counts and average observed lifetime from current Exits and evidence. */
export function exitSourceSummaries(
  evidence: ExitLifetimeEvidence,
  liveExits: ReadonlyArray<
    Pick<ExitRecord, "source"> & { live?: unknown } | { source?: unknown; live?: unknown }
  >,
): Record<ExitSource, ExitSourceSummary> {
  const live: Record<ExitSource, number> = { tuxler: 0, "p2p-residential": 0, vpngate: 0 };
  for (const exit of liveExits) {
    if ("live" in exit && exit.live === false) continue;
    const source: ExitSource = isExitSource(exit.source) ? exit.source : "tuxler";
    live[source] += 1;
  }
  const summary = {} as Record<ExitSource, ExitSourceSummary>;
  for (const source of EXIT_SOURCES) {
    const counter = evidence[source];
    summary[source] = {
      live: live[source],
      averageLifetimeMs:
        counter.samples > 0 ? Math.round(counter.sumMs / counter.samples) : null,
      lifetimeSamples: counter.samples,
    };
  }
  return summary;
}

function normaliseBySource(
  bySource?: Partial<Record<ExitSource, ExitSourceSummary>>,
): Record<ExitSource, ExitSourceSummary> {
  const summary = {} as Record<ExitSource, ExitSourceSummary>;
  for (const source of EXIT_SOURCES) {
    const entry = bySource?.[source];
    summary[source] = {
      live:
        entry !== undefined && typeof entry.live === "number" && Number.isFinite(entry.live)
          ? Math.max(0, Math.floor(entry.live))
          : 0,
      averageLifetimeMs:
        entry !== undefined &&
        typeof entry.averageLifetimeMs === "number" &&
        Number.isFinite(entry.averageLifetimeMs) &&
        entry.averageLifetimeMs >= 0
          ? entry.averageLifetimeMs
          : null,
      lifetimeSamples:
        entry !== undefined &&
        typeof entry.lifetimeSamples === "number" &&
        Number.isFinite(entry.lifetimeSamples)
          ? Math.max(0, Math.floor(entry.lifetimeSamples))
          : 0,
    };
  }
  return summary;
}

const PROXY_VERDICTS: readonly ProxyVerdict[] = [
  "unbanned",
  "banned",
  "spent",
  "excluded",
  "mismatch",
  "slow",
  "no-verdict",
  "error",
];

export interface StoredProxyRecord {
  key: string;
  /** Feed or verdict attribution; not the Exit source vocabulary. */
  source: string | null;
  /** The Exit source this proxy was observed as, or null. */
  exitSource: ExitSource | null;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string;
  password?: string;
  country: string | null;
  asnOrg: string | null;
  asnClass: "consumer" | "hosting" | "unclassifiable" | null;
  uptimePct: number | null;
  rttMs: number | null;
  lastSuccessAt: number | null;
  lastFailureReason: string | null;
  lastVerdict: string | null;
  lastSeen: number;
  cooldownUntil: number | null;
  /** Epoch ms this proxy was observed as a held Exit; null when never one. */
  bornAt: number | null;
  /** Epoch ms its last held Exit lifetime ended; null while held or never one. */
  diedAt: number | null;
}

export interface ProxyVerdictInput {
  key: string;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  verdict: ProxyVerdict;
  username?: string;
  password?: string;
  source?: string | null;
  exitSource?: ExitSource | null;
  country?: string | null;
  asnOrg?: string | null;
  asnClass?: "consumer" | "hosting" | "unclassifiable" | null;
  uptimePct?: number | null;
  rttMs?: number | null;
}

function boundedString(value: unknown, max = 160): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed.slice(0, max);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseProtocol(value: unknown): ProxyProtocol | null {
  if (typeof value !== "string") return null;
  const lower = value.trim().toLowerCase();
  if (lower === "socks5" || lower === "socks5h") return "socks5";
  if (lower === "http" || lower === "https") return "http";
  return null;
}

/** Build the credential-free key `protocol:host:port`. */
function makeProxyKey(
  protocol: ProxyProtocol,
  host: string,
  port: number,
): string {
  return `${protocol}:${host}:${port}`;
}

/** Parse a credential-free key, rejecting any credential-looking text. */
export function parseProxyKey(
  key: string,
): { protocol: ProxyProtocol; host: string; port: number } | null {
  const trimmed = key.trim();
  if (trimmed === "" || /[\s/@\\]/.test(trimmed)) return null;
  const first = trimmed.indexOf(":");
  const last = trimmed.lastIndexOf(":");
  if (first === -1 || last <= first) return null;
  const protocol = parseProtocol(trimmed.slice(0, first));
  const host = trimmed.slice(first + 1, last);
  const portText = trimmed.slice(last + 1);
  if (protocol === null || !isValidProxyHost(host)) return null;
  if (!/^\d+$/.test(portText)) return null;
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  return { protocol, host, port };
}

/** Parse a VPN Gate hostname memory key `vpngate:<HostName>`, or null. */
function parseVpngateKey(key: string): { host: string } | null {
  const parsed = parseExitIdentity(key.trim());
  return parsed !== null && parsed.source === "vpngate" ? { host: parsed.host } : null;
}

/**
 * Proxy memory stores ordinary proxy keys as `protocol:host:port`, and VPN Gate
 * node identities as `vpngate:<HostName>` so a local tunnel port never splits a
 * node's lifetime, verdict or registration history.
 */
function parseMemoryKey(
  key: string,
): { key: string; protocol: ProxyProtocol; host: string; port: number; vpngate: boolean } | null {
  const trimmed = key.trim();
  const vpngate = parseVpngateKey(trimmed);
  if (vpngate !== null) {
    return {
      key: `vpngate:${vpngate.host}`,
      protocol: "socks5",
      host: vpngate.host,
      port: 0,
      vpngate: true,
    };
  }
  const parts = parseProxyKey(trimmed);
  if (parts === null) return null;
  return { ...parts, key: makeProxyKey(parts.protocol, parts.host, parts.port), vpngate: false };
}

function isVpngateRecord(record: Pick<StoredProxyRecord, "key" | "exitSource">): boolean {
  return record.exitSource === "vpngate" || parseVpngateKey(record.key) !== null;
}

function readVerdict(value: unknown): ProxyVerdict | null {
  return typeof value === "string" && (PROXY_VERDICTS as readonly string[]).includes(value)
    ? (value as ProxyVerdict)
    : null;
}

function readAsnClass(value: unknown): ProxyVerdictInput["asnClass"] {
  return value === "consumer" || value === "hosting" || value === "unclassifiable"
    ? value
    : null;
}

/** Normalize one verdict report; malformed keys or unknown verdicts are skipped. */
export function parseProxyVerdict(value: unknown): ProxyVerdictInput | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const verdict = readVerdict(raw.verdict);
  if (verdict === null) return null;

  const rawKey = typeof raw.key === "string" ? raw.key.trim() : "";
  const vpngate = rawKey === "" ? null : parseVpngateKey(rawKey);
  let parts: { protocol: ProxyProtocol; host: string; port: number } | null = null;
  let key: string | null = null;
  if (vpngate !== null) {
    const rawPort = typeof raw.port === "number" ? raw.port : Number(raw.port);
    const port =
      Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65_535 ? rawPort : 0;
    parts = { protocol: "socks5", host: vpngate.host, port };
    key = `vpngate:${vpngate.host}`;
  } else {
    parts = typeof raw.key === "string" ? parseProxyKey(raw.key) : null;
    if (parts === null) {
      const protocol = parseProtocol(raw.protocol);
      const host = boundedString(raw.host);
      const port = typeof raw.port === "number" ? raw.port : Number(raw.port);
      if (
        protocol !== null &&
        host !== null &&
        isValidProxyHost(host) &&
        Number.isInteger(port) &&
        port >= 1 &&
        port <= 65_535
      ) {
        parts = { protocol, host, port };
      }
    }
    if (parts === null) return null;
    key = makeProxyKey(parts.protocol, parts.host, parts.port);
  }
  const username = boundedString(raw.username);
  const password = boundedString(raw.password);
  const exitSource = isExitSource(raw.exitSource)
    ? raw.exitSource
    : vpngate !== null
      ? ("vpngate" as const)
      : null;
  return {
    ...parts,
    key,
    verdict,
    ...(username === null ? {} : { username }),
    ...(password === null ? {} : { password }),
    source: boundedString(raw.source),
    ...(exitSource === null ? {} : { exitSource }),
    country: boundedString(raw.country, 64),
    asnOrg: boundedString(raw.asnOrg),
    asnClass: readAsnClass(raw.asnClass),
    uptimePct: finiteNumber(raw.uptimePct),
    rttMs: finiteNumber(raw.rttMs),
  };
}

/** Read a single verdict report or a `{verdicts: [...]}` batch. */
export function parseProxyVerdictBatch(value: unknown): ProxyVerdictInput[] | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (Array.isArray(raw.verdicts)) {
    return raw.verdicts.flatMap((entry) => {
      const parsed = parseProxyVerdict(entry);
      return parsed === null ? [] : [parsed];
    });
  }
  if (raw.verdict === undefined) return null;
  const parsed = parseProxyVerdict(value);
  return parsed === null ? [] : [parsed];
}

/** The effective status at `now` from the stored timestamps and settings. */
export function proxyStatus(
  record: StoredProxyRecord,
  settings: ProxySettings,
  now: number,
): ProxyStatus {
  if (record.cooldownUntil !== null && record.cooldownUntil > now) return "cooling";
  if (
    record.lastSuccessAt !== null &&
    record.lastSuccessAt <= now &&
    now - record.lastSuccessAt <= settings.knownGoodTtlMs
  ) {
    return "known-good";
  }
  return "untested";
}

/** One blank stored record shared by every write path; callers set the facts. */
function newStoredProxyRecord(input: {
  key: string;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  source?: string | null;
  exitSource?: ExitSource | null;
  country?: string | null;
  now: number;
}): StoredProxyRecord {
  return {
    key: input.key,
    source: input.source ?? null,
    exitSource: input.exitSource ?? null,
    protocol: input.protocol,
    host: input.host,
    port: input.port,
    country: input.country ?? null,
    asnOrg: null,
    asnClass: null,
    uptimePct: null,
    rttMs: null,
    lastSuccessAt: null,
    lastFailureReason: null,
    lastVerdict: null,
    lastSeen: input.now,
    cooldownUntil: null,
    bornAt: null,
    diedAt: null,
  };
}

/** Apply one verdict report to the map in place; returns the record key. */
export function applyProxyVerdict(
  records: Record<string, StoredProxyRecord>,
  input: ProxyVerdictInput,
  settings: ProxySettings,
  now: number,
): void {
  const existing = records[input.key];
  const record: StoredProxyRecord =
    existing ??
    newStoredProxyRecord({
      key: input.key,
      protocol: input.protocol,
      host: input.host,
      port: input.port,
      now,
    });
  if (input.username !== undefined) record.username = input.username;
  if (input.password !== undefined) record.password = input.password;
  if (input.source !== undefined && input.source !== null) record.source = input.source;
  if (input.exitSource !== undefined) record.exitSource = input.exitSource;
  if (input.country !== undefined) record.country = input.country;
  if (input.asnOrg !== undefined) record.asnOrg = input.asnOrg;
  if (input.asnClass !== undefined) record.asnClass = input.asnClass;
  if (input.uptimePct !== undefined) record.uptimePct = input.uptimePct;
  if (input.rttMs !== undefined) record.rttMs = input.rttMs;
  record.lastSeen = now;
  record.lastVerdict = input.verdict;

  switch (input.verdict) {
    case "unbanned":
      record.lastSuccessAt = now;
      record.lastFailureReason = null;
      record.cooldownUntil = null;
      break;
    case "banned":
    case "spent":
      record.cooldownUntil = now + settings.hardCooldownMs;
      record.lastFailureReason = input.verdict;
      break;
    case "error":
    case "slow":
    case "no-verdict":
    case "mismatch":
      record.cooldownUntil = now + settings.softCooldownMs;
      record.lastFailureReason = input.verdict;
      break;
    case "excluded":
      // An observation caused by a Slot's previous Bucket, not a proxy fault.
      break;
  }
  records[input.key] = record;
}

/** Remove idle and surplus records in place; returns the removed keys. */
export function pruneProxyRecords(
  records: Record<string, StoredProxyRecord>,
  settings: ProxySettings,
  now: number,
): string[] {
  const removed: string[] = [];
  for (const [key, record] of Object.entries(records)) {
    if (now - record.lastSeen > settings.retentionMs) {
      delete records[key];
      removed.push(key);
    }
  }
  const remaining = Object.values(records);
  if (remaining.length <= settings.maxRecords) return removed;
  const usefulness: Record<ProxyStatus, number> = {
    cooling: 0,
    untested: 1,
    "known-good": 2,
  };
  remaining.sort((left, right) => {
    const rank =
      usefulness[proxyStatus(left, settings, now)] - usefulness[proxyStatus(right, settings, now)];
    if (rank !== 0) return rank;
    return left.lastSeen - right.lastSeen || left.key.localeCompare(right.key);
  });
  for (const record of remaining.slice(0, remaining.length - settings.maxRecords)) {
    delete records[record.key];
    removed.push(record.key);
  }
  return removed;
}

function toView(
  record: StoredProxyRecord,
  settings: ProxySettings,
  now: number,
): ProxyRecordView {
  return {
    key: record.key,
    source: record.source,
    exitSource: record.exitSource,
    protocol: record.protocol,
    host: record.host,
    port: record.port,
    country: record.country,
    asnOrg: record.asnOrg,
    asnClass: record.asnClass,
    uptimePct: record.uptimePct,
    rttMs: record.rttMs,
    lastSuccessAt: record.lastSuccessAt,
    lastFailureReason: record.lastFailureReason,
    lastVerdict: record.lastVerdict,
    lastSeen: record.lastSeen,
    cooldownUntil: record.cooldownUntil,
    status: proxyStatus(record, settings, now),
  };
}

/** Credential-free summary for snapshots and the cockpit. */
export function proxyHealthSummary(
  records: Record<string, StoredProxyRecord>,
  settings: ProxySettings,
  now: number,
  bySource?: Partial<Record<ExitSource, ExitSourceSummary>>,
): ProxyHealthSummary {
  const views = Object.values(records)
    .filter((record) => now - record.lastSeen <= settings.retentionMs)
    .map((record) => toView(record, settings, now))
    .sort((left, right) => left.key.localeCompare(right.key));
  const counts = { knownGood: 0, cooling: 0, untested: 0 };
  for (const view of views) {
    if (view.status === "known-good") counts.knownGood += 1;
    else if (view.status === "cooling") counts.cooling += 1;
    else counts.untested += 1;
  }
  return { counts, total: views.length, records: views, bySource: normaliseBySource(bySource) };
}

function sortProxyCandidates(
  result: { records: ProxyCandidateRecord[]; cooling: Array<{ key: string; cooldownUntil: number }> },
): { records: ProxyCandidateRecord[]; cooling: Array<{ key: string; cooldownUntil: number }> } {
  result.records.sort((left, right) => {
    const leftGood = left.status === "known-good" ? 0 : 1;
    const rightGood = right.status === "known-good" ? 0 : 1;
    if (leftGood !== rightGood) return leftGood - rightGood;
    const leftSeen = left.lastSuccessAt ?? left.lastSeen;
    const rightSeen = right.lastSuccessAt ?? right.lastSeen;
    return rightSeen - leftSeen || left.key.localeCompare(right.key);
  });
  result.cooling.sort((left, right) => left.key.localeCompare(right.key));
  return result;
}

function candidateRecord(record: StoredProxyRecord, view: ProxyRecordView): ProxyCandidateRecord {
  return {
    ...view,
    ...(record.username === undefined ? {} : { username: record.username }),
    ...(record.password === undefined ? {} : { password: record.password }),
  };
}

function isUsCountry(country: string | null): boolean {
  if (country === null) return false;
  const upper = country.trim().toUpperCase();
  return (
    upper === "US" ||
    upper === "USA" ||
    upper === "UNITED STATES" ||
    upper === "UNITED STATES OF AMERICA"
  );
}

function isUsConsumerExitFillRecord(record: StoredProxyRecord): boolean {
  return record.asnClass === "consumer" && isUsCountry(record.country);
}

/** Build one candidate response with a shared filter, cooling split and sort. */
function collectProxyCandidates(
  records: Record<string, StoredProxyRecord>,
  settings: ProxySettings,
  now: number,
  excludeKeys: ReadonlySet<string>,
  include: (record: StoredProxyRecord) => boolean,
): { records: ProxyCandidateRecord[]; cooling: Array<{ key: string; cooldownUntil: number }> } {
  const candidates: ProxyCandidateRecord[] = [];
  const cooling: Array<{ key: string; cooldownUntil: number }> = [];
  for (const record of Object.values(records)) {
    if (now - record.lastSeen > settings.retentionMs) continue;
    // A VPN Gate node is reachable only through its own runner's local tunnel,
    // never as a dialable proxy candidate for another runner.
    if (isVpngateRecord(record)) continue;
    if (!include(record)) continue;
    if (excludeKeys.has(record.key)) continue;
    const view = toView(record, settings, now);
    if (view.status === "cooling") {
      if (view.cooldownUntil !== null) {
        cooling.push({ key: view.key, cooldownUntil: view.cooldownUntil });
      }
      continue;
    }
    candidates.push(candidateRecord(record, view));
  }
  return sortProxyCandidates({ records: candidates, cooling });
}

/**
 * Proxy records for the authenticated sweep, sorted known-good first. Cooling
 * records are excluded from `records` but still named in `cooling` so the sweep
 * can skip matching feed candidates before probing them. Keys the caller names
 * (for example proxies under an active consumer Lease) are omitted entirely;
 * non-US records stay selectable for Tuxler login.
 */
export function proxyCandidatesForSweep(
  records: Record<string, StoredProxyRecord>,
  settings: ProxySettings,
  now: number,
  excludeKeys: ReadonlySet<string> = new Set(),
): { records: ProxyCandidateRecord[]; cooling: Array<{ key: string; cooldownUntil: number }> } {
  return collectProxyCandidates(records, settings, now, excludeKeys, () => true);
}

/**
 * Proxy records for the authenticated exit-fill endpoint: US consumer-ASN
 * records only, never cooling, and never a key excluded by a running Slot's
 * egress, the requesting Runner's own egress or an active Lease. Credentials
 * are returned server-side exactly like sweep candidates.
 */
export function proxyCandidatesForExitFill(
  records: Record<string, StoredProxyRecord>,
  settings: ProxySettings,
  now: number,
  excludeKeys: ReadonlySet<string> = new Set(),
): { records: ProxyCandidateRecord[]; cooling: Array<{ key: string; cooldownUntil: number }> } {
  return collectProxyCandidates(
    records,
    settings,
    now,
    excludeKeys,
    isUsConsumerExitFillRecord,
  );
}


const PROXY_FAILURE_OUTCOMES = new Set([
  "hosting-banned",
  "login-rejected",
  "egress-tunnel-lost",
  "bucket-unreadable",
  "root-login-failed",
  "root-login-failure",
  "repeated-root-login-failure",
  "repeated-root-login-failures",
  "login-failed",
]);

const PROXY_NEUTRAL_OUTCOMES = new Set([
  "hold-complete",
  "budget-exhausted",
  "rotation",
  "rotated",
  "exhausted",
  "exhaustion",
  "saturated",
  "saturation",
  "draining",
  "drained",
  "stop-requested",
  "cancelled",
  "cancelled-removal",
  "removal-cancelled",
  "slot-gone",
]);

/**
 * Apply a Runner's named proxy outcome. Success records known-good health,
 * proxy/connectivity failures apply the runner failure cooldown, egress IP
 * reuse applies the hard cooldown, and neutral Cycle endings do nothing.
 */
export function applyRunnerProxyOutcome(
  records: Record<string, StoredProxyRecord>,
  key: string,
  outcome: string,
  changesSpent: number,
  settings: ProxySettings,
  now: number,
): boolean {
  const parts = parseMemoryKey(key);
  if (parts === null) return false;
  const lower = outcome.trim().toLowerCase();
  if (lower === "success") {
    applyProxyVerdict(
      records,
      {
        protocol: parts.protocol,
        host: parts.host,
        port: parts.port,
        key: parts.key,
        verdict: "unbanned",
        source: "runner",
        ...(parts.vpngate ? { exitSource: "vpngate" as const } : {}),
      },
      settings,
      now,
    );
    return true;
  }
  if (PROXY_NEUTRAL_OUTCOMES.has(lower)) return false;

  let cooldownMs: number;
  if (lower === "egress-ip-reused") {
    cooldownMs = settings.hardCooldownMs;
  } else if (lower === "build-failed") {
    if (changesSpent !== 0) return false;
    cooldownMs = settings.runnerFailureCooldownMs;
  } else if (PROXY_FAILURE_OUTCOMES.has(lower)) {
    cooldownMs = settings.runnerFailureCooldownMs;
  } else {
    return false;
  }

  const recordKey = parts.key;
  const existing = records[recordKey];
  const record: StoredProxyRecord =
    existing ??
    newStoredProxyRecord({
      key: recordKey,
      source: "runner",
      protocol: parts.protocol,
      host: parts.host,
      port: parts.port,
      exitSource: parts.vpngate ? "vpngate" : null,
      now,
    });
  record.lastSeen = now;
  record.lastVerdict = lower;
  record.lastFailureReason = lower;
  record.cooldownUntil = now + cooldownMs;
  records[record.key] = record;
  return true;
}

function readStoredRecord(value: unknown): StoredProxyRecord | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const key = boundedString(raw.key, 300);
  const parts = key === null ? null : parseMemoryKey(key);
  if (parts === null) return null;
  const username = boundedString(raw.username);
  const password = boundedString(raw.password);
  const timestamp = (field: unknown): number | null =>
    typeof field === "number" && Number.isFinite(field) ? field : null;
  const numberOrNull = finiteNumber;
  const storedPort = parts.vpngate ? timestamp(raw.port) : parts.port;
  const port =
    parts.vpngate
      ? storedPort !== null && Number.isInteger(storedPort) && storedPort >= 0 && storedPort <= 65_535
        ? storedPort
        : 0
      : parts.port;
  const record: StoredProxyRecord = {
    key: parts.key,
    source: boundedString(raw.source),
    exitSource: isExitSource(raw.exitSource) ? raw.exitSource : parts.vpngate ? "vpngate" : null,
    protocol: parts.protocol,
    host: parts.host,
    port,
    ...(username === null ? {} : { username }),
    ...(password === null ? {} : { password }),
    country: boundedString(raw.country, 64),
    asnOrg: boundedString(raw.asnOrg),
    asnClass: readAsnClass(raw.asnClass) ?? null,
    uptimePct: numberOrNull(raw.uptimePct),
    rttMs: numberOrNull(raw.rttMs),
    lastSuccessAt: timestamp(raw.lastSuccessAt),
    lastFailureReason: boundedString(raw.lastFailureReason),
    lastVerdict: boundedString(raw.lastVerdict, 40),
    lastSeen: timestamp(raw.lastSeen) ?? 0,
    cooldownUntil: timestamp(raw.cooldownUntil),
    bornAt: timestamp(raw.bornAt),
    diedAt: timestamp(raw.diedAt),
  };
  return record;
}

function ensureExitProxyRecord(
  records: Record<string, StoredProxyRecord>,
  exit: Pick<ExitRecord, "source" | "protocol" | "host" | "port" | "country">,
  now: number,
): StoredProxyRecord | null {
  const key = exitProxyKey(exit);
  if (key === null) return null;
  const existing = records[key];
  if (existing !== undefined) return existing;
  const vpngate = parseVpngateKey(key);
  if (vpngate !== null) {
    const port =
      Number.isInteger(exit.port) && exit.port >= 1 && exit.port <= 65_535 ? exit.port : 0;
    const record = newStoredProxyRecord({
      key,
      exitSource: exit.source,
      protocol: "socks5",
      host: vpngate.host,
      port,
      country: typeof exit.country === "string" ? exit.country : null,
      now,
    });
    records[key] = record;
    return record;
  }
  const parts = parseProxyKey(key);
  if (parts === null) return null;
  const record = newStoredProxyRecord({
    key,
    exitSource: exit.source,
    protocol: parts.protocol,
    host: parts.host,
    port: parts.port,
    country: typeof exit.country === "string" ? exit.country : null,
    now,
  });
  records[key] = record;
  return record;
}

/** Mark a P2P proxy record as born when its Exit is registered or held. */
export function noteProxyExitBorn(
  records: Record<string, StoredProxyRecord>,
  exit: Pick<ExitRecord, "source" | "protocol" | "host" | "port" | "country" | "firstSeen">,
  bornAt: number,
  now: number,
): string | null {
  const record = ensureExitProxyRecord(records, exit, now);
  if (record === null) return null;
  record.exitSource = exit.source;
  if (
    parseVpngateKey(record.key) !== null &&
    Number.isInteger(exit.port) &&
    exit.port >= 1 &&
    exit.port <= 65_535
  ) {
    record.port = exit.port;
  }
  record.bornAt = bornAt;
  record.diedAt = null;
  record.lastSeen = now;
  return record.key;
}

/** Mark a P2P proxy record as died when its Exit is removed or retired. */
export function noteProxyExitDied(
  records: Record<string, StoredProxyRecord>,
  exit: Pick<ExitRecord, "source" | "protocol" | "host" | "port" | "country" | "firstSeen">,
  diedAt: number,
): string | null {
  const record = ensureExitProxyRecord(records, exit, diedAt);
  if (record === null) return null;
  record.exitSource = exit.source;
  if (
    parseVpngateKey(record.key) !== null &&
    Number.isInteger(exit.port) &&
    exit.port >= 1 &&
    exit.port <= 65_535
  ) {
    record.port = exit.port;
  }
  if (record.bornAt === null) record.bornAt = exit.firstSeen;
  record.diedAt = diedAt;
  record.lastSeen = diedAt;
  return record.key;
}

/** Load only well-formed stored proxy records; older documents have none. */
export function readStoredProxyRecords(
  value: unknown,
): Record<string, StoredProxyRecord> {
  const records: Record<string, StoredProxyRecord> = {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) return records;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const record = readStoredRecord(raw);
    if (record !== null && record.key === key) records[key] = record;
  }
  return records;
}
