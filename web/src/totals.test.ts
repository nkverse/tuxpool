import assert from "node:assert/strict";
import { test } from "node:test";

import type { PoolSnapshot } from "@tuxpool/protocol";
import { computeTotals } from "./totals.ts";

function snapshot(over: Partial<PoolSnapshot> = {}): PoolSnapshot {
  return {
    version: 1,
    schema: 10,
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

test("source lifetime rows default all sources for an older snapshot without bySource", () => {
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
      {
        source: "vpngate",
        live: 0,
        averageLifetimeMs: null,
        lifetimeSamples: 0,
        averageLabel: "no samples",
      },
    ],
  );
});

test("source lifetime rows show all sources' live counts and average observed lifetime", () => {
  const totals = computeTotals(
    snapshot({
      proxyHealth: {
        counts: { knownGood: 0, cooling: 0, untested: 0 },
        total: 0,
        records: [],
        bySource: {
          tuxler: { live: 4, averageLifetimeMs: 125_000, lifetimeSamples: 3 },
          "p2p-residential": { live: 2, averageLifetimeMs: 3_600_000, lifetimeSamples: 2 },
          vpngate: { live: 1, averageLifetimeMs: 45_000, lifetimeSamples: 1 },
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
      {
        source: "vpngate",
        label: "VPN Gate",
        live: 1,
        averageLifetimeMs: 45_000,
        lifetimeSamples: 1,
        averageLabel: "45s",
      },
    ],
  );
});

test("mixed Tuxler and P2P Exits supply the headline leasable total while changes stay Tuxler-only", () => {
  const base = snapshot();
  const totals = computeTotals(
    snapshot({
      exits: [
        {
          ip: "198.51.100.1",
          relayHost: "server1.ipsharkk.com",
          port: 30_001,
          depth: 0,
          via: [],
          country: "United States",
          city: null,
          slot: "slot-a",
          source: "tuxler",
          bucket: "203.0.113.9",
          live: true,
          firstSeen: 1,
          lastSeen: 1,
        },
        {
          ip: "198.51.100.2",
          relayHost: null,
          port: 1080,
          depth: 0,
          via: [],
          country: "United States",
          city: null,
          slot: "slot-a",
          source: "p2p-residential",
          feed: "stormsia",
          protocol: "socks5",
          host: "192.0.2.10",
          bucket: "203.0.113.9",
          live: true,
          firstSeen: 2,
          lastSeen: 2,
        },
      ],
      slots: [
        {
          slot: "slot-a",
          desired: "running",
          bucket: "203.0.113.9",
          country: "US",
          connected: true,
          leasable: 2,
          uniqueIps: 2,
          changesSpent: 3,
          allowance: 7,
          runId: null,
          gateway: { host: "127.0.0.1", port: 41_000 },
          holdUntil: null,
          connectedAt: 1,
          lastSeen: 1,
          runtime: "holding",
          runtimeLabel: "holding",
          runtimeTone: "success",
          runtimeSince: 1,
          runtimeDeadlineMs: null,
          runtimeDeadlineAt: null,
          actions: [],
        },
      ],
      counts: {
        ...base.counts,
        exits: 2,
        uniqueIps: 2,
        leasable: 2,
        slots: 1,
        connectedSlots: 1,
      },
    }),
  );

  assert.equal(totals.exits, 2);
  assert.equal(totals.uniqueIps, 2);
  assert.equal(totals.leasable, 2, "both sources count in the Cockpit supply total");
  assert.equal(totals.changesSpent, 3, "changes spent stay Tuxler-only");
  assert.equal(totals.allowanceLeft, 7);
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
      ["vpngate", 0, "no samples"],
    ],
  );
});
