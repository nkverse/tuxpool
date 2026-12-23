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
    source: "tuxler",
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

test("a P2P Exit and a Tuxler Exit with the same IP are duplicates across sources", async () => {
  const registry = new MemoryRegistry();
  const tuxler = exit({ ip: "9.9.9.9", port: 30_000, slot: "slot-0", firstSeen: 100 });
  const p2p = exit({
    ip: "9.9.9.9",
    port: 30_000,
    slot: "slot-1",
    source: "p2p-residential",
    protocol: "socks5",
    host: "proxy.example.test",
    firstSeen: 200,
  });
  await registry.register(tuxler, 100);
  const result = await registry.register(p2p, 200);

  assert.equal(result.status, "shadowed", "the older live Tuxler Exit outranks the P2P newcomer");
  assert.equal(result.evicted.length, 1);
  assert.equal(result.evicted[0]?.source, "p2p-residential");
  const records = await registry.list();
  assert.equal(records.length, 1);
  assert.equal(records[0]?.source, "tuxler");
});

test("a live P2P Exit shadows a dead Tuxler Exit on the same IP across sources", async () => {
  const registry = new MemoryRegistry();
  const tuxler = exit({ ip: "8.8.8.8", port: 30_000, slot: "slot-0", live: false, firstSeen: 1 });
  const p2p = exit({
    ip: "8.8.8.8",
    port: 1080,
    slot: "slot-1",
    source: "p2p-residential",
    protocol: "socks5",
    host: "proxy.example.test",
    live: true,
    firstSeen: 2,
  });
  await registry.register(tuxler, 1);
  const result = await registry.register(p2p, 2);
  assert.equal(result.status, "kept");
  assert.equal(result.evicted.length, 1);
  assert.equal(result.evicted[0]?.source, "tuxler");
  assert.deepEqual((await registry.list()).map((record) => record.source), ["p2p-residential"]);
});

test("a VPN Gate Exit duplicates Tuxler, P2P and another VPN Gate record on the same IP", async () => {
  const registry = new MemoryRegistry();
  const tuxler = exit({ ip: "9.9.9.9", port: 30_000, slot: "slot-0", firstSeen: 100 });
  const vpnGate = exit({
    ip: "9.9.9.9",
    port: 41_001,
    slot: "slot-1",
    source: "vpngate",
    protocol: "socks5",
    host: "node-a.example.test",
    firstSeen: 200,
  });
  await registry.register(tuxler, 100);
  const first = await registry.register(vpnGate, 200);
  assert.equal(first.status, "shadowed", "the older live Tuxler Exit outranks the VPN Gate newcomer");
  assert.equal(first.evicted[0]?.source, "vpngate");

  const otherVpnGate = exit({
    ip: "9.9.9.9",
    port: 41_002,
    slot: "slot-2",
    source: "vpngate",
    protocol: "socks5",
    host: "node-b.example.test",
    firstSeen: 300,
  });
  const second = await registry.register(otherVpnGate, 300);
  assert.equal(second.status, "shadowed");
  assert.deepEqual((await registry.list()).map((record) => record.source), ["tuxler"]);

  await registry.unregister({
    ip: "9.9.9.9",
    port: 30_000,
    slot: "slot-0",
    identity: "9.9.9.9:30000",
  });
  const surviving = await registry.register(otherVpnGate, 400);
  assert.equal(surviving.status, "kept");
  assert.deepEqual(
    (await registry.list()).map((record) => [record.source, record.host]),
    [["vpngate", "node-b.example.test"]],
  );
});

test("unregister accepts an optional P2P identity while keeping the ip/port form", async () => {
  const registry = new MemoryRegistry();
  const p2p = exit({
    ip: "7.7.7.7",
    port: 30_000,
    slot: "slot-0",
    source: "p2p-residential",
    protocol: "socks5",
    host: "proxy.example.test",
  });
  await registry.register(p2p, 1_000);

  assert.equal(
    await registry.unregister({ ip: "7.7.7.7", port: 30_000, slot: "slot-0" }),
    false,
  );
  assert.equal(
    await registry.unregister({
      ip: "7.7.7.7",
      port: 30_000,
      slot: "slot-1",
      identity: "p2p:socks5:proxy.example.test:30000",
    }),
    false,
    "a runner that does not own it cannot remove the identity",
  );
  assert.equal(
    await registry.unregister({
      ip: "7.7.7.7",
      port: 30_000,
      slot: "slot-0",
      identity: "p2p:socks5:proxy.example.test:30000",
    }),
    true,
  );
  assert.deepEqual(await registry.list(), []);
});

test("unregister removes an exit only for the slot that holds it", async () => {
  const registry = new MemoryRegistry();
  await registry.register(exit({ ip: "7.7.7.7", slot: "slot-0" }), 1_000);

  // A runner that lost the duplicate must not be able to delete the winner.
  assert.equal(
    await registry.unregister({ ip: "7.7.7.7", port: 30_000, slot: "slot-1" }),
    false,
  );
  assert.equal((await registry.list()).length, 1);

  assert.equal(
    await registry.unregister({ ip: "7.7.7.7", port: 30_000, slot: "slot-0" }),
    true,
  );
  assert.deepEqual(await registry.list(), []);
});
