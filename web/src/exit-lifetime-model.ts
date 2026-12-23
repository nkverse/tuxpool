/**
 * Per-source Exit lifetime rows for the Pool summary.
 *
 * The Snapshot carries `proxyHealth.bySource`, but older snapshots omit it.
 * Every source the summary renders gets a complete row, with zero live counts,
 * no average lifetime and zero samples until evidence exists.
 */
import type { ExitSource, ExitSourceSummary, PoolSnapshot } from "@tuxpool/protocol";

export interface SourceLifetimeRow {
  source: ExitSource;
  label: string;
  live: number;
  averageLifetimeMs: number | null;
  lifetimeSamples: number;
  /** Compact duration text, or `no samples` when nothing has completed. */
  averageLabel: string;
}

const EXIT_SOURCE_ORDER: readonly ExitSource[] = ["tuxler", "p2p-residential"];

const EXIT_SOURCE_LABELS: Record<ExitSource, string> = {
  tuxler: "Tuxler",
  "p2p-residential": "P2P residential",
};

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function average(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function summaryFor(
  snapshot: Pick<PoolSnapshot, "proxyHealth"> | { proxyHealth?: unknown },
  source: ExitSource,
): ExitSourceSummary {
  const bySource = (
    snapshot.proxyHealth as { bySource?: Partial<Record<ExitSource, unknown>> } | undefined
  )?.bySource;
  const entry = bySource?.[source];
  if (entry === null || typeof entry !== "object") {
    return { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 };
  }
  const fields = entry as Record<string, unknown>;
  return {
    live: count(fields.live),
    averageLifetimeMs: average(fields.averageLifetimeMs),
    lifetimeSamples: count(fields.lifetimeSamples),
  };
}

/** Format a mean lifetime in ms for the compact summary line. */
function formatAverageLifetime(ms: number | null): string {
  if (ms === null) return "no samples";
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) return seconds === 0 ? `${totalMinutes}m` : `${totalMinutes}m ${seconds}s`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

/** One compact row per Exit source in the fixed Tuxler then P2P order. */
export function sourceLifetimeRows(
  snapshot: Pick<PoolSnapshot, "proxyHealth"> | { proxyHealth?: unknown },
): SourceLifetimeRow[] {
  return EXIT_SOURCE_ORDER.map((source) => {
    const summary = summaryFor(snapshot, source);
    return {
      source,
      label: EXIT_SOURCE_LABELS[source],
      live: summary.live,
      averageLifetimeMs: summary.averageLifetimeMs,
      lifetimeSamples: summary.lifetimeSamples,
      averageLabel: formatAverageLifetime(summary.averageLifetimeMs),
    };
  });
}
