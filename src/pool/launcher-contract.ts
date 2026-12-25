/**
 * The runtime-agnostic Slot launcher contract. Pool core and every launcher
 * implementation depend on this module, which imports no Node or Cloudflare
 * runtime types.
 */
import type { PoolDefaults } from "./config.ts";
import type { EffectivePoolDefaults, StartParams } from "./protocol.ts";

/**
 * How long one launcher start or run-evidence read may take before it is
 * abandoned. Starts run one after another in a reconcile pass, so a hung call
 * would otherwise stall every slot behind it; the bound turns it into a named
 * failed command and the pass moves on.
 */
export const DISPATCH_TIMEOUT_MS = 15_000;

/** A launcher failure already named for the operator, never a raw secret-bearing error. */
export class SlotLauncherError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SlotLauncherError";
  }
}

/** Everything a launcher needs to start one Runner for a Slot. */
export interface SlotLaunchRequest {
  /** Canonical Slot name, e.g. `slot-0` or `auto-0`. */
  slot: string;
  /** Country or other free-form start argument from the Command. */
  arg: string | null;
  /** Numeric start overrides from the Command, when supplied. */
  params: StartParams | null;
  /** Stored Pool start defaults. */
  defaults: PoolDefaults;
  /** Effective auto-spawn, ceiling and tunnel-cap settings with provenance. */
  effective: EffectivePoolDefaults;
  /** Launcher inputs derived from the start request and Pool defaults. */
  inputs: Record<string, string>;
}

/** The successful result of starting one Runner. */
export interface SlotLaunchResult {
  /** Human result recorded on the delivered Command, e.g. `workflow dispatched`. */
  result: string;
  /** Launcher-assigned run id, stored on the Slot before a Runner connects. */
  runId: string | null;
  /** Opaque launcher handle, stored on Slot state when the launcher owns it. */
  ref: string | null;
}

/** A cancellation or teardown request for a launcher-owned run. */
export interface SlotCancelRequest {
  slot: string;
  runId: string | null;
  ref: string | null;
  reason: "removed" | "stop" | "drain";
}

/** The Slot launcher contract the Pool core depends on. */
export interface SlotLauncher {
  /** Stable launcher name for diagnostics, e.g. `local` or `github`. */
  readonly name: string;
  /** Whether the launcher has the configuration it needs to start a Runner. */
  isConfigured(): boolean;
  /** Operator-facing reason a start would fail when not configured. */
  unconfiguredReason(): string;
  /** Start one Runner for the Slot, or throw a named SlotLauncherError. */
  start(request: SlotLaunchRequest): Promise<SlotLaunchResult>;
  /**
   * Live queued or running launcher runs for the candidate Slots, or `null`
   * when evidence cannot be read. An absent Slot in a non-null set is not alive.
   */
  readRunEvidence(slots: readonly string[]): Promise<ReadonlySet<string> | null>;
  /** Cancel or remove a launcher-owned run; never blocks Slot removal. */
  cancel(request: SlotCancelRequest): Promise<void>;
  /**
   * Remove launcher-owned runs that no live Slot can own at Pool server boot,
   * for example local Runner containers left by a crash or restart. Optional:
   * launchers without stale local resources omit it.
   */
  reapStale?(): Promise<void>;
}

/** Name a launcher failure for a failed Command without echoing raw exceptions. */
export function launcherFailureMessage(error: unknown): string {
  if (error instanceof SlotLauncherError) return error.message;
  const detail =
    error instanceof Error && error.message.trim() !== ""
      ? error.message.trim()
      : "unknown error";
  return `slot launcher failed (${detail})`;
}
