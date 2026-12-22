/**
 * The cockpit's three Destinations and their hash mapping.
 *
 * Unknown hashes, including the retired `#/commands`, fall back to Slots so an
 * old bookmark cannot open a screen that no longer exists.
 */
export type View = "slots" | "exits" | "config";

export const DESTINATIONS = {
  slots: "#/slots",
  exits: "#/exits",
  config: "#/config",
} as const satisfies Record<View, string>;

export function viewFromHash(hash: string): View {
  const view = (Object.entries(DESTINATIONS) as Array<[View, string]>).find(
    ([, href]) => hash === href,
  )?.[0];
  return view ?? "slots";
}
