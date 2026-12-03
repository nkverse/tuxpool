/**
 * Removing duplicate exits from the shared pool.
 *
 * The one behaviour that matters: an address is settled by liveness and age, not
 * by which runner reported it last. A newer copy that is still connecting must
 * win over an older copy that has stopped answering; two live copies settle on the
 * earlier one.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { MemoryRegistry, reconcile, type ExitRecord } from "./registry.ts";

function exit(over: Partial<ExitRecord> = {}): ExitRecord {
  return {
    ip: "1.1.1.1",
    port: 30_000,
    country: "United States",
    city: "Springfield",
    slot: "slot-0",
    bucket: "203.0.113.9",
    live: true,
    firstSeen: 1_000,
    lastSeen: 1_000,
    ...over,
  };
}

test("different addresses are all kept", () => {
  const { keep, evicted } = reconcile([
    exit({ ip: "1.1.1.1" }),
    exit({ ip: "2.2.2.2", port: 30_001 }),
  ]);
  assert.equal(keep.length, 2);
  assert.equal(evicted.length, 0);
});

test("a live copy beats a dead one, even when the dead copy is older", () => {
  // Runner 1's exit (a) is older but no longer answers; runner 2's (b) is live.
  const a = exit({ ip: "9.9.9.9", port: 30_100, slot: "slot-0", live: false, firstSeen: 1 });
  const b = exit({ ip: "9.9.9.9", port: 30_200, slot: "slot-1", live: true, firstSeen: 2 });
  const { keep, evicted } = reconcile([a, b]);
  assert.deepEqual(keep.map((r) => r.slot), ["slot-1"]);
  assert.deepEqual(evicted.map((r) => r.slot), ["slot-0"]);
});

test("two live copies settle on the earlier exit", () => {
  const older = exit({ ip: "9.9.9.9", slot: "slot-0", firstSeen: 100 });
  const newer = exit({ ip: "9.9.9.9", port: 30_001, slot: "slot-1", firstSeen: 200 });
  const { keep, evicted } = reconcile([newer, older]);
  assert.deepEqual(keep.map((r) => r.slot), ["slot-0"]);
  assert.deepEqual(evicted.map((r) => r.slot), ["slot-1"]);
});

test("register reports kept for the winner and shadowed for the loser, and evicts", async () => {
  const registry = new MemoryRegistry();
  const first = await registry.register(exit({ ip: "9.9.9.9", slot: "slot-0", firstSeen: 100 }), 100);
  const second = await registry.register(
    exit({ ip: "9.9.9.9", port: 30_001, slot: "slot-1", firstSeen: 200 }),
    200,
  );

  assert.equal(first.status, "kept");
  assert.equal(second.status, "shadowed");
  assert.deepEqual(second.evicted.map((r) => r.slot), ["slot-1"]);
  assert.deepEqual((await registry.list()).map((r) => r.slot), ["slot-0"]);
});

test("a live newcomer takes over a dead holder", async () => {
  const registry = new MemoryRegistry();
  await registry.register(exit({ ip: "9.9.9.9", slot: "slot-0", live: false }), 100);
  const result = await registry.register(
    exit({ ip: "9.9.9.9", port: 30_001, slot: "slot-1", live: true, firstSeen: 200 }),
    200,
  );

  assert.equal(result.status, "kept");
  assert.deepEqual((await registry.list()).map((r) => r.slot), ["slot-1"]);
});

test("heartbeat refreshes only the slot that still holds the exit", async () => {
  const registry = new MemoryRegistry();
  await registry.register(exit({ slot: "slot-0" }), 1_000);
  await registry.register(exit({ ip: "2.2.2.2", slot: "slot-1" }), 1_000);

  await registry.heartbeat("slot-0", 5_000);
  const byslot = new Map((await registry.list()).map((r) => [r.slot, r.lastSeen]));
  assert.equal(byslot.get("slot-0"), 5_000);
  assert.equal(byslot.get("slot-1"), 1_000);
});

test("prune drops a runner that stopped reporting", async () => {
  const registry = new MemoryRegistry();
  await registry.register(exit({ slot: "slot-0" }), 1_000);
  await registry.register(exit({ ip: "2.2.2.2", slot: "slot-1" }), 9_000);

  const dropped = await registry.prune(1_000, 10_000);
  assert.deepEqual(dropped.map((r) => r.slot), ["slot-0"]);
  assert.deepEqual((await registry.list()).map((r) => r.slot), ["slot-1"]);
});

test("unregister removes an exit only for the slot that holds it", async () => {
  const registry = new MemoryRegistry();
  await registry.register(exit({ ip: "7.7.7.7", slot: "slot-0" }), 1_000);

  // A runner that lost the duplicate must not be able to delete the winner.
  assert.equal(await registry.unregister("7.7.7.7", 30_000, "slot-1"), false);
  assert.equal((await registry.list()).length, 1);

  assert.equal(await registry.unregister("7.7.7.7", 30_000, "slot-0"), true);
  assert.deepEqual(await registry.list(), []);
});
