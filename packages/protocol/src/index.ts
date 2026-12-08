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
export const SNAPSHOT_SCHEMA = 6;

export type { RuntimeState, SlotIntent } from "./deadlines.ts";
export {
  isRuntimeState,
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
  issuedAt: number;
  /** The earlier of the Exit's rotation deadline and the lease ceiling. */
  expiresAt: number;
}

/**
 * A Lease as the snapshot publishes it: no credential, plus its consumer and the
 * private registry key `ip:port` the cockpit joins its rows on.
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

export interface SlotView {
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
  /**
   * Epoch ms when the runner's hold ends, set from the same deadline its hold
   * loop uses. A Lease never outlives it; null before the hold and after it.
   */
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

export interface PoolCounts {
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
