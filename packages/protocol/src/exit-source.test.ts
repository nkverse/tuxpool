import assert from "node:assert/strict";
import test from "node:test";

import {
  EXIT_SOURCES,
  SNAPSHOT_SCHEMA,
  exitIdentity,
  exitProxyKey,
  isValidProxyHost,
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

test("a VPN Gate Exit identity is its hostname and ignores the local tunnel port", () => {
  const node = record({
    source: "vpngate",
    ip: "203.0.113.50",
    port: 41_001,
    protocol: "socks5",
    host: "node1.example.test",
  });
  assert.equal(exitIdentity(node), "vpngate:node1.example.test");
  assert.equal(exitProxyKey(node), "vpngate:node1.example.test");
  const moved = { ...node, port: 41_002 };
  assert.equal(exitIdentity(moved), exitIdentity(node));
  assert.equal(exitProxyKey(moved), exitProxyKey(node));
  assert.deepEqual(parseExitIdentity("vpngate:node1.example.test"), {
    source: "vpngate",
    protocol: null,
    host: "node1.example.test",
    port: null,
  });
  assert.equal(exitProxyKey({ ...node, host: "bad host" }), null);
  assert.equal(exitProxyKey({ ...node, host: "user@node1.example.test" }), null);
  assert.equal(exitProxyKey({ ...node, host: "" }), null);
});

test("parseExitIdentity round-trips Tuxler, P2P and VPN Gate identities", () => {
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
  assert.deepEqual(parseExitIdentity("vpngate:public-vpn-123.opengw.net"), {
    source: "vpngate",
    protocol: null,
    host: "public-vpn-123.opengw.net",
    port: null,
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
    "vpngate:",
    "vpngate:bad host",
    "vpngate:user@node.example.test",
    "vpngate:node.example.test:1080",
    "vpngate:node.example.test/path",
  ]) {
    assert.equal(parseExitIdentity(identity), null, `${JSON.stringify(identity)} must be rejected`);
  }
});

test("the canonical Exit source list is exported in display order", () => {
  assert.deepEqual([...EXIT_SOURCES], ["tuxler", "p2p-residential", "vpngate"]);
});

test("proxy host validation and exitProxyKey use one canonical codec", () => {
  assert.equal(isValidProxyHost("proxy.example.test"), true);
  assert.equal(isValidProxyHost("203.0.113.44"), true);
  assert.equal(isValidProxyHost("2001:db8::1"), true);
  for (const host of ["", "bad host", "user@host", "host/path", "host\\path"]) {
    assert.equal(isValidProxyHost(host), false, JSON.stringify(host));
  }
  const p2p = record({
    source: "p2p-residential",
    protocol: "http",
    host: "proxy.example.test",
    port: 8080,
  });
  assert.equal(exitProxyKey(p2p), "http:proxy.example.test:8080");
  assert.equal(exitProxyKey(record({ source: "tuxler" })), null);
  assert.equal(
    exitProxyKey({ ...p2p, protocol: "socks4" as never }),
    null,
    "an invalid protocol is rejected rather than normalized",
  );
  assert.equal(exitProxyKey({ ...p2p, host: "user@proxy.example.test" as never }), null);
  assert.equal(exitProxyKey({ ...p2p, host: "" }), null);
  assert.equal(exitProxyKey({ ...p2p, port: 0 }), null);
});

test("exitIdentity does not pretend an invalid P2P protocol is socks5", () => {
  const malformed = record({
    source: "p2p-residential",
    protocol: "socks4" as never,
    host: "proxy.example.test",
    port: 1080,
  });
  assert.equal(exitProxyKey(malformed), null);
  assert.equal(exitIdentity(malformed), "p2p:unknown:proxy.example.test:1080");
});

test("ProxyRecordView.source stays the feed attribution field beside exitSource", () => {
  const view: ProxyHealthSummary["records"][number] = {
    key: "socks5:192.0.2.10:1080",
    source: "stormsia",
    exitSource: "tuxler",
    protocol: "socks5",
    host: "192.0.2.10",
    port: 1080,
    country: "US",
    asnOrg: "Comcast",
    asnClass: "consumer",
    uptimePct: null,
    rttMs: null,
    lastSuccessAt: null,
    lastFailureReason: null,
    lastVerdict: null,
    lastSeen: 1,
    cooldownUntil: null,
    status: "known-good",
  };
  assert.equal(view.source, "stormsia");
  assert.equal(view.exitSource, "tuxler");
});

test("the snapshot schema is 10 for the VPN Gate contract", () => {
  assert.equal(SNAPSHOT_SCHEMA, 10);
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
      vpngate: { live: 1, averageLifetimeMs: 9_000, lifetimeSamples: 1 },
    },
  };
  assert.equal(current.bySource?.tuxler?.averageLifetimeMs, 5_000);
  assert.equal(current.bySource?.["p2p-residential"]?.lifetimeSamples, 0);
  assert.equal(current.bySource?.vpngate?.live, 1);
});

test("a legacy Exit record without a source keeps its Tuxler ip:port identity", () => {
  const legacy = {
    ip: "198.51.100.10",
    port: 31_001,
    country: "United States",
    city: "Ashburn",
    slot: "slot-0",
    bucket: "203.0.113.9",
    live: true,
    firstSeen: 1,
    lastSeen: 1,
  } as ExitRecord;
  assert.equal(exitIdentity(legacy), "198.51.100.10:31001");
  assert.equal(exitProxyKey(legacy), null);
  assert.deepEqual(parseExitIdentity(exitIdentity(legacy)), {
    source: "tuxler",
    protocol: null,
    host: "198.51.100.10",
    port: 31_001,
  });
});
