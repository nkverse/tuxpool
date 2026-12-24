/**
 * The one wire contract between runners, the cockpit, and the pool Durable Object.
 *
 * Both the worker and the cockpit compile against this module, so a field can
 * only change in one place. It holds pure types and constants and imports
 * nothing: the browser bundle must not pull in worker code, and the worker must
 * not pull in React.
 *
 * Everything above `PoolRegistry` already speaks `ExitRecord`; the Durable Object
 * speaks the same record over HTTP and pushes whole snapshots over a WebSocket.
 * A snapshot instead of deltas is deliberate: the pool is tens of records, and a
 * full state on every change means a client that reconnects after a gap is correct
 * immediately, with no replay log to keep.
 *
 * Messages carry no credentials. The worker authenticates the HTTP request or the
 * WebSocket ticket before the Durable Object ever sees it.
 */

import type { RuntimeState } from "./deadlines.ts";

export const PROTOCOL_VERSION = 1;

/**
 * The shape of the state the Durable Object publishes. It is separate from the
 * socket protocol version: bump it when the pool's own contract changes so a
 * release can prove the live object is running the code just deployed, instead
 * of an old instance kept alive by its sockets.
 */
export const SNAPSHOT_SCHEMA = 10;

export type { RuntimeState, SlotIntent } from "./deadlines.ts";
export {
  isRuntimeState,
  normaliseAwaitingMs,
  normaliseDeadlineScale,
  runtimeDeadlineMs,
} from "./deadlines.ts";
export {
  LEASE_TOKEN_VERSION,
  MAX_LEASE_TOKEN_BYTES,
  readLeaseTokenClaims,
  signLeaseToken,
  verifyLeaseToken,
  type LeaseClaims,
  type LeaseTokenExpectation,
} from "./lease-token.ts";
export { runtimePresentation, type RuntimePresentation } from "./presentation.ts";

/** What a runner reports it is doing; the runner-facing protocol does not change. */
export type SlotPhase = "building" | "holding" | "draining" | "stopped" | "offline";

/** How a published runtime state reads: a tone the cockpit can tokenise. */
export type SlotTone = "success" | "warning" | "error" | "neutral";

/** One operator action and the machine's decision to accept or refuse it. */
export interface SlotActionView {
  action: CommandAction;
  enabled: boolean;
  label: string;
  /** Non-null exactly when `enabled` is false. */
  reason: string | null;
}

/** The address a consumer dials for one Slot's Gateway. */
export interface GatewayAddress {
  host: string;
  port: number;
}

/** Where an Exit came from. Consumers see it read-only. */
export type ExitSource = "tuxler" | "p2p-residential" | "vpngate";

/** The canonical Exit source list, in the order the Cockpit shows it. */
export const EXIT_SOURCES: readonly ExitSource[] = ["tuxler", "p2p-residential", "vpngate"];

/** The upstream dial protocol of a `p2p-residential` or `vpngate` Exit. */
export type ProxyProtocol = "socks5" | "http";

export function isExitSource(value: unknown): value is ExitSource {
  return value === "tuxler" || value === "p2p-residential" || value === "vpngate";
}

export function isProxyProtocol(value: unknown): value is ProxyProtocol {
  return value === "socks5" || value === "http";
}

/**
 * The one credential-free host validator: no whitespace, credentials, path or
 * slash, and only host characters (dots, hyphens, colons for IPv6, underscore).
 */
export function isValidProxyHost(host: string): boolean {
  return host !== "" && !/[\s/@\\]/.test(host) && /^[A-Za-z0-9._:-]+$/.test(host);
}

/** A VPN Gate HostName is a DNS-style node hostname, never a host:port pair. */
export function isValidVpngateHost(host: string): boolean {
  return (
    typeof host === "string" &&
    host.length > 0 &&
    host.length <= 253 &&
    isValidProxyHost(host) &&
    !host.includes(":") &&
    !host.includes("..") &&
    /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(host)
  );
}

/** One canonical TCP port validator shared by protocol and proxy memory. */
export function isValidProxyPort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65_535;
}

/** The canonical credential-free identity of one VPN Gate node hostname. */
export function vpngateExitIdentity(host: string): string | null {
  const trimmed = typeof host === "string" ? host.trim() : "";
  return isValidVpngateHost(trimmed) ? `vpngate:${trimmed}` : null;
}

/** A parsed, credential-free Exit identity. */
export interface ParsedExitIdentity {
  source: ExitSource;
  /**
   * Null for a Tuxler `ip:port` identity and a VPN Gate hostname identity;
   * the upstream protocol for P2P.
   */
  protocol: ProxyProtocol | null;
  host: string;
  /** Null for a VPN Gate identity: its local tunnel port is never identity. */
  port: number | null;
}

function readIdentityPort(text: string): number | null {
  if (!/^\d+$/.test(text)) return null;
  const port = Number(text);
  return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : null;
}

/**
 * The credential-free proxy key for a P2P Exit (`protocol:host:port`) or a
 * VPN Gate Exit (`vpngate:<HostName>`), or null for a Tuxler Exit and a
 * malformed proxy record. This is the key proxy memory, sweep candidates and
 * Runner egress reports use, so role exclusion can compare a free proxy across
 * all sources without a local tunnel port ever changing a node's identity.
 */
export function exitProxyKey(
  record: Pick<ExitRecord, "source" | "protocol" | "host" | "port">,
): string | null {
  if (record.source === "vpngate") {
    const host = typeof record.host === "string" ? record.host : "";
    return vpngateExitIdentity(host);
  }
  if (record.source !== "p2p-residential") return null;
  if (!isProxyProtocol(record.protocol)) return null;
  const host = typeof record.host === "string" ? record.host.trim() : "";
  if (host === "" || !isValidProxyHost(host)) return null;
  if (!isValidProxyPort(record.port)) return null;
  return `${record.protocol}:${host}:${record.port}`;
}

/**
 * The credential-free identity used everywhere an Exit key is needed. A Tuxler
 * Exit keeps `ip:port`; a P2P residential Exit is namespaced as
 * `p2p:<protocol>:<host>:<port>` so it can never collide with a Tuxler key; a
 * VPN Gate Exit is `vpngate:<HostName>`, independent of its local tunnel port.
 * A malformed P2P record uses `unknown` for its protocol rather than
 * fabricating `socks5`; the boundary rejects such records before storage.
 */
export function exitIdentity(
  record: Pick<ExitRecord, "ip" | "port" | "source" | "protocol" | "host">,
): string {
  if (record.source === "p2p-residential") {
    const key = exitProxyKey(record);
    if (key !== null) return `p2p:${key}`;
    const protocol = isProxyProtocol(record.protocol) ? record.protocol : "unknown";
    const host =
      typeof record.host === "string" && record.host.trim() !== ""
        ? record.host.trim()
        : record.ip;
    return `p2p:${protocol}:${host}:${record.port}`;
  }
  if (record.source === "vpngate") {
    const key = exitProxyKey(record);
    if (key !== null) return key;
    const host =
      typeof record.host === "string" && record.host.trim() !== ""
        ? record.host.trim()
        : record.ip;
    return `vpngate:${host}`;
  }
  return `${record.ip}:${record.port}`;
}

/**
 * Strip a P2P or VPN Gate Exit identity back to its credential-free proxy key,
 * or null for a Tuxler identity or malformed text.
 */
export function proxyKeyFromExitIdentity(identity: string): string | null {
  const parsed = parseExitIdentity(identity);
  if (parsed === null) return null;
  if (parsed.source === "p2p-residential") {
    if (parsed.protocol === null || parsed.port === null) return null;
    return `${parsed.protocol}:${parsed.host}:${parsed.port}`;
  }
  if (parsed.source === "vpngate") return vpngateExitIdentity(parsed.host);
  return null;
}

/** Strip a P2P Exit identity back to its credential-free proxy key, or null. */
export function p2pProxyKeyFromExitIdentity(identity: string): string | null {
  const key = proxyKeyFromExitIdentity(identity);
  return key === null || key.startsWith("vpngate:") ? null : key;
}

/** Parse a credential-free Exit identity; malformed or credential-bearing text is rejected. */
export function parseExitIdentity(identity: string): ParsedExitIdentity | null {
  if (typeof identity !== "string" || identity === "" || /[\s/@]/.test(identity)) return null;
  if (identity.startsWith("p2p:")) {
    const rest = identity.slice("p2p:".length);
    const first = rest.indexOf(":");
    const last = rest.lastIndexOf(":");
    if (first <= 0 || last <= first) return null;
    const protocol = rest.slice(0, first);
    if (!isProxyProtocol(protocol)) return null;
    const host = rest.slice(first + 1, last);
    if (!isValidProxyHost(host)) return null;
    const port = readIdentityPort(rest.slice(last + 1));
    if (port === null) return null;
    return { source: "p2p-residential", protocol, host, port };
  }
  if (identity.startsWith("vpngate:")) {
    const host = identity.slice("vpngate:".length);
    if (!isValidVpngateHost(host)) return null;
    return { source: "vpngate", protocol: null, host, port: null };
  }
  const last = identity.lastIndexOf(":");
  if (last <= 0) return null;
  const host = identity.slice(0, last);
  if (!isValidProxyHost(host)) return null;
  const port = readIdentityPort(identity.slice(last + 1));
  if (port === null) return null;
  return { source: "tuxler", protocol: null, host, port };
}

/**
 * One Exit reserved for one consumer until release, loss, or expiry. The Pool
 * never re-points an active Lease at a different Exit.
 *
 * A Lease never names its relay port: that address is a bearer credential while
 * the Exit is alive, and the signed token carries it to the Gateway instead.
 */
export interface Lease {
  id: string;
  /** The Slot that holds the Exit and runs the Gateway. */
  slot: string;
  /** The Exit's egress identity, for the consumer's records. */
  exitIp: string;
  /** The address the consumer dials; published by the Slot's tunnel. */
  gateway: GatewayAddress;
  /** SOCKS5 username. The Lease id, so a proxy row is keyed by a non-secret identity. */
  username: string;
  /** SOCKS5 password. The signed token. */
  password: string;
  /** The Exit's country, or null when the Slot did not say. */
  country: string | null;
  /** The Exit's source label, read-only for consumers. */
  source: ExitSource;
  /** The free-feed name for a P2P Exit, secondary attribution only. */
  feed?: string | null;
  issuedAt: number;
  /** The earlier of the Exit's rotation deadline and the lease ceiling. */
  expiresAt: number;
}

/**
 * A Lease as the snapshot publishes it: no credential, plus its consumer and the
 * private credential-free Exit identity (`ip:port`, `p2p:<protocol>:<host>:<port>`
 * or `vpngate:<HostName>`) the cockpit joins its rows on.
 */
export type LeaseView = Omit<Lease, "password"> & { consumer: string; exit: string };

/** Why the Pool ended a Lease; the consumer hears exactly one per Lease. */
export type LeaseLostReason =
  | "dead"
  | "expired"
  | "unregistered"
  | "slot-gone"
  | "gateway-changed"
  | "demand-reduced";

/** One hop in the chain a child exit is dialled through, root first. */
export interface RelayHop {
  /** The relay server serving this hop's port. */
  relayHost: string;
  port: number;
  /** The hop's residential egress identity, for evidence and duplicate checks. */
  ip: string;
}

export interface ExitRecord {
  /** The exit address the relay gave us. Two records with the same IP are duplicates. */
  ip: string;
  /**
   * The relay server that serves `port`, e.g. `server53.ipsharkk.com`. `ip` is the
   * residential egress identity, not the address a consumer dials.
   */
  relayHost?: string | null;
  /** The relay's port for that exit; `(relayHost, port)` identifies one held tunnel. */
  port: number;
  /**
   * 0 for a root (depth-0 exit), 1 for a child. Null only for a record written
   * before the field existed. A root is a tunnel and, since schema 4, also a lease.
   */
  depth?: number | null;
  /**
   * The parent chain to dial before `(relayHost, port)`, root first. Empty for a
   * root; non-empty for a child, which is never reachable on its own port. Null
   * only for a record written before the field existed.
   */
  via?: RelayHop[] | null;
  country: string | null;
  city: string | null;
  /** The slot (or runner) that holds it, e.g. `slot-3`. */
  slot: string;
  /** Where the Exit came from; legacy records without it load as `tuxler`. */
  source: ExitSource;
  /** Free-feed registry name for a P2P Exit; never holds credentials. */
  feed?: string | null;
  /** Upstream proxy protocol for a P2P Exit, or `socks5` for a VPN Gate local dial. */
  protocol?: ProxyProtocol;
  /**
   * Upstream proxy host for a P2P Exit or the VPN Gate HostName for a vpngate
   * Exit; the identity never includes credentials.
   */
  host?: string | null;
  /** The runner's own egress IP — its bucket. */
  bucket: string | null;
  /**
   * True while the last probe passed and is fresh. The Durable Object computes
   * this from `probeOk` and `probeExpiresAt`; a writer's own `live` is not trusted.
   */
  live: boolean;
  /** The country the slot asked for: ISO-2, `any`, or null when a writer did not say. */
  requestedCountry?: string | null;
  /** The relay's two-letter country claim; `country` stays the display name. */
  relayCountryIso?: string | null;
  /** Team Cymru's registry country for the prefix; evidence, not a geolocation. */
  registryCountry?: string | null;
  /** The geo endpoint's country for the exit on its last probe. */
  probedCountry?: string | null;
  /** The IP the geo endpoint saw on its last probe. */
  probedIp?: string | null;
  /** True only when the last probe passed. */
  probeOk?: boolean;
  /** Epoch ms of the last probe attempt. */
  lastProbeAt?: number | null;
  /** Epoch ms after which a passing probe is stale; the runner computes it. */
  probeExpiresAt?: number | null;
  /** Why the last probe did not pass. */
  probeFailure?: string | null;
  firstSeen: number;
  lastSeen: number;
}

/** Why tunnel cleanup last ran, reported with the Slot view. */
export interface SlotTunnelCleanupStatus {
  state: "idle" | "running" | "done" | "failed";
  at: number | null;
  detail: string | null;
}

/** The tunnel supervisor's observable status summary for one Slot. */
export interface SlotTunnelStatusSummary {
  /** Tunnels currently starting or ready. */
  active: number;
  /** Active US exit tunnels (egress excluded). */
  usExits: number;
  /** True once the supervisor has stopped tearing down. */
  stopped: boolean;
  /** The active or last egress tunnel state, when one was opened. */
  egress: {
    identity: string;
    state: string;
    detail: string | null;
  } | null;
  /** Last tunnel cleanup result. */
  cleanup: SlotTunnelCleanupStatus;
}

/** Named graceful skip when the host cannot run VPN tunnels. */
export interface SlotTunnelSkip {
  reason: string;
  detail: string;
}

/** The most recent tunnel failure observed by the supervisor. */
export interface SlotTunnelFailure {
  identity: string;
  reason: string;
  detail: string;
  at: number;
}

/** Per-slot VPN Gate tunnel health reported by the runner. */
export interface SlotTunnelHealth {
  /** Credential-free egress VPN Gate node, sweep fallback key, or `direct`. */
  egressNode: string | null;
  /** Active US VPN Gate exit tunnels held by this Slot. */
  activeUsExitTunnels: number;
  /** Epoch ms of the latest successful VPN Gate list refresh, or null. */
  lastRefreshAt: number | null;
  /** Online US VPN Gate nodes from the latest successful list refresh. */
  onlineUsNodes: number;
  /**
   * Effective per-slot VPN tunnel cap. Optional so reports written before the
   * field existed still load; the snapshot fills the effective cap.
   */
  cap?: number;
  /** US exit share of the cap (cap minus the reserved egress tunnel). */
  usExitCapacity?: number;
  /** Tunnel supervisor status, when a supervisor reported one. */
  status?: SlotTunnelStatusSummary | null;
  /** Named graceful skip reason when VPN tunnels cannot run on this host. */
  skip?: SlotTunnelSkip | null;
  /** Most recent tunnel failure, or null when none was reported. */
  lastFailure?: SlotTunnelFailure | null;
}

/** Snapshot tunnel health with the server-evaluated staleness for scale-up. */
export interface SlotTunnelHealthView extends SlotTunnelHealth {
  /** Effective per-slot VPN tunnel cap, from the report or stored config. */
  cap: number;
  /** US exit share of the cap. */
  usExitCapacity: number;
  /** Supervisor status, or null for a legacy view with no supervisor report. */
  status: SlotTunnelStatusSummary | null;
  /** Named graceful skip, or null when none. */
  skip: SlotTunnelSkip | null;
  /** Most recent tunnel failure, or null when none. */
  lastFailure: SlotTunnelFailure | null;
  /** True when the report or inventory refresh is older than five minutes. */
  stale: boolean;
}

/** Pool-level auto-spawn reconciliation decision, named for the cockpit. */
export interface AutoSpawnDecisionView {
  reason: string;
  desiredAutoSlots: number;
  liveAutoSlots: number;
  declaredSlots: number;
  onlineUsNodes: number;
  maxTotalSlots: number;
  tunnelCap: number;
}

export interface SlotView {
  slot: string;
  /** True for an ephemeral auto slot named `auto-<n>`; absent reads as false. */
  auto?: boolean;
  /** True while an auto slot is draining for removal; absent reads as false. */
  retiring?: boolean;
  /** The latest pool-level auto-spawn decision, when the snapshot carries it. */
  autoSpawnDecision?: AutoSpawnDecisionView | null;
  /** Durable operator intent, independent of any runner. */
  desired: "running" | "stopped";
  /** The runner's own egress IP — its bucket. */
  bucket: string | null;
  /**
   * The credential-free proxy key `protocol:host:port` or `vpngate:<HostName>`
   * currently used as this running Slot's Tuxler egress, or null when none is
   * reported. Optional so snapshots written before the field existed still load.
   */
  egressProxyKey?: string | null;
  country: string | null;
  /** True while a runner socket is attached. */
  connected: boolean;
  leasable: number;
  uniqueIps: number;
  changesSpent: number;
  /** Changes this slot may still spend; `null` is unmetered. */
  allowance: number | null;
  /** GitHub Actions run id, when the runner was started by the workflow. */
  runId: string | null;
  /** The Gateway this Slot published, or null while it runs none. */
  gateway: GatewayAddress | null;
  /**
   * The runner's last reported channel health (ticket 03), or null when no
   * report has carried one. While no runner socket is attached a stored
   * `connected` reads as `disconnected` here; attempts and last error stay
   * as the last known reason.
   */
  channel?: ChannelHealthView | null;
  /**
   * Why `gateway` is null, named so a blank gateway is never unexplained.
   * `null` exactly when a gateway is published. Optional for snapshots
   * written before the field existed.
   */
  gatewayReason?: GatewayNullReason | null;
  /**
   * Epoch ms when the runner's hold ends, set from the same deadline its hold
   * loop uses. A Lease never outlives it; null before the hold and after it.
   */
  holdUntil: number | null;
  /**
   * The runner's named supply reason from its latest report, or `null` when
   * that report carried none (or no runner has reported). Never dropped: this
   * is the cockpit's answer to "why is nothing new spawning".
   */
  supplyReason?: SupplyReason | null;
  /** Epoch ms the current saturation cooldown ends, or `null` when none runs. */
  cooldownEndsAt?: number | null;
  /** Saturation cooldowns the home Bucket has entered in this episode. */
  cooldownsUsed?: number;
  /** The latest spawn decision a runner reported, or `null`. */
  spawnDecision?: SpawnDecisionView | null;
  /** Runner-minutes quota state a runner reported, or `null`. */
  runnerMinutes?: RunnerMinutesQuotaView | null;
  /**
   * VPN Gate tunnel health and inventory summary. Optional for older stored
   * snapshots, which default to zero counts, no refresh and stale true.
   */
  tunnelHealth?: SlotTunnelHealthView;
  connectedAt: number | null;
  lastSeen: number;
  /** What the slot is actually doing now; independent of `desired`. */
  runtime: RuntimeState;
  /** The published wording and tone for `runtime`; one map in the protocol. */
  runtimeLabel: string;
  runtimeTone: SlotTone;
  /** Epoch ms when `runtime` last changed. */
  runtimeSince: number;
  /** Window length for `runtime` from the one deadline table; `null` when none. */
  runtimeDeadlineMs: number | null;
  /** When the runtime window closes, or `null` when it has none. */
  runtimeDeadlineAt: number | null;
  /** Exactly start, stop, drain, rotate; the machine decides each one. */
  actions: SlotActionView[];
}

export interface PoolCounts {
  exits: number;
  uniqueIps: number;
  leasable: number;
  /** Total consumer demand currently declared across connected consumers. */
  demand: number;
  slots: number;
  connectedSlots: number;
  /** Exits currently held by an active Lease. */
  leased: number;
  /**
   * Lease tokens refused because they exceeded the SOCKS5 password field.
   * Monotonic for the life of the Durable Object and deliberately not durable.
   */
  leaseErrors: number;
  /** Duplicates evicted since this pool document was created. */
  duplicatesRemoved: number;
  /** Leases issued to consumers since this pool document was created. */
  leasesIssued: number;
  /** Leases that reached their expiry deadline while still held. */
  leasesExpiredWhileHeld: number;
  /** Leases ended because declared consumer demand fell below the leases held. */
  leasesEndedByDemandReduction: number;
  /** Leases ended by loss: dead, unregistered, slot-gone, gateway-changed or a vanished consumer. */
  leasesEndedByLoss: number;
  /** Leases returned by their consumer before expiry. */
  leasesReleased: number;
}

/**
 * The spawn caps and effective settings, single-sourced: the pool config and
 * the cockpit editor both read these bounds and defaults instead of mirroring
 * literals.
 */
export const DEFAULT_AUTO_SPAWN_ENABLED = true;
/** The one boolean validation and message shared by pool config and cockpit. */
export function autoSpawnEnabledError(
  value: unknown,
  options: { optional?: boolean } = {},
): string | null {
  if (options.optional === true && value === undefined) return null;
  return typeof value === "boolean" ? null : "defaults.autoSpawnEnabled must be a boolean";
}
export const DEFAULT_MAX_TOTAL_SLOTS = 8;
export const MAX_TOTAL_SLOTS_MIN = 1;
export const MAX_TOTAL_SLOTS_MAX = 50;
export const DEFAULT_VPN_TUNNEL_CAP = 32;
export const VPN_TUNNEL_CAP_MIN = 2;
export const VPN_TUNNEL_CAP_MAX = 64;
export const DEFAULT_RUNNER_MINUTES_CEILING = 720;
export const DEFAULT_RUNNER_MINUTES_RESERVE = 55;
export const DEFAULT_REFILL_BUDGET = 10;
export const RUNNER_MINUTES_CEILING_MAX = 10_080;
export const RUNNER_MINUTES_RESERVE_MAX = 1_440;
export const REFILL_BUDGET_MAX = 50;
/** A VPN Gate inventory report older than this is stale for scale-up decisions. */
export const VPN_GATE_INVENTORY_STALE_MS = 5 * 60_000;

/** Defaults for the credential-free proxy health memory in the Pool. */
export const DEFAULT_PROXY_SETTINGS: ProxySettings = {
  knownGoodTtlMs: 86_400_000,
  hardCooldownMs: 86_400_000,
  softCooldownMs: 3_600_000,
  runnerFailureCooldownMs: 86_400_000,
  retentionMs: 604_800_000,
  maxRecords: 500,
};

export const PROXY_TIME_MS_MIN = 1_000;
export const PROXY_KNOWN_GOOD_TTL_MS_MAX = 2_592_000_000;
export const PROXY_COOLDOWN_MS_MAX = 2_592_000_000;
export const PROXY_RETENTION_MS_MAX = 7_776_000_000;
export const PROXY_MAX_RECORDS_MIN = 1;
export const PROXY_MAX_RECORDS_MAX = 10_000;

export interface ProxySettings {
  knownGoodTtlMs: number;
  hardCooldownMs: number;
  softCooldownMs: number;
  runnerFailureCooldownMs: number;
  retentionMs: number;
  maxRecords: number;
}

export type ProxyStatus = "known-good" | "cooling" | "untested";

export type ProxyVerdict =
  | "unbanned"
  | "banned"
  | "spent"
  | "excluded"
  | "mismatch"
  | "slow"
  | "no-verdict"
  | "error";

export interface ProxyRecordView {
  /** Credential-free identity: `protocol:host:port`. */
  key: string;
  /**
   * Pre-existing wire field: the feed or verdict attribution (for example a feed
   * name or `runner`), never the Exit source vocabulary. It keeps its historical
   * name for cpAA compatibility; `exitSource` carries the Exit source.
   */
  source: string | null;
  /** The Exit source this proxy was observed as, or null when never registered as one. */
  exitSource: ExitSource | null;
  protocol: ProxyProtocol;
  host: string;
  port: number;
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
  status: ProxyStatus;
}

/** A candidate returned only to the authenticated sweep; credentials never reach snapshots. */
export interface ProxyCandidateRecord extends ProxyRecordView {
  username?: string;
  password?: string;
}

/** Observed lifetime evidence for one Exit source. */
export interface ExitSourceSummary {
  /** Exits of this source currently held in the Pool. */
  live: number;
  /** Mean observed lifetime in ms from born to died; null when no samples exist. */
  averageLifetimeMs: number | null;
  /** Completed lifetime samples recorded in proxy health memory. */
  lifetimeSamples: number;
}

export interface ProxyHealthSummary {
  counts: {
    knownGood: number;
    cooling: number;
    untested: number;
  };
  total: number;
  records: ProxyRecordView[];
  /**
   * Per-source live Exit counts and observed lifetime evidence. Optional so
   * older snapshots without it still load; the server always emits every source.
   */
  bySource?: Partial<Record<ExitSource, ExitSourceSummary>>;
}

export interface PoolDefaults {
  /** ISO-2 country code, or `any`. */
  country: string;
  roots: number;
  branch: number;
  holdMinutes: number;
  maxCycles: number;
  /**
   * Auto-spawn enabled; operator-configurable. Optional so a document written
   * before the field existed still loads; absent means true.
   */
  autoSpawnEnabled?: boolean;
  /**
   * Total slot ceiling the spawn policy dispatches against: declared slots plus
   * live auto slots. Optional so a document written before the field existed
   * still loads; absent means 8. Valid range is 1..50.
   */
  maxTotalSlots?: number;
  /**
   * Per-slot VPN tunnel cap, one tunnel reserved for VPN Gate egress. Optional
   * so a document written before the field existed still loads; absent means
   * 32. Valid range is 2..64.
   */
  vpnTunnelCap?: number;
  /** Daily runner-minutes backstop ceiling; absent means the provisional 720. */
  runnerMinutesCeilingMinutes?: number;
  /**
   * Per-cycle runner-minutes reserve floor taken before dispatch; absent
   * means 55. The reserve actually held is at least the derived
   * build-window-plus-hold estimate for the dispatch, so a long hold can
   * never reserve less than its cycle can burn.
   */
  runnerMinutesReserveMinutes?: number;
  /** Trees one refill pass may buy; absent means the raised default of ten. */
  refillBudget?: number;
  /**
   * Allow a slot to start on a partially spent metered bucket when its remaining
   * allowance is known positive. Absent means false (untouched bucket required).
   */
  allowPartiallySpentBucket?: boolean;
  /** Demand-driven minimal floor and growth; absent means false (proactive shape). */
  demandDrivenGrowth?: boolean;
  /** Children built with the minimal startup root; clamped to 0..1. Absent means 0. */
  branchFloor?: number;
}

export interface PoolConfig {
  /** Ordered inventory; the supervisor fills exactly these slots. */
  slots: string[];
  defaults: PoolDefaults;
  /**
   * Proxy health memory settings. Optional on the wire so an old stored
   * document without it still loads; the server normalizes missing fields to
   * `DEFAULT_PROXY_SETTINGS` before publishing.
   */
  proxies?: ProxySettings;
  /** Server-set when the document is written; `0` means the defaults were never stored. */
  updatedAt: number;
}

/** Where an effective setting came from: stored config, environment or default. */
export type SettingSource = "config" | "environment" | "default";

/** One effective setting value with provenance. */
export interface EffectiveSetting<T> {
  value: T;
  source: SettingSource;
}

/** Effective PoolConfig defaults, environment overrides applied. */
export interface EffectivePoolDefaults {
  autoSpawnEnabled: EffectiveSetting<boolean>;
  maxTotalSlots: EffectiveSetting<number>;
  vpnTunnelCap: EffectiveSetting<number>;
}

export interface PoolSnapshot {
  version: typeof PROTOCOL_VERSION;
  /** The Durable Object's snapshot contract; see `SNAPSHOT_SCHEMA`. */
  schema: typeof SNAPSHOT_SCHEMA;
  now: number;
  exits: ExitRecord[];
  slots: SlotView[];
  /** Active Leases, without their signed tokens. */
  leases: LeaseView[];
  counts: PoolCounts;
  /** Most recent commands, newest last. Bounded by the Durable Object. */
  commands: CommandRecord[];
  /** Effective pool config: defaults until the operator stores one. */
  config: PoolConfig;
  /**
   * Effective auto-spawn, total-slot and tunnel-cap settings with their source
   * (stored config, environment override or built-in default). Optional so
   * snapshots written before the field existed still load.
   */
  effectiveDefaults?: EffectivePoolDefaults;
  /** Credential-free proxy health counts and records. */
  proxyHealth: ProxyHealthSummary;
  /** `owner/repo` the slot workflow runs in; empty when the worker is unconfigured. */
  repo: string;
}

export type CommandAction = "start" | "stop" | "rotate" | "drain";

/**
 * `queued` was accepted but not yet handed to a runner; `delivered` reached a
 * connected runner; `acked` was confirmed; `failed` had nowhere to go.
 */
export type CommandStatus = "queued" | "delivered" | "acked" | "failed";

export interface CommandRequest {
  action: CommandAction;
  /** Required for every action except `start`. */
  slot?: string;
  /** `rotate`: the exit IP to replace. `start`: a country code such as `US`. */
  arg?: string;
  /** `start` only: how the slot should be dispatched. */
  params?: StartParams;
}

/** Workflow inputs a cockpit may choose when it starts a slot. */
export interface StartParams {
  roots?: number;
  branch?: number;
  holdMinutes?: number;
  maxCycles?: number;
}

export interface CommandRecord {
  id: string;
  action: CommandAction;
  slot: string | null;
  arg: string | null;
  /** `start` only: the dispatch inputs that were requested. */
  params: StartParams | null;
  issuedAt: number;
  /** `ui`, `runner`, or `alarm`. */
  issuedBy: string;
  status: CommandStatus;
  result: string | null;
}

/**
 * Why supply is or is not producing new Exits, named for the cockpit. Additive
 * in live-proxy-funnel ticket 01: older reports omit it and load unchanged.
 */
export type SupplyReason = "filling" | "saturated" | "exhausted" | "cooling-down";

/** Why a Slot has no Gateway address, or `null` when it does. Distinct states, never a blank. */
export type GatewayNullReason =
  | "channel-disconnected"
  | "tunnel-not-published"
  | "tunnel-failed"
  | "lease-credential-missing";

/** How the Slot's channel to the Pool is doing, including a retrying first dial. */
export type ChannelStatus = "connected" | "connecting" | "retrying" | "disconnected";

/** The runner's channel-health view: first-dial failure and retry state, kept with the report. */
export interface ChannelHealthView {
  status: ChannelStatus;
  /**
   * True once the first dial failed before the channel ever opened. Retained
   * as history (with `attempts`) after a later dial succeeds, so a recovered
   * slot still shows that its first dial failed.
   */
  firstDialFailed: boolean;
  /** Connection attempts made so far. */
  attempts: number;
  /** True while a failed dial is scheduled to retry. */
  retrying: boolean;
  /** The last dial error, or `null` when the last attempt succeeded. */
  lastError: string | null;
  /** Epoch ms of the next scheduled retry, when one is scheduled. */
  nextRetryAt?: number | null;
}

/** Recent fresh-egress yield: whether new runners would bring new IPs, not duplicates. */
export interface FreshYieldView {
  /** Roots built in the recent window. */
  recentRoots: number;
  /** Of those, roots that produced a fresh, non-duplicate IP. */
  freshIps: number;
  /** Of those, roots that produced a duplicate IP. */
  duplicateIps: number;
  /** Overall read: yielding fresh egress with a healthy supply signal. */
  healthy: boolean;
  /** Epoch ms of the last fresh IP, or `null` when none has arrived. */
  lastFreshAt?: number | null;
}

/** Whether a spawn was approved, refused, or paced — and the named reason, always. */
export type SpawnDecisionOutcome = "approved" | "refused" | "paced";

/** One spawn decision, cockpit-visible: concurrency, outcome and reason, inventory versus demand. */
export interface SpawnDecisionView {
  outcome: SpawnDecisionOutcome;
  /** Named reason, e.g. `speculative-spawn-refused`, `channel-down`, `quota-paced`. */
  reason: string;
  /** Runners currently concurrent. */
  concurrentRunners: number;
  /** Baseline concurrency that needs no yield confidence. */
  baselineConcurrentRunners?: number;
  /** Hard maximum concurrency the decision was made against. */
  maxConcurrentRunners?: number;
  /** Usable fresh-IP inventory now. */
  inventory: number;
  /** Consumer demand now. */
  demand: number;
  /** The recent fresh-yield signal the decision relied on. */
  freshYield?: FreshYieldView;
}

/** Runner-minutes quota backstop state for the current day, in minutes. */
export interface RunnerMinutesQuotaView {
  /** Minutes already consumed, reconciled from finished cycles. */
  consumedMinutes: number;
  /** Minutes reserved by running or queued cycles. */
  reservedMinutes: number;
  /** The configurable daily ceiling. */
  ceilingMinutes: number;
  /** Ceiling minus consumed minus reserved. */
  headroomMinutes: number;
}

/** Changes spent and exits acquired for one bucket in one day window. */
export interface BucketDayCounter {
  /** The bucket's egress IP, or `null` when the runner could not attribute one. */
  bucket: string | null;
  /** The relay reset date when known, otherwise the event's UTC date. */
  day: string;
  changesSpent: number;
  exitsAcquired: number;
}

/** A runner's periodic self-report; the cockpit shows it without guessing. */
export interface RunnerReport {
  slot: string;
  bucket: string | null;
  country: string | null;
  phase: SlotPhase;
  leasable: number;
  uniqueIps: number;
  changesSpent: number;
  allowance: number | null;
  runId: string | null;
  /**
   * The Gateway the Slot published, or null when it runs none. Optional so a
   * report from a runner that predates the Gateway is still accepted.
   */
  gateway?: GatewayAddress | null;
  /**
   * Epoch ms when the hold ends; null before it starts and in the final report.
   * The same deadline the hold loop uses, so a Lease can never outlive it.
   */
  holdUntil?: number | null;
  /**
   * Supply state, optional so a stored report from before the saturation rule
   * still loads. `filling` still has Changes to spend, `saturated` is waiting out
   * a measured empty streak, `exhausted` was refused by the relay itself.
   */
  supply?: "filling" | "saturated" | "exhausted";
  /** The longest consecutive metered-empty purchase streak at publish time. */
  emptyPurchases?: number;
  /** Changes spent on purchases that produced no unique live Exit. */
  emptyChanges?: number;
  /** When supply last produced an accepted exit; `null` when none did. */
  lastProductiveAt?: number | null;
  /** Per bucket-day changes spent and exits acquired in this Cycle. */
  bucketDays?: BucketDayCounter[];
  /**
   * Named supply/cooldown reason (ticket 01, additive). Optional so a report
   * from a runner predating it still loads; `allowance` and `changesSpent`
   * above remain the bucket allowance and spend numbers.
   */
  supplyReason?: SupplyReason;
  /** Epoch ms when the current saturation cooldown ends; `null` when none runs. */
  cooldownEndsAt?: number | null;
  /** How many saturation cooldowns the home Bucket has entered in this episode. */
  cooldownsUsed?: number;
  /** Channel health, including a failed first dial still retrying. */
  channel?: ChannelHealthView;
  /** Why `gateway` is null; `null` exactly when a gateway is published. */
  gatewayReason?: GatewayNullReason | null;
  /** The latest spawn decision with its named reason (ticket 01, additive). */
  spawnDecision?: SpawnDecisionView;
  /** Runner-minutes quota backstop state (ticket 01, additive). */
  runnerMinutes?: RunnerMinutesQuotaView;
  /**
   * VPN Gate inventory summary and tunnel health from the latest refresh and
   * heartbeat. Optional so reports from older runners still load.
   */
  tunnelHealth?: SlotTunnelHealth;
  /**
   * Current consumer demand and pool-wide leasable exits from the latest pool
   * snapshot the runner received, plus whether demand exceeds the pool's
   * usable supply (leasable plus leased exits). Optional so a report from a
   * runner without the pool feed still loads.
   */
  demand?: number;
  poolLeasable?: number;
  demandExceedsLeasable?: boolean;
  /** Selected proxy's credential-free key `protocol:host:port`, when one was used. */
  proxyKey?: string | null;
  /**
   * The credential-free key of the Tuxler egress proxy while this Runner is
   * running; `null` when none is used or the Cycle has ended. Additive, so an
   * older report without it still loads and clears any stored key.
   */
  egressProxyKey?: string | null;
  /**
   * Named Cycle outcome for proxy health. Optional so an older report without
   * these fields still loads and is accepted.
   */
  proxyOutcome?: string | null;
}

export type ClientMessage =
  | { type: "hello"; role: "runner" | "ui" | "consumer" }
  | { type: "report"; report: RunnerReport }
  | { type: "ack"; id: string; ok: boolean; result?: string }
  | { type: "demand"; parallel: number; country?: string | null }
  | { type: "release"; id: string }
  | { type: "ping" };

export type ServerMessage =
  | {
      type: "hello";
      role: "runner" | "ui" | "consumer";
      slot: string | null;
      snapshot: PoolSnapshot;
    }
  | { type: "snapshot"; snapshot: PoolSnapshot }
  | { type: "command"; command: CommandRecord }
  | { type: "lease"; lease: Lease }
  | { type: "lease-lost"; id: string; reason: LeaseLostReason }
  | { type: "pong"; at: number }
  | { type: "error"; message: string };

export interface TicketResponse {
  ticket: string;
  expiresAt: number;
}

/** The role and slot a verified ticket grants, forwarded to the Durable Object. */
export interface TicketClaims {
  role: "runner" | "ui" | "consumer";
  slot: string | null;
  /** `runId` and `bucket` ride along so the cockpit knows the workflow run. */
  runId: string | null;
  bucket: string | null;
  expiresAt: number;
}
