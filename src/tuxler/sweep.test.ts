/**
 * Candidate selection from the stormsia feed and the login-only verdict logic.
 *
 * The feed's `url`/`auth_user` fields are malformed (the country name becomes the
 * username with a null password), so selection ignores them and builds `ip:port`
 * candidates with no authentication. Tuxler now sends no positive hosting frame,
 * so a candidate passes when login/account frames and YOUR_IP arrived, no
 * BANNED_IP_HOSTING arrived through the settle window, and YOUR_IP equals the
 * feed's `out_ip`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { emptyAccountState } from "./account";
import { TuxlerSessionError, type SessionOptions, type SessionSnapshot, type TuxlerSession } from "./control";
import { formatProxyLabel, type ProxyConfig } from "./proxy";
import {
  formatCandidateResult,
  probeCandidateViaTuxler,
  selectSweepCandidates,
  sweepCandidates,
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

function snapshot(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    state: "connected",
    host: "server1.ipsharkk.com",
    handshakeMs: 100,
    heartbeatSeconds: 50,
    clientIp: null,
    silentForMs: 0,
    frames: [],
    account: emptyAccountState(),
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
  };
}

test("login/account/YOUR_IP with no BANNED and a matching IP passes and stops the session", async () => {
  const stops = { count: 0 };
  const starts: SessionOptions[] = [];
  const result = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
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
  });
  assert.equal(result.verdict, "unbanned");
  assert.equal(result.ok, true);
  assert.equal(result.observedIp, "192.0.2.1");
  assert.equal(stops.count, 1);
  assert.deepEqual(starts[0]?.proxy, { protocol: "socks5", host: "192.0.2.1", port: 1080 });
});

test("a matching YOUR_IP is not enough without the login/account frames", async () => {
  const stops = { count: 0 };
  const result = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
    verdictTimeoutMs: 60,
    settleMs: 0,
    start: async () =>
      fakeSession([snapshot({ frames: ["YOUR_IP"], clientIp: "192.0.2.1" })], stops),
  });
  assert.equal(result.verdict, "no-verdict");
  assert.equal(result.ok, false);
});

test("a different YOUR_IP is a mismatch, not a pass", async () => {
  const stops = { count: 0 };
  const result = await probeCandidateViaTuxler(candidate({ outIp: "192.0.2.99" }), {
    email: "e",
    password: "p",
    verdictTimeoutMs: 500,
    settleMs: 0,
    start: async () =>
      fakeSession([snapshot({ frames: CLEAR_FRAMES, clientIp: "192.0.2.1" })], stops),
  });
  assert.equal(result.verdict, "mismatch");
  assert.equal(result.ok, false);
  assert.match(result.detail ?? "", /does not equal advertised out_ip/);
});

test("BANNED_IP_HOSTING is a named ban, including when startSession throws", async () => {
  const stops = { count: 0 };
  const framed = await probeCandidateViaTuxler(candidate(), {
    email: "e",
    password: "p",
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
