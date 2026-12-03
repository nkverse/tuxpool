import assert from "node:assert/strict";
import { test } from "node:test";

import type { SlotView } from "./protocol.ts";
import { formatAge, slotRowModel } from "./slot-table-model.ts";

const NOW = 1_700_000_000_000;

function slot(overrides: Partial<SlotView>): SlotView {
  return {
    slot: "slot-0",
    desired: "running",
    bucket: null,
    country: null,
    phase: "offline",
    connected: false,
    leasable: 0,
    uniqueIps: 0,
    changesSpent: 0,
    allowance: null,
    runId: null,
    connectedAt: null,
    lastSeen: NOW - 5_000,
    ...overrides,
  };
}

test("desired running with no runner reads waiting for supervisor", () => {
  const row = slotRowModel(slot({ desired: "running", connected: false }), NOW);

  assert.equal(row.phaseLabel, "waiting for supervisor");
  assert.equal(row.phaseTone, "warning");
  assert.equal(row.connected, false);
});

test("intent-only stopped slot shows offline, not connected and zeros", () => {
  const row = slotRowModel(
    slot({
      desired: "stopped",
      connected: false,
      phase: "offline",
      changesSpent: 0,
      allowance: null,
      lastSeen: NOW - 120_000,
    }),
    NOW,
  );

  assert.equal(row.phaseLabel, "offline");
  assert.equal(row.connected, false);
  assert.equal(row.desiredLabel, "stopped");
  assert.equal(row.spentLabel, "0");
  assert.equal(row.allowanceLabel, "—");
  assert.equal(row.bucketLabel, "—");
  assert.equal(row.countryLabel, "—");
  assert.equal(row.ageLabel, "2m");
});

test("allowance is unmetered when connected and null", () => {
  const row = slotRowModel(
    slot({ connected: true, phase: "holding", allowance: null }),
    NOW,
  );

  assert.equal(row.allowanceLabel, "unmetered");
});

test("allowance is the number when connected and metered", () => {
  const row = slotRowModel(
    slot({ connected: true, phase: "holding", allowance: 42 }),
    NOW,
  );

  assert.equal(row.allowanceLabel, "42");
});

test("disconnected slot never shows a stale allowance", () => {
  const row = slotRowModel(
    slot({ connected: false, desired: "running", allowance: 42 }),
    NOW,
  );

  assert.equal(row.allowanceLabel, "—");
});

test("age counts from connectedAt when connected", () => {
  const row = slotRowModel(
    slot({
      connected: true,
      phase: "holding",
      connectedAt: NOW - 90_000,
      lastSeen: NOW - 1_000,
    }),
    NOW,
  );

  assert.equal(row.ageLabel, "1m");
});

test("run link points at the matching GitHub run", () => {
  const row = slotRowModel(
    slot({ runId: "123456", connected: true, phase: "holding" }),
    NOW,
    "pilotxstudioinc/tuxpool",
  );

  assert.equal(
    row.runHref,
    "https://github.com/pilotxstudioinc/tuxpool/actions/runs/123456",
  );
});

test("run link is absent without a run id or repo", () => {
  assert.equal(slotRowModel(slot({ runId: null }), NOW, "o/r").runHref, null);
  assert.equal(slotRowModel(slot({ runId: "1" }), NOW, "").runHref, null);
});

test("the row carries the raw phase for control decisions", () => {
  assert.equal(
    slotRowModel(slot({ connected: true, phase: "draining" }), NOW).phase,
    "draining",
  );
});

test("formatAge is compact and never negative", () => {
  assert.equal(formatAge(0), "0s");
  assert.equal(formatAge(45_000), "45s");
  assert.equal(formatAge(90_000), "1m");
  assert.equal(formatAge(3 * 3_600_000), "3h");
  assert.equal(formatAge(50 * 3_600_000), "2d");
  assert.equal(formatAge(-1), "—");
});
