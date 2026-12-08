import type { LeaseView } from "@tuxpool/protocol";

/**
 * Index a snapshot's Leases by the Exit they hold.
 *
 * The snapshot key is `${ip}:${port}`, the same address the table uses for a
 * row, so a row finds its holder in one lookup. The snapshot publishes active
 * Leases only; if two ever name the same Exit, the newest is the holder.
 */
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
