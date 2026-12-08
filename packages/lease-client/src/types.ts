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

interface SlotView {
  slot: string;
  /** Durable operator intent, independent of any runner. */
  desired: "running" | "stopped";
  /** The runner's own egress IP — its bucket. */
  bucket: string | null;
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
  /** Epoch ms when the runner's hold ends; a Lease never outlives it. */
  holdUntil: number | null;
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
}

interface PoolDefaults {
  /** ISO-2 country code, or `any`. */
  country: string;
  roots: number;
  branch: number;
  holdMinutes: number;
  maxCycles: number;
}

interface PoolConfig {
  /** Ordered inventory; the supervisor fills exactly these slots. */
  slots: string[];
  defaults: PoolDefaults;
  /** Server-set when the document is written; `0` means the defaults were never stored. */
  updatedAt: number;
}

interface PoolSnapshot {
  version: 1;
  /** The Durable Object's snapshot contract; see `SNAPSHOT_SCHEMA` in the protocol. */
  schema: 6;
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
