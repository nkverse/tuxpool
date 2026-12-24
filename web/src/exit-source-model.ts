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

export interface ExitSourceDescriptor {
  source: ExitSource;
  /** The tag text: `tuxler`, `p2p-residential` or `vpngate`. */
  label: ExitSource;
  /** The human summary label (for example `VPN Gate`). */
  displayLabel: string;
  /** Token color used by the shared source tag. */
  tagColor: "gray" | "blue" | "purple";
  /** True only for the P2P source, the one with free-feed attribution. */
  hasSecondaryFeed: boolean;
}

/** One source descriptor keyed by the canonical ExitSource union. */
export const EXIT_SOURCE_DESCRIPTORS: Readonly<
  Record<ExitSource, ExitSourceDescriptor>
> = {
  tuxler: {
    source: "tuxler",
    label: "tuxler",
    displayLabel: "Tuxler",
    tagColor: "gray",
    hasSecondaryFeed: false,
  },
  "p2p-residential": {
    source: "p2p-residential",
    label: "p2p-residential",
    displayLabel: "P2P residential",
    tagColor: "blue",
    hasSecondaryFeed: true,
  },
  vpngate: {
    source: "vpngate",
    label: "vpngate",
    displayLabel: "VPN Gate",
    tagColor: "purple",
    hasSecondaryFeed: false,
  },
};

export function exitSourceDescriptor(source: ExitSource): ExitSourceDescriptor {
  return EXIT_SOURCE_DESCRIPTORS[source];
}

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
  const descriptor = exitSourceDescriptor(source);
  const feed =
    descriptor.hasSecondaryFeed &&
    typeof exit.feed === "string" &&
    exit.feed.trim() !== ""
      ? exit.feed.trim()
      : null;
  return { source, label: descriptor.label, secondary: feed };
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
