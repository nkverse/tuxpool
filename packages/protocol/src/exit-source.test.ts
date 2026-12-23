import assert from "node:assert/strict";
import test from "node:test";

import {
  SNAPSHOT_SCHEMA,
  exitIdentity,
  parseExitIdentity,
  type ExitRecord,
  type ProxyHealthSummary,
} from "./index.ts";

function record(over: Partial<ExitRecord>): ExitRecord {
  return {
    ip: "198.51.100.10",
    port: 31_001,
    country: "United States",
    city: "Ashburn",
    slot: "slot-0",
    bucket: "203.0.113.9",
    live: true,
    firstSeen: 1,
    lastSeen: 1,
    source: "tuxler",
    ...over,
  };
}

test("a Tuxler Exit keeps its ip:port identity", () => {
  assert.equal(
    exitIdentity(record({ source: "tuxler", ip: "198.51.100.10", port: 31_001 })),
    "198.51.100.10:31001",
  );
});

test("a P2P residential Exit identity is namespaced and omits credentials", () => {
  const p2p = {
    ...record({
      source: "p2p-residential",
      ip: "203.0.113.44",
      protocol: "socks5",
      host: "proxy.example.test",
      port: 1080,
      feed: "stormsia",
    }),
    username: "secret-user",
    password: "secret-pass",
  };
  assert.equal(exitIdentity(p2p), "p2p:socks5:proxy.example.test:1080");
  assert.equal(exitIdentity({ ...p2p, protocol: "http" }), "p2p:http:proxy.example.test:1080");
});

test("parseExitIdentity round-trips Tuxler and P2P identities", () => {
  assert.deepEqual(parseExitIdentity("198.51.100.10:31001"), {
    source: "tuxler",
    protocol: null,
    host: "198.51.100.10",
    port: 31_001,
  });
  assert.deepEqual(parseExitIdentity("p2p:socks5:proxy.example.test:1080"), {
    source: "p2p-residential",
    protocol: "socks5",
    host: "proxy.example.test",
    port: 1080,
  });
  assert.deepEqual(parseExitIdentity("p2p:http:203.0.113.44:8080"), {
    source: "p2p-residential",
    protocol: "http",
    host: "203.0.113.44",
    port: 8080,
  });
});

test("parseExitIdentity rejects credentials and malformed identities", () => {
  for (const identity of [
    "",
    " ",
    "198.51.100.10",
    "198.51.100.10:0",
    "198.51.100.10:70000",
    "198.51.100.10:abc",
    "user:pass@198.51.100.10:31001",
    "p2p:socks5:user:pass@proxy.example.test:1080",
    "p2p:socks5:proxy.example.test",
    "p2p:ftp:proxy.example.test:1080",
    "p2p:socks5::1080",
    "p2p:socks5:proxy.example.test:1080/path",
    "p2p:socks4:proxy.example.test:1080",
  ]) {
    assert.equal(parseExitIdentity(identity), null, `${JSON.stringify(identity)} must be rejected`);
  }
});

test("the snapshot schema is bumped for the source fields", () => {
  assert.equal(SNAPSHOT_SCHEMA, 9);
});

test("older proxy health summaries without per-source lifetime evidence still satisfy the contract", () => {
  const legacy: ProxyHealthSummary = {
    counts: { knownGood: 0, cooling: 0, untested: 0 },
    total: 0,
    records: [],
  };
  assert.equal(legacy.bySource, undefined);
  const current: ProxyHealthSummary = {
    ...legacy,
    bySource: {
      tuxler: { live: 1, averageLifetimeMs: 5_000, lifetimeSamples: 2 },
      "p2p-residential": { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
    },
  };
  assert.equal(current.bySource?.tuxler?.averageLifetimeMs, 5_000);
  assert.equal(current.bySource?.["p2p-residential"]?.lifetimeSamples, 0);
});
