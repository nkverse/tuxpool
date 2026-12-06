/**
 * Did an exit outlive the session that created it?
 *
 * The live script (`scripts/probe-lifetime.mts`) observes one exit at a time. This
 * module turns that observation into one word, so the only part of the experiment
 * that depends on the relay is the observation itself. Nothing here guesses: an
 * endpoint outage or an unknown reply is `not-measured`, never evidence that the
 * exit died.
 */
import type { ProbeResult } from "./tree.ts";

/**
 * What one probe says about one exit.
 *
 *   works         traffic through the exit reached the endpoint and it saw this exit
 *   wrong-egress  traffic flowed, but from another address (the exit is gone or shared)
 *   busy          the relay named the exit busy to a second connection
 *   refused       the relay hung the tunnel up: this session no longer owns the port
 *   timeout       the tunnel opened but nothing answered
 *   not-measured  the observation says nothing about the exit
 */
export type LifetimeVerdict =
  | "works"
  | "wrong-egress"
  | "busy"
  | "refused"
  | "timeout"
  | "not-measured";

/** The fields of a probe result this module reads; `tree.ts` stays the owner of the kind. */
export interface LifetimeObservation {
  kind: ProbeResult["kind"];
  ip?: string | null;
  detail?: string | null;
}

/** What two concurrent probes of the same exit amount to. */
export type ConcurrentSummary = "both-work" | "partial" | "busy" | "neither" | "not-measured";

/** One root, one child, and no retries: the experiment never needs a fifth change. */
export const MAX_LIFETIME_CHANGES = 4;

/** Whether one more change still fits inside the experiment's cap. */
export function canSpend(spent: number, cap: number = MAX_LIFETIME_CHANGES): boolean {
  return spent < cap;
}

function mentions(detail: string | null | undefined, pattern: RegExp): boolean {
  return pattern.test(detail ?? "");
}

/**
 * Classify one probe result against the exit's expected egress IP.
 *
 * Order matters. `ok`/`mismatch` are the only kinds that carry an address, so the
 * "no expected IP and no observed IP" guard applies there alone: a `tunnel` reply
 * that says `busy` is still useful evidence without an IP. A `tunnel` detail is
 * searched case-insensitively for `busy` first, because busy is the relay naming a
 * live exit rather than a dead one, then for a timeout, and is otherwise a refusal.
 */
export function classifyLifetime(
  result: LifetimeObservation,
  expectedIp: string | null,
): LifetimeVerdict {
  const seenIp = result.ip ?? null;

  if (result.kind === "ok" || result.kind === "mismatch") {
    if (expectedIp === null && seenIp === null) return "not-measured";
    if (result.kind === "ok" && seenIp !== null && seenIp === expectedIp) return "works";
    return "wrong-egress";
  }

  if (result.kind === "timeout") return "timeout";
  if (result.kind === "endpoint") return "not-measured";

  if (result.kind === "tunnel") {
    if (mentions(result.detail, /busy/i)) return "busy";
    if (mentions(result.detail, /timeout|timed\s*out/i)) return "timeout";
    return "refused";
  }

  return "not-measured";
}

/**
 * Fold two concurrent probes of the same exit into one summary.
 *
 * `busy` outranks everything: it is the relay explicitly naming the exit busy, which
 * is stronger evidence than either connection succeeding. A single success is
 * `partial`; an inconclusive result only wins when nothing conclusive was seen.
 */
export function summariseConcurrent(a: LifetimeVerdict, b: LifetimeVerdict): ConcurrentSummary {
  if (a === "busy" || b === "busy") return "busy";
  if (a === "works" && b === "works") return "both-work";
  if (a === "works" || b === "works") return "partial";
  if (a === "not-measured" || b === "not-measured") return "not-measured";
  return "neither";
}
