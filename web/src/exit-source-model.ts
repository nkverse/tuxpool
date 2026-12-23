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
  type ExitRecord,
  type ExitSource,
} from "@tuxpool/protocol";

export interface ExitSourceDisplay {
  source: ExitSource;
  /** The tag text: `tuxler` or `p2p-residential`. */
  label: ExitSource;
  /** The free-feed name for a P2P Exit, secondary attribution only. */
  secondary: string | null;
}

function exitSource(exit: Pick<ExitRecord, "source"> | { source?: unknown }): ExitSource {
  return exit.source === "p2p-residential" ? "p2p-residential" : "tuxler";
}

export function exitSourceDisplay(
  exit: Pick<ExitRecord, "source" | "feed"> | { source?: unknown; feed?: unknown },
): ExitSourceDisplay {
  const source = exitSource(exit);
  if (source === "tuxler") {
    return { source, label: "tuxler", secondary: null };
  }
  const feed =
    typeof exit.feed === "string" && exit.feed.trim() !== "" ? exit.feed.trim() : null;
  return { source, label: "p2p-residential", secondary: feed };
}

/** The credential-free row address and lease-join key. */
export function exitAddress(
  exit: Pick<ExitRecord, "ip" | "port" | "source" | "protocol" | "host">,
): string {
  return exitIdentity(exit);
}

/** The Exits a Slot holds, sorted by their credential-free identity. */
export function exitsHeldBySlot(
  exits: readonly ExitRecord[],
  slot: string,
): ExitRecord[] {
  return exits
    .filter((exit) => exit.slot === slot)
    .sort((left, right) => exitAddress(left).localeCompare(exitAddress(right)));
}
