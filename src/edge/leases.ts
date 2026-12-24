/**
 * The Lease allocator: the one place that decides who gets which Exit.
 *
 * A pure function over the current Leases, the live Exits, the Slot views, and
 * the consumer demands. Exclusivity is proven once, here, so the Durable Object
 * only has to sign the token and send the message. An Exit qualifies only when
 * it is live, its Slot is connected, reported a Gateway, is not draining, and
 * has hold time left, no active Lease holds it, and its country matches.
 */
import {
  exitIdentity,
  exitProxyKey,
  type ExitRecord,
  type GatewayAddress,
  type LeaseView,
  type SlotView,
} from "../pool/protocol.ts";

/** The most work one consumer may ask the Pool to run in parallel, by default. */
export const MAX_CONSUMER_PARALLEL = 64;

/** The largest a configured parallel ceiling may be. */
export const MAX_CONSUMER_PARALLEL_CEILING = 1_000;

/** A Lease never outlives this ceiling, even when the Slot does not rotate. */
export const MAX_LEASE_MS = 30 * 60_000;

/** What one connected consumer asked for. */
export interface LeaseDemand {
  consumer: string;
  parallel: number;
  country: string | null;
}

/** One Exit the Pool should turn into a Lease for one consumer. */
export interface LeaseAssignment {
  consumer: string;
  exit: ExitRecord;
  gateway: GatewayAddress;
  /** The earlier of the Slot's hold deadline and the configured ceiling. */
  expiresAt: number;
}

export interface LeaseAllocationInput {
  /** Active Leases; an expired Lease no longer holds its Exit. */
  leases: readonly Pick<LeaseView, "consumer" | "exit" | "expiresAt">[];
  exits: readonly ExitRecord[];
  slots: readonly SlotView[];
  demands: readonly LeaseDemand[];
  /** Exit keys already promised to an in-flight Lease; never offered twice. */
  reserved: readonly string[];
  /**
   * Exit keys suppressed for one consumer, by consumer name (the rapid-release
   * backoff in the Durable Object). Suppression is per consumer: another
   * consumer may still be offered the same Exit, and the global leasable
   * count (`countLeasable`) is unaffected.
   */
  suppressedExits?: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * Credential-free proxy keys (`protocol:host:port` or `vpngate:<HostName>`)
   * that must not be leased, for example a free proxy or VPN Gate node
   * currently serving as a running Slot's Tuxler egress.
   */
  excludedProxyKeys?: ReadonlySet<string>;
  /** The Lease ceiling; the Slot's hold deadline may end a Lease sooner. */
  leaseMaxMs?: number;
  /** The consumer parallel ceiling; defaults to `MAX_CONSUMER_PARALLEL`. */
  maxParallel?: number;
  now: number;
}

/** What supply looks like with no demand attached. */
export interface LeasableInput {
  /** Active Leases; an expired Lease no longer holds its Exit. */
  leases: readonly Pick<LeaseView, "exit" | "expiresAt">[];
  exits: readonly ExitRecord[];
  slots: readonly SlotView[];
  /** Credential-free proxy keys that must not be leased right now. */
  excludedProxyKeys?: ReadonlySet<string>;
  now: number;
}

/** A consumer's Leases and the parallel it now asks for. */
export interface SurplusLeaseInput {
  /** Leases in issuance order, oldest first. */
  leases: readonly Pick<LeaseView, "id" | "consumer" | "issuedAt" | "expiresAt">[];
  consumer: string;
  parallel: number;
  now: number;
}

/** The Durable Object's configured ceiling, or the default when it is unset. */
export function readMaxConsumerParallel(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return MAX_CONSUMER_PARALLEL;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return MAX_CONSUMER_PARALLEL;
  return Math.max(
    1,
    Math.min(MAX_CONSUMER_PARALLEL_CEILING, Math.trunc(parsed)),
  );
}

/** Bound a declared demand to the documented range; a bad number is no demand. */
export function clampParallel(
  value: number,
  max: number = MAX_CONSUMER_PARALLEL,
): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(max, Math.trunc(value)));
}

/**
 * How many Exits the allocator could offer if demand were unlimited. This is the
 * snapshot's `counts.leasable`, so it answers "is the Pool empty?" from the same
 * rule that decides who gets what, not from a runner's own arithmetic.
 */
export function countLeasable(input: LeasableInput): number {
  const { now } = input;
  const used = new Set(
    input.leases.filter((lease) => lease.expiresAt > now).map((lease) => lease.exit),
  );
  return offerableExits(input).filter((record) => !used.has(exitIdentity(record))).length;
}

/**
 * The Lease ids a lower demand must end: the newest surplus first, so the
 * oldest identities survive. Table order breaks an issuance-time tie, because
 * Leases minted in one pass share an `issuedAt` but are appended in order.
 */
export function surplusLeaseIds(input: SurplusLeaseInput): string[] {
  const active = input.leases
    .map((lease, index) => ({ lease, index }))
    .filter(
      (entry) =>
        entry.lease.consumer === input.consumer && entry.lease.expiresAt > input.now,
    );
  const surplus = active.length - Math.max(0, Math.trunc(input.parallel));
  if (surplus <= 0) return [];
  return active
    .sort(
      (left, right) =>
        right.lease.issuedAt - left.lease.issuedAt || right.index - left.index,
    )
    .slice(0, surplus)
    .map((entry) => entry.lease.id);
}

/**
 * Return one assignment per Exit the Pool may hand out now. A consumer keeps
 * its existing count, so a second call offers only the difference up to its
 * parallel bound. Demands are served in rounds so one consumer cannot take the
 * whole supply before the next is considered.
 *
 * A Slot that is draining keeps the Leases it holds but is offered no new ones,
 * and a Slot whose hold is over offers nothing at all.
 */
export function allocateLeases(input: LeaseAllocationInput): LeaseAssignment[] {
  const { now } = input;
  const leaseMaxMs = input.leaseMaxMs ?? MAX_LEASE_MS;
  const maxParallel = input.maxParallel ?? MAX_CONSUMER_PARALLEL;
  const active = input.leases.filter((lease) => lease.expiresAt > now);
  const used = new Set(active.map((lease) => lease.exit));
  for (const key of input.reserved) used.add(key);
  const held = new Map<string, number>();
  for (const lease of active) {
    held.set(lease.consumer, (held.get(lease.consumer) ?? 0) + 1);
  }

  const slots = new Map(input.slots.map((slot) => [slot.slot, slot]));
  // Order by age, then by source-neutral facts. Across sources an exact tie
  // stays in insertion order (comparator returns 0), so the `p2p:` identity
  // prefix can never systematically win or lose; identity ordering applies only
  // within one source.
  const exits = offerableExits(input, slots).sort((left, right) => {
    const age = left.firstSeen - right.firstSeen;
    if (age !== 0) return age;
    const ip = left.ip.localeCompare(right.ip);
    if (ip !== 0) return ip;
    if (left.port !== right.port) return left.port - right.port;
    const leftSource = left.source ?? "tuxler";
    const rightSource = right.source ?? "tuxler";
    if (leftSource !== rightSource) return 0;
    return exitIdentity(left).localeCompare(exitIdentity(right));
  });

  const pending = input.demands
    .map((entry) => ({
      ...entry,
      remaining:
        clampParallel(entry.parallel, maxParallel) - (held.get(entry.consumer) ?? 0),
    }))
    .filter((entry) => entry.remaining > 0);

  const assignments: LeaseAssignment[] = [];
  let offered = true;
  while (offered) {
    offered = false;
    for (const entry of pending) {
      if (entry.remaining <= 0) continue;
      const record = exits.find(
        (candidate) =>
          !used.has(exitIdentity(candidate)) &&
          countryMatches(candidate, entry.country) &&
          !(input.suppressedExits?.get(entry.consumer)?.has(exitIdentity(candidate)) ?? false),
      );
      if (record === undefined) continue;
      const slot = slots.get(record.slot);
      if (slot === undefined || slot.gateway === null) continue;
      used.add(exitIdentity(record));
      entry.remaining -= 1;
      assignments.push({
        consumer: entry.consumer,
        exit: record,
        gateway: slot.gateway,
        expiresAt: Math.min(now + leaseMaxMs, slot.holdUntil ?? Number.POSITIVE_INFINITY),
      });
      offered = true;
    }
  }
  return assignments;
}

/** Every Exit the allocator would consider now, without the per-Lease filter. */
function offerableExits(
  input: {
    exits: readonly ExitRecord[];
    slots: readonly SlotView[];
    excludedProxyKeys?: ReadonlySet<string>;
    now: number;
  },
  slots: ReadonlyMap<string, SlotView> = new Map(
    input.slots.map((slot) => [slot.slot, slot]),
  ),
): ExitRecord[] {
  return input.exits.filter((record) =>
    isOfferable(record, slots, input.now, input.excludedProxyKeys),
  );
}

/**
 * Whether the allocator may offer this Exit at all: it is live, its Slot is
 * connected and published a Gateway, is not draining, still has hold time, and
 * a P2P or VPN Gate Exit's proxy key is not excluded as a running Slot egress.
 */
function isOfferable(
  record: ExitRecord,
  slots: ReadonlyMap<string, SlotView>,
  now: number,
  excludedProxyKeys: ReadonlySet<string> | undefined,
): boolean {
  if (!record.live) return false;
  const proxyKey = exitProxyKey(record);
  if (proxyKey !== null && excludedProxyKeys?.has(proxyKey) === true) return false;
  const slot = slots.get(record.slot);
  return (
    slot !== undefined &&
    slot.connected &&
    slot.gateway !== null &&
    slot.runtime !== "draining" &&
    slot.retiring !== true &&
    (slot.holdUntil === null || slot.holdUntil > now)
  );
}

/**
 * A null or blank demand accepts any country. Otherwise an ISO claim matches
 * first, and the display name is the fallback, both case-insensitively.
 */
function countryMatches(record: ExitRecord, demand: string | null): boolean {
  if (demand === null || demand.trim() === "") return true;
  const wanted = demand.trim().toLowerCase();
  const claims = [record.relayCountryIso, record.registryCountry, record.probedCountry];
  if (claims.some((claim) => claim !== null && claim !== undefined && claim.toLowerCase() === wanted)) {
    return true;
  }
  return record.country !== null && record.country.toLowerCase() === wanted;
}
