/**
 * The rotation policy, without a relay or a clock.
 *
 * Early rotation is a supply decision: the runner's own Bucket is spent (nothing
 * can buy another Root) and the pool is smaller than the shape the operator asked
 * for. The module is pure so every combination has one obvious answer, and so the
 * hold loop only has to decide *when* to ask.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { MAX_ROOTS } from "./limits.ts";
import { decideRotation, rotateBelowFor } from "./rotation.ts";
import type { SupplyState } from "./supply.ts";

const STATES: SupplyState[] = ["filling", "saturated", "exhausted"];

test("only an exhausted own Bucket is dry; a cooldown or an unmetered hold is not", () => {
  for (const supply of STATES) {
    const decision = decideRotation({ supply, leasable: 1, rotateBelow: 3, draining: false });
    assert.equal(
      decision.rotate,
      supply === "exhausted",
      `${supply}: dry only when the Bucket is spent`,
    );
  }
});

test("the comparison is strictly below the threshold, so at the threshold holds", () => {
  const below = decideRotation({
    supply: "exhausted",
    leasable: 2,
    rotateBelow: 3,
    draining: false,
  });
  const at = decideRotation({
    supply: "exhausted",
    leasable: 3,
    rotateBelow: 3,
    draining: false,
  });
  const above = decideRotation({
    supply: "exhausted",
    leasable: 4,
    rotateBelow: 3,
    draining: false,
  });

  assert.equal(below.rotate, true, "2 leasable under 3 rotates");
  assert.equal(at.rotate, false, "at the threshold the pool is the shape asked for");
  assert.equal(above.rotate, false, "a large productive pool is never thrown away");
});

test("rotateBelow 0 disables rotation at every pool size", () => {
  for (const leasable of [0, 1, 20, 1000]) {
    const decision = decideRotation({
      supply: "exhausted",
      leasable,
      rotateBelow: 0,
      draining: false,
    });
    assert.equal(decision.rotate, false, `${leasable} leasable with rotation disabled`);
  }
});

test("rotateBelow 1 rotates only on an empty pool", () => {
  const empty = decideRotation({
    supply: "exhausted",
    leasable: 0,
    rotateBelow: 1,
    draining: false,
  });
  const one = decideRotation({
    supply: "exhausted",
    leasable: 1,
    rotateBelow: 1,
    draining: false,
  });

  assert.equal(empty.rotate, true, "an empty pool rotates");
  assert.equal(one.rotate, false, "any leasable Exit finishes its hold");
});

test("a threshold above the maximum forest size rotates whenever the Bucket is dry", () => {
  const decision = decideRotation({
    supply: "exhausted",
    leasable: MAX_ROOTS,
    rotateBelow: 1000,
    draining: false,
  });
  assert.equal(decision.rotate, true);
});

test("draining never rotates, even when the Bucket is dry and the pool is below shape", () => {
  const decision = decideRotation({
    supply: "exhausted",
    leasable: 0,
    rotateBelow: 10,
    draining: true,
  });
  assert.equal(decision.rotate, false, "drain finishes its hold");
});

test("the detail names the Bucket condition, the leasable count and the threshold", () => {
  assert.equal(
    decideRotation({ supply: "exhausted", leasable: 1, rotateBelow: 3, draining: false }).detail,
    "own Bucket exhausted, 1 leasable under 3",
  );
  assert.equal(
    decideRotation({ supply: "exhausted", leasable: 12, rotateBelow: 10, draining: false }).detail,
    "own Bucket exhausted, 12 leasable at or above 10",
  );
  assert.equal(
    decideRotation({ supply: "saturated", leasable: 0, rotateBelow: 5, draining: false }).detail,
    "own Bucket saturated, 0 leasable under 5",
  );
  assert.equal(
    decideRotation({ supply: "filling", leasable: 4, rotateBelow: 4, draining: false }).detail,
    "own Bucket filling, 4 leasable at or above 4",
  );
});

test("the threshold defaults to the configured roots, clamped like the floor", () => {
  assert.equal(rotateBelowFor(undefined, 10), 10);
  assert.equal(rotateBelowFor(undefined, 0), 1, "a zero floor cannot disable rotation");
  assert.equal(rotateBelowFor(undefined, 99), MAX_ROOTS, "the default shares the Root maximum");
});

test("an explicit threshold is clamped to 0..1000", () => {
  assert.equal(rotateBelowFor(0, 10), 0, "zero is meaningful: rotation disabled");
  assert.equal(rotateBelowFor(1, 10), 1);
  assert.equal(rotateBelowFor(5000, 10), 1000, "a huge value cannot make the Slot rotate on a count");
  assert.equal(rotateBelowFor(-5, 10), 0, "a negative value disables rather than rotates");
  assert.equal(rotateBelowFor(1000, 10), 1000);
});

test("a non-finite threshold falls back to the default instead of rotating every tick", () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(rotateBelowFor(bad, 4), 4, `${String(bad)} uses the configured roots`);
  }
});
