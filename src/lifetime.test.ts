/**
 * The exit-lifetime verdict.
 *
 * One probe observation, one word. The live relay is the only part that cannot be
 * unit-tested; this table is what makes a run's evidence readable after the fact.
 * No test here touches the network.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_LIFETIME_CHANGES,
  canSpend,
  classifyLifetime,
  summariseConcurrent,
  type ConcurrentSummary,
  type LifetimeVerdict,
  type LifetimeObservation,
} from "./lifetime.ts";

interface Row {
  name: string;
  observed: LifetimeObservation;
  expectedIp: string | null;
  verdict: LifetimeVerdict;
}

const ROWS: Row[] = [
  {
    name: "an endpoint that sees the expected IP works",
    observed: { kind: "ok", ip: "198.51.100.7" },
    expectedIp: "198.51.100.7",
    verdict: "works",
  },
  {
    name: "an endpoint that sees another IP proves the egress is wrong",
    observed: { kind: "ok", ip: "203.0.113.9" },
    expectedIp: "198.51.100.7",
    verdict: "wrong-egress",
  },
  {
    name: "a probe mismatch is wrong egress even with no detail",
    observed: { kind: "mismatch", ip: "203.0.113.9" },
    expectedIp: "198.51.100.7",
    verdict: "wrong-egress",
  },
  {
    name: "a mismatch with no observed IP is still wrong egress when an IP was expected",
    observed: { kind: "mismatch" },
    expectedIp: "198.51.100.7",
    verdict: "wrong-egress",
  },
  {
    name: "a timeout is a timeout",
    observed: { kind: "timeout", detail: "timeout" },
    expectedIp: "198.51.100.7",
    verdict: "timeout",
  },
  {
    name: "an endpoint failure measures nothing about the exit",
    observed: { kind: "endpoint", detail: "endpoint answered HTTP 503" },
    expectedIp: "198.51.100.7",
    verdict: "not-measured",
  },
  {
    name: "the relay saying busy is busy, case-insensitively",
    observed: { kind: "tunnel", detail: "the relay said BUSY" },
    expectedIp: "198.51.100.7",
    verdict: "busy",
  },
  {
    name: "a tunnel detail that mentions busy is busy",
    observed: { kind: "tunnel", detail: "exit busy for 24.90.211.117:32516" },
    expectedIp: "198.51.100.7",
    verdict: "busy",
  },
  {
    name: "a tunnel detail that mentions a timeout is a timeout",
    observed: { kind: "tunnel", detail: "connect timed out" },
    expectedIp: "198.51.100.7",
    verdict: "timeout",
  },
  {
    name: "a tunnel detail with the word timeout is a timeout",
    observed: { kind: "tunnel", detail: "timeout" },
    expectedIp: "198.51.100.7",
    verdict: "timeout",
  },
  {
    name: "an ordinary tunnel hang-up is a refusal",
    observed: { kind: "tunnel", detail: "tunnel closed before the probe answered" },
    expectedIp: "198.51.100.7",
    verdict: "refused",
  },
  {
    name: "a tunnel failure with no detail is a refusal",
    observed: { kind: "tunnel" },
    expectedIp: "198.51.100.7",
    verdict: "refused",
  },
  {
    name: "no expected IP and no observed IP measures nothing",
    observed: { kind: "ok", ip: null },
    expectedIp: null,
    verdict: "not-measured",
  },
  {
    name: "no expected IP and an unconfirmed endpoint measures nothing",
    observed: { kind: "mismatch", ip: null },
    expectedIp: null,
    verdict: "not-measured",
  },
];

for (const row of ROWS) {
  test(`classifyLifetime: ${row.name}`, () => {
    assert.equal(classifyLifetime(row.observed, row.expectedIp), row.verdict);
  });
}

interface SummaryRow {
  a: LifetimeVerdict;
  b: LifetimeVerdict;
  summary: ConcurrentSummary;
}

const SUMMARY_ROWS: SummaryRow[] = [
  { a: "works", b: "works", summary: "both-work" },
  { a: "works", b: "refused", summary: "partial" },
  { a: "works", b: "timeout", summary: "partial" },
  { a: "wrong-egress", b: "works", summary: "partial" },
  { a: "works", b: "busy", summary: "busy" },
  { a: "busy", b: "busy", summary: "busy" },
  { a: "refused", b: "timeout", summary: "neither" },
  { a: "wrong-egress", b: "refused", summary: "neither" },
  { a: "not-measured", b: "not-measured", summary: "not-measured" },
  { a: "not-measured", b: "timeout", summary: "not-measured" },
];

for (const row of SUMMARY_ROWS) {
  test(`summariseConcurrent: ${row.a} + ${row.b} is ${row.summary}`, () => {
    assert.equal(summariseConcurrent(row.a, row.b), row.summary);
    assert.equal(summariseConcurrent(row.b, row.a), row.summary, "order must not matter");
  });
}

test("the experiment is capped at four changes", () => {
  assert.equal(MAX_LIFETIME_CHANGES, 4);
  assert.equal(canSpend(0, MAX_LIFETIME_CHANGES), true);
  assert.equal(canSpend(3, MAX_LIFETIME_CHANGES), true);
  assert.equal(canSpend(4, MAX_LIFETIME_CHANGES), false);
  assert.equal(canSpend(5, MAX_LIFETIME_CHANGES), false);
  assert.equal(canSpend(0, 1), true);
  assert.equal(canSpend(1, 1), false);
});
