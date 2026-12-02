/**
 * The one decision that stops a `LIMITS` reply from being read as an empty bucket.
 *
 * Live probes got `IP_NOT_CHANGED_LIMITS` on `0/10` buckets and it charged
 * nothing, so the reply is a throttle while allowance remains. Only when the
 * runner's shared allowance is actually gone does it mean the bucket is spent.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { limitIsThrottle } from "./tree.ts";

test("a limit reply is a throttle while allowance remains", () => {
  assert.equal(limitIsThrottle(5), true);
  assert.equal(limitIsThrottle(1), true);
});

test("a limit reply with no allowance left is the bucket being spent", () => {
  assert.equal(limitIsThrottle(0), false);
});

test("an unmetered bucket never turns a limit reply into budget-exhaustion", () => {
  assert.equal(limitIsThrottle(null), true);
});
