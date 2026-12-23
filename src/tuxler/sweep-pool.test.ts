import assert from "node:assert/strict";
import test from "node:test";

import type { ProxyCandidateRecord } from "@tuxpool/protocol";
import { formatProxyLabel, formatProxyUrl, type ProxyConfig } from "./proxy";
import {
  fetchPoolSnapshotExclusions,
  httpPoolProxyClient,
  orderSweepCandidates,
  proxyVerdictReport,
  sweepCandidates,
  sweepExclusionsFromSnapshot,
  sweepWithPool,
  type CandidateResult,
  type PoolProxyClient,
  type PoolProxyResponse,
  type ProxyVerdictReport,
  type SweepCandidate,
  type SweepFeed,
} from "./sweep";

const NOW = 1_700_000_000_000;

function candidate(host: string, port = 1080, overrides: Partial<SweepCandidate> = {}): SweepCandidate {
  const proxy: ProxyConfig = { protocol: "socks5", host, port };
  return {
    proxy,
    url: formatProxyLabel(proxy),
    proxyUrl: formatProxyUrl(proxy),
    protocol: proxy.protocol,
    country: "US",
    asnOrg: "Comcast",
    outIp: null,
    rttMs: 20,
    uptimePct: 90,
    asnClass: "consumer",
    ...overrides,
  };
}

function poolRecord(
  host: string,
  overrides: Partial<ProxyCandidateRecord> = {},
): ProxyCandidateRecord {
  return {
    key: `socks5:${host}:1080`,
    source: "stormsia",
    exitSource: null,
    protocol: "socks5",
    host,
    port: 1080,
    country: "US",
    asnOrg: "Comcast",
    asnClass: "consumer",
    uptimePct: 99,
    rttMs: 10,
    lastSuccessAt: NOW - 1_000,
    lastFailureReason: null,
    lastVerdict: "unbanned",
    lastSeen: NOW - 1_000,
    cooldownUntil: null,
    status: "known-good",
    ...overrides,
  };
}

test("orderSweepCandidates puts known-good Pool records first and replaces feed duplicates", () => {
  const feed = [
    candidate("192.0.2.10"),
    candidate("192.0.2.11"),
    candidate("192.0.2.12"),
  ];
  // Hosting feed row is ranked last; the known-good pool record wins ahead of it.
  const hostingFeed = candidate("192.0.2.13", 3128, {
    protocol: "http",
    proxy: { protocol: "http", host: "192.0.2.13", port: 3128 },
    url: "http://192.0.2.13:3128",
    proxyUrl: "http://192.0.2.13:3128",
    asnClass: "hosting",
  });
  const knownGood = poolRecord("192.0.2.11", {
    username: "secret-user",
    password: "secret-pass",
  });
  const ordered = orderSweepCandidates({
    feed: [...feed, hostingFeed],
    pool: { records: [knownGood], cooling: [] },
    limit: 10,
    now: NOW,
  });
  assert.equal(ordered[0]?.proxy.host, "192.0.2.11");
  assert.equal(ordered[0]?.proxy.username, "secret-user");
  assert.equal(ordered[0]?.proxy.password, "secret-pass");
  assert.equal(ordered[0]?.url, "socks5://192.0.2.11:1080");
  // The feed duplicate for .11 was replaced, not repeated.
  assert.equal(ordered.filter((entry) => entry.proxy.host === "192.0.2.11").length, 1);
  assert.deepEqual(
    ordered.map((entry) => entry.proxy.host),
    ["192.0.2.11", "192.0.2.10", "192.0.2.12", "192.0.2.13"],
  );
});

test("orderSweepCandidates skips cooling candidates and excluded previous bucket IPs", () => {
  const feed = [candidate("192.0.2.10"), candidate("192.0.2.11"), candidate("192.0.2.12")];
  const pool: PoolProxyResponse = {
    records: [
      poolRecord("192.0.2.10"),
      poolRecord("192.0.2.13", {
        cooldownUntil: NOW + 60_000,
      }),
    ],
    cooling: [{ key: "socks5:192.0.2.11:1080", cooldownUntil: NOW + 60_000 }],
  };
  const ordered = orderSweepCandidates({
    feed,
    pool,
    excludeIps: new Set(["192.0.2.10"]),
    limit: 10,
    now: NOW,
  });
  assert.deepEqual(
    ordered.map((entry) => entry.proxy.host),
    ["192.0.2.12"],
  );
});

test("orderSweepCandidates skips active-lease proxy keys in both Pool and feed candidates and keeps non-US selectable", () => {
  const feed = [
    candidate("192.0.2.10"),
    candidate("192.0.2.11", 1080, { country: "DE" }),
    candidate("192.0.2.12"),
  ];
  const ordered = orderSweepCandidates({
    feed,
    pool: {
      records: [poolRecord("192.0.2.10"), poolRecord("192.0.2.13")],
      cooling: [],
    },
    excludeKeys: new Set(["socks5:192.0.2.10:1080", "socks5:192.0.2.13:1080"]),
    limit: 10,
    now: NOW,
  });
  assert.deepEqual(
    ordered.map((entry) => entry.proxy.host),
    ["192.0.2.11", "192.0.2.12"],
    "the leased key is dropped from pool and feed; the non-US proxy stays selectable",
  );
});

test("orderSweepCandidates caps the ordered list at the limit", () => {
  const feed = Array.from({ length: 20 }, (_, index) =>
    candidate(`192.0.2.${index + 20}`, 1080 + index),
  );
  const ordered = orderSweepCandidates({
    feed,
    pool: { records: [poolRecord("192.0.2.1")], cooling: [] },
    limit: 3,
    now: NOW,
  });
  assert.equal(ordered.length, 3);
  assert.equal(ordered[0]?.proxy.host, "192.0.2.1");
});

test("sweepCandidates reports every probed verdict without credentials and ignores report failures", async () => {
  const credentialed = candidate("192.0.2.10");
  credentialed.proxy.username = "secret-user";
  credentialed.proxy.password = "secret-pass";
  const second = candidate("192.0.2.11");
  const reports: ProxyVerdictReport[] = [];
  const lines: string[] = [];
  const outcome = await sweepCandidates([credentialed, second], {
    concurrency: 1,
    probe: async (current) => ({
      candidate: current,
      verdict: current.proxy.host === "192.0.2.10" ? "banned" : "unbanned",
      observedIp: current.proxy.host,
      ok: current.proxy.host !== "192.0.2.10",
      detail: null,
      ms: 5,
    }),
    reportVerdict: (result) => {
      reports.push(proxyVerdictReport(result));
      if (result.candidate.proxy.host === "192.0.2.10") {
        throw new Error("pool endpoint unavailable secret-pass");
      }
    },
    log: (line) => lines.push(line),
  });
  assert.equal(outcome.winner, second);
  assert.equal(reports.length, 2);
  const serialized = JSON.stringify(reports);
  assert.equal(serialized.includes("secret-user"), false);
  assert.equal(serialized.includes("secret-pass"), false);
  assert.equal(serialized.includes("://"), false);
  assert.equal(reports[0]?.key, "socks5:192.0.2.10:1080");
  assert.equal(reports[0]?.verdict, "banned");
  assert.equal(lines.some((line) => line.includes("verdict report failed")), true);
  for (const line of lines) {
    assert.equal(line.includes("secret-pass"), false, "report failure never logs credentials");
  }
});

test("httpPoolProxyClient authenticates both endpoints and keeps tokens out of errors", async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const client = httpPoolProxyClient({
    url: "https://pool.example/",
    token: "pool-secret-token",
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init: init ?? {} });
      if (url.endsWith("/v1/proxy-candidates")) {
        return new Response(
          JSON.stringify({
            records: [poolRecord("192.0.2.10", { username: "u", password: "p" })],
            cooling: [{ key: "socks5:192.0.2.11:1080", cooldownUntil: 5 }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch,
  });
  const response = await client.fetchCandidates();
  assert.equal(response.records[0]?.username, "u");
  assert.deepEqual(response.cooling, [{ key: "socks5:192.0.2.11:1080", cooldownUntil: 5 }]);
  await client.reportVerdicts([
    {
      key: "socks5:192.0.2.10:1080",
      verdict: "unbanned",
      protocol: "socks5",
      host: "192.0.2.10",
      port: 1080,
      source: "stormsia",
      country: "US",
      asnOrg: "Comcast",
      asnClass: "consumer",
      uptimePct: 90,
      rttMs: 20,
    },
  ]);
  assert.deepEqual(
    requests.map((entry) => entry.url),
    ["https://pool.example/v1/proxy-candidates", "https://pool.example/v1/proxy-verdicts"],
  );
  for (const request of requests) {
    assert.equal(
      new Headers(request.init.headers).get("authorization"),
      "Bearer pool-secret-token",
    );
  }
  const reportBody = String(requests[1]?.init.body ?? "");
  assert.equal(reportBody.includes("pool-secret-token"), false);
  assert.equal(reportBody.includes("username"), false);
  assert.equal(reportBody.includes("password"), false);

  const failing = httpPoolProxyClient({
    url: "https://pool.example",
    token: "pool-secret-token",
    fetchImpl: (async () => {
      throw new Error("boom pool-secret-token");
    }) as typeof fetch,
  });
  await assert.rejects(failing.fetchCandidates(), (error: Error) => {
    assert.equal(error.message.includes("pool-secret-token"), false);
    assert.equal(error.message.includes("boom"), false);
    return true;
  });
});

test("sweepExclusionsFromSnapshot reads running slot buckets and active proxy lease keys including vpngate", () => {
  const exclusions = sweepExclusionsFromSnapshot(
    {
      slots: [
        { desired: "running", bucket: "203.0.113.9" },
        { desired: "stopped", bucket: "203.0.113.10" },
      ],
      leases: [
        { exit: "p2p:socks5:192.0.2.14:1080", expiresAt: NOW + 60_000 },
        { exit: "p2p:http:192.0.2.15:3128", expiresAt: NOW - 1 },
        { exit: "198.51.100.1:30001", expiresAt: NOW + 60_000 },
        { exit: "vpngate:leased-vpngate.opengw.net", expiresAt: NOW + 60_000 },
        { exit: "vpngate:expired-vpngate.opengw.net", expiresAt: NOW - 1 },
      ],
    },
    NOW,
  );
  assert.deepEqual([...exclusions.excludeIps], ["203.0.113.9"]);
  assert.deepEqual([...exclusions.excludeKeys].sort(), [
    "socks5:192.0.2.14:1080",
    "vpngate:leased-vpngate.opengw.net",
  ]);
});

test("fetchPoolSnapshotExclusions reads the snapshot best-effort and keeps credentials out of logs", async () => {
  const requests: Array<{ url: string; auth: string | null }> = [];
  const logs: string[] = [];
  const exclusions = await fetchPoolSnapshotExclusions({
    poolUrl: "https://pool.example/",
    poolToken: "pool-secret-token",
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(input),
        auth: new Headers(init?.headers).get("authorization"),
      });
      return new Response(
        JSON.stringify({
          slots: [{ desired: "running", bucket: "203.0.113.9" }],
          leases: [
            { exit: "vpngate:leased-vpngate.opengw.net", expiresAt: NOW + 60_000 },
            { exit: "p2p:socks5:192.0.2.14:1080", expiresAt: NOW + 60_000 },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch,
    now: () => NOW,
    log: (line) => logs.push(line),
  });
  assert.deepEqual(requests, [
    { url: "https://pool.example/v1/snapshot", auth: "Bearer pool-secret-token" },
  ]);
  assert.deepEqual([...exclusions.excludeIps], ["203.0.113.9"]);
  assert.deepEqual([...exclusions.excludeKeys].sort(), [
    "socks5:192.0.2.14:1080",
    "vpngate:leased-vpngate.opengw.net",
  ]);
  assert.equal(logs.join("\n").includes("pool-secret-token"), false);

  const failing = await fetchPoolSnapshotExclusions({
    poolUrl: "https://pool.example",
    poolToken: "pool-secret-token",
    fetchImpl: (async () => {
      throw new Error("snapshot unavailable pool-secret-token");
    }) as typeof fetch,
    now: () => NOW,
    log: (line) => logs.push(line),
  });
  assert.equal(failing.excludeIps.size, 0);
  assert.equal(failing.excludeKeys.size, 0);
  assert.equal(logs.join("\n").includes("pool-secret-token"), false);
});

test("sweepWithPool excludes active-lease proxy keys from feed candidates too", async () => {
  const feeds: SweepFeed[] = [{ name: "plain", url: "https://feed.example/list" }];
  const probed: string[] = [];
  const outcome = await sweepWithPool({
    feeds,
    excludeKeys: new Set(["socks5:192.0.2.60:1080"]),
    fetchImpl: (async () =>
      new Response("socks5://192.0.2.60:1080\nsocks5://192.0.2.61:1080\n", {
        status: 200,
      })) as typeof fetch,
    concurrency: 1,
    timeBoxMs: 10_000,
    now: () => 1_000,
    probe: async (current) => {
      probed.push(current.url);
      return {
        candidate: current,
        verdict: "unbanned",
        observedIp: current.proxy.host,
        ok: true,
        detail: null,
        ms: 5,
      } satisfies CandidateResult;
    },
    log: () => {},
  });
  assert.deepEqual(probed, ["socks5://192.0.2.61:1080"]);
  assert.equal(outcome.winner?.proxy.host, "192.0.2.61");
});

test("sweepWithPool combines feeds and pool memory, reports verdicts and survives a failing report", async () => {
  const feeds: SweepFeed[] = [{ name: "plain", url: "https://feed.example/list" }];
  const logs: string[] = [];
  const probed: string[] = [];
  const reported: ProxyVerdictReport[] = [];
  const pool: PoolProxyClient = {
    fetchCandidates: async () => ({
      records: [poolRecord("192.0.2.50", { username: "pool-user", password: "pool-pass" })],
      cooling: [],
    }),
    reportVerdicts: async (verdicts) => {
      reported.push(...verdicts);
    },
  };
  const outcome = await sweepWithPool({
    feeds,
    pool,
    fetchImpl: (async () => new Response("192.0.2.60:1080\n", { status: 200 })) as typeof fetch,
    concurrency: 1,
    timeBoxMs: 10_000,
    now: () => 1_000,
    probe: async (current) => {
      probed.push(current.url);
      return {
        candidate: current,
        verdict: current.proxy.host === "192.0.2.50" ? "error" : "unbanned",
        observedIp: current.proxy.host,
        ok: current.proxy.host !== "192.0.2.50",
        detail: null,
        ms: 5,
      } satisfies CandidateResult;
    },
    log: (line) => logs.push(line),
  });
  assert.equal(probed.length, 2);
  assert.equal(probed[0], "socks5://192.0.2.50:1080");
  assert.equal(outcome.winner?.proxy.host, "192.0.2.60");
  assert.equal(reported.length, 2);
  const serialized = JSON.stringify(reported);
  assert.equal(serialized.includes("pool-user"), false);
  assert.equal(serialized.includes("pool-pass"), false);
  for (const line of logs) {
    assert.equal(line.includes("pool-user"), false);
    assert.equal(line.includes("pool-pass"), false);
  }

  // A failing Pool candidate fetch and failing verdict report both stay best-effort.
  const failingPool: PoolProxyClient = {
    fetchCandidates: async () => {
      throw new Error("candidate endpoint down secret");
    },
    reportVerdicts: async () => {
      throw new Error("verdict endpoint down secret");
    },
  };
  const fallback = await sweepWithPool({
    feeds,
    pool: failingPool,
    fetchImpl: (async () => new Response("192.0.2.61:1080\n", { status: 200 })) as typeof fetch,
    concurrency: 1,
    timeBoxMs: 10_000,
    now: () => 1_000,
    probe: async (current) => ({
      candidate: current,
      verdict: "unbanned",
      observedIp: "192.0.2.61",
      ok: true,
      detail: null,
      ms: 5,
    }),
    log: (line) => logs.push(line),
  });
  assert.equal(fallback.winner?.proxy.host, "192.0.2.61");
  assert.equal(fallback.pool, null);
});
