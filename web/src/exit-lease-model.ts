/**
 * The cockpit's join between a Lease and the Exit row it holds.
 *
 * The snapshot publishes active Leases only, keyed by the private credential-free
 * Exit identity (`ip:port` or `p2p:<protocol>:<host>:<port>`), which is the same
 * address the Exits table uses for a row. A row therefore finds its holder in one
 * lookup instead of scanning the feed.
 */
import type { LeaseView } from "@tuxpool/protocol";

/** Index a snapshot's Leases by the Exit key they hold; the newest wins a clash. */
export function leaseByExit(
  leases: readonly LeaseView[],
): ReadonlyMap<string, LeaseView> {
  const byExit = new Map<string, LeaseView>();
  for (const lease of leases) {
    const held = byExit.get(lease.exit);
    if (held === undefined || lease.issuedAt >= held.issuedAt) {
      byExit.set(lease.exit, lease);
    }
  }
  return byExit;
}

/**
 * The Lease column's text: the Lease id is the identity, and the consumer that
 * holds it is named beside it. The signed token is never part of this view.
 */
export function leaseIdentity(lease: LeaseView | undefined): string | null {
  if (lease === undefined) return null;
  return lease.consumer === ""
    ? lease.id
    : `${lease.id} · ${lease.consumer}`;
}

/** The refused-token count to show, or `null` while the pool has refused none. */
export function leaseErrorCount(leaseErrors: number): number | null {
  return leaseErrors > 0 ? leaseErrors : null;
}
