/**
 * The wire contract between runners, the cockpit, and the pool Durable Object.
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
import type { PoolConfig } from "./config.ts";
import type { ExitRecord } from "./registry.ts";

export type { PoolConfig, PoolDefaults } from "./config.ts";

export const PROTOCOL_VERSION = 1;

/** What a slot is doing, as the cockpit should show it. */
export type SlotPhase = "building" | "holding" | "draining" | "stopped" | "offline";

export interface SlotView {
  slot: string;
  /** Durable operator intent, independent of any runner. */
  desired: "running" | "stopped";
  /** The runner's own egress IP — its bucket. */
  bucket: string | null;
  country: string | null;
  phase: SlotPhase;
  /** True while a runner socket is attached. */
  connected: boolean;
  leasable: number;
  uniqueIps: number;
  changesSpent: number;
  /** Changes this slot may still spend; `null` is unmetered. */
  allowance: number | null;
  /** GitHub Actions run id, when the runner was started by the workflow. */
  runId: string | null;
  connectedAt: number | null;
  lastSeen: number;
}

export interface PoolCounts {
  exits: number;
  uniqueIps: number;
  leasable: number;
  slots: number;
  connectedSlots: number;
  /** Duplicates evicted since this pool document was created. */
  duplicatesRemoved: number;
}

export interface PoolSnapshot {
  version: typeof PROTOCOL_VERSION;
  now: number;
  exits: ExitRecord[];
  slots: SlotView[];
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
}

export type ClientMessage =
  | { type: "hello"; role: "runner" | "ui" }
  | { type: "report"; report: RunnerReport }
  | { type: "ack"; id: string; ok: boolean; result?: string }
  | { type: "ping" };

export type ServerMessage =
  | { type: "hello"; role: "runner" | "ui"; slot: string | null; snapshot: PoolSnapshot }
  | { type: "snapshot"; snapshot: PoolSnapshot }
  | { type: "command"; command: CommandRecord }
  | { type: "pong"; at: number }
  | { type: "error"; message: string };

export interface TicketResponse {
  ticket: string;
  expiresAt: number;
}

/** The role and slot a verified ticket grants, forwarded to the Durable Object. */
export interface TicketClaims {
  role: "runner" | "ui";
  slot: string | null;
  /** `runId` and `bucket` ride along so the cockpit knows the workflow run. */
  runId: string | null;
  bucket: string | null;
  expiresAt: number;
}
