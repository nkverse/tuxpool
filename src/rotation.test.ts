/**
 * The rotation policy, without a relay or a clock.
 *
 * Early rotation is a supply decision: the runner's own Bucket is dry (nothing
 * can buy another Root) and the pool is smaller than the shape the operator asked
 * for. Dry is `exhausted`, a Bucket that is saturated again after using more than
 * one cooldown since its last productive purchase, or a first cooldown that cannot
 * finish before the hold ends. A productive purchase ends the episode, so a Bucket
 * that recovered is healthy and a later dip is a first cooldown again. The module
 * is pure so time is passed in and every combination has one obvious answer, and
 * so the hold loop only has to decide *when* to ask.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { MAX_ROTATE_BELOW, MAX_ROOTS } from "./limits.ts";
import { decideRotation, rotateBelowFor, type RotationInput } from "./rotation.ts";
import { SupplyTracker, type SupplyState } from "./supply.ts";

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

test("a re-saturated Bucket stays dry while its second cooldown runs", () => {
  const decision = decide({ supply: "saturated", cooldownsUsed: 2, cooldownEndsAt: NOW + 500 });
  assert.equal(decision.rotate, true, "a Bucket saturated again after a cooldown is dry");
  assert.equal(decision.detail, "own Bucket re-saturated, 1 leasable under 3");
});

test("an expired second cooldown is not dry: the Bucket is filling again", () => {
  // Re-saturation is saturation, not a count. Once the second cooldown has
  // elapsed the Bucket is filling and the Slot retries; a retry that comes back
  // metered-empty saturates it again and rotates then.
  const decision = decide({ supply: "filling", cooldownsUsed: 2, cooldownEndsAt: 0 });
  assert.equal(decision.rotate, false, "the timer is not the re-saturation");
  assert.equal(decision.detail, "own Bucket filling, 1 leasable under 3");
});

test("a productive purchase between cooldowns keeps a later dip from being a re-saturation", () => {
  const supply = new SupplyTracker({ strikes: 1, cooldownMs: 100 });
  const decisionAt = (now: number) =>
    decideRotation({
      supply: supply.state("home", now),
      cooldownsUsed: supply.cooldownsUsed("home"),
      cooldownEndsAt: supply.cooldownEnd("home", now),
      leasable: 1,
      rotateBelow: 3,
      holdEndsAt: HOLD_END,
      now,
      draining: false,
    });

  supply.noteMeteredEmpty("home", NOW);
  supply.noteMeteredEmpty("home", NOW + 150);
  assert.equal(supply.cooldownsUsed("home"), 2, "the post-cooldown empty re-saturated it");
  assert.equal(decisionAt(NOW + 180).rotate, true, "a stuck Bucket is dry");

  // The retry after that cooldown produced an exit: the episode is over.
  supply.noteProductive("home", NOW + 200);
  assert.equal(supply.cooldownsUsed("home"), 0, "a productive purchase resets the figure");

  // A later dip is a first cooldown again, so the Slot holds rather than rotating.
  supply.noteMeteredEmpty("home", NOW + 260);
  const later = decisionAt(NOW + 280);
  assert.equal(supply.cooldownsUsed("home"), 1, "the new episode has used one cooldown");
  assert.equal(later.rotate, false, "a healthy stretch earns the Bucket a fresh cooldown");
  assert.equal(later.detail, "own Bucket saturated, 1 leasable under 3");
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

test("demand met keeps a dry minimal slot; unmet demand rotates it", () => {
  const met = decide({
    supply: "exhausted",
    leasable: 1,
    rotateBelow: 3,
    demandExceedsLeasable: false,
  });
  assert.equal(met.rotate, false, "low root count alone does not recycle a demand-met slot");

  const unmet = decide({
    supply: "exhausted",
    leasable: 1,
    rotateBelow: 3,
    demandExceedsLeasable: true,
  });
  assert.equal(unmet.rotate, true, "a dry home with unmet demand still rotates");

  const legacy = decide({ supply: "exhausted", leasable: 1, rotateBelow: 3 });
  assert.equal(legacy.rotate, true, "omitting the demand gate keeps the previous policy");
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

test("the threshold defaults to seven roots, or the asked shape when smaller", () => {
  assert.equal(rotateBelowFor(undefined, 10), 7, "the documented default shape rotates below 7");
  assert.equal(rotateBelowFor(undefined, 0), 1, "a zero floor cannot disable rotation");
  assert.equal(rotateBelowFor(undefined, 99), 7, "the default is the allowance, not the forest cap");
  assert.equal(rotateBelowFor(undefined, 4), 4, "an operator asking for four roots rotates below four");
});

test("a slot with the default shape rotates when six exits are leasable and holds at seven", () => {
  const rotateBelow = rotateBelowFor(undefined, 10);

  const six = decide({ supply: "exhausted", leasable: 6, rotateBelow });
  assert.equal(six.rotate, true, "fewer than seven roots ends the cycle early");
  assert.equal(six.detail, "own Bucket exhausted, 6 leasable under 7");

  const seven = decide({ supply: "exhausted", leasable: 7, rotateBelow });
  assert.equal(seven.rotate, false, "seven leasable is still the shape the pool asked for");
});

test("a floor of 2 holds a branch-2 forest and rotates only near-empty", () => {
  // The slot workflow's default for branch-2 forests: 3-5 built roots give a
  // steady ~6-15 leasable exits, so a dry Bucket at that size must hold; only
  // 0-1 leasable is worth a fresh egress.
  const rotateBelow = rotateBelowFor(2, 10);
  assert.equal(rotateBelow, 2, "an explicit 2 is preserved, not raised to the default 7");

  for (const leasable of [2, 6, 15]) {
    const decision = decide({ supply: "exhausted", leasable, rotateBelow });
    assert.equal(decision.rotate, false, `${leasable} leasable at or above 2 holds`);
  }
  for (const leasable of [0, 1]) {
    const decision = decide({ supply: "exhausted", leasable, rotateBelow });
    assert.equal(decision.rotate, true, `${leasable} leasable under 2 rotates`);
  }
});

test("an explicit threshold is clamped to 0..MAX_ROTATE_BELOW", () => {
  assert.equal(rotateBelowFor(0, 10), 0, "zero is meaningful: rotation disabled");
  assert.equal(rotateBelowFor(1, 10), 1);
  assert.equal(
    rotateBelowFor(5000, 10),
    MAX_ROTATE_BELOW,
    "a huge value cannot make the Slot rotate on a count",
  );
  assert.equal(rotateBelowFor(-5, 10), 0, "a negative value disables rather than rotates");
  assert.equal(rotateBelowFor(MAX_ROTATE_BELOW, 10), MAX_ROTATE_BELOW);
});

test("a non-finite threshold falls back to the default instead of rotating every tick", () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(rotateBelowFor(bad, 4), 4, `${String(bad)} uses the configured roots`);
  }
});
