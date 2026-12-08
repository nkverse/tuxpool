/**
 * The Lease allocator: the one place that decides who gets which Exit.
 *
 * A pure function over the current Leases, the live Exits, the Slot views, and
 * the consumer demands. Exclusivity is proven once, here, so the Durable Object
 * only has to sign the token and send the message. An Exit qualifies only when
 * it is live, its Slot is connected, reported a Gateway, is not draining, and
 * has hold time left, no active Lease holds it, and its country matches.
 */
import type { ExitRecord, GatewayAddress, LeaseView, SlotView } from "../pool/protocol.ts";

/** The most work one consumer may ask the Pool to run in parallel. */
export const MAX_CONSUMER_PARALLEL = 64;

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
  /** The Lease ceiling; the Slot's hold deadline may end a Lease sooner. */
  leaseMaxMs?: number;
  now: number;
}

/** Bound a declared demand to the documented range; a bad number is no demand. */
export function clampParallel(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(MAX_CONSUMER_PARALLEL, Math.trunc(value)));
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
  const active = input.leases.filter((lease) => lease.expiresAt > now);
  const used = new Set(active.map((lease) => lease.exit));
  const held = new Map<string, number>();
  for (const lease of active) {
    held.set(lease.consumer, (held.get(lease.consumer) ?? 0) + 1);
  }

  const slots = new Map(input.slots.map((slot) => [slot.slot, slot]));
  const exits = input.exits
    .filter((record) => record.live)
    .filter((record) => {
      const slot = slots.get(record.slot);
      return (
        slot !== undefined &&
        slot.connected &&
        slot.gateway !== null &&
        slot.runtime !== "draining" &&
        (slot.holdUntil === null || slot.holdUntil > now)
      );
    })
    .sort(
      (left, right) =>
        left.firstSeen - right.firstSeen ||
        left.ip.localeCompare(right.ip) ||
        left.port - right.port,
    );

  const pending = input.demands
    .map((entry) => ({
      ...entry,
      remaining: clampParallel(entry.parallel) - (held.get(entry.consumer) ?? 0),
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
          !used.has(exitKey(candidate)) && countryMatches(candidate, entry.country),
      );
      if (record === undefined) continue;
      const slot = slots.get(record.slot);
      if (slot === undefined || slot.gateway === null) continue;
      used.add(exitKey(record));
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

/** The registry key for an Exit; one Lease per key. */
export function exitKey(record: Pick<ExitRecord, "ip" | "port">): string {
  return `${record.ip}:${record.port}`;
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
