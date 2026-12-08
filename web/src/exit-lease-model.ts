/**
 * The cockpit's join between a Lease and the Exit row it holds.
 *
 * The snapshot publishes active Leases only, keyed by the private registry key
 * `ip:port`, which is the same address the Exits table uses for a row. A row
 * therefore finds its holder in one lookup instead of scanning the feed.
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

/** The consumer label holding an Exit, or `null` when the snapshot offers it. */
export function leaseHolder(lease: LeaseView | undefined): string | null {
  return lease === undefined ? null : lease.consumer;
}
