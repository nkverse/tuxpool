import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_PROXY_SETTINGS, type ProxySettings } from "@tuxpool/protocol";
import {
  applyProxyVerdict,
  applyRunnerProxyOutcome,
  emptyExitLifetimeEvidence,
  emptyExitLifetimeRecords,
  exitSourceSummaries,
  noteExitLifetimeBorn,
  noteExitLifetimeDied,
  noteProxyExitBorn,
  noteProxyExitDied,
  parseMemoryKey,
  parseProxyKey,
  parseProxyVerdict,
  parseProxyVerdictBatch,
  pruneProxyRecords,
  proxyCandidatesForExitFill,
  proxyCandidatesForSweep,
  proxyHealthSummary,
  proxyStatus,
  readExitLifetimeEvidence,
  readExitLifetimeRecords,
  readStoredProxyRecords,
  recordExitLifetime,
  type StoredProxyRecord,
  type ProxyVerdictInput,
} from "./proxy-memory.ts";

const NOW = 1_000_000_000;
const SETTINGS: ProxySettings = { ...DEFAULT_PROXY_SETTINGS };

function input(over: Partial<ProxyVerdictInput> = {}): ProxyVerdictInput {
  return {
    key: "socks5:192.0.2.10:1080",
    protocol: "socks5",
    host: "192.0.2.10",
    port: 1080,
    verdict: "unbanned",
    source: "unit",
    country: "US",
    asnOrg: "Comcast",
    asnClass: "consumer",
    ...over,
  };
}

test("parseProxyKey accepts credential-free keys and rejects credentials and malformed keys", () => {
  assert.deepEqual(parseProxyKey("socks5:192.0.2.10:1080"), {
    protocol: "socks5",
    host: "192.0.2.10",
    port: 1080,
  });
  assert.deepEqual(parseProxyKey("http:proxy.example:3128"), {
    protocol: "http",
    host: "proxy.example",
    port: 3128,
  });
  for (const key of [
    "",
    "socks5:user:pass@192.0.2.10:1080",
    "socks4:192.0.2.10:1080",
    "socks5:192.0.2.10:0",
    "socks5:192.0.2.10:99999",
    "socks5:http://192.0.2.10:1080",
    "192.0.2.10:1080",
  ]) {
    assert.equal(parseProxyKey(key), null, key);
  }
});

test("parseMemoryKey parses dialable proxy keys and VPN Gate hostname identities canonically", () => {
  assert.deepEqual(parseMemoryKey("socks5:192.0.2.10:1080"), {
    key: "socks5:192.0.2.10:1080",
    protocol: "socks5",
    host: "192.0.2.10",
    port: 1080,
    vpngate: false,
  });
  assert.deepEqual(parseMemoryKey("vpngate:public-vpn-1.opengw.net"), {
    key: "vpngate:public-vpn-1.opengw.net",
    protocol: "socks5",
    host: "public-vpn-1.opengw.net",
    port: 0,
    vpngate: true,
  });
  assert.equal(parseMemoryKey("vpngate:bad host"), null);
  assert.equal(parseMemoryKey("socks5:user:pass@192.0.2.10:1080"), null);
});

test("parseProxyVerdict normalizes metadata and skips unknown verdicts or malformed keys", () => {
  assert.equal(parseProxyVerdict({ key: "socks5:192.0.2.1:1080", verdict: "nope" }), null);
  assert.equal(parseProxyVerdict({ key: "bad", verdict: "unbanned" }), null);
  const parsed = parseProxyVerdict({
    key: "socks5:192.0.2.1:1080",
    verdict: "unbanned",
    username: "secret-user",
    password: "secret-pass",
    source: "test",
    country: "US",
    asnOrg: "Comcast",
    asnClass: "consumer",
    uptimePct: 98,
    rttMs: 25,
  });
  assert.deepEqual(parsed, {
    key: "socks5:192.0.2.1:1080",
    protocol: "socks5",
    host: "192.0.2.1",
    port: 1080,
    verdict: "unbanned",
    username: "secret-user",
    password: "secret-pass",
    source: "test",
    country: "US",
    asnOrg: "Comcast",
    asnClass: "consumer",
    uptimePct: 98,
    rttMs: 25,
  });
  const fromParts = parseProxyVerdict({
    protocol: "http",
    host: "192.0.2.2",
    port: 3128,
    verdict: "banned",
  });
  assert.equal(fromParts?.key, "http:192.0.2.2:3128");
  assert.equal(parseProxyVerdictBatch({ verdicts: [{ key: "bad", verdict: "x" }] })?.length, 0);
  assert.equal(parseProxyVerdictBatch({ key: "socks5:192.0.2.3:1080", verdict: "error" })?.length, 1);
  assert.deepEqual(
    parseProxyVerdictBatch([
      { key: "socks5:192.0.2.4:1080", verdict: "unbanned" },
      { key: "bad", verdict: "x" },
      { key: "socks5:192.0.2.5:1080", verdict: "banned" },
    ])?.map((verdict) => verdict.key),
    ["socks5:192.0.2.4:1080", "socks5:192.0.2.5:1080"],
    "a top-level array is accepted as a batch",
  );
  assert.equal(parseProxyVerdictBatch(null), null);
});

test("verdict mapping sets known-good, hard cooldown, soft cooldown and neutral excluded", () => {
  const records: Record<string, StoredProxyRecord> = {};
  applyProxyVerdict(records, input(), SETTINGS, NOW);
  assert.equal(proxyStatus(records["socks5:192.0.2.10:1080"]!, SETTINGS, NOW), "known-good");
  assert.equal(records["socks5:192.0.2.10:1080"]!.lastSuccessAt, NOW);
  assert.equal(records["socks5:192.0.2.10:1080"]!.lastFailureReason, null);

  for (const verdict of ["banned", "spent"] as const) {
    const key = `socks5:192.0.2.1${verdict === "banned" ? "1" : "2"}:1080`;
    applyProxyVerdict(records, input({ key, host: `192.0.2.1${verdict === "banned" ? "1" : "2"}`, verdict }), SETTINGS, NOW);
    const record = records[key]!;
    assert.equal(record.cooldownUntil, NOW + SETTINGS.hardCooldownMs);
    assert.equal(record.lastFailureReason, verdict);
    assert.equal(proxyStatus(record, SETTINGS, NOW), "cooling");
  }

  let softIndex = 0;
  for (const verdict of ["error", "slow", "no-verdict", "mismatch"] as const) {
    softIndex += 1;
    const host = `192.0.2.3${softIndex}`;
    const key = `socks5:${host}:1080`;
    applyProxyVerdict(records, input({ key, host, verdict }), SETTINGS, NOW);
    const record = records[key]!;
    assert.equal(record.cooldownUntil, NOW + SETTINGS.softCooldownMs);
    assert.equal(record.lastFailureReason, verdict);
    assert.equal(proxyStatus(record, SETTINGS, NOW), "cooling");
  }

  const good = records["socks5:192.0.2.10:1080"]!;
  applyProxyVerdict(
    records,
    input({ key: good.key, verdict: "excluded" }),
    SETTINGS,
    NOW + 1_000,
  );
  const after = records[good.key]!;
  assert.equal(after.lastSuccessAt, NOW);
  assert.equal(after.cooldownUntil, null);
  assert.equal(after.lastFailureReason, null);
  assert.equal(after.lastVerdict, "excluded");
  assert.equal(proxyStatus(after, SETTINGS, NOW + 1_000), "known-good");
});

test("known-good expires with knownGoodTtlMs and cooldown expiry reveals known-good again", () => {
  const records: Record<string, StoredProxyRecord> = {};
  applyProxyVerdict(records, input(), SETTINGS, NOW);
  const record = records["socks5:192.0.2.10:1080"]!;
  assert.equal(proxyStatus(record, SETTINGS, NOW + SETTINGS.knownGoodTtlMs), "known-good");
  assert.equal(proxyStatus(record, SETTINGS, NOW + SETTINGS.knownGoodTtlMs + 1), "untested");

  const longerKnownGood: ProxySettings = {
    ...SETTINGS,
    knownGoodTtlMs: SETTINGS.hardCooldownMs * 2,
  };
  applyProxyVerdict(records, input({ verdict: "banned" }), longerKnownGood, NOW + 1);
  assert.equal(
    proxyStatus(record, longerKnownGood, NOW + 1 + longerKnownGood.hardCooldownMs + 1),
    "known-good",
  );
});

test("records idle past retention are pruned and maxRecords evicts least-useful oldest first", () => {
  const records: Record<string, StoredProxyRecord> = {};
  const base = input({ key: "socks5:192.0.2.1:1080", host: "192.0.2.1" });
  applyProxyVerdict(records, base, SETTINGS, NOW - SETTINGS.retentionMs - 1);
  const staleKey = base.key;
  const removed = pruneProxyRecords(records, SETTINGS, NOW);
  assert.deepEqual(removed, [staleKey]);
  assert.deepEqual(records, {});

  const capped: ProxySettings = { ...SETTINGS, maxRecords: 2 };
  const store: Record<string, StoredProxyRecord> = {};
  // One cooling record plus three known-good records, oldest first.
  applyProxyVerdict(store, input({ key: "socks5:192.0.2.1:1080", host: "192.0.2.1" }), capped, NOW - 10_000);
  applyProxyVerdict(store, input({ key: "socks5:192.0.2.2:1080", host: "192.0.2.2", verdict: "banned" }), capped, NOW - 5_000);
  applyProxyVerdict(store, input({ key: "socks5:192.0.2.3:1080", host: "192.0.2.3" }), capped, NOW);
  applyProxyVerdict(store, input({ key: "socks5:192.0.2.4:1080", host: "192.0.2.4" }), capped, NOW + 1);
  const evicted = pruneProxyRecords(store, capped, NOW + 1);
  assert.equal(Object.keys(store).length, 2);
  assert.equal(evicted.includes("socks5:192.0.2.2:1080"), true, "cooling is least useful");
  assert.equal(evicted.includes("socks5:192.0.2.1:1080"), true, "oldest known-good loses the tie");
  assert.equal("socks5:192.0.2.3:1080" in store, true);
  assert.equal("socks5:192.0.2.4:1080" in store, true);
});

test("snapshot summary counts by status and never includes credentials or full URLs", () => {
  const records: Record<string, StoredProxyRecord> = {};
  applyProxyVerdict(
    records,
    input({ username: "secret-user", password: "secret-pass" }),
    SETTINGS,
    NOW,
  );
  applyProxyVerdict(
    records,
    input({ key: "socks5:192.0.2.11:1080", host: "192.0.2.11", verdict: "banned" }),
    SETTINGS,
    NOW,
  );
  applyProxyVerdict(
    records,
    input({ key: "socks5:192.0.2.12:1080", host: "192.0.2.12", verdict: "excluded" }),
    SETTINGS,
    NOW,
  );
  const summary = proxyHealthSummary(records, SETTINGS, NOW);
  assert.deepEqual(summary.counts, { knownGood: 1, cooling: 1, untested: 1 });
  assert.equal(summary.total, 3);
  assert.deepEqual(
    summary.records.map((record) => [record.key, record.status, record.lastSeen]),
    [
      ["socks5:192.0.2.10:1080", "known-good", NOW],
      ["socks5:192.0.2.11:1080", "cooling", NOW],
      ["socks5:192.0.2.12:1080", "untested", NOW],
    ],
  );
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes("secret-user"), false);
  assert.equal(serialized.includes("secret-pass"), false);
  assert.equal(serialized.includes("://"), false);
});

test("sweep candidates put known-good first, return credentials server-side and name cooling keys", () => {
  const records: Record<string, StoredProxyRecord> = {};
  applyProxyVerdict(
    records,
    input({ username: "secret-user", password: "secret-pass" }),
    SETTINGS,
    NOW - 10,
  );
  applyProxyVerdict(
    records,
    input({ key: "socks5:192.0.2.11:1080", host: "192.0.2.11", verdict: "excluded" }),
    SETTINGS,
    NOW - 5,
  );
  applyProxyVerdict(
    records,
    input({ key: "socks5:192.0.2.12:1080", host: "192.0.2.12", verdict: "slow" }),
    SETTINGS,
    NOW,
  );
  const result = proxyCandidatesForSweep(records, SETTINGS, NOW);
  assert.deepEqual(
    result.records.map((record) => [record.key, record.status]),
    [
      ["socks5:192.0.2.10:1080", "known-good"],
      ["socks5:192.0.2.11:1080", "untested"],
    ],
  );
  assert.equal(result.records[0]?.username, "secret-user");
  assert.equal(result.records[0]?.password, "secret-pass");
  assert.deepEqual(result.cooling, [
    { key: "socks5:192.0.2.12:1080", cooldownUntil: NOW + SETTINGS.softCooldownMs },
  ]);
});

test("sweep candidates exclude active-lease keys while keeping non-US records selectable", () => {
  const records: Record<string, StoredProxyRecord> = {};
  applyProxyVerdict(
    records,
    input({ key: "socks5:192.0.2.10:1080", host: "192.0.2.10", country: "US" }),
    SETTINGS,
    NOW - 2,
  );
  applyProxyVerdict(
    records,
    input({ key: "socks5:192.0.2.11:1080", host: "192.0.2.11", country: "DE" }),
    SETTINGS,
    NOW - 1,
  );
  const result = proxyCandidatesForSweep(
    records,
    SETTINGS,
    NOW,
    new Set(["socks5:192.0.2.10:1080"]),
  );
  assert.deepEqual(
    result.records.map((record) => record.key),
    ["socks5:192.0.2.11:1080"],
    "the active-lease key is dropped and the non-US proxy stays selectable",
  );
});

test("exit-fill candidates return only US consumer records with credentials and skip excluded keys", () => {
  const records: Record<string, StoredProxyRecord> = {};
  const add = (
    key: string,
    host: string,
    over: Partial<ProxyVerdictInput> = {},
  ): void => {
    applyProxyVerdict(
      records,
      input({
        key,
        host,
        protocol: "socks5",
        port: 1080,
        username: "secret-user",
        password: "secret-pass",
        ...over,
      }),
      SETTINGS,
      NOW - 1,
    );
  };
  add("socks5:192.0.2.10:1080", "192.0.2.10");
  add("socks5:192.0.2.11:1080", "192.0.2.11", { asnClass: "hosting" });
  add("socks5:192.0.2.12:1080", "192.0.2.12", { country: "DE" });
  add("socks5:192.0.2.13:1080", "192.0.2.13", { verdict: "banned" });
  add("socks5:192.0.2.14:1080", "192.0.2.14");
  add("socks5:192.0.2.15:1080", "192.0.2.15", { country: "United States" });

  const result = proxyCandidatesForExitFill(
    records,
    SETTINGS,
    NOW,
    new Set(["socks5:192.0.2.14:1080"]),
  );
  assert.deepEqual(
    result.records.map((record) => record.key),
    ["socks5:192.0.2.10:1080", "socks5:192.0.2.15:1080"],
  );
  assert.equal(result.records[0]?.username, "secret-user");
  assert.equal(result.records[0]?.password, "secret-pass");
  assert.deepEqual(result.cooling, [
    {
      key: "socks5:192.0.2.13:1080",
      cooldownUntil: NOW - 1 + SETTINGS.hardCooldownMs,
    },
  ]);
});

test("stored records round-trip only well-formed credential-free keys", () => {
  const loaded = readStoredProxyRecords({
    "socks5:192.0.2.10:1080": {
      key: "socks5:192.0.2.10:1080",
      source: "unit",
      protocol: "socks5",
      host: "192.0.2.10",
      port: 1080,
      username: "u",
      password: "p",
      country: "US",
      asnOrg: "Comcast",
      asnClass: "consumer",
      uptimePct: 90,
      rttMs: 20,
      lastSuccessAt: NOW,
      lastFailureReason: null,
      lastVerdict: "unbanned",
      lastSeen: NOW,
      cooldownUntil: null,
    },
    "bad@key": { key: "bad@key" },
  });
  assert.deepEqual(Object.keys(loaded), ["socks5:192.0.2.10:1080"]);
  assert.equal(loaded["socks5:192.0.2.10:1080"]?.username, "u");
  assert.equal(loaded["socks5:192.0.2.10:1080"]?.exitSource, null);
  assert.deepEqual(readStoredProxyRecords(undefined), {});
});

test("proxy records carry an additive exit source beside the feed attribution", () => {
  const records: Record<string, StoredProxyRecord> = {};
  applyProxyVerdict(
    records,
    input({ exitSource: "p2p-residential" }),
    SETTINGS,
    NOW,
  );
  const summary = proxyHealthSummary(records, SETTINGS, NOW);
  assert.equal(summary.records[0]?.source, "unit");
  assert.equal(summary.records[0]?.exitSource, "p2p-residential");
  assert.equal("password" in (summary.records[0] ?? {}), false);
});

test("per-source lifetime evidence defaults all sources and averages completed samples", () => {
  const evidence = emptyExitLifetimeEvidence();
  const liveExits = [{ source: "tuxler" as const }, { source: "tuxler" as const }];
  let summary = exitSourceSummaries(evidence, liveExits);
  assert.deepEqual(summary, {
    tuxler: { live: 2, averageLifetimeMs: null, lifetimeSamples: 0 },
    "p2p-residential": { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
    vpngate: { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
  });

  recordExitLifetime(evidence, "tuxler", 1_000, 3_000);
  recordExitLifetime(evidence, "tuxler", 2_000, 1_500);
  recordExitLifetime(evidence, "p2p-residential", 5_000, 11_000);
  recordExitLifetime(evidence, "vpngate", 10_000, 16_000);
  summary = exitSourceSummaries(evidence, liveExits);
  assert.deepEqual(summary.tuxler, {
    live: 2,
    averageLifetimeMs: 1_000,
    lifetimeSamples: 2,
  });
  assert.deepEqual(summary["p2p-residential"], {
    live: 0,
    averageLifetimeMs: 6_000,
    lifetimeSamples: 1,
  });
  assert.deepEqual(summary.vpngate, {
    live: 0,
    averageLifetimeMs: 6_000,
    lifetimeSamples: 1,
  });

  const reported = proxyHealthSummary({}, SETTINGS, NOW, summary);
  assert.deepEqual(reported.bySource, summary);
  const defaults = proxyHealthSummary({}, SETTINGS, NOW);
  assert.deepEqual(defaults.bySource, {
    tuxler: { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
    "p2p-residential": { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
    vpngate: { live: 0, averageLifetimeMs: null, lifetimeSamples: 0 },
  });
});

test("per-source live counts exclude stored Exits that are not live", () => {
  const evidence = emptyExitLifetimeEvidence();
  const summary = exitSourceSummaries(evidence, [
    { source: "tuxler", live: true },
    { source: "tuxler", live: false },
    { source: "p2p-residential", live: false },
  ]);
  assert.equal(summary.tuxler.live, 1);
  assert.equal(summary["p2p-residential"].live, 0);
});

test("Tuxler Exits keep born and died timestamps in persistent lifetime memory", () => {
  const records = emptyExitLifetimeRecords();
  const exit = {
    ip: "198.51.100.10",
    port: 30_010,
    slot: "slot-a",
    source: "tuxler" as const,
    firstSeen: 1_000,
  };
  const key = noteExitLifetimeBorn(records, exit, 1_000);
  assert.equal(key, "198.51.100.10:30010");
  assert.deepEqual(records[key], {
    identity: "198.51.100.10:30010",
    source: "tuxler",
    ip: "198.51.100.10",
    port: 30_010,
    bornAt: 1_000,
    diedAt: null,
  });
  noteExitLifetimeDied(records, exit, 5_000);
  assert.equal(records[key]?.diedAt, 5_000);
  const loaded = readExitLifetimeRecords(records);
  assert.deepEqual(loaded[key], records[key]);
  assert.deepEqual(readExitLifetimeRecords(undefined), {});
  assert.deepEqual(readExitLifetimeRecords({ bad: { identity: "bad" } }), {});
});

test("stored lifetime evidence fills zero defaults for legacy or malformed state", () => {
  assert.deepEqual(readExitLifetimeEvidence(undefined), emptyExitLifetimeEvidence());
  assert.deepEqual(
    readExitLifetimeEvidence({
      tuxler: { sumMs: 5_000, samples: 2 },
      "p2p-residential": { sumMs: "bad", samples: -1 },
    }),
    {
      tuxler: { sumMs: 5_000, samples: 2 },
      "p2p-residential": { sumMs: 0, samples: 0 },
      vpngate: { sumMs: 0, samples: 0 },
    },
  );
});

test("P2P stored proxy records persist bornAt and diedAt beside exitSource", () => {
  const records: Record<string, StoredProxyRecord> = {};
  applyProxyVerdict(records, input(), SETTINGS, NOW);
  const exit = {
    source: "p2p-residential" as const,
    protocol: "socks5" as const,
    host: "192.0.2.10",
    port: 1080,
    country: "US",
    firstSeen: NOW - 10_000,
  };
  const bornAt = NOW - 10_000;
  noteProxyExitBorn(records, exit, bornAt, NOW);
  assert.equal(records["socks5:192.0.2.10:1080"]?.bornAt, bornAt);
  assert.equal(records["socks5:192.0.2.10:1080"]?.diedAt, null);
  assert.equal(records["socks5:192.0.2.10:1080"]?.exitSource, "p2p-residential");

  noteProxyExitDied(records, exit, NOW);
  assert.equal(records["socks5:192.0.2.10:1080"]?.diedAt, NOW);

  const loaded = readStoredProxyRecords(records);
  assert.equal(loaded["socks5:192.0.2.10:1080"]?.bornAt, bornAt);
  assert.equal(loaded["socks5:192.0.2.10:1080"]?.diedAt, NOW);
});

test("VPN Gate lifetime and verdicts stay keyed by hostname identity and never become dialable candidates", () => {
  const records: Record<string, StoredProxyRecord> = {};
  const node = {
    source: "vpngate" as const,
    protocol: "socks5" as const,
    host: "public-vpn-1.opengw.net",
    port: 41_001,
    ip: "203.0.113.60",
    country: "US",
    firstSeen: NOW - 10_000,
  };
  const bornKey = noteProxyExitBorn(records, node, NOW - 10_000, NOW - 10_000);
  assert.equal(bornKey, "vpngate:public-vpn-1.opengw.net");
  assert.equal(records[bornKey!]?.exitSource, "vpngate");
  assert.equal(records[bornKey!]?.bornAt, NOW - 10_000);

  noteProxyExitBorn(records, { ...node, port: 41_002 }, NOW - 5_000, NOW - 5_000);
  assert.deepEqual(Object.keys(records), [bornKey]);
  assert.equal(records[bornKey!]?.bornAt, NOW - 5_000, "a port change keeps the same memory key");

  const parsed = parseProxyVerdict({
    key: "vpngate:public-vpn-1.opengw.net",
    verdict: "unbanned",
    country: "US",
    asnClass: "consumer",
  });
  assert.ok(parsed !== null);
  assert.equal(parsed.key, "vpngate:public-vpn-1.opengw.net");
  assert.equal(parsed.exitSource, "vpngate");
  applyProxyVerdict(records, parsed, SETTINGS, NOW);
  assert.equal(proxyStatus(records[bornKey!]!, SETTINGS, NOW), "known-good");

  const sweep = proxyCandidatesForSweep(records, SETTINGS, NOW);
  assert.deepEqual(sweep.records, []);
  assert.deepEqual(sweep.cooling, []);
  const exitFill = proxyCandidatesForExitFill(records, SETTINGS, NOW);
  assert.deepEqual(exitFill.records, []);
  assert.deepEqual(exitFill.cooling, []);

  const summary = proxyHealthSummary(records, SETTINGS, NOW);
  assert.equal(summary.records[0]?.key, "vpngate:public-vpn-1.opengw.net");
  assert.equal(summary.records[0]?.exitSource, "vpngate");
  assert.equal(summary.records[0]?.lastVerdict, "unbanned");

  noteProxyExitDied(records, node, NOW);
  assert.equal(records[bornKey!]?.diedAt, NOW);
  const loaded = readStoredProxyRecords(records);
  assert.equal(loaded[bornKey!]?.exitSource, "vpngate");
  assert.equal(loaded[bornKey!]?.diedAt, NOW);
});

test("runner proxy outcomes map success, failure, hard and neutral without touching neutral health", () => {
  const records: Record<string, StoredProxyRecord> = {};
  const key = "socks5:192.0.2.80:1080";
  assert.equal(applyRunnerProxyOutcome(records, key, "success", 1, SETTINGS, NOW), true);
  assert.equal(records[key]?.lastSuccessAt, NOW);
  assert.equal(proxyStatus(records[key]!, SETTINGS, NOW), "known-good");

  // Repeated root login failure aliases and explicit failure names use runner cooldown.
  for (const [index, outcome] of [
    "hosting-banned",
    "login-rejected",
    "egress-tunnel-lost",
    "bucket-unreadable",
    "root-login-failed",
    "repeated-root-login-failure",
  ].entries()) {
    const host = `192.0.2.9${index}`;
    const other = `socks5:${host}:1080`;
    applyRunnerProxyOutcome(records, other, "success", 1, SETTINGS, NOW - 100_000);
    applyRunnerProxyOutcome(records, other, outcome, 0, SETTINGS, NOW);
    const record = records[other]!;
    assert.equal(record.cooldownUntil, NOW + SETTINGS.runnerFailureCooldownMs, outcome);
    assert.equal(record.lastFailureReason, outcome);
    assert.equal(proxyStatus(record, SETTINGS, NOW), "cooling");
  }

  // Zero-spend build-failed is punished; spending build-failed is neutral.
  const zeroKey = "socks5:192.0.2.100:1080";
  applyRunnerProxyOutcome(records, zeroKey, "success", 1, SETTINGS, NOW - 10_000);
  const beforeZero = JSON.stringify(records[zeroKey]);
  applyRunnerProxyOutcome(records, zeroKey, "build-failed", 0, SETTINGS, NOW);
  assert.notEqual(JSON.stringify(records[zeroKey]), beforeZero);
  assert.equal(records[zeroKey]?.cooldownUntil, NOW + SETTINGS.runnerFailureCooldownMs);

  const spendKey = "socks5:192.0.2.101:1080";
  applyRunnerProxyOutcome(records, spendKey, "success", 1, SETTINGS, NOW - 10_000);
  const beforeSpend = JSON.stringify(records[spendKey]);
  assert.equal(applyRunnerProxyOutcome(records, spendKey, "build-failed", 2, SETTINGS, NOW), false);
  assert.equal(JSON.stringify(records[spendKey]), beforeSpend);

  // egress-ip-reused applies the hard cooldown.
  const reusedKey = "socks5:192.0.2.102:1080";
  applyRunnerProxyOutcome(records, reusedKey, "success", 1, SETTINGS, NOW - 10_000);
  applyRunnerProxyOutcome(records, reusedKey, "egress-ip-reused", 0, SETTINGS, NOW);
  assert.equal(records[reusedKey]?.cooldownUntil, NOW + SETTINGS.hardCooldownMs);

  // Neutral outcomes leave the stored record byte-for-byte unchanged.
  const neutralKey = "socks5:192.0.2.103:1080";
  applyRunnerProxyOutcome(records, neutralKey, "success", 1, SETTINGS, NOW - 10_000);
  const beforeNeutral = JSON.stringify(records[neutralKey]);
  for (const outcome of [
    "hold-complete",
    "budget-exhausted",
    "rotation",
    "exhausted",
    "saturated",
    "draining",
    "drained",
    "stop-requested",
    "cancelled",
    "cancelled-removal",
  ]) {
    assert.equal(
      applyRunnerProxyOutcome(records, neutralKey, outcome, 0, SETTINGS, NOW),
      false,
      outcome,
    );
  }
  assert.equal(JSON.stringify(records[neutralKey]), beforeNeutral);
  // Malformed keys and unknown outcomes are ignored without creating records.
  assert.equal(applyRunnerProxyOutcome(records, "bad@key", "success", 0, SETTINGS, NOW), false);
  assert.equal(applyRunnerProxyOutcome(records, "socks5:192.0.2.104:1080", "mystery", 0, SETTINGS, NOW), false);
  assert.equal("socks5:192.0.2.104:1080" in records, false);
});
