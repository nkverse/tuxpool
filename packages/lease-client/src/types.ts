/**
 * The wire types this package speaks, mirrored on purpose.
 *
 * `@tuxpool/lease-client` must compile outside the tuxpool repository: another
 * repository consumes it as a `file:` dependency or vendors this source, and
 * neither has tuxpool's tsconfig path alias for `@tuxpool/protocol`. So the
 * shapes below are copied from `packages/protocol/src/index.ts` rather than
 * imported from it. Only the wire types the client reads are mirrored, plus the
 * types their message members reach: nothing else from the protocol module.
 *
 * Two copies drift. `types.test.ts` imports these and the real protocol types
 * and fails to compile if any of the five exported shapes diverge, so a change
 * to the contract breaks the build instead of the consumer.
 */

/** What a runner reports it is doing; the runner-facing protocol does not change. */
type SlotPhase = "building" | "holding" | "draining" | "stopped" | "offline";

/** How a published runtime state reads: a tone the cockpit can tokenise. */
type SlotTone = "success" | "warning" | "error" | "neutral";

/** One operator action and the machine's decision to accept or refuse it. */
interface SlotActionView {
  action: CommandAction;
  enabled: boolean;
  label: string;
  /** Non-null exactly when `enabled` is false. */
  reason: string | null;
}

/** The address a consumer dials for one Slot's Gateway. */
interface GatewayAddress {
  host: string;
  port: number;
}

/** Where an Exit came from. Consumers see it read-only. */
type ExitSource = "tuxler" | "p2p-residential" | "vpngate";

/** The upstream dial protocol of a `p2p-residential` Exit. */
type ProxyProtocol = "socks5" | "http";

/**
 * One Exit reserved for one consumer until release, loss, or expiry. The Pool
 * never re-points an active Lease at a different Exit, and a Lease never names
 * its relay port: the signed token carries that address to the Gateway.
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

/** A Lease as the snapshot publishes it: no credential, plus its consumer and key. */
type LeaseView = Omit<Lease, "password"> & { consumer: string; exit: string };

/** Why the Pool ended a Lease; the consumer hears exactly one per Lease. */
export type LeaseLostReason =
  | "dead"
  | "expired"
  | "unregistered"
  | "slot-gone"
  | "gateway-changed"
  | "demand-reduced";

/** One hop in the chain a child exit is dialled through, root first. */
interface RelayHop {
  /** The relay server serving this hop's port. */
  relayHost: string;
  port: number;
  /** The hop's residential egress identity, for evidence and duplicate checks. */
  ip: string;
}

interface ExitRecord {
  /** The exit address the relay gave us. Two records with the same IP are duplicates. */
  ip: string;
  /** The relay server that serves `port`. */
  relayHost?: string | null;
  /** The relay's port for that exit; `(relayHost, port)` identifies one held tunnel. */
  port: number;
  /** 0 for a root, 1 for a child; null only for a record written before the field existed. */
  depth?: number | null;
  /** The parent chain to dial before `(relayHost, port)`, root first. */
  via?: RelayHop[] | null;
  country: string | null;
  city: string | null;
  /** The slot (or runner) that holds it, e.g. `slot-3`. */
  slot: string;
  /** Where the Exit came from; legacy records without it load as `tuxler`. */
  source: ExitSource;
  /** Free-feed registry name for a P2P Exit; never holds credentials. */
  feed?: string | null;
  /** Upstream proxy protocol for a P2P Exit. */
  protocol?: ProxyProtocol;
  /** Upstream proxy host for a P2P Exit; the identity never includes credentials. */
  host?: string | null;
  /** The runner's own egress IP — its bucket. */
  bucket: string | null;
  /** True while the last probe passed and is fresh; the Durable Object computes it. */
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

/** What a slot is actually doing now. */
type RuntimeState =
  | "awaiting-supervisor"
  | "building"
  | "holding"
  | "draining"
  | "stopping"
  | "stopped"
  | "lost";

interface SlotTunnelCleanupStatus {
  state: "idle" | "running" | "done" | "failed";
  at: number | null;
  detail: string | null;
}

interface SlotTunnelStatusSummary {
  active: number;
  usExits: number;
  stopped: boolean;
  egress: {
    identity: string;
    state: string;
    detail: string | null;
  } | null;
  cleanup: SlotTunnelCleanupStatus;
}

interface SlotTunnelSkip {
  reason: string;
  detail: string;
}

interface SlotTunnelFailure {
  identity: string;
  reason: string;
  detail: string;
  at: number;
}

interface SlotTunnelHealth {
  egressNode: string | null;
  activeUsExitTunnels: number;
  lastRefreshAt: number | null;
  onlineUsNodes: number;
  cap?: number;
  usExitCapacity?: number;
  status?: SlotTunnelStatusSummary | null;
  skip?: SlotTunnelSkip | null;
  lastFailure?: SlotTunnelFailure | null;
}

interface SlotTunnelHealthView extends SlotTunnelHealth {
  cap: number;
  usExitCapacity: number;
  status: SlotTunnelStatusSummary | null;
  skip: SlotTunnelSkip | null;
  lastFailure: SlotTunnelFailure | null;
  stale: boolean;
}

/** Pool-level auto-spawn reconciliation decision, named for the cockpit. */
interface AutoSpawnDecisionView {
  reason: string;
  desiredAutoSlots: number;
  liveAutoSlots: number;
  declaredSlots: number;
  onlineUsNodes: number;
  maxTotalSlots: number;
  tunnelCap: number;
}

interface SlotView {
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
   * The credential-free proxy key `protocol:host:port` currently used as this
   * running Slot's Tuxler egress, or null when none is reported. Optional so
   * snapshots written before the field existed still load.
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
  /** Epoch ms when the runner's hold ends; a Lease never outlives it. */
  holdUntil: number | null;
  /** Named supply reason from the latest runner report, or `null` (ticket 02, additive). */
  supplyReason?: SupplyReason | null;
  /** Epoch ms the current saturation cooldown ends, or `null` when none runs. */
  cooldownEndsAt?: number | null;
  /** Saturation cooldowns the home Bucket has entered in this episode. */
  cooldownsUsed?: number;
  /** The latest spawn decision a runner reported, or `null`. */
  spawnDecision?: SpawnDecisionView | null;
  /** Runner-minutes quota state a runner reported, or `null`. */
  runnerMinutes?: RunnerMinutesQuotaView | null;
  /** VPN Gate tunnel health and inventory summary; optional for older snapshots. */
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

interface PoolCounts {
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

interface PoolDefaults {
  /** ISO-2 country code, or `any`. */
  country: string;
  roots: number;
  branch: number;
  holdMinutes: number;
  maxCycles: number;
  /** Auto-spawn enabled; absent means true. */
  autoSpawnEnabled?: boolean;
  /** Total slot ceiling, valid range 1..50; absent means 8. */
  maxTotalSlots?: number;
  /** Per-slot VPN tunnel cap, valid range 2..64; absent means 32. */
  vpnTunnelCap?: number;
  /** Daily runner-minutes backstop ceiling; absent means 720. */
  runnerMinutesCeilingMinutes?: number;
  /** Per-cycle runner-minutes reserve; absent means 55. */
  runnerMinutesReserveMinutes?: number;
  /** Trees one refill pass may buy; absent means ten. */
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

interface ProxySettings {
  knownGoodTtlMs: number;
  hardCooldownMs: number;
  softCooldownMs: number;
  runnerFailureCooldownMs: number;
  retentionMs: number;
  maxRecords: number;
}

type ProxyStatus = "known-good" | "cooling" | "untested";

interface ProxyRecordView {
  key: string;
  /** Feed or verdict attribution; not the Exit source vocabulary. */
  source: string | null;
  /** The Exit source this proxy was observed as, or null. */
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

interface ExitSourceSummary {
  /** Exits of this source currently held in the Pool. */
  live: number;
  /** Mean observed lifetime in ms from born to died; null when no samples exist. */
  averageLifetimeMs: number | null;
  /** Completed lifetime samples recorded in proxy health memory. */
  lifetimeSamples: number;
}

interface ProxyHealthSummary {
  counts: {
    knownGood: number;
    cooling: number;
    untested: number;
  };
  total: number;
  records: ProxyRecordView[];
  /** Per-source live Exit counts and observed lifetime evidence (additive). */
  bySource?: Partial<Record<ExitSource, ExitSourceSummary>>;
}

type SettingSource = "config" | "environment" | "default";

interface EffectiveSetting<T> {
  value: T;
  source: SettingSource;
}

interface EffectivePoolDefaults {
  autoSpawnEnabled: EffectiveSetting<boolean>;
  maxTotalSlots: EffectiveSetting<number>;
  vpnTunnelCap: EffectiveSetting<number>;
}

interface PoolConfig {
  /** Ordered inventory; the supervisor fills exactly these slots. */
  slots: string[];
  defaults: PoolDefaults;
  proxies?: ProxySettings;
  /** Server-set when the document is written; `0` means the defaults were never stored. */
  updatedAt: number;
}

interface PoolSnapshot {
  version: 1;
  /** The Durable Object's snapshot contract; see `SNAPSHOT_SCHEMA` in the protocol. */
  schema: 10;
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
  /** Effective settings with provenance; absent on older snapshots. */
  effectiveDefaults?: EffectivePoolDefaults;
  /** Credential-free proxy health counts and records. */
  proxyHealth: ProxyHealthSummary;
  /** `owner/repo` the slot workflow runs in; empty when the worker is unconfigured. */
  repo: string;
}

type CommandAction = "start" | "stop" | "rotate" | "drain";

/** `queued` accepted, `delivered` reached a runner, `acked` confirmed, `failed` nowhere to go. */
type CommandStatus = "queued" | "delivered" | "acked" | "failed";

/** Workflow inputs a cockpit may choose when it starts a slot. */
interface StartParams {
  roots?: number;
  branch?: number;
  holdMinutes?: number;
  maxCycles?: number;
}

interface CommandRecord {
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
type SupplyReason = "filling" | "saturated" | "exhausted" | "cooling-down";

/** Why a Slot has no Gateway address, or `null` when it does. Distinct states, never a blank. */
type GatewayNullReason =
  | "channel-disconnected"
  | "tunnel-not-published"
  | "tunnel-failed"
  | "lease-credential-missing";

/** How the Slot's channel to the Pool is doing, including a retrying first dial. */
type ChannelStatus = "connected" | "connecting" | "retrying" | "disconnected";

/** The runner's channel-health view: first-dial failure and retry state, kept with the report. */
interface ChannelHealthView {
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
interface FreshYieldView {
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
type SpawnDecisionOutcome = "approved" | "refused" | "paced";

/** One spawn decision, cockpit-visible: concurrency, outcome and reason, inventory versus demand. */
interface SpawnDecisionView {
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
interface RunnerMinutesQuotaView {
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
interface BucketDayCounter {
  /** The bucket's egress IP, or `null` when the runner could not attribute one. */
  bucket: string | null;
  /** The relay reset date when known, otherwise the event's UTC date. */
  day: string;
  changesSpent: number;
  exitsAcquired: number;
}

/** A runner's periodic self-report; the cockpit shows it without guessing. */
interface RunnerReport {
  slot: string;
  bucket: string | null;
  country: string | null;
  phase: SlotPhase;
  leasable: number;
  uniqueIps: number;
  changesSpent: number;
  allowance: number | null;
  runId: string | null;
  /** The Gateway the Slot published, or null when it runs none. */
  gateway?: GatewayAddress | null;
  /** Epoch ms when the hold ends; null before it starts and in the final report. */
  holdUntil?: number | null;
  /** Supply state, optional so a stored report from before the saturation rule still loads. */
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
  /** VPN Gate inventory summary and tunnel health from the latest refresh. */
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
