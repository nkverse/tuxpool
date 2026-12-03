/**
 * Shared display formatting.
 *
 * Ages appear in both the slot and exit tables, so one helper keeps their
 * vocabulary identical: a compact relative duration, never a negative.
 */

const NONE = "—";

/** Compact relative duration: `45s`, `12m`, `3h`, `2d`. */
export function formatAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return NONE;
  const seconds = Math.floor(ms / 1_000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
