/**
 * The pool protocol as the cockpit sees it (version 1).
 *
 * This is a mirror of the wire contract in `src/pool/protocol.ts`, not an
 * import: the browser bundle must not pull in worker code. Keep the shape in
 * sync by hand when the worker protocol changes; extra runtime fields are
 * ignored, so an additive worker change cannot break this client.
 */

export const PROTOCOL_VERSION = 1;

export type SlotPhase = "building" | "holding" | "draining" | "stopped" | "offline";

export interface ExitRecord {
  ip: string;
  port: number;
  country: string | null;
  city: string | null;
  slot: string;
  /** The runner's own egress IP — its bucket. */
  bucket: string | null;
  live: boolean;
  firstSeen: number;
  lastSeen: number;
}

export interface SlotView {
  slot: string;
  /** Durable operator intent, independent of any runner. */
  desired: "running" | "stopped";
  bucket: string | null;
  country: string | null;
  phase: SlotPhase;
  connected: boolean;
  leasable: number;
  uniqueIps: number;
  changesSpent: number;
  /** Changes this slot may still spend; `null` is unmetered. */
  allowance: number | null;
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
  /** `0` means the defaults were never stored. */
  updatedAt: number;
}

export type CommandAction = "start" | "stop" | "rotate" | "drain";
export type CommandStatus = "queued" | "delivered" | "acked" | "failed";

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
  params: StartParams | null;
  issuedAt: number;
  issuedBy: string;
  status: CommandStatus;
  result: string | null;
}

export interface PoolSnapshot {
  version: typeof PROTOCOL_VERSION;
  now: number;
  exits: ExitRecord[];
  slots: SlotView[];
  counts: PoolCounts;
  commands: CommandRecord[];
  /** Effective pool config: defaults until the operator stores one. */
  config: PoolConfig;
  /** `owner/repo` the slot workflow runs in; empty when unconfigured. */
  repo: string;
}

export type ServerMessage =
  | { type: "hello"; role: "runner" | "ui"; slot: string | null; snapshot: PoolSnapshot }
  | { type: "snapshot"; snapshot: PoolSnapshot }
  | { type: "command"; command: CommandRecord }
  | { type: "pong"; at: number }
  | { type: "error"; message: string };
