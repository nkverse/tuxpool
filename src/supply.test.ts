/**
 * The per-Bucket supply rule, without a relay.
 *
 * `docs/measurements.md` §13 decides the shape tested here: only a **metered**
 * Change that produced no unique live Exit is a strike, K of them saturate the
 * Bucket for the cooldown, a productive Exit resets the streak, and an unmoved
 * request (the relay repeating an exit it did not charge for) is not a strike at
 * all. Exhaustion is a different state from saturation: a relay that refuses the
 * Bucket is not retried, and the cooldown does not clear it.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_SATURATION_COOLDOWN_MS,
  DEFAULT_SATURATION_STRIKES,
  SupplyTracker,
} from "./supply.ts";

const T0 = 1_000_000;

test("K consecutive metered empties saturate a Bucket until the cooldown elapses", () => {
  const supply = new SupplyTracker({ strikes: 3, cooldownMs: 1_000 });

  supply.noteMeteredEmpty("home", T0);
  supply.noteMeteredEmpty("home", T0 + 10);
  assert.equal(supply.state("home", T0 + 20), "filling", "two strikes are not K");
  assert.equal(supply.canSpend("home", T0 + 20), true);

  supply.noteMeteredEmpty("home", T0 + 20);
  assert.equal(supply.state("home", T0 + 21), "saturated");
  assert.equal(supply.canSpend("home", T0 + 21), false);
  assert.equal(supply.canSpend("home", T0 + 1_019), false, "still inside the cooldown");
  assert.equal(supply.canSpend("home", T0 + 1_020), true, "the cooldown elapsed");
  assert.equal(supply.state("home", T0 + 1_020), "filling");
});

test("a productive exit resets the streak and clears the cooldown", () => {
  const supply = new SupplyTracker({ strikes: 2, cooldownMs: 1_000 });
  supply.noteMeteredEmpty("home", T0);
  supply.noteMeteredEmpty("home", T0 + 1);
  assert.equal(supply.state("home", T0 + 2), "saturated");

  // A unique live Exit is productive even if the Bucket was already marked: the
  // streak, not the timestamp, is what the cooldown was holding.
  supply.noteProductive("home", T0 + 3);

  const summary = supply.summary(T0 + 4, ["home"]);
  assert.equal(summary.state, "filling");
  assert.equal(summary.meteredEmpty, 0);
  assert.equal(summary.lastProductiveAt, T0 + 3);
  assert.equal(supply.canSpend("home", T0 + 5), true);
});

test("exhaustion is distinct from saturation and outlives the cooldown", () => {
  const supply = new SupplyTracker({ strikes: 1, cooldownMs: 1_000 });
  supply.noteMeteredEmpty("home", T0);
  assert.equal(supply.state("home", T0), "saturated");

  supply.noteExhausted("home");
  assert.equal(supply.state("home", T0), "exhausted");
  assert.equal(supply.canSpend("home", T0 + 60_000), false, "no retry until a reset");
  assert.equal(supply.state("home", T0 + 60_000), "exhausted");

  // Exhaustion is not silence either: a "productive" note must not paper over it.
  supply.noteProductive("home", T0 + 60_001);
  assert.equal(supply.state("home", T0 + 60_001), "exhausted");
});

test("exhaustion clears when a future reset is observed, and a past one never blocks", () => {
  const supply = new SupplyTracker();
  const resetAt = T0 + 60_000;

  supply.noteExhausted("home", resetAt);
  assert.equal(supply.state("home", resetAt - 1), "exhausted", "still before the reset");
  assert.equal(supply.canSpend("home", resetAt - 1), false);
  assert.equal(supply.state("home", resetAt), "filling", "the reset is observed");
  assert.equal(supply.canSpend("home", resetAt), true);

  // A reset the relay already announced is in the past: the Bucket is not blocked.
  supply.noteExhausted("home", T0 - 1);
  assert.equal(supply.state("home", T0), "filling");
  assert.equal(supply.canSpend("home", T0), true);
});

test("an exhaustion with no reset reading lasts the Slot's life", () => {
  const supply = new SupplyTracker();
  supply.noteExhausted("root-a");
  assert.equal(supply.state("root-a", T0), "exhausted");
  assert.equal(
    supply.canSpend("root-a", Number.MAX_SAFE_INTEGER),
    false,
    "a Root Bucket has no reset of its own, so the next Runner gets a new address",
  );
});

test("a remembered reset is the default deadline for home's exhaustion", () => {
  const supply = new SupplyTracker();

  supply.noteResetAt("home", T0 - 1);
  supply.noteExhausted("home");
  assert.equal(supply.state("home", T0), "filling", "a past reset has already cleared it");

  supply.noteResetAt("home", T0 + 60_000);
  supply.noteExhausted("home");
  assert.equal(supply.state("home", T0), "exhausted");
  assert.equal(supply.state("home", T0 + 60_001), "filling");
});

test("unmoved requests are not strikes: recording a Change or an issued IP leaves the streak", () => {
  const supply = new SupplyTracker({ strikes: 2, cooldownMs: 1_000 });
  supply.noteMeteredEmpty("home", T0);

  // What the runner does for an unmetered repeat-by-IP: it records the request
  // clock, but never calls `noteMeteredEmpty` and never spends the ledger.
  supply.noteIssued("home", "198.51.100.7");
  supply.noteChange("home", T0 + 1);
  supply.noteChange("home", T0 + 2);

  const summary = supply.summary(T0 + 3, ["home"]);
  assert.equal(summary.meteredEmpty, 1, "the streak did not advance");
  assert.equal(summary.emptyChanges, 1);
  assert.equal(summary.state, "filling");
});

test("summary aggregates empty Changes and reports the shared state", () => {
  const supply = new SupplyTracker({ strikes: 1, cooldownMs: 1_000 });
  supply.noteProductive("home", T0);
  supply.noteMeteredEmpty("home", T0 + 1);
  supply.noteMeteredEmpty("root-a", T0 + 2);
  supply.noteMeteredEmpty("root-a", T0 + 3);

  const mixed = supply.summary(T0 + 4, ["home", "root-a"]);
  assert.equal(mixed.state, "saturated");
  assert.equal(mixed.meteredEmpty, 2, "the longest consecutive streak");
  assert.equal(mixed.emptyChanges, 3, "every empty Change is counted");
  assert.equal(mixed.lastProductiveAt, T0);

  // A Bucket the caller cannot reach must not decide the slot's supply.
  assert.equal(supply.summary(T0 + 4, ["home"]).state, "saturated");

  supply.noteProductive("home", T0 + 5);
  assert.equal(supply.summary(T0 + 6, ["home", "root-a"]).state, "filling");
  assert.equal(supply.summary(T0 + 6, ["home"]).state, "filling");
  assert.equal(supply.summary(T0 + 6, ["root-a"]).state, "saturated");
});

test("every reachable Bucket exhausted reports exhausted, not saturated", () => {
  const supply = new SupplyTracker({ strikes: 1, cooldownMs: 1_000 });
  supply.noteExhausted("home");
  supply.noteExhausted("root-a");
  supply.noteMeteredEmpty("root-b", T0);

  assert.equal(supply.summary(T0, ["home", "root-a"]).state, "exhausted");
  assert.equal(supply.summary(T0, ["home", "root-a", "root-b"]).state, "saturated");
  assert.equal(supply.summary(T0, ["home", "root-a", "filling"]).state, "filling");
});

test("one saturated or exhausted Bucket does not block another", () => {
  const supply = new SupplyTracker({ strikes: 1, cooldownMs: 1_000 });
  supply.noteMeteredEmpty("root-a", T0);
  supply.noteExhausted("root-b");

  assert.equal(supply.canSpend("root-a", T0), false);
  assert.equal(supply.canSpend("root-b", T0), false);
  assert.equal(supply.canSpend("root-c", T0), true, "an untouched Bucket still fills");
  assert.equal(supply.canSpend("home", T0), true);
});

test("the pacing clock is the Bucket's, and pacing is per key", () => {
  const supply = new SupplyTracker({ strikes: 3, cooldownMs: 1_000 });

  assert.equal(supply.paceDelayMs("root-a", T0, 5_000), 0, "never changed: no wait");
  supply.noteChange("root-a", T0);
  assert.equal(supply.paceDelayMs("root-a", T0 + 1_000, 5_000), 4_000);
  assert.equal(supply.paceDelayMs("root-a", T0 + 5_000, 5_000), 0);
  assert.equal(
    supply.paceDelayMs("home", T0 + 1_000, 5_000),
    0,
    "a different Bucket has its own clock",
  );
});

test("a cooldown is counted once when it starts, not per metered-empty purchase", () => {
  const supply = new SupplyTracker({ strikes: 2, cooldownMs: 1_000 });
  assert.equal(supply.cooldownsUsed("home"), 0, "a fresh Bucket has used no cooldown");
  assert.equal(supply.cooldownEnd("home", T0), 0, "and has no cooldown end");

  supply.noteMeteredEmpty("home", T0);
  assert.equal(supply.cooldownsUsed("home"), 0, "a strike below K is not a cooldown");

  supply.noteMeteredEmpty("home", T0 + 1);
  assert.equal(supply.cooldownsUsed("home"), 1, "crossing K starts the first cooldown");
  assert.equal(supply.cooldownEnd("home", T0 + 2), T0 + 1_001, "the cooldown end is exposed");

  // The tracker never asks a saturated Bucket to spend again, but even a direct
  // note must not count the same cooldown twice.
  supply.noteMeteredEmpty("home", T0 + 500);
  supply.noteMeteredEmpty("home", T0 + 900);
  assert.equal(supply.cooldownsUsed("home"), 1, "a running cooldown is not a new cooldown");
  assert.equal(supply.cooldownEnd("home", T0 + 900), T0 + 1_001);
});

test("the cooldown figure is per Bucket key and survives a running cooldown", () => {
  const supply = new SupplyTracker({ strikes: 1, cooldownMs: 1_000 });

  supply.noteMeteredEmpty("home", T0);
  supply.noteMeteredEmpty("root-a", T0 + 1);
  assert.equal(supply.cooldownsUsed("home"), 1);
  assert.equal(supply.cooldownsUsed("root-a"), 1, "root-a has its own figure");
  assert.equal(supply.cooldownsUsed("root-b"), 0, "an untouched Bucket has used none");

  // A productive purchase clears the streak and the cooldown, but the figure is
  // cumulative for the Slot: it records cooldowns used, not the current state.
  supply.noteProductive("home", T0 + 2);
  assert.equal(supply.cooldownsUsed("home"), 1, "a productive buy does not erase the count");
  assert.equal(supply.cooldownEnd("home", T0 + 2), 0, "the cooldown is over");

  // Time alone starts no cooldown; the next metered empty after the cooldown does.
  assert.equal(supply.state("home", T0 + 1_002), "filling");
  assert.equal(supply.cooldownsUsed("home"), 1);
  assert.equal(supply.cooldownEnd("home", T0 + 1_002), 0);

  supply.noteMeteredEmpty("home", T0 + 1_003);
  assert.equal(supply.cooldownsUsed("home"), 2, "a post-cooldown metered empty re-saturates");
  assert.equal(supply.cooldownEnd("home", T0 + 1_003), T0 + 2_003);
  assert.equal(supply.cooldownsUsed("root-a"), 1, "the keys never share a count");
});

test("the defaults live in the tracker: K = 3 and a five-minute cooldown", () => {
  const supply = new SupplyTracker();
  assert.equal(DEFAULT_SATURATION_STRIKES, 3);
  assert.equal(DEFAULT_SATURATION_COOLDOWN_MS, 300_000);
  assert.equal(supply.strikes, 3);
  assert.equal(supply.cooldownMs, 300_000);

  supply.noteMeteredEmpty("home", T0);
  supply.noteMeteredEmpty("home", T0);
  assert.equal(supply.state("home", T0), "filling", "two empty purchases are not K");
  supply.noteMeteredEmpty("home", T0);
  assert.equal(supply.state("home", T0), "saturated");
  assert.equal(supply.canSpend("home", T0 + 299_999), false);
  assert.equal(supply.canSpend("home", T0 + 300_000), true);
});
