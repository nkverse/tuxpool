import assert from "node:assert/strict";
import { test } from "node:test";

import { exitIdentity, type ExitRecord, type LeaseView } from "@tuxpool/protocol";
import { leaseByExit } from "./exit-lease-model.ts";
import {
  EXIT_SOURCE_DESCRIPTORS,
  exitSourceDisplay,
  exitsHeldBySlot,
} from "./exit-source-model.ts";

function exit(over: Partial<ExitRecord>): ExitRecord {
  return {
    ip: "198.51.100.10",
    port: 31_001,
    relayHost: "server1.ipsharkk.com",
    depth: 0,
    via: [],
    country: "US",
    city: "Ashburn",
    slot: "slot-0",
    bucket: "203.0.113.7",
    live: true,
    source: "tuxler",
    firstSeen: 1,
    lastSeen: 1,
    ...over,
  };
}

const NOW = 1_700_000_000_000;

function lease(over: Partial<LeaseView>): LeaseView {
  return {
    id: "lease-1",
    slot: "slot-0",
    exit: "198.51.100.10:31001",
    exitIp: "198.51.100.10",
    gateway: { host: "127.0.0.1", port: 45_000 },
    username: "lease-1",
    country: "US",
    source: "tuxler",
    issuedAt: NOW,
    expiresAt: NOW + 60_000,
    consumer: "consumer-1",
    ...over,
  };
}

test("a Tuxler Exit displays the tuxler tag with no feed text", () => {
  assert.deepEqual(exitSourceDisplay(exit({ source: "tuxler" })), {
    source: "tuxler",
    label: "tuxler",
    secondary: null,
  });
});

test("a P2P residential Exit displays its tag with the feed name as secondary text", () => {
  assert.deepEqual(
    exitSourceDisplay(
      exit({
        source: "p2p-residential",
        protocol: "socks5",
        host: "proxy.example.test",
        feed: "stormsia",
      }),
    ),
    {
      source: "p2p-residential",
      label: "p2p-residential",
      secondary: "stormsia",
    },
  );
});

test("a VPN Gate Exit displays the vpngate tag with no feed text", () => {
  assert.deepEqual(
    exitSourceDisplay(
      exit({
        source: "vpngate",
        protocol: "socks5",
        host: "node1.example.test",
        ip: "198.51.100.30",
        port: 41_001,
      }),
    ),
    {
      source: "vpngate",
      label: "vpngate",
      secondary: null,
    },
  );
  assert.equal(
    exitIdentity(
      exit({
        source: "vpngate",
        protocol: "socks5",
        host: "node1.example.test",
        ip: "198.51.100.30",
        port: 41_001,
      }),
    ),
    "vpngate:node1.example.test",
  );
});

test("a legacy Exit missing source falls back to tuxler", () => {
  const legacy = {
    ip: "198.51.100.20",
    port: 31_020,
  } as ExitRecord;
  assert.equal(exitSourceDisplay(legacy).source, "tuxler");
  assert.equal(exitSourceDisplay(legacy).label, "tuxler");
  assert.equal(exitIdentity(legacy), "198.51.100.20:31020");
});

test("the source descriptor covers every Exit source with one label, color and feed rule", () => {
  assert.deepEqual(EXIT_SOURCE_DESCRIPTORS.vpngate, {
    source: "vpngate",
    label: "vpngate",
    displayLabel: "VPN Gate",
    tagColor: "purple",
    hasSecondaryFeed: false,
  });
  assert.equal(EXIT_SOURCE_DESCRIPTORS["p2p-residential"].tagColor, "blue");
  assert.equal(EXIT_SOURCE_DESCRIPTORS["p2p-residential"].hasSecondaryFeed, true);
  assert.equal(EXIT_SOURCE_DESCRIPTORS.tuxler.tagColor, "gray");
});

test("the Exit address is the namespaced identity so a P2P Lease joins its row", () => {
  const p2p = exit({
    ip: "198.51.100.10",
    port: 31_001,
    source: "p2p-residential",
    protocol: "http",
    host: "proxy.example.test",
    feed: "monosans",
  });
  assert.equal(exitIdentity(p2p), "p2p:http:proxy.example.test:31001");
  const leases = leaseByExit([
    lease({
      exit: "p2p:http:proxy.example.test:31001",
      source: "p2p-residential",
      feed: "monosans",
    }),
  ]);
  assert.equal(leases.get(exitIdentity(p2p))?.consumer, "consumer-1");
  assert.equal(leases.get("198.51.100.10:31001"), undefined);
});

test("the held exits for a Slot are selected by Slot and sorted by identity", () => {
  const exits = [
    exit({ ip: "198.51.100.12", port: 31_012, slot: "slot-1" }),
    exit({ ip: "198.51.100.11", port: 31_011, slot: "slot-0" }),
    exit({
      ip: "198.51.100.10",
      port: 31_001,
      slot: "slot-0",
      source: "p2p-residential",
      protocol: "socks5",
      host: "proxy.example.test",
      feed: "stormsia",
    }),
  ];
  assert.deepEqual(
    exitsHeldBySlot(exits, "slot-0").map((record) => exitIdentity(record)),
    ["198.51.100.11:31011", "p2p:socks5:proxy.example.test:31001"],
  );
});
