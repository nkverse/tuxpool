import type { PoolSnapshot } from "@tuxpool/protocol";

/** The headline totals the cockpit shows above the tables. */
export interface PoolTotals {
  exits: number;
  uniqueIps: number;
  leasable: number;
  connectedSlots: number;
  changesSpent: number;
  /** `null` when no connected slot is metered; render it as `unmetered`. */
  allowanceLeft: number | null;
  duplicatesRemoved: number;
}

/**
 * Derive the totals from one snapshot.
 *
 * Inventory counts come from `counts` (the pool's own tally). Changes spent is
 * summed across slots. Allowance is summed only over *connected, metered*
 * slots: a disconnected slot's allowance says nothing about current headroom,
 * and a `null` allowance is unmetered, not zero.
 */
export function computeTotals(snapshot: PoolSnapshot): PoolTotals {
  let changesSpent = 0;
  let allowanceLeft = 0;
  let metered = false;

  for (const slot of snapshot.slots) {
    changesSpent += slot.changesSpent;
    if (slot.connected && slot.allowance !== null) {
      allowanceLeft += slot.allowance;
      metered = true;
    }
  }

  return {
    exits: snapshot.counts.exits,
    uniqueIps: snapshot.counts.uniqueIps,
    leasable: snapshot.counts.leasable,
    connectedSlots: snapshot.counts.connectedSlots,
    changesSpent,
    allowanceLeft: metered ? allowanceLeft : null,
    duplicatesRemoved: snapshot.counts.duplicatesRemoved,
  };
}
