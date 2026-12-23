/**
 * Pure display decisions for an Exit's source label and its row identity.
 *
 * The Cockpit shows the source read-only. Older snapshots may omit `source`, so
 * every display path defaults a missing label to `tuxler`. The row identity is
 * the shared credential-free identity helper, never a local `ip:port` string,
 * so a P2P Lease joins the same P2P row it was issued for.
 */
import {
  exitIdentity,
  isExitSource,
  type ExitRecord,
  type ExitSource,
} from "@tuxpool/protocol";

export interface ExitSourceDisplay {
  source: ExitSource;
  /** The tag text: `tuxler`, `p2p-residential` or `vpngate`. */
  label: ExitSource;
  /** The free-feed name for a P2P Exit, secondary attribution only. */
  secondary: string | null;
}

export function exitSourceDisplay(
  exit: Pick<ExitRecord, "source" | "feed"> | { source?: unknown; feed?: unknown },
): ExitSourceDisplay {
  const source: ExitSource = isExitSource(exit.source) ? exit.source : "tuxler";
  if (source === "tuxler") {
    return { source, label: "tuxler", secondary: null };
  }
  if (source === "vpngate") {
    return { source, label: "vpngate", secondary: null };
  }
  const feed =
    typeof exit.feed === "string" && exit.feed.trim() !== "" ? exit.feed.trim() : null;
  return { source, label: "p2p-residential", secondary: feed };
}

/** The Exits a Slot holds, sorted by their credential-free identity. */
export function exitsHeldBySlot(
  exits: readonly ExitRecord[],
  slot: string,
): ExitRecord[] {
  return exits
    .filter((exit) => exit.slot === slot)
    .sort((left, right) => exitIdentity(left).localeCompare(exitIdentity(right)));
}
