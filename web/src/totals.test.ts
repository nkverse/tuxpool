import assert from "node:assert/strict";
import { test } from "node:test";

import type { PoolSnapshot } from "@tuxpool/protocol";
import { computeTotals } from "./totals.ts";

function snapshot(over: Partial<PoolSnapshot> = {}): PoolSnapshot {
  return {
    version: 1,
    schema: 9,
    now: 1_700_000_000_000,
    exits: [],
    slots: [],
    leases: [],
    counts: {
      exits: 0,
      uniqueIps: 0,
      leasable: 0,
      demand: 0,
      slots: 0,
      connectedSlots: 0,
      leased: 0,
      leaseErrors: 0,
      duplicatesRemoved: 0,
      leasesIssued: 0,
      leasesExpiredWhileHeld: 0,
      leasesEndedByDemandReduction: 0,
      leasesEndedByLoss: 0,
      leasesReleased: 0,
    },
    commands: [],
    config: {
      slots: [],
      defaults: {
        country: "US",
        roots: 10,
        branch: 2,
        holdMinutes: 30,
        maxCycles: 500,
      },
      updatedAt: 0,
    },
    proxyHealth: {
      counts: { knownGood: 0, cooling: 0, untested: 0 },
      total: 0,
      records: [],
    },
    repo: "owner/repo",
    ...over,
  };
}

test("source lifetime rows default both sources for an older snapshot without bySource", () => {
  const totals = computeTotals(snapshot());
  assert.deepEqual(
    totals.sourceLifetimes.map((row) => ({
      source: row.source,
      live: row.live,
      averageLifetimeMs: row.averageLifetimeMs,
      lifetimeSamples: row.lifetimeSamples,
      averageLabel: row.averageLabel,
    })),
    [
      {
        source: "tuxler",
        live: 0,
        averageLifetimeMs: null,
        lifetimeSamples: 0,
        averageLabel: "no samples",
      },
      {
        source: "p2p-residential",
        live: 0,
        averageLifetimeMs: null,
        lifetimeSamples: 0,
        averageLabel: "no samples",
      },
    ],
  );
});

test("source lifetime rows show both sources' live counts and average observed lifetime", () => {
  const totals = computeTotals(
    snapshot({
      proxyHealth: {
        counts: { knownGood: 0, cooling: 0, untested: 0 },
        total: 0,
        records: [],
        bySource: {
          tuxler: { live: 4, averageLifetimeMs: 125_000, lifetimeSamples: 3 },
          "p2p-residential": { live: 2, averageLifetimeMs: 3_600_000, lifetimeSamples: 2 },
        },
      },
    }),
  );
  assert.deepEqual(
    totals.sourceLifetimes.map((row) => ({
      source: row.source,
      label: row.label,
      live: row.live,
      averageLifetimeMs: row.averageLifetimeMs,
      lifetimeSamples: row.lifetimeSamples,
      averageLabel: row.averageLabel,
    })),
    [
      {
        source: "tuxler",
        label: "Tuxler",
        live: 4,
        averageLifetimeMs: 125_000,
        lifetimeSamples: 3,
        averageLabel: "2m 5s",
      },
      {
        source: "p2p-residential",
        label: "P2P residential",
        live: 2,
        averageLifetimeMs: 3_600_000,
        lifetimeSamples: 2,
        averageLabel: "1h",
      },
    ],
  );
});

test("a partial bySource fills the missing source with zero defaults", () => {
  const totals = computeTotals(
    snapshot({
      proxyHealth: {
        counts: { knownGood: 0, cooling: 0, untested: 0 },
        total: 0,
        records: [],
        bySource: {
          tuxler: { live: 1, averageLifetimeMs: null, lifetimeSamples: 0 },
        },
      },
    }),
  );
  assert.deepEqual(
    totals.sourceLifetimes.map((row) => [row.source, row.live, row.averageLabel]),
    [
      ["tuxler", 1, "no samples"],
      ["p2p-residential", 0, "no samples"],
    ],
  );
});
