/**
 * The view controls both template tables share: the surface breakpoint where a
 * docked inspector becomes a sheet, and the density choices its view popover
 * offers. One copy keeps the two destinations behaving the same way.
 */

export const COMPACT_SURFACE_QUERY =
  "(max-width: 768px), (max-width: 1024px) and (pointer: coarse) and (hover: none)";

/**
 * Config's narrow nav/detail switch, as the settings template ships it:
 * inclusive at 768px. Deliberately a separate contract from the shell's
 * explicit `mobileNav={{ breakpoint: "md" }}` (wide at equality, 768px) and
 * from the compact-surface query above; the three are named here so "narrow"
 * has one definition per mechanism, with no numbers changed.
 */
export const CONFIG_NARROW_QUERY = "(max-width: 768px)";

export const DENSITY_OPTIONS = [
  { value: "compact", label: "Compact" },
  { value: "balanced", label: "Balanced" },
  { value: "spacious", label: "Spacious" },
] as const;

export type Density = (typeof DENSITY_OPTIONS)[number]["value"];

/** RadioList reports a plain string; keep it inside the known density set. */
export function densityFrom(value: string): Density {
  return (
    DENSITY_OPTIONS.find(option => option.value === value)?.value ?? "compact"
  );
}
