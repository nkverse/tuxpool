/**
 * The duplicate-rate fold for the live probe.
 *
 * One scripted buy sequence, one summary. The relay is the only part that cannot
 * be unit-tested; this table is what makes a live run's evidence readable after
 * the fact. Duplicate identity is by IP across every buy, matching the ledger and
 * the shared registry, so a new port on an address already seen is still a
 * repeat. No test here touches the network.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyBuys,
  depletionBand,
  isRepeat,
  probeStopReason,
  remainingAllowance,
  type BuyObservation,
  type BuyVerdict,
  type DepletionBand,
} from "./duplicate-rate.ts";

interface ObservationRow {
  name: string;
  observed: BuyObservation;
  band: DepletionBand | null;
}

const BAND_ROWS: ObservationRow[] = [
  {
    name: "a fresh bucket is the first third",
    observed: { index: 1, kind: "limit", ip: null, port: null, changesUsed: 0, changesLimit: 30 },
    band: "first",
  },
  {
    name: "exactly one third is the start of the middle third",
    observed: { index: 1, kind: "limit", ip: null, port: null, changesUsed: 10, changesLimit: 30 },
    band: "middle",
  },
  {
    name: "just past one third is the middle third",
    observed: { index: 1, kind: "limit", ip: null, port: null, changesUsed: 11, changesLimit: 30 },
    band: "middle",
  },
  {
    name: "two thirds exactly is the last third",
    observed: { index: 1, kind: "limit", ip: null, port: null, changesUsed: 20, changesLimit: 30 },
    band: "last",
  },
  {
    name: "a fully spent bucket is the last third",
    observed: { index: 1, kind: "limit", ip: null, port: null, changesUsed: 30, changesLimit: 30 },
    band: "last",
  },
  {
    name: "no limit means no band",
    observed: { index: 1, kind: "limit", ip: null, port: null, changesUsed: 4, changesLimit: null },
    band: null,
  },
  {
    name: "no used count means no band",
    observed: { index: 1, kind: "limit", ip: null, port: null, changesUsed: null, changesLimit: 10 },
    band: null,
  },
  {
    name: "a zero limit is not divided by",
    observed: { index: 1, kind: "limit", ip: null, port: null, changesUsed: 0, changesLimit: 0 },
    band: null,
  },
];

for (const row of BAND_ROWS) {
  test(`depletionBand: ${row.name}`, () => {
    assert.equal(
      depletionBand(row.observed.changesUsed, row.observed.changesLimit),
      row.band,
    );
  });
}

/** The scripted run: 8 buys, 6 delivered addresses, 3 repeats, 2 refusals. */
const SEQUENCE: BuyObservation[] = [
  { index: 1, kind: "changed", ip: "198.51.100.1", port: 1000, changesUsed: 0, changesLimit: 10 },
  { index: 2, kind: "changed", ip: "198.51.100.1", port: 1000, changesUsed: 1, changesLimit: 10 },
  { index: 3, kind: "changed", ip: "198.51.100.2", port: 1001, changesUsed: 2, changesLimit: 10 },
  { index: 4, kind: "no-change", ip: "198.51.100.2", port: 1001, changesUsed: 3, changesLimit: 10 },
  { index: 5, kind: "limit", ip: null, port: null, changesUsed: 4, changesLimit: 10 },
  { index: 6, kind: "changed", ip: "198.51.100.1", port: 1002, changesUsed: 5, changesLimit: 10 },
  { index: 7, kind: "changed", ip: "198.51.100.3", port: 1003, changesUsed: 7, changesLimit: 10 },
  { index: 8, kind: "changed", ip: "198.51.100.2", port: 1004, changesUsed: 8, changesLimit: 10 },
];

interface VerdictRow {
  index: number;
  verdict: BuyVerdict;
  band: DepletionBand | null;
}

const VERDICT_ROWS: VerdictRow[] = [
  { index: 1, verdict: "distinct", band: "first" },
  { index: 2, verdict: "repeat-same-port", band: "first" },
  { index: 3, verdict: "distinct", band: "first" },
  { index: 4, verdict: "refusal", band: "first" },
  { index: 5, verdict: "refusal", band: "middle" },
  { index: 6, verdict: "repeat-new-port", band: "middle" },
  { index: 7, verdict: "distinct", band: "last" },
  { index: 8, verdict: "repeat-new-port", band: "last" },
];

test("every buy is classified by IP across the whole run", () => {
  const summary = classifyBuys(SEQUENCE);
  assert.equal(summary.buys.length, SEQUENCE.length);
  for (const row of VERDICT_ROWS) {
    const buy = summary.buys[row.index - 1];
    assert.equal(buy.verdict, row.verdict, `buy ${row.index} verdict`);
    assert.equal(buy.band, row.band, `buy ${row.index} band`);
  }
});

test("the summary counts distinct, repeat and refusal separately", () => {
  const summary = classifyBuys(SEQUENCE);
  assert.equal(summary.distinct, 3);
  assert.equal(summary.repeats, 3);
  assert.equal(summary.refusals, 2);
  assert.equal(summary.duplicateRate, 0.5, "3 repeats out of 6 delivered addresses");
});

test("same-IP/same-port is counted apart from same-IP/new-port", () => {
  const summary = classifyBuys(SEQUENCE);
  assert.equal(summary.sameIpSamePort, 1);
  assert.equal(summary.sameIpNewPort, 2);
  assert.equal(summary.sameIpSamePort + summary.sameIpNewPort, summary.repeats);
});

test("each depletion band reports its own rate", () => {
  const summary = classifyBuys(SEQUENCE);
  const [first, middle, last] = summary.bands;

  assert.equal(first.band, "first");
  assert.equal(first.buys, 4);
  assert.equal(first.distinct, 2);
  assert.equal(first.repeats, 1);
  assert.equal(first.refusals, 1);
  assert.equal(first.sameIpSamePort, 1);
  assert.equal(first.sameIpNewPort, 0);
  assert.equal(first.duplicateRate, 1 / 3);

  assert.equal(middle.band, "middle");
  assert.equal(middle.buys, 2);
  assert.equal(middle.distinct, 0);
  assert.equal(middle.repeats, 1);
  assert.equal(middle.refusals, 1);
  assert.equal(middle.duplicateRate, 1);

  assert.equal(last.band, "last");
  assert.equal(last.buys, 2);
  assert.equal(last.distinct, 1);
  assert.equal(last.repeats, 1);
  assert.equal(last.refusals, 0);
  assert.equal(last.duplicateRate, 0.5);
});

test("the summary counts Changes and relay outcome kinds", () => {
  const summary = classifyBuys(SEQUENCE);
  assert.equal(summary.changesSpent, 6, "without after-reads, a changed reply is counted");
  assert.equal(summary.changesMetered, "replies");
  assert.equal(summary.changesLimit, 10);
  assert.deepEqual(summary.outcomes, { changed: 6, "no-change": 1, limit: 1 });
});

test("Changes are metered by the bucket delta, because a repeated exit is not charged", () => {
  const summary = classifyBuys([
    { index: 1, kind: "changed", ip: "198.51.100.1", port: 1000, changesUsed: 0, changesUsedAfter: 1, changesLimit: 10 },
    { index: 2, kind: "changed", ip: "198.51.100.1", port: 1000, changesUsed: 1, changesUsedAfter: 1, changesLimit: 10 },
    { index: 3, kind: "changed", ip: "198.51.100.2", port: 1001, changesUsed: 1, changesUsedAfter: 2, changesLimit: 10 },
  ]);
  assert.equal(summary.changesSpent, 2, "two metered moves out of three changed replies");
  assert.equal(summary.changesMetered, "bucket");
  assert.equal(summary.distinct, 2);
  assert.equal(summary.repeats, 1);
});

test("a missing after-read falls back to counting changed replies", () => {
  const summary = classifyBuys([
    { index: 1, kind: "changed", ip: "198.51.100.1", port: 1000, changesUsed: 0, changesUsedAfter: 1, changesLimit: 10 },
    { index: 2, kind: "changed", ip: "198.51.100.2", port: 1001, changesUsed: 1, changesLimit: 10 },
  ]);
  assert.equal(summary.changesSpent, 2);
  assert.equal(summary.changesMetered, "replies");
});

test("buys with no readable bucket stay in the totals and out of the bands", () => {
  const summary = classifyBuys([
    { index: 1, kind: "changed", ip: "198.51.100.9", port: 1000, changesUsed: null, changesLimit: 10 },
    { index: 2, kind: "changed", ip: "198.51.100.9", port: 1001, changesUsed: null, changesLimit: 10 },
  ]);
  assert.equal(summary.distinct, 1);
  assert.equal(summary.repeats, 1);
  assert.equal(summary.duplicateRate, 0.5);
  assert.equal(summary.unbanded.buys, 2);
  assert.equal(summary.unbanded.repeats, 1);
  for (const band of summary.bands) assert.equal(band.buys, 0);
});

test("a changed reply with no address is a refusal, not a distinct exit", () => {
  const summary = classifyBuys([
    { index: 1, kind: "changed", ip: null, port: null, changesUsed: 0, changesLimit: 10 },
  ]);
  assert.equal(summary.refusals, 1);
  assert.equal(summary.distinct, 0);
  assert.equal(summary.repeats, 0);
  assert.equal(summary.duplicateRate, null);
});

test("no buys is an empty summary, not a crash", () => {
  const summary = classifyBuys([]);
  assert.equal(summary.buys.length, 0);
  assert.equal(summary.distinct, 0);
  assert.equal(summary.repeats, 0);
  assert.equal(summary.refusals, 0);
  assert.equal(summary.duplicateRate, null);
  assert.equal(summary.changesSpent, 0);
  assert.equal(summary.changesMetered, "replies");
  assert.equal(summary.changesLimit, null);
  assert.deepEqual(summary.outcomes, {});
  assert.deepEqual(
    summary.bands.map((band) => band.band),
    ["first", "middle", "last"],
  );
  assert.equal(summary.unbanded.buys, 0);
});

test("the first seen port decides same-port, so a changed port later is a new port", () => {
  const summary = classifyBuys([
    { index: 1, kind: "changed", ip: "198.51.100.4", port: 2000, changesUsed: 0, changesLimit: 10 },
    { index: 2, kind: "changed", ip: "198.51.100.4", port: 2001, changesUsed: 1, changesLimit: 10 },
    { index: 3, kind: "changed", ip: "198.51.100.4", port: 2000, changesUsed: 2, changesLimit: 10 },
  ]);
  assert.deepEqual(
    summary.buys.map((buy) => buy.verdict),
    ["distinct", "repeat-new-port", "repeat-same-port"],
    "the third buy reuses the first buy's port, not the second's",
  );
});

/**
 * The probe cap. The bug this pins: an unmetered home Bucket reports no
 * used/limit pair, and treating "no remaining figure" as "no allowance" stopped
 * the probe before buy 1. Only a **known** remaining figure of zero stops a buy.
 */
const STOP_ROWS: Array<{
  name: string;
  changesUsed: number | null;
  changesLimit: number | null;
  stop: "limit" | null;
  remaining: number | null;
}> = [
  {
    name: "an unmetered bucket has no figure to stop on",
    changesUsed: null,
    changesLimit: null,
    stop: null,
    remaining: null,
  },
  {
    name: "nine of ten Changes used still has one buy",
    changesUsed: 9,
    changesLimit: 10,
    stop: null,
    remaining: 1,
  },
  {
    name: "ten of ten Changes used is spent",
    changesUsed: 10,
    changesLimit: 10,
    stop: "limit",
    remaining: 0,
  },
  {
    name: "a used count above the limit is still spent",
    changesUsed: 12,
    changesLimit: 10,
    stop: "limit",
    remaining: 0,
  },
];

for (const row of STOP_ROWS) {
  test(`probeStopReason: ${row.name}`, () => {
    assert.equal(row.stop, probeStopReason(row.changesUsed, row.changesLimit));
    assert.equal(row.remaining, remainingAllowance(row.changesUsed, row.changesLimit));
  });
}

test("isRepeat names both duplicate verdicts and nothing else", () => {
  assert.equal(isRepeat("repeat-same-port"), true);
  assert.equal(isRepeat("repeat-new-port"), true);
  assert.equal(isRepeat("distinct"), false);
  assert.equal(isRepeat("refusal"), false);
});
