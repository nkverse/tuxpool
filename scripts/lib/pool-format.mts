/**
 * Pure formatting for `scripts/snapshot.mts`: plain columns, readable
 * lifetimes, and per-source rows built from the snapshot body.
 */
import {
  EXIT_SOURCES,
  type ExitSource,
  type PoolSnapshot,
} from "../../packages/protocol/src/index.ts";

/** Render plain columns with two spaces between them and no box characters. */
export function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map(row => (row[index] ?? "").length)),
  );
  const line = (cells: string[]): string =>
    cells.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join("  ").trimEnd();
  return [
    line(headers),
    widths.map(width => "-".repeat(width)).join("  "),
    ...rows.map(line),
  ].join("\n");
}

export function cell(value: string | null | undefined): string {
  return value === null || value === undefined || value === "" ? "-" : value;
}

/** Readable observed lifetime: milliseconds under one second, seconds above. */
export function formatLifetime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "no samples";
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  return `${(ms / 1_000).toFixed(1)} s`;
}

function countBySource(
  items: ReadonlyArray<{ source?: unknown }> | undefined,
  source: ExitSource,
): number {
  if (!Array.isArray(items)) return 0;
  return items.filter(item => item.source === source).length;
}

/** One row per Exit source: counts, live count, average lifetime and samples. */
export function sourceRows(snapshot: PoolSnapshot): string[][] {
  const bySource = snapshot.proxyHealth?.bySource;
  return EXIT_SOURCES.map(source => {
    const summary = bySource?.[source];
    return [
      source,
      String(countBySource(snapshot.exits, source)),
      String(countBySource(snapshot.leases, source)),
      summary === undefined ? "-" : String(summary.live),
      formatLifetime(summary?.averageLifetimeMs),
      summary === undefined ? "-" : String(summary.lifetimeSamples),
    ];
  });
}

export function formatSnapshot(snapshot: PoolSnapshot): string {
  const captured = new Date(snapshot.now).toISOString();
  const lines = [
    `Snapshot at ${captured}, schema ${snapshot.schema}`,
    `${snapshot.slots.length} slot(s), ${snapshot.slots.filter(slot => slot.connected).length} connected, ${snapshot.leases.length} lease(s)`,
    "",
    "Exits by source",
    table(
      ["source", "exits", "leases", "live", "averageLifetime", "samples"],
      sourceRows(snapshot),
    ),
    "",
    "Slots",
  ];

  if (snapshot.slots.length === 0) {
    lines.push("(none)");
  } else {
    lines.push(
      table(
        ["slot", "connected", "leasable", "gateway", "runId"],
        snapshot.slots.map(slot => [
          slot.slot,
          slot.connected ? "yes" : "no",
          String(slot.leasable),
          slot.gateway === null ? "-" : `${slot.gateway.host}:${slot.gateway.port}`,
          cell(slot.runId),
        ]),
      ),
    );
  }

  lines.push("", "Leases");
  if (snapshot.leases.length === 0) {
    lines.push("(none)");
  } else {
    lines.push(
      table(
        ["id", "slot", "source", "exitIp", "consumer", "username"],
        snapshot.leases.map(lease => [
          lease.id,
          lease.slot,
          cell(lease.source),
          lease.exitIp,
          cell(lease.consumer),
          cell(lease.username),
        ]),
      ),
    );
  }

  return lines.join("\n");
}
