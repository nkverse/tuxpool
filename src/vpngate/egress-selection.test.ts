/**
 * VPN Gate egress selection: non-US first, then US, then the sweep fallback.
 * The tests use injected provider, tunnel-supervisor, probe and sweep seams so
 * no network, root privilege or real OpenVPN is needed.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { emptyAccountState } from "../tuxler/account.ts";
import type { SessionSnapshot, TuxlerSession } from "../tuxler/control.ts";
import type { ProxyConfig } from "../tuxler/proxy.ts";
import { formatProxyKey } from "../tuxler/proxy.ts";
import {
  probeCandidateViaTuxler,
  type CandidateResult,
  type ProbeCandidateOptions,
  type SweepCandidate,
  type SweepFeed,
} from "../tuxler/sweep.ts";
import {
  createSweepEgressSelector,
  orderVpnGateEgressNodes,
  selectRunnerEgress,
  type EgressTunnelSupervisor,
  type VpnGateListClient,
  type VpnGateCandidateProbe,
} from "./egress-selection.ts";
import type { VpnGateListResult, VpnGateNode } from "./provider.ts";
import type {
  VpnTunnel,
  VpnTunnelAcquireResult,
  VpnTunnelHealth,
} from "./tunnel-supervisor.ts";

const OWN_IP = "203.0.113.50";
const OPENVPN_CONFIG =
  "client\ndev tun\nproto udp\nremote 192.0.2.10 1194\nnobind\npersist-key\npersist-tun\n";

function node(overrides: Partial<VpnGateNode> = {}): VpnGateNode {
  return {
    hostname: "de1.vpngate.net",
    address: "192.0.2.10",
    score: 100,
    ping: 20,
    speed: 10_000_000,
    country: "Germany",
    countryCode: "DE",
    sessions: 1,
    uptime: 100,
    users: 1,
    traffic: 100,
    logType: "2weeks",
    operator: "academic",
    message: "ok",
    openVpnConfig: OPENVPN_CONFIG,
    ...overrides,
  };
}

function usNode(overrides: Partial<VpnGateNode> = {}): VpnGateNode {
  return node({
    hostname: "us1.vpngate.net",
    address: "192.0.2.20",
    country: "United States",
    countryCode: "US",
    ...overrides,
  });
}

function tunnelFor(nodeValue: VpnGateNode, port = 41001): VpnTunnel {
  const identity = `vpngate:${nodeValue.hostname}`;
  const endpoint = {
    protocol: "socks5" as const,
    host: "127.0.0.1",
    port,
    url: `socks5://127.0.0.1:${port}`,
  };
  const health = (): VpnTunnelHealth => ({
    identity,
    hostname: nodeValue.hostname,
    role: "egress",
    state: "ready",
    endpoint,
    detail: null,
  });
  return {
    identity,
    hostname: nodeValue.hostname,
    role: "egress",
    endpoint,
    proxy: { protocol: "socks5", host: "127.0.0.1", port },
    namespace: "tuxpool-egress",
    health,
  };
}

interface SupervisorHarness {
  supervisor: EgressTunnelSupervisor;
  acquired: string[];
  released: string[];
  cleanupCalls: number;
}

function supervisorHarness(
  outcome: (nodeValue: VpnGateNode) => VpnTunnelAcquireResult | Promise<VpnTunnelAcquireResult> = (
    nodeValue,
  ) => ({ status: "ready", tunnel: tunnelFor(nodeValue), reused: false }),
): SupervisorHarness {
  const acquired: string[] = [];
  const released: string[] = [];
  const harness: SupervisorHarness = {
    acquired,
    released,
    cleanupCalls: 0,
    supervisor: {
      async acquireUsExit(nodeValue) {
        return { status: "refused", reason: "invalid-node", detail: `no exit tunnel for ${nodeValue.hostname}` };
      },
      async acquireEgress(nodeValue) {
        acquired.push(nodeValue.hostname);
        return outcome(nodeValue);
      },
      async release(target) {
        released.push(typeof target === "string" ? target : target.identity);
        return true;
      },
      async cleanup() {
        harness.cleanupCalls += 1;
      },
    },
  };
  return harness;
}

function providerFor(result: VpnGateListResult | (() => Promise<VpnGateListResult>)): VpnGateListClient {
  return {
    fetchList: typeof result === "function" ? result : async () => result,
  };
}

function listResult(nodes: VpnGateNode[], overrides: Partial<VpnGateListResult> = {}): VpnGateListResult {
  return {
    nodes,
    outcome: "fresh",
    error: null,
    lastGoodAt: 1_700_000_000_000,
    ...overrides,
  };
}

function sweepCandidate(host = "192.0.2.50", port = 1080): SweepCandidate {
  const proxy: ProxyConfig = { protocol: "socks5", host, port };
  return {
    proxy,
    url: `socks5://${host}:${port}`,
    proxyUrl: `socks5://${host}:${port}`,
    protocol: "socks5",
    country: "US",
    asnOrg: "Comcast",
    outIp: host,
    rttMs: 20,
    uptimePct: 90,
    asnClass: "consumer",
  };
}

function okProbe(candidate: SweepCandidate, overrides: Partial<CandidateResult> = {}): CandidateResult {
  return {
    candidate,
    verdict: "unbanned",
    observedIp: "198.51.100.50",
    ok: true,
    detail: null,
    ms: 5,
    ...overrides,
  };
}

test("orderVpnGateEgressNodes puts ranked non-US nodes ahead of ranked US nodes", () => {
  const ordered = orderVpnGateEgressNodes([
    usNode({ hostname: "us-low.vpngate.net", score: 10 }),
    node({ hostname: "de-low.vpngate.net", score: 10 }),
    usNode({ hostname: "us-high.vpngate.net", score: 200 }),
    node({ hostname: "jp-high.vpngate.net", country: "Japan", countryCode: "JP", score: 150 }),
  ]);
  assert.deepEqual(
    ordered.map((entry) => entry.hostname),
    [
      "jp-high.vpngate.net",
      "de-low.vpngate.net",
      "us-high.vpngate.net",
      "us-low.vpngate.net",
    ],
  );
});

test("a passing non-US VPN Gate node is selected before US nodes and sweep feeds", async () => {
  const de = node();
  const us = usNode({ score: 999 });
  const supervisor = supervisorHarness();
  const probedUrls: string[] = [];
  let sweepCalls = 0;
  const outcome = await selectRunnerEgress({
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    excludeIps: new Set(),
    excludeKeys: new Set(),
    log: () => {},
    vpnGate: {
      provider: providerFor(listResult([us, de])),
      supervisor: supervisor.supervisor,
      probe: async (candidate) => {
        probedUrls.push(candidate.url);
        return okProbe(candidate, { observedIp: de.address });
      },
    },
    sweep: async () => {
      sweepCalls += 1;
      return sweepCandidate();
    },
  });
  assert.equal(outcome.kind, "vpngate");
  assert.equal(outcome.identity, "vpngate:de1.vpngate.net");
  assert.equal(outcome.proxy?.port, 41001);
  assert.deepEqual(probedUrls, ["vpngate:de1.vpngate.net"]);
  assert.deepEqual(supervisor.acquired, ["de1.vpngate.net"]);
  assert.deepEqual(supervisor.released, []);
  assert.equal(sweepCalls, 0, "the sweep fallback is not called when a non-US node passes");
});

test("a rejected non-US node falls through to a US VPN Gate node before the sweep feeds", async () => {
  const de = node();
  const us = usNode();
  const supervisor = supervisorHarness();
  const verdicts: string[] = [];
  let sweepCalls = 0;
  const outcome = await selectRunnerEgress({
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    excludeIps: new Set(),
    excludeKeys: new Set(),
    log: () => {},
    vpnGate: {
      provider: providerFor(listResult([de, us])),
      supervisor: supervisor.supervisor,
      probe: async (candidate) => {
        if (candidate.url === "vpngate:de1.vpngate.net") {
          return okProbe(candidate, {
            verdict: "banned",
            ok: false,
            observedIp: null,
            detail: "BANNED_IP_HOSTING",
          });
        }
        return okProbe(candidate, { observedIp: us.address });
      },
    },
    sweep: async () => {
      sweepCalls += 1;
      return sweepCandidate();
    },
  });
  assert.equal(outcome.kind, "vpngate");
  assert.equal(outcome.identity, "vpngate:us1.vpngate.net");
  assert.deepEqual(supervisor.acquired, ["de1.vpngate.net", "us1.vpngate.net"]);
  assert.deepEqual(supervisor.released, ["vpngate:de1.vpngate.net"]);
  assert.equal(outcome.rejections[0]?.verdict, "banned");
  assert.equal(sweepCalls, 0, "the US node was tried before the sweep fallback");
  for (const rejection of outcome.rejections) verdicts.push(rejection.verdict);
  assert.deepEqual(verdicts, ["banned"]);
});

test("rejected non-US and US nodes fall through to the sweep feeds with the snapshot exclusions", async () => {
  const supervisor = supervisorHarness();
  const sweepRequests: Array<{
    excludeIps: ReadonlySet<string>;
    excludeKeys: ReadonlySet<string>;
    vpnGateFailure: string | null;
  }> = [];
  const winner = sweepCandidate("192.0.2.60", 1080);
  const outcome = await selectRunnerEgress({
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    excludeIps: new Set(["203.0.113.9"]),
    excludeKeys: new Set(["vpngate:leased.vpngate.net"]),
    log: () => {},
    vpnGate: {
      provider: providerFor(listResult([node(), usNode()])),
      supervisor: supervisor.supervisor,
      probe: async (candidate) =>
        okProbe(candidate, {
          verdict: candidate.url.includes("us1") ? "spent" : "mismatch",
          ok: false,
          observedIp: OWN_IP,
          detail: "rejected",
        }),
    },
    sweep: async (request) => {
      sweepRequests.push(request);
      return winner;
    },
  });
  assert.equal(outcome.kind, "sweep");
  assert.equal(outcome.identity, formatProxyKey(winner.proxy));
  assert.deepEqual(outcome.proxy, winner.proxy);
  assert.equal(sweepRequests.length, 1);
  assert.deepEqual([...(sweepRequests[0]?.excludeIps ?? [])], ["203.0.113.9"]);
  assert.deepEqual([...(sweepRequests[0]?.excludeKeys ?? [])], ["vpngate:leased.vpngate.net"]);
  assert.equal(typeof sweepRequests[0]?.vpnGateFailure, "string");
  assert.deepEqual(
    outcome.rejections.map((entry) => entry.verdict),
    ["mismatch", "spent"],
  );
  assert.deepEqual(supervisor.released, [
    "vpngate:de1.vpngate.net",
    "vpngate:us1.vpngate.net",
  ]);
});

test("missing VPN Gate privileges, list fetch failure or an empty list degrades to the sweep feeds", async () => {
  for (const [label, vpnGate] of [
    [
      "privileges",
      {
        provider: providerFor(listResult([node()])),
        supervisor: supervisorHarness(() => ({
          status: "skipped",
          reason: "sudo-unavailable",
          detail: "no passwordless sudo",
        })).supervisor,
      },
    ],
    [
      "fetch failure",
      {
        provider: providerFor(async () => {
          throw new Error("vpngate list unreachable");
        }),
        supervisor: supervisorHarness().supervisor,
      },
    ],
    [
      "empty list",
      {
        provider: providerFor({
          nodes: [],
          outcome: "empty",
          error: "network error",
          lastGoodAt: null,
        }),
        supervisor: supervisorHarness().supervisor,
      },
    ],
  ] as const) {
    let sweepCalls = 0;
    const winner = sweepCandidate();
    const outcome = await selectRunnerEgress({
      email: "e",
      password: "p",
      ownIp: OWN_IP,
      excludeIps: new Set(),
      excludeKeys: new Set(),
      log: () => {},
      vpnGate,
      sweep: async () => {
        sweepCalls += 1;
        return winner;
      },
    });
    assert.equal(sweepCalls, 1, `${label} must fall back to the sweep feeds`);
    assert.equal(outcome.kind, "sweep", label);
    assert.equal(outcome.identity, "socks5:192.0.2.50:1080", label);
    assert.equal(typeof outcome.vpnGateFallbackReason, "string", label);
  }
});

test("snapshot exclusions skip a VPN Gate node identity or previous bucket IP before acquiring a tunnel", async () => {
  const de = node({ hostname: "de-excluded.vpngate.net", address: "192.0.2.10" });
  const skipped = node({ hostname: "de-leased.vpngate.net", address: "192.0.2.11" });
  const us = usNode({ hostname: "us1.vpngate.net", address: "192.0.2.20" });
  const supervisor = supervisorHarness();
  const probedUrls: string[] = [];
  const outcome = await selectRunnerEgress({
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    excludeIps: new Set([de.address]),
    excludeKeys: new Set(["vpngate:de-leased.vpngate.net"]),
    log: () => {},
    vpnGate: {
      provider: providerFor(listResult([de, skipped, us])),
      supervisor: supervisor.supervisor,
      probe: async (candidate) => {
        probedUrls.push(candidate.url);
        return okProbe(candidate, { observedIp: us.address });
      },
    },
    sweep: null,
  });
  assert.equal(outcome.kind, "vpngate");
  assert.equal(outcome.identity, "vpngate:us1.vpngate.net");
  assert.deepEqual(probedUrls, ["vpngate:us1.vpngate.net"]);
  assert.deepEqual(supervisor.acquired, ["us1.vpngate.net"]);
  assert.deepEqual(
    outcome.rejections.map((entry) => [entry.identity, entry.verdict]),
    [
      ["vpngate:de-excluded.vpngate.net", "excluded"],
      ["vpngate:de-leased.vpngate.net", "excluded"],
    ],
  );
});

const FRESH_ACCOUNT = {
  ...emptyAccountState(),
  changesUsed: 0,
  changesLimit: 10,
};

const CLEAR_FRAMES = ["LOGIN_FINISHED", "ACCOUNT_INFO", "LIMITS_INFO", "YOUR_IP"];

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

function fakeSession(
  snapshots: SessionSnapshot[],
  onRequestChange: () => void,
): TuxlerSession {
  let index = 0;
  return {
    snapshot: () => snapshots[Math.min(index++, snapshots.length - 1)]!,
    requestChange: () => {
      onRequestChange();
      return Promise.reject(new Error("requestChange must not be called during egress selection"));
    },
    waitForFrame: () => Promise.reject(new Error("not used")),
    beat: () => {},
    openDataChannel: () => null,
    onDataChannelClosed: () => () => {},
    stop: () => {},
  } as unknown as TuxlerSession;
}

function probeWithSession(
  sessionFor: (candidate: SweepCandidate) => SessionSnapshot[],
): {
  probe: VpnGateCandidateProbe;
  confirmations: string[];
  changesRequested: () => number;
  probeOptions: ProbeCandidateOptions[];
} {
  let changes = 0;
  const confirmations: string[] = [];
  const probeOptions: ProbeCandidateOptions[] = [];
  const probe: VpnGateCandidateProbe = async (candidate, options) => {
    probeOptions.push(options);
    return probeCandidateViaTuxler(candidate, {
      ...options,
      settleMs: 0,
      verdictTimeoutMs: 60,
      maxProbeMs: 0,
      start: async () => fakeSession(sessionFor(candidate), () => {
        changes += 1;
      }),
      confirmConnection: async (confirmed) => {
        confirmations.push(confirmed.url);
      },
    });
  };
  return {
    probe,
    confirmations,
    changesRequested: () => changes,
    probeOptions,
  };
}

test("a VPN Gate candidate passing the login-only fresh-bucket probe is selected with zero Changes", async () => {
  const de = node();
  const supervisor = supervisorHarness();
  const probeHarness = probeWithSession(() => [
    snapshot({ frames: CLEAR_FRAMES, clientIp: de.address }),
  ]);
  const outcome = await selectRunnerEgress({
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    excludeIps: new Set(["203.0.113.9"]),
    excludeKeys: new Set(),
    log: () => {},
    vpnGate: {
      provider: providerFor(listResult([de])),
      supervisor: supervisor.supervisor,
      probe: probeHarness.probe,
    },
    sweep: null,
  });
  assert.equal(outcome.kind, "vpngate");
  assert.equal(outcome.identity, "vpngate:de1.vpngate.net");
  assert.equal(outcome.observedIp, de.address);
  assert.equal(probeHarness.confirmations.length, 3, "required confirm connections arrived");
  assert.equal(probeHarness.changesRequested(), 0, "selection spent no Change");
  assert.equal(probeHarness.probeOptions[0]?.bucketPolicy, "fresh");
  assert.equal(probeHarness.probeOptions[0]?.email, "e");
  assert.deepEqual([...(probeHarness.probeOptions[0]?.excludeIps ?? [])], ["203.0.113.9"]);
});

test("the selected VPN Gate egress log records the node country and fresh-bucket policy", async () => {
  const de = node();
  const supervisor = supervisorHarness();
  const logs: string[] = [];
  const outcome = await selectRunnerEgress({
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    excludeIps: new Set(),
    excludeKeys: new Set(),
    log: (line) => logs.push(line),
    vpnGate: {
      provider: providerFor(listResult([de])),
      supervisor: supervisor.supervisor,
      probe: async (candidate) => okProbe(candidate, { observedIp: de.address }),
    },
    sweep: null,
  });
  assert.equal(outcome.kind, "vpngate");
  const selected = logs.find((line) => line.startsWith("egress: selected vpngate:de1.vpngate.net"));
  assert.ok(selected !== undefined, "the selected egress is logged");
  assert.match(selected, /\bcountry=DE\b/);
  assert.match(selected, /\bobservedIp=192\.0\.2\.10\b/);
  assert.match(selected, /\bbucketPolicy=fresh\b/);
});

test("each failing VPN Gate probe check rejects the candidate with its named verdict", async () => {
  const cases: Array<{
    name: string;
    frames?: string[];
    clientIp?: string | null;
    account?: SessionSnapshot["account"];
    state?: SessionSnapshot["state"];
    failure?: SessionSnapshot["failure"];
    excludeIps?: ReadonlySet<string>;
    confirmError?: boolean;
    expected: string;
  }> = [
    {
      name: "no login/account frames",
      frames: ["TIMEVAL"],
      clientIp: null,
      expected: "no-verdict",
    },
    {
      name: "BANNED_IP_HOSTING",
      frames: [...CLEAR_FRAMES, "BANNED_IP_HOSTING"],
      clientIp: "192.0.2.10",
      state: "failed",
      failure: { reason: "hosting-banned", message: "blocked as hosting" },
      expected: "banned",
    },
    {
      name: "own direct egress IP",
      frames: CLEAR_FRAMES,
      clientIp: OWN_IP,
      expected: "mismatch",
    },
    {
      name: "spent bucket",
      frames: CLEAR_FRAMES,
      clientIp: "192.0.2.10",
      account: { ...FRESH_ACCOUNT, changesUsed: 3, changesLimit: 10 },
      expected: "spent",
    },
    {
      name: "previous bucket IP",
      frames: CLEAR_FRAMES,
      clientIp: "198.51.100.77",
      excludeIps: new Set(["198.51.100.77"]),
      expected: "excluded",
    },
    {
      name: "missing confirm connection",
      frames: CLEAR_FRAMES,
      clientIp: "192.0.2.10",
      confirmError: true,
      expected: "error",
    },
  ];
  for (const entry of cases) {
    const de = node();
    const supervisor = supervisorHarness();
    let confirmCalls = 0;
    const probe: VpnGateCandidateProbe = async (candidate, options) =>
      probeCandidateViaTuxler(candidate, {
        ...options,
        settleMs: 0,
        verdictTimeoutMs: 60,
        maxProbeMs: 0,
        start: async () =>
          fakeSession(
            [
              snapshot({
                state: entry.state ?? "connected",
                frames: entry.frames ?? [],
                clientIp: entry.clientIp ?? null,
                ...(entry.account === undefined ? {} : { account: entry.account }),
                ...(entry.failure === undefined ? {} : { failure: entry.failure }),
              }),
            ],
            () => {},
          ),
        confirmConnection: async () => {
          confirmCalls += 1;
          if (entry.confirmError === true) throw new Error("SOCKS5 CONNECT refused");
        },
      });
    const outcome = await selectRunnerEgress({
      email: "e",
      password: "p",
      ownIp: OWN_IP,
      excludeIps: entry.excludeIps ?? new Set(),
      excludeKeys: new Set(),
      log: () => {},
      vpnGate: {
        provider: providerFor(listResult([de])),
        supervisor: supervisor.supervisor,
        probe,
      },
      sweep: null,
    });
    assert.equal(outcome.kind, "direct", entry.name);
    assert.equal(outcome.identity, null, entry.name);
    assert.equal(outcome.rejections.length, 1, entry.name);
    assert.equal(outcome.rejections[0]?.identity, "vpngate:de1.vpngate.net", entry.name);
    assert.equal(outcome.rejections[0]?.verdict, entry.expected, entry.name);
    assert.deepEqual(supervisor.released, ["vpngate:de1.vpngate.net"], entry.name);
    if (entry.expected === "error") {
      assert.equal(confirmCalls, 1, "the failing confirm connection is attempted once");
    }
  }
});

test("createSweepEgressSelector uses sweepWithPool exclusions and returns the first passing feed candidate", async () => {
  const feeds: SweepFeed[] = [{ name: "plain", url: "https://feed.example/list" }];
  const probedUrls: string[] = [];
  const selector = createSweepEgressSelector({
    feeds,
    fetchImpl: (async () =>
      new Response(
        "socks5://192.0.2.60:1080\nsocks5://192.0.2.61:1080\nsocks5://192.0.2.62:1080\n",
        { status: 200 },
      )) as typeof fetch,
    concurrency: 1,
    timeBoxMs: 10_000,
    now: () => 1_000,
    probe: async (candidate, options) => {
      probedUrls.push(candidate.url);
      assert.equal(options.bucketPolicy, "fresh");
      return okProbe(candidate, { observedIp: candidate.proxy.host });
    },
  });
  const winner = await selector({
    email: "e",
    password: "p",
    ownIp: OWN_IP,
    excludeIps: new Set(["192.0.2.60"]),
    excludeKeys: new Set(["socks5:192.0.2.61:1080"]),
    log: () => {},
    vpnGateFailure: "no-passing-candidate",
  });
  assert.equal(winner?.proxy.host, "192.0.2.62");
  assert.deepEqual(probedUrls, ["socks5://192.0.2.62:1080"]);
});
