/**
 * The duplicate-IP ledger.
 *
 * Uniqueness is not enough: the relay can return an address whose earlier copy has
 * died. The case this file pins is the one that matters — a live holder is a real
 * duplicate, a dead holder is not, and the newer working exit must take over
 * rather than be thrown away.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { IpLedger, type IpOwner } from "./ip-ledger.ts";

function owner(id: string, live: () => boolean): IpOwner {
  return { id, isLive: live };
}

test("a fresh address is claimed", () => {
  const ledger = new IpLedger();
  assert.deepEqual(ledger.claim("1.1.1.1", owner("a", () => true)), { kind: "claimed" });
  assert.equal(ledger.heldBy("1.1.1.1"), "a");
});

test("an address held by a live exit is a duplicate and stays with its holder", () => {
  const ledger = new IpLedger();
  ledger.claim("1.1.1.1", owner("a", () => true));

  assert.deepEqual(ledger.claim("1.1.1.1", owner("b", () => true)), {
    kind: "duplicate",
    heldBy: "a",
  });
  assert.equal(ledger.heldBy("1.1.1.1"), "a", "the live holder is not replaced");
});

test("a dead holder is replaced by the newer working exit", () => {
  const ledger = new IpLedger();
  let aLive = true;
  ledger.claim("1.1.1.1", owner("a", () => aLive));

  // Runner 1's exit stops answering; runner 2's newer copy is still connecting.
  aLive = false;
  assert.deepEqual(ledger.claim("1.1.1.1", owner("b", () => true)), { kind: "claimed" });
  assert.equal(ledger.heldBy("1.1.1.1"), "b");
});

test("release frees the address only for the holder that owns it", () => {
  const ledger = new IpLedger();
  ledger.claim("1.1.1.1", owner("a", () => true));

  ledger.release("1.1.1.1", "b");
  assert.equal(ledger.heldBy("1.1.1.1"), "a", "a non-holder cannot release");

  ledger.release("1.1.1.1", "a");
  assert.equal(ledger.heldBy("1.1.1.1"), null);
  assert.deepEqual(ledger.claim("1.1.1.1", owner("b", () => true)), { kind: "claimed" });
});

test("the report counts duplicates and takeovers separately", () => {
  const ledger = new IpLedger();
  let aLive = true;
  ledger.claim("1.1.1.1", owner("a", () => aLive));
  ledger.claim("1.1.1.1", owner("b", () => true)); // duplicate, a is live
  aLive = false;
  ledger.claim("1.1.1.1", owner("c", () => true)); // takeover
  ledger.claim("2.2.2.2", owner("d", () => true)); // fresh

  assert.deepEqual(ledger.report(), { held: 2, duplicates: 1, takeovers: 1 });
});
