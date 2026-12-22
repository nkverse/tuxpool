/**
 * Candidate selection from the stormsia feed and the login-only verdict logic.
 *
 * Feed rows with a country-name `auth_user` and null `auth_pass` are bogus
 * metadata and dial with no auth; rows with a non-empty `auth_pass` use the real
 * credentials silently. Tuxler now sends no positive hosting frame, so a
 * candidate passes when login/account frames and YOUR_IP arrived, no
 * BANNED_IP_HOSTING arrived through the settle window, YOUR_IP is not this
 * runner's own direct egress IP, the bucket on that egress IP is fresh
 * (`changesUsed === 0`), the login is not too slow, and the proxy carries a
 * fresh second connection. Feed `out_ip` is informational only.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { emptyAccountState } from "./account";
import { TuxlerSessionError, type SessionOptions, type SessionSnapshot, type TuxlerSession } from "./control";
import { formatProxyLabel, type ProxyConfig } from "./proxy";
import {
  fetchOwnEgressIp,
  formatCandidateResult,
  probeCandidateViaTuxler,
  selectSweepCandidates,
  sweepCandidates,
  SWEEP_DEFAULT_CONCURRENCY,
  SWEEP_DEFAULT_CONFIRM_CONNECTIONS,
  SWEEP_DEFAULT_LIMIT,
  SWEEP_DEFAULT_TIME_BOX_MS,
  type CandidateResult,
  type SweepCandidate,
} from "./sweep";

function row(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    state: "alive",
    protocol: "socks5",
    ip: "192.0.2.10",
    port: 1080,
    country: "US",
    asn: 7922,
    asn_org: "Comcast Cable Communications",
    out_ip: "192.0.2.10",
    rtt_total_ms: 800,
    uptime_pct: 90,
    ...overrides,
  };
}

test("selectSweepCandidates filters, dedupes, ranks consumer ASNs and interleaves protocols", () => {
  const feed = [
    row({ state: "cold_queue", ip: "192.0.2.1" }),
    row({
      ip: "192.0.2.10",
      has_auth: true,
      auth_user: "US",
      auth_pass: null,
      url: "socks5://US@192.0.2.10:1080",
      uptime_pct: 95,
    }),
    row({ ip: "192.0.2.10" }),
    row({ ip: "192.0.2.11", uptime_pct: 80, out_ip: "192.0.2.111" }),
    row({ ip: "192.0.2.12", asn_org: "Cloudflare, Inc.", uptime_pct: 99 }),
    row({ ip: "192.0.2.13", asn_org: null, uptime_pct: 70 }),
    row({ ip: "192.0.2.20", protocol: "http", uptime_pct: 88, port: 3128 }),
    row({ ip: "192.0.2.21", protocol: "http", asn_org: "Cloudflare, Inc.", uptime_pct: 99, port: 3128 }),
    row({ ip: "192.0.2.30", protocol: "socks4" }),
    row({ ip: "not-an-ip" }),
    row({ state: undefined }),
  ];
  const selected = selectSweepCandidates(feed, 10);
  assert.deepEqual(
    selected.map((candidate) => candidate.url),
    [
      "socks5://192.0.2.10:1080",
      "socks5://192.0.2.11:1080",
      "http://192.0.2.20:3128",
      "socks5://192.0.2.13:1080",
      "socks5://192.0.2.12:1080",
      "http://192.0.2.21:3128",
    ],
  );
  const first = selected[0]!;
  assert.deepEqual(first.proxy, { protocol: "socks5", host: "192.0.2.10", port: 1080 });
  assert.equal("username" in first.proxy, false);
  assert.equal("password" in first.proxy, false);
  assert.equal(first.url, "socks5://192.0.2.10:1080");
  assert.equal(first.asnClass, "consumer");
  assert.equal(selected[3]!.asnClass, "unclassifiable");
  assert.equal(selected[4]!.asnClass, "hosting");
  assert.equal(selected[5]!.asnClass, "hosting");
  assert.equal(selectSweepCandidates(feed, 3).length, 3);
  assert.deepEqual(selectSweepCandidates(feed, 0), []);
  assert.deepEqual(selectSweepCandidates("nope", 10), []);
});

test("selectSweepCandidates uses real auth silently and ignores country-name metadata", () => {
  const authRow = row({
    ip: "192.0.2.40",
    port: 42000,
    has_auth: true,
    auth_user: "route164JIa2CBPxfy",
    auth_pass: "VAwyJQX0iKMJiyCw5UVK9wGH",
    url: "socks5://route164JIa2CBPxfy:VAwyJQX0iKMJiyCw5UVK9wGH@192.0.2.40:42000",
    uptime_pct: 98,
  });
  const bogusRow = row({
    ip: "192.0.2.41",
    port: 1080,
    has_auth: true,
    auth_user: "Vietnam",
    auth_pass: null,
    url: "socks5://Vietnam@192.0.2.41:1080",
    uptime_pct: 97,
  });
  const selected = selectSweepCandidates([bogusRow, authRow], 10);
  assert.deepEqual(
    selected.map((candidate) => candidate.url),
    ["socks5://192.0.2.40:42000", "socks5://192.0.2.41:1080"],
  );
  const real = selected[0]!;
  assert.deepEqual(real.proxy, {
    protocol: "socks5",
    host: "192.0.2.40",
    port: 42000,
    username: "route164JIa2CBPxfy",
    password: "VAwyJQX0iKMJiyCw5UVK9wGH",
  });
  assert.equal(real.proxyUrl, "socks5://route164JIa2CBPxfy:VAwyJQX0iKMJiyCw5UVK9wGH@192.0.2.40:42000");
  assert.equal(real.url.includes("route164JIa2CBPxfy"), false);
  const bogus = selected[1]!;
  assert.deepEqual(bogus.proxy, { protocol: "socks5", host: "192.0.2.41", port: 1080 });
  assert.equal("username" in bogus.proxy, false);
  assert.equal("password" in bogus.proxy, false);
  assert.equal(bogus.proxyUrl, "socks5://192.0.2.41:1080");
});

const FRESH_ACCOUNT = {
  ...emptyAccountState(),
  changesUsed: 0,
  changesLimit: 10,
};

function snapshot(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    state: "connected",
    host: "server1.ipsharkk.com",
    handshakeMs: 100,
    heartbeatSeconds: 50,
    clientIp: null,
    silentForMs: 0,
    frames: [],
    account: FRESH_ACCOUNT,
    failure: null,
    ...overrides,
  };
}

const CLEAR_FRAMES = ["LOGIN_FINISHED", "ACCOUNT_INFO", "LIMITS_INFO", "YOUR_IP"];

function fakeSession(
  snapshots: SessionSnapshot[],
  stops: { count: number },
): TuxlerSession {
  let index = 0;
  return {
    snapshot: () => snapshots[Math.min(index++, snapshots.length - 1)]!,
    requestChange: () => Promise.reject(new Error("not used")),
    waitForFrame: () => Promise.reject(new Error("not used")),
    beat: () => {},
    openDataChannel: () => null,
    onDataChannelClosed: () => () => {},
    stop: () => {
      stops.count += 1;
    },
  } as unknown as TuxlerSession;
}

function candidate(overrides: Partial<SweepCandidate> = {}): SweepCandidate {
  const proxy: ProxyConfig = overrides.proxy ?? {
    protocol: "socks5",
    host: "192.0.2.1",
    port: 1080,
  };
  return {
    proxy,
    protocol: proxy.protocol,
    country: "US",
    asnOrg: "Comcast Cable Communications",
    outIp: "192.0.2.1",
    rttMs: 800,
    uptimePct: 90,
    asnClass: "consumer",
    ...overrides,
    url: overrides.url ?? formatProxyLabel(proxy),
    proxyUrl:
      overrides.proxyUrl ??
      (proxy.username === undefined
        ? formatProxyLabel(proxy)
        : `${proxy.protocol}://${proxy.username}:${proxy.password ?? ""}@${proxy.host}:${proxy.port}`),
  };
}

const OWN_IP = "203.0.113.50";

test("login/account/YOUR_IP with no BANNED and a non-direct IP passes and stops the session", async () => {
  const stops = { count: 0 };
  const starts: SessionOptions[] = [];
  let confirmCalls = 0;
  const result = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 500,
    settleMs: 0,
    start: async (options) => {
      starts.push(options);
      return fakeSession(
        [
          snapshot({ frames: ["LOGIN_FINISHED", "ACCOUNT_INFO"], clientIp: null }),
          snapshot({ frames: CLEAR_FRAMES, clientIp: "192.0.2.1" }),
        ],
        stops,
      );
    },
    confirmConnection: async () => {
      confirmCalls += 1;
      // The login session is stopped before the fresh connection check.
      assert.equal(stops.count, 1);
    },
  });
  assert.equal(result.verdict, "unbanned");
  assert.equal(result.ok, true);
  assert.equal(result.observedIp, "192.0.2.1");
  assert.equal(result.detail, null);
  assert.equal(stops.count, 1);
  assert.equal(confirmCalls, 3);
  assert.deepEqual(starts[0]?.proxy, { protocol: "socks5", host: "192.0.2.1", port: 1080 });
  assert.equal(starts[0]?.maxConnectAttempts, 3);
  assert.equal(starts[0]?.connectTimeoutMs, 10_000);
});

test("a previous bucket egress IP is rejected as excluded", async () => {
  const stops = { count: 0 };
  let confirmCalls = 0;
  const result = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 500,
    settleMs: 0,
    excludeIps: new Set(["192.0.2.1"]),
    start: async () =>
      fakeSession([snapshot({ frames: CLEAR_FRAMES, clientIp: "192.0.2.1" })], stops),
    confirmConnection: async () => {
      confirmCalls += 1;
    },
  });
  assert.equal(result.verdict, "excluded");
  assert.equal(result.ok, false);
  assert.equal(confirmCalls, 0);
  assert.match(result.detail ?? "", /was already a previous bucket/);
});

test("a later fresh connection failure rejects the proxy", async () => {
  const stops = { count: 0 };
  let confirmCalls = 0;
  const result = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 500,
    settleMs: 0,
    start: async () =>
      fakeSession([snapshot({ frames: CLEAR_FRAMES, clientIp: "192.0.2.1" })], stops),
    confirmConnection: async () => {
      confirmCalls += 1;
      if (confirmCalls === 2) throw new Error("SOCKS5 CONNECT refused");
    },
  });
  assert.equal(result.verdict, "error");
  assert.equal(result.ok, false);
  assert.equal(confirmCalls, 2);
  assert.match(result.detail ?? "", /fresh connection check failed: SOCKS5 CONNECT refused/);
});

test("a bucket that already spent changes is rejected as spent, not accepted", async () => {
  const stops = { count: 0 };
  let confirmCalls = 0;
  const result = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 500,
    settleMs: 0,
    start: async () =>
      fakeSession(
        [
          snapshot({
            frames: CLEAR_FRAMES,
            clientIp: "192.0.2.1",
            account: { ...FRESH_ACCOUNT, changesUsed: 10 },
          }),
        ],
        stops,
      ),
    confirmConnection: async () => {
      confirmCalls += 1;
    },
  });
  assert.equal(result.verdict, "spent");
  assert.equal(result.ok, false);
  assert.equal(result.observedIp, "192.0.2.1");
  assert.equal(confirmCalls, 0);
  assert.match(result.detail ?? "", /used 10\/10.*runner refuses a spent bucket/);
});

test("a login without account usage figures is not accepted as fresh", async () => {
  const stops = { count: 0 };
  let confirmCalls = 0;
  const result = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 60,
    settleMs: 0,
    start: async () =>
      fakeSession(
        [
          snapshot({
            frames: ["LOGIN_FINISHED", "LIMITS_INFO", "YOUR_IP"],
            clientIp: "192.0.2.1",
            account: { ...emptyAccountState(), changesLimit: 10 },
          }),
        ],
        stops,
      ),
    confirmConnection: async () => {
      confirmCalls += 1;
    },
  });
  assert.equal(result.verdict, "no-verdict");
  assert.equal(result.ok, false);
  assert.equal(confirmCalls, 0);
});

test("a failing fresh connection check rejects an otherwise clean login", async () => {
  const stops = { count: 0 };
  const result = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 500,
    settleMs: 0,
    start: async () =>
      fakeSession([snapshot({ frames: CLEAR_FRAMES, clientIp: "192.0.2.1" })], stops),
    confirmConnection: async () => {
      throw new Error("SOCKS5 method choice timed out");
    },
  });
  assert.equal(result.verdict, "error");
  assert.equal(result.ok, false);
  assert.equal(stops.count, 1);
  assert.match(result.detail ?? "", /fresh connection check failed: SOCKS5 method choice timed out/);
});

test("a passing login slower than maxProbeMs is rejected without confirming", async () => {
  const stops = { count: 0 };
  let confirmCalls = 0;
  const result = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 500,
    settleMs: 50,
    maxProbeMs: 10,
    start: async () =>
      fakeSession([snapshot({ frames: CLEAR_FRAMES, clientIp: "192.0.2.1" })], stops),
    confirmConnection: async () => {
      confirmCalls += 1;
    },
  });
  assert.equal(result.verdict, "slow");
  assert.equal(result.ok, false);
  assert.equal(confirmCalls, 0);
  assert.match(result.detail ?? "", /over the 10 ms limit/);
});

test("a matching YOUR_IP is not enough without the login/account frames", async () => {
  const stops = { count: 0 };
  const result = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 60,
    settleMs: 0,
    start: async () =>
      fakeSession([snapshot({ frames: ["YOUR_IP"], clientIp: "192.0.2.1" })], stops),
  });
  assert.equal(result.verdict, "no-verdict");
  assert.equal(result.ok, false);
});

test("sweepCandidates skips a candidate whose fresh connection check fails", async () => {
  const first = candidate({ proxy: { protocol: "socks5", host: "192.0.2.1", port: 1080 } });
  const second = candidate({ proxy: { protocol: "socks5", host: "192.0.2.2", port: 1080 } });
  const stops = { count: 0 };
  const confirmations: string[] = [];
  const lines: string[] = [];
  const outcome = await sweepCandidates([first, second], {
    probe: (current) =>
      probeCandidateViaTuxler(current, {
        email: "e",
        password: "p",
        ownIp: OWN_IP,
        verdictTimeoutMs: 500,
        settleMs: 0,
        start: async () =>
          fakeSession([snapshot({ frames: CLEAR_FRAMES, clientIp: current.proxy.host })], stops),
        confirmConnection: async (confirmed) => {
          confirmations.push(confirmed.url);
          if (confirmed.url === first.url) throw new Error("SOCKS5 method choice timed out");
        },
      }),
    log: (line) => lines.push(line),
  });
  assert.equal(outcome.winner, second);
  assert.deepEqual(confirmations, [first.url, second.url, second.url, second.url]);
  assert.equal(outcome.results.length, 2);
  assert.match(lines[0]!, /verdict=error .* detail="fresh connection check failed/);
  assert.match(lines[1]!, /verdict=unbanned .* ok=yes/);
});

test("sweepCandidates runs a worker pool and starts no new probe after a pass", async () => {
  const candidates = [1, 2, 3, 4].map((n) =>
    candidate({ proxy: { protocol: "socks5", host: `192.0.2.${n}`, port: 1080 } }),
  );
  const started: string[] = [];
  const resolvers: Array<(result: CandidateResult) => void> = [];
  const outcomePromise = sweepCandidates(candidates, {
    concurrency: 2,
    probe: (current) =>
      new Promise<CandidateResult>((resolve) => {
        started.push(current.url);
        resolvers.push(resolve);
      }),
  });
  while (started.length < 2) await new Promise((resolve) => setTimeout(resolve, 1));
  assert.deepEqual(started, [candidates[0]!.url, candidates[1]!.url]);
  const result = (current: SweepCandidate, ok: boolean): CandidateResult => ({
    candidate: current,
    verdict: ok ? "unbanned" : "banned",
    observedIp: current.proxy.host,
    ok,
    detail: null,
    ms: 5,
  });
  resolvers[1]!(result(candidates[1]!, true));
  resolvers[0]!(result(candidates[0]!, false));
  const outcome = await outcomePromise;
  assert.deepEqual(started, [candidates[0]!.url, candidates[1]!.url]);
  assert.equal(outcome.winner, candidates[1]);
  assert.equal(outcome.results.length, 2);
});

test("a stale feed out_ip is accepted when YOUR_IP differs from the direct egress IP", async () => {
  const stops = { count: 0 };
  const result = await probeCandidateViaTuxler(candidate({ outIp: "192.0.2.99" }), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 500,
    settleMs: 0,
    start: async () =>
      fakeSession([snapshot({ frames: CLEAR_FRAMES, clientIp: "198.51.100.7" })], stops),
    confirmConnection: async () => {},
  });
  assert.equal(result.verdict, "unbanned");
  assert.equal(result.ok, true);
  assert.equal(result.observedIp, "198.51.100.7");
  assert.match(result.detail ?? "", /feed out_ip 192\.0\.2\.99 differs from observed 198\.51\.100\.7/);
});

test("YOUR_IP equal to the runner's own direct egress IP is a mismatch, not a pass", async () => {
  const stops = { count: 0 };
  const result = await probeCandidateViaTuxler(candidate({ outIp: "192.0.2.99" }), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 500,
    settleMs: 0,
    start: async () =>
      fakeSession([snapshot({ frames: CLEAR_FRAMES, clientIp: OWN_IP })], stops),
  });
  assert.equal(result.verdict, "mismatch");
  assert.equal(result.ok, false);
  assert.match(result.detail ?? "", /equals the runner's direct egress IP/);
});

test("BANNED_IP_HOSTING is a named ban, including when startSession throws", async () => {
  const stops = { count: 0 };
  const framed = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 500,
    settleMs: 0,
    start: async () =>
      fakeSession(
        [
          snapshot({
            state: "failed",
            frames: ["BANNED_IP_HOSTING"],
            failure: { reason: "hosting-banned", message: "blocked as hosting" },
          }),
        ],
        stops,
      ),
  });
  assert.equal(framed.verdict, "banned");
  assert.equal(framed.ok, false);
  assert.equal(stops.count, 1);

  const thrown = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 500,
    settleMs: 0,
    start: async () => {
      throw new TuxlerSessionError("hosting-banned", "banned during handshake");
    },
  });
  assert.equal(thrown.verdict, "banned");
  assert.equal(thrown.ok, false);
  assert.match(thrown.detail ?? "", /banned during handshake/);

  const late = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 500,
    settleMs: 200,
    start: async () =>
      fakeSession(
        [
          snapshot({ frames: CLEAR_FRAMES, clientIp: "192.0.2.1" }),
          snapshot({
            state: "failed",
            frames: [...CLEAR_FRAMES, "BANNED_IP_HOSTING"],
            clientIp: "192.0.2.1",
            failure: { reason: "hosting-banned", message: "blocked as hosting" },
          }),
        ],
        stops,
      ),
  });
  assert.equal(late.verdict, "banned");
  assert.equal(late.ok, false);
});

test("a connected session with no verdict times out, and start errors are errors", async () => {
  const stops = { count: 0 };
  const timedOut = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 60,
    settleMs: 0,
    start: async () => fakeSession([snapshot({ frames: ["TIMEVAL"] })], stops),
  });
  assert.equal(timedOut.verdict, "no-verdict");
  assert.equal(timedOut.ok, false);
  assert.equal(stops.count, 1);

  const errored = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    verdictTimeoutMs: 500,
    settleMs: 0,
    start: async () => {
      throw new Error("proxy handshake failed");
    },
  });
  assert.equal(errored.verdict, "error");
  assert.equal(errored.ok, false);
  assert.match(errored.detail ?? "", /proxy handshake failed/);
});

test("fetchOwnEgressIp reads the first JSON IP, falls back to ipwho.is, and fails clearly", async () => {
  const urls: string[] = [];
  const fromFirst = await fetchOwnEgressIp((async (input: string | URL | Request) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ ip: "203.0.113.10" }), { status: 200 });
  }) as typeof fetch);
  assert.equal(fromFirst, "203.0.113.10");
  assert.deepEqual(urls, ["https://api.ipify.org?format=json"]);

  const fallbackUrls: string[] = [];
  const fromFallback = await fetchOwnEgressIp((async (input: string | URL | Request) => {
    const url = String(input);
    fallbackUrls.push(url);
    if (url.includes("ipify")) return new Response("nope", { status: 503 });
    return new Response(JSON.stringify({ ip: "203.0.113.11" }), { status: 200 });
  }) as typeof fetch);
  assert.equal(fromFallback, "203.0.113.11");
  assert.equal(fallbackUrls.length, 2);

  await assert.rejects(
    fetchOwnEgressIp((async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("ipify")) return new Response(JSON.stringify({ ip: "not-an-ip" }), { status: 200 });
      throw new Error("network down");
    }) as typeof fetch),
    /could not read this runner's direct egress IP.*no valid IP.*network down/,
  );
});

test("sweepCandidates stops at the first pass and logs no proxy credentials", async () => {
  const first = candidate({
    proxy: {
      protocol: "socks5",
      host: "192.0.2.1",
      port: 1080,
      username: "secret-user",
      password: "secret-pass",
    },
    outIp: "192.0.2.1",
  });
  const second = candidate({ proxy: { protocol: "socks5", host: "192.0.2.2", port: 1080 }, outIp: "192.0.2.2" });
  const third = candidate({ proxy: { protocol: "socks5", host: "192.0.2.3", port: 1080 }, outIp: "192.0.2.3" });
  const calls: string[] = [];
  const lines: string[] = [];
  const results: Record<string, CandidateResult> = {
    [first.url]: {
      candidate: first,
      verdict: "banned",
      observedIp: null,
      ok: false,
      detail: "BANNED_IP_HOSTING",
      ms: 10,
    },
    [second.url]: {
      candidate: second,
      verdict: "unbanned",
      observedIp: "192.0.2.2",
      ok: true,
      detail: null,
      ms: 20,
    },
    [third.url]: {
      candidate: third,
      verdict: "unbanned",
      observedIp: "192.0.2.3",
      ok: true,
      detail: null,
      ms: 30,
    },
  };
  const outcome = await sweepCandidates([first, second, third], {
    probe: async (current) => {
      calls.push(current.url);
      return results[current.url]!;
    },
    log: (line) => lines.push(line),
  });
  assert.equal(outcome.winner, second);
  assert.equal(outcome.winner?.proxyUrl, "socks5://192.0.2.2:1080");
  assert.equal(outcome.results.length, 2);
  assert.deepEqual(calls, [first.url, second.url]);
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /sweep 1\/3 socks5:\/\/192\.0\.2\.1:1080/);
  assert.match(lines[0]!, /verdict=banned/);
  assert.match(lines[1]!, /verdict=unbanned .* ok=yes/);
  for (const line of lines) {
    assert.ok(!line.includes("secret-user"));
    assert.ok(!line.includes("secret-pass"));
  }
  assert.match(formatCandidateResult(results[first.url]!, 1, 3), /detail="BANNED_IP_HOSTING"/);
});


test("sweep defaults are a six-minute time-box, 150 candidates, concurrency 8 and three confirmations", () => {
  assert.equal(SWEEP_DEFAULT_TIME_BOX_MS, 6 * 60_000);
  assert.equal(SWEEP_DEFAULT_LIMIT, 150);
  assert.equal(SWEEP_DEFAULT_CONCURRENCY, 8);
  assert.equal(SWEEP_DEFAULT_CONFIRM_CONNECTIONS, 3);
});

test("sweepCandidates never probes more candidates than the cap", () => {
  const feed = Array.from({ length: 200 }, (_, index) =>
    row({ ip: "192.0.2.10", port: 10_000 + index }),
  );
  assert.equal(selectSweepCandidates(feed, SWEEP_DEFAULT_LIMIT).length, 150);
});

test("sweepCandidates stops starting probes at the time-box and settles in-flight probes", async () => {
  const candidates = [1, 2, 3, 4].map((n) =>
    candidate({ proxy: { protocol: "socks5", host: `192.0.2.${n}`, port: 1080 } }),
  );
  const started: string[] = [];
  let clock = 1_000;
  const resolvers: Array<(result: CandidateResult) => void> = [];
  const outcomePromise = sweepCandidates(candidates, {
    concurrency: 2,
    timeBoxMs: 100,
    now: () => clock,
    probe: (current) =>
      new Promise<CandidateResult>((resolve) => {
        started.push(current.url);
        resolvers.push(resolve);
      }),
  });
  while (started.length < 2) await new Promise((resolve) => setTimeout(resolve, 1));
  clock += 100;
  assert.equal(resolvers.length, 2, "both in-flight probes remain outstanding");
  for (const [index, resolve] of resolvers.entries()) {
    const current = candidates[index]!;
    resolve({
      candidate: current,
      verdict: "banned",
      observedIp: null,
      ok: false,
      detail: null,
      ms: 5,
    });
  }
  const outcome = await outcomePromise;
  assert.deepEqual(started, [candidates[0]!.url, candidates[1]!.url]);
  assert.equal(outcome.winner, null);
  assert.equal(outcome.results.length, 2);
});

test("sweepCandidates stops starting new probes as soon as one passes", async () => {
  const candidates = [1, 2, 3, 4].map((n) =>
    candidate({ proxy: { protocol: "socks5", host: `192.0.2.${n}`, port: 1080 } }),
  );
  const started: string[] = [];
  let clock = 0;
  const outcomePromise = sweepCandidates(candidates, {
    concurrency: 1,
    timeBoxMs: 10_000,
    now: () => clock,
    probe: async (current) => {
      started.push(current.url);
      clock += 10;
      return {
        candidate: current,
        verdict: "unbanned",
        observedIp: current.proxy.host,
        ok: true,
        detail: null,
        ms: 10,
      };
    },
  });
  const outcome = await outcomePromise;
  assert.deepEqual(started, [candidates[0]!.url]);
  assert.equal(outcome.winner, candidates[0]);
});
