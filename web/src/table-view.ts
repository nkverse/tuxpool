/**
 * The view controls both template tables share: the surface breakpoint where a
 * docked inspector becomes a sheet, and the density choices its view popover
 * offers. One copy keeps the two destinations behaving the same way.
 */

export const COMPACT_SURFACE_QUERY =
  "(max-width: 768px), (max-width: 1024px) and (pointer: coarse) and (hover: none)";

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
