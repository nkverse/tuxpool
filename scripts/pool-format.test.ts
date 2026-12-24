/**
 * Snapshot formatting: readable lifetimes, per-source rows and the tables.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { PoolSnapshot } from "../packages/protocol/src/index.ts";

import {
  cell,
  formatLifetime,
  formatSnapshot,
  sourceRows,
  table,
} from "./lib/pool-format.mts";

function snapshot(overrides: Record<string, unknown> = {}): PoolSnapshot {
  return {
    version: 1,
    schema: 10,
    now: Date.parse("2026-12-23T15:57:39.704Z"),
    exits: [
      { source: "tuxler", slot: "slot-0" },
      { source: "p2p-residential", slot: "slot-0" },
      { source: "p2p-residential", slot: "slot-1" },
      { source: "vpngate", slot: "slot-1" },
    ],
    slots: [
      {
        slot: "slot-0",
        connected: true,
        leasable: 2,
        gateway: { host: "203.0.113.1", port: 1080 },
        runId: "1234567890",
      },
    ],
    leases: [
      {
        id: "lease-1",
        slot: "slot-0",
        source: "tuxler",
        exitIp: "198.51.100.1",
        consumer: "consumer-1",
        username: "user",
      },
    ],
    proxyHealth: {
      counts: { knownGood: 3, cooling: 0, untested: 0 },
      total: 3,
      records: [],
      bySource: {
        tuxler: { live: 1, averageLifetimeMs: 185_455, lifetimeSamples: 36 },
        "p2p-residential": { live: 2, averageLifetimeMs: null, lifetimeSamples: 0 },
        vpngate: { live: 1, averageLifetimeMs: 45_000, lifetimeSamples: 1 },
      },
    },
    ...overrides,
  } as unknown as PoolSnapshot;
}

test("formatLifetime shows ms, s or no samples", () => {
  assert.equal(formatLifetime(null), "no samples");
  assert.equal(formatLifetime(undefined), "no samples");
  assert.equal(formatLifetime(Number.NaN), "no samples");
  assert.equal(formatLifetime(0), "0 ms");
  assert.equal(formatLifetime(250), "250 ms");
  assert.equal(formatLifetime(1_000), "1.0 s");
  assert.equal(formatLifetime(185_455), "185.5 s");
});

test("table pads columns and cell renders empty values as a dash", () => {
  assert.equal(
    table(["a", "long"], [["1", "x"], ["2", ""]]),
    ["a  long", "-  ----", "1  x", "2"].join("\n"),
  );
  assert.equal(cell(null), "-");
  assert.equal(cell(""), "-");
  assert.equal(cell("value"), "value");
});

test("sourceRows counts exits and leases and reads proxyHealth.bySource", () => {
  assert.deepEqual(sourceRows(snapshot()), [
    ["tuxler", "1", "1", "1", "185.5 s", "36"],
    ["p2p-residential", "2", "0", "2", "no samples", "0"],
    ["vpngate", "1", "0", "1", "45.0 s", "1"],
  ]);
});

test("sourceRows tolerates an old snapshot without bySource", () => {
  const rows = sourceRows(
    snapshot({
      proxyHealth: { counts: { knownGood: 0, cooling: 0, untested: 0 }, total: 0, records: [] },
    }),
  );
  assert.deepEqual(rows, [
    ["tuxler", "1", "1", "-", "no samples", "-"],
    ["p2p-residential", "2", "0", "-", "no samples", "-"],
    ["vpngate", "1", "0", "-", "no samples", "-"],
  ]);
});

test("formatSnapshot includes per-source stats, slots and leases with source", () => {
  const output = formatSnapshot(snapshot());
  assert.match(output, /Snapshot at 2026-12-23T15:57:39\.704Z, schema 10/);
  assert.match(output, /Exits by source/);
  assert.match(output, /tuxler\s+1\s+1\s+1\s+185\.5 s\s+36/);
  assert.match(output, /p2p-residential\s+2\s+0\s+2\s+no samples\s+0/);
  assert.match(output, /vpngate\s+1\s+0\s+1\s+45\.0 s\s+1/);
  assert.match(output, /Slots/);
  assert.match(output, /slot-0\s+yes\s+2\s+203\.0\.113\.1:1080\s+1234567890/);
  assert.match(output, /Leases/);
  assert.match(output, /lease-1\s+slot-0\s+tuxler\s+198\.51\.100\.1\s+consumer-1\s+user/);
});
