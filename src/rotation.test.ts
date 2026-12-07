/**
 * The rotation policy, without a relay or a clock.
 *
 * Early rotation is a supply decision: the runner's own Bucket is dry (nothing
 * can buy another Root) and the pool is smaller than the shape the operator asked
 * for. Dry is `exhausted`, a Bucket that re-saturated after a used cooldown, or a
 * first cooldown that cannot finish before the hold ends. The module is pure so
 * time is passed in and every combination has one obvious answer, and so the hold
 * loop only has to decide *when* to ask.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { MAX_ROOTS } from "./limits.ts";
import { decideRotation, rotateBelowFor, type RotationInput } from "./rotation.ts";
import type { SupplyState } from "./supply.ts";

const STATES: SupplyState[] = ["filling", "saturated", "exhausted"];

const NOW = 1_000;
const HOLD_END = 10_000;

/** Every decision input, so each test states only the fact it is about. */
function decide(overrides: Partial<RotationInput> = {}): ReturnType<typeof decideRotation> {
  return decideRotation({
    supply: "filling",
    cooldownsUsed: 0,
    cooldownEndsAt: 0,
    leasable: 1,
    rotateBelow: 3,
    holdEndsAt: HOLD_END,
    now: NOW,
    draining: false,
    ...overrides,
  });
}

test("only a spent own Bucket or a re-saturated one is dry", () => {
  for (const supply of STATES) {
    const decision = decide({ supply });
    assert.equal(
      decision.rotate,
      supply === "exhausted",
      `${supply}: only a spent Bucket rotates without a cooldown verdict`,
    );
  }

  const reSaturated = decide({ supply: "saturated", cooldownsUsed: 2, cooldownEndsAt: NOW + 500 });
  assert.equal(reSaturated.rotate, true, "a Bucket saturated again after a cooldown is dry");
});

test("a first cooldown that fits inside the hold is not dry", () => {
  const decision = decide({
    supply: "saturated",
    cooldownsUsed: 1,
    cooldownEndsAt: NOW + 1_000,
  });
  assert.equal(decision.rotate, false, "the Slot waits one cooldown and retries");
  assert.equal(decision.detail, "own Bucket saturated, 1 leasable under 3");
});

test("an expired first cooldown alone rotates nothing", () => {
  // The cooldown ran out, but no purchase has come back metered-empty since.
  const decision = decide({ supply: "filling", cooldownsUsed: 1, cooldownEndsAt: 0 });
  assert.equal(decision.rotate, false, "a timer is not a re-saturation");
});

test("a re-saturated Bucket stays dry after its second cooldown elapses", () => {
  // The second cooldown is over, but the post-cooldown metered-empty purchase that
  // started it is what made the Bucket dry; the timer did not undo it.
  const decision = decide({ supply: "filling", cooldownsUsed: 2, cooldownEndsAt: 0 });
  assert.equal(decision.rotate, true);
  assert.equal(decision.detail, "own Bucket re-saturated, 1 leasable under 3");
});

test("a first cooldown that outlasts the hold rotates immediately", () => {
  const outlasts = decide({
    supply: "saturated",
    cooldownsUsed: 1,
    cooldownEndsAt: HOLD_END + 1,
  });
  assert.equal(outlasts.rotate, true, "there is no hold left for the cooldown to protect");
  assert.equal(outlasts.detail, "own Bucket cooldown outlasts hold, 1 leasable under 3");

  const fitsExactly = decide({
    supply: "saturated",
    cooldownsUsed: 1,
    cooldownEndsAt: HOLD_END,
  });
  assert.equal(fitsExactly.rotate, false, "a cooldown ending at the hold end still fits");
});

test("the comparison is strictly below the threshold, so at the threshold holds", () => {
  const below = decide({ supply: "exhausted", leasable: 2 });
  const at = decide({ supply: "exhausted", leasable: 3 });
  const above = decide({ supply: "exhausted", leasable: 4 });

  assert.equal(below.rotate, true, "2 leasable under 3 rotates");
  assert.equal(at.rotate, false, "at the threshold the pool is the shape asked for");
  assert.equal(above.rotate, false, "a large productive pool is never thrown away");
});

test("every dry reason still respects the threshold", () => {
  const dryReasons: Array<Pick<RotationInput, "supply" | "cooldownsUsed" | "cooldownEndsAt">> = [
    { supply: "exhausted", cooldownsUsed: 0, cooldownEndsAt: 0 },
    { supply: "saturated", cooldownsUsed: 2, cooldownEndsAt: NOW + 500 },
    { supply: "saturated", cooldownsUsed: 1, cooldownEndsAt: HOLD_END + 1 },
  ];

  for (const reason of dryReasons) {
    const below = decide({ ...reason, leasable: 2, rotateBelow: 3 });
    const at = decide({ ...reason, leasable: 3, rotateBelow: 3 });
    assert.equal(below.rotate, true, `${reason.supply} below the threshold rotates`);
    assert.equal(at.rotate, false, `${reason.supply} at the threshold holds`);
  }
});

test("rotateBelow 0 disables rotation at every pool size and dry reason", () => {
  const dryReasons: Array<Pick<RotationInput, "supply" | "cooldownsUsed" | "cooldownEndsAt">> = [
    { supply: "exhausted", cooldownsUsed: 0, cooldownEndsAt: 0 },
    { supply: "saturated", cooldownsUsed: 2, cooldownEndsAt: NOW + 500 },
    { supply: "saturated", cooldownsUsed: 1, cooldownEndsAt: HOLD_END + 1 },
  ];

  for (const reason of dryReasons) {
    for (const leasable of [0, 1, 20, 1000]) {
      const decision = decide({ ...reason, leasable, rotateBelow: 0 });
      assert.equal(
        decision.rotate,
        false,
        `${reason.supply}: ${leasable} leasable with rotation disabled`,
      );
    }
  }
});

test("rotateBelow 1 rotates only on an empty pool", () => {
  const empty = decide({ supply: "exhausted", leasable: 0, rotateBelow: 1 });
  const one = decide({ supply: "exhausted", leasable: 1, rotateBelow: 1 });

  assert.equal(empty.rotate, true, "an empty pool rotates");
  assert.equal(one.rotate, false, "any leasable Exit finishes its hold");
});

test("a threshold above the maximum forest size rotates whenever the Bucket is dry", () => {
  const decision = decide({ supply: "exhausted", leasable: MAX_ROOTS, rotateBelow: 1000 });
  assert.equal(decision.rotate, true);
});

test("draining never rotates, even when the Bucket is dry and the pool is below shape", () => {
  const dryReasons: Array<Pick<RotationInput, "supply" | "cooldownsUsed" | "cooldownEndsAt">> = [
    { supply: "exhausted", cooldownsUsed: 0, cooldownEndsAt: 0 },
    { supply: "saturated", cooldownsUsed: 2, cooldownEndsAt: NOW + 500 },
    { supply: "saturated", cooldownsUsed: 1, cooldownEndsAt: HOLD_END + 1 },
  ];

  for (const reason of dryReasons) {
    const decision = decide({ ...reason, leasable: 0, rotateBelow: 10, draining: true });
    assert.equal(decision.rotate, false, `${reason.supply}: drain finishes its hold`);
  }
});

test("the detail names the Bucket condition, the leasable count and the threshold", () => {
  assert.equal(
    decide({ supply: "exhausted", cooldownsUsed: 0, cooldownEndsAt: 0, leasable: 1 }).detail,
    "own Bucket exhausted, 1 leasable under 3",
  );
  assert.equal(
    decide({ supply: "exhausted", cooldownsUsed: 0, cooldownEndsAt: 0, leasable: 12, rotateBelow: 10 })
      .detail,
    "own Bucket exhausted, 12 leasable at or above 10",
  );
  assert.equal(
    decide({
      supply: "saturated",
      cooldownsUsed: 1,
      cooldownEndsAt: NOW + 1_000,
      leasable: 0,
      rotateBelow: 5,
    }).detail,
    "own Bucket saturated, 0 leasable under 5",
  );
  assert.equal(
    decide({ supply: "saturated", cooldownsUsed: 2, cooldownEndsAt: NOW + 1_000, leasable: 1 })
      .detail,
    "own Bucket re-saturated, 1 leasable under 3",
  );
  assert.equal(
    decide({
      supply: "saturated",
      cooldownsUsed: 1,
      cooldownEndsAt: HOLD_END + 1,
      leasable: 1,
    }).detail,
    "own Bucket cooldown outlasts hold, 1 leasable under 3",
  );
  assert.equal(
    decide({ supply: "filling", cooldownsUsed: 1, cooldownEndsAt: 0, leasable: 4, rotateBelow: 4 })
      .detail,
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
