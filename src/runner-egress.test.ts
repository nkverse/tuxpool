/**
 * Runner-owned egress selection before Tuxler login, fixed-cycle egress and
 * tunnel supervisor cleanup. All seams are injected: no network, no root and
 * no real OpenVPN is used.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { BucketState } from "./bucket.ts";
import { startFakeProxy, type FakeProxy } from "./fixtures/fake-proxy.ts";
import type { RunnerReport } from "./pool/protocol.ts";
import { runSlot, type SlotOptions } from "./runner.ts";
import type { ProbeResult } from "./tree.ts";
import { TuxlerSessionError } from "./tuxler/control.ts";
import { FakeRelay, type FakeChange } from "./tuxler/fake-relay.ts";
import { formatProxyKey, type ProxyConfig } from "./tuxler/proxy.ts";
import type {
  CandidateResult,
  SweepCandidate,
} from "./tuxler/sweep.ts";
import type {
  EgressTunnelSupervisor,
  RunnerEgressOptions,
  SweepEgressSelector,
} from "./vpngate/egress-selection.ts";
import type { VpnGateListResult, VpnGateNode } from "./vpngate/provider.ts";
import type {
  VpnTunnel,
  VpnTunnelAcquireResult,
  VpnTunnelHealth,
} from "./vpngate/tunnel-supervisor.ts";

const EMAIL = "operator@example.test";
const PASSWORD = "correct-horse-battery";
const OWN_IP = "203.0.113.50";
const OPENVPN_CONFIG =
  "client\ndev tun\nproto udp\nremote 192.0.2.10 1194\nnobind\npersist-key\npersist-tun\n";

const probeOk = async (input: { ip: string }): Promise<ProbeResult> => ({
  kind: "ok",
  ip: input.ip,
  country: "US",
});

const TUNNELS = {
  "server1.ipsharkk.com": "forward" as const,
  "127.0.0.1": "forward" as const,
};

function distinctChanges(count: number): FakeChange[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: "changed" as const,
    ip: `198.51.100.${10 + index}`,
  }));
}

const idleBucket = (): BucketState => ({
  clientIp: "203.0.113.9",
  changesUsed: 0,
  changesLimit: 10,
  premium: false,
  resetAt: null,
  tier: "free",
});

function vpnNode(overrides: Partial<VpnGateNode> = {}): VpnGateNode {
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
  return vpnNode({
    hostname: "us1.vpngate.net",
    address: "192.0.2.20",
    country: "United States",
    countryCode: "US",
    ...overrides,
  });
}

function tunnelFor(node: VpnGateNode, proxy: ProxyConfig): VpnTunnel {
  const identity = `vpngate:${node.hostname}`;
  const endpoint = {
    protocol: "socks5" as const,
    host: proxy.host,
    port: proxy.port,
    url: `socks5://${proxy.host}:${proxy.port}`,
  };
  return {
    identity,
    hostname: node.hostname,
    role: "egress",
    endpoint,
    proxy: { protocol: "socks5", host: proxy.host, port: proxy.port },
    namespace: "tuxpool-egress",
    health: (): VpnTunnelHealth => ({
      identity,
      hostname: node.hostname,
      role: "egress",
      state: "ready",
      endpoint,
      detail: null,
    }),
  };
}

interface FakeSupervisor {
  supervisor: EgressTunnelSupervisor;
  acquired: string[];
  released: string[];
  cleanupCalls: number;
  downListeners: Set<(health: VpnTunnelHealth, detail: string) => void>;
  emitDown: (health: VpnTunnelHealth, detail: string) => void;
}

function fakeSupervisor(
  proxy: ProxyConfig,
  list: VpnGateNode[],
  outcome?: (node: VpnGateNode) => VpnTunnelAcquireResult,
): FakeSupervisor {
  const acquired: string[] = [];
  const released: string[] = [];
  const downListeners = new Set<(health: VpnTunnelHealth, detail: string) => void>();
  const harness: FakeSupervisor = {
    acquired,
    released,
    cleanupCalls: 0,
    downListeners,
    emitDown: (health, detail) => {
      for (const listener of [...downListeners]) listener(health, detail);
    },
    supervisor: {
      async acquireUsExit(node) {
        return { status: "refused", reason: "invalid-node", detail: `no exit tunnel for ${node.hostname}` };
      },
      async acquireEgress(node) {
        acquired.push(node.hostname);
        const existing = list.find(
          (entry) => entry.hostname.toLowerCase() === node.hostname.toLowerCase(),
        );
        const target = existing ?? node;
        const resolved = outcome?.(target);
        if (resolved !== undefined) return resolved;
        return { status: "ready", tunnel: tunnelFor(target, proxy), reused: false };
      },
      async release(target) {
        released.push(typeof target === "string" ? target : target.identity);
        return true;
      },
      async cleanup() {
        harness.cleanupCalls += 1;
      },
      addTunnelDownListener(listener) {
        downListeners.add(listener);
        return () => {
          downListeners.delete(listener);
        };
      },
    },
  };
  return harness;
}

function providerFor(nodes: VpnGateNode[] | (() => Promise<VpnGateListResult>)) {
  return {
    fetchList:
      typeof nodes === "function"
        ? nodes
        : async (): Promise<VpnGateListResult> => ({
            nodes,
            outcome: "fresh",
            error: null,
            lastGoodAt: 1_700_000_000_000,
          }),
  };
}

function okProbe(candidate: SweepCandidate, observedIp: string): CandidateResult {
  return {
    candidate,
    verdict: "unbanned",
    observedIp,
    ok: true,
    detail: null,
    ms: 10,
  };
}

function sweepCandidate(proxy: ProxyConfig): SweepCandidate {
  return {
    proxy,
    url: `socks5://${proxy.host}:${proxy.port}`,
    proxyUrl: `socks5://${proxy.host}:${proxy.port}`,
    protocol: "socks5",
    country: "US",
    asnOrg: "Comcast",
    outIp: proxy.host,
    rttMs: 20,
    uptimePct: 90,
    asnClass: "consumer",
  };
}

async function baseOptions(
  relay: FakeRelay,
  proxy: FakeProxy,
  extra: Partial<SlotOptions> = {},
): Promise<{
  options: SlotOptions;
  bucketProxies: Array<ProxyConfig | undefined>;
}> {
  const bucketProxies: Array<ProxyConfig | undefined> = [];
  const options: SlotOptions = {
    email: EMAIL,
    password: PASSWORD,
    relayHost: "127.0.0.1",
    roots: 1,
    branch: 1,
    country: "any",
    holdMinutes: 0.005,
    pacingMs: 0,
    tickMs: 5,
    heartbeatMs: 20,
    probeIntervalMs: 60_000,
    exitFillFeeds: [],
    resolveEndpoint: relay.resolve,
    probe: probeOk,
    bucketReader: async (bucketOptions) => {
      bucketProxies.push(bucketOptions.proxy);
      return idleBucket();
    },
    log: () => {},
    ...extra,
  };
  void proxy;
  return { options, bucketProxies };
}

test("a production-style run selects a non-US VPN Gate egress before login, reports its identity and cleans up the supervisor", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(6),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const proxyServer = await startFakeProxy({ protocol: "socks5" });
  const proxy: ProxyConfig = {
    protocol: "socks5",
    host: "127.0.0.1",
    port: proxyServer.port,
  };
  const de = vpnNode();
  const us = usNode({ score: 999 });
  const supervisor = fakeSupervisor(proxy, [de, us]);
  const reports: RunnerReport[] = [];
  const logs: string[] = [];
  let sweepCalls = 0;
  let providerFetches = 0;
  const probedUrls: string[] = [];
  const { options, bucketProxies } = await baseOptions(relay, proxyServer, {
    report: (report) => reports.push(report),
    log: (line) => logs.push(line),
    egress: {
      vpnGate: {
        provider: {
          async fetchList() {
            providerFetches += 1;
            return {
              nodes: [us, de],
              outcome: "fresh",
              error: null,
              lastGoodAt: 1_700_000_000_000,
            };
          },
        },
        supervisor: supervisor.supervisor,
        probe: async (candidate) => {
          probedUrls.push(candidate.url);
          return okProbe(candidate, de.address);
        },
      },
      sweep: async () => {
        sweepCalls += 1;
        return sweepCandidate(proxy);
      },
      directEgressIp: OWN_IP,
      loadExclusions: async () => ({
        excludeIps: new Set(["203.0.113.9"]),
        excludeKeys: new Set(["vpngate:leased.vpngate.net"]),
      }),
    },
  });
  try {
    const result = await runSlot(options);
    assert.equal(result.reason, "hold-complete");
    assert.deepEqual(bucketProxies, [proxy], "the bucket read used the selected tunnel");
    assert.deepEqual(probedUrls, ["vpngate:de1.vpngate.net"]);
    assert.deepEqual(supervisor.acquired, ["de1.vpngate.net"]);
    assert.equal(sweepCalls, 0, "the sweep fallback was not needed");
    assert.equal(providerFetches, 1, "the cycle fetched the list once and reused it for exits");
    assert.equal(supervisor.cleanupCalls, 1, "the supervisor cleaned up at cycle end");
    const building = reports.find((report) => report.phase === "building");
    assert.equal(
      building?.tunnelHealth?.onlineUsNodes,
      1,
      "the cycle-start fetch populates inventory during build",
    );
    assert.equal(building?.tunnelHealth?.lastRefreshAt, 1_700_000_000_000);
    assert.equal(
      logs.some((line) => line.startsWith("vpngate: cycle-start list fresh online-us=1")),
      true,
      "the cycle-start list is reported once",
    );
    const identity = "vpngate:de1.vpngate.net";
    const live = reports.slice(0, -1);
    assert.ok(live.length > 0);
    assert.equal(live.every((report) => report.egressProxyKey === identity), true);
    const last = reports.at(-1);
    assert.equal(last?.egressProxyKey, null);
    assert.equal(last?.proxyKey, identity);
    assert.equal(logs.some((line) => line.includes("vpngate:de1.vpngate.net")), true);
  } finally {
    await proxyServer.close();
    await relay.close();
  }
});

test("a production-style run falls back to the sweep feeds when a VPN Gate candidate is rejected and reports the proxy key", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(6),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const proxyServer = await startFakeProxy({ protocol: "socks5" });
  const proxy: ProxyConfig = {
    protocol: "socks5",
    host: "127.0.0.1",
    port: proxyServer.port,
  };
  const de = vpnNode();
  const supervisor = fakeSupervisor(proxy, [de]);
  const reports: RunnerReport[] = [];
  const sweepRequests: Array<{
    excludeIps: ReadonlySet<string>;
    excludeKeys: ReadonlySet<string>;
  }> = [];
  const { options, bucketProxies } = await baseOptions(relay, proxyServer, {
    report: (report) => reports.push(report),
    egress: {
      vpnGate: {
        provider: providerFor([de]),
        supervisor: supervisor.supervisor,
        probe: async (candidate) => ({
          candidate,
          verdict: "banned",
          observedIp: null,
          ok: false,
          detail: "BANNED_IP_HOSTING",
          ms: 10,
        }),
      },
      sweep: (async (request) => {
        sweepRequests.push(request);
        return sweepCandidate(proxy);
      }) satisfies SweepEgressSelector,
      directEgressIp: OWN_IP,
      loadExclusions: async () => ({
        excludeIps: new Set(["203.0.113.9"]),
        excludeKeys: new Set(["vpngate:leased.vpngate.net"]),
      }),
    },
  });
  try {
    const result = await runSlot(options);
    assert.equal(result.reason, "hold-complete");
    assert.deepEqual(bucketProxies, [proxy]);
    assert.equal(sweepRequests.length, 1);
    assert.deepEqual([...(sweepRequests[0]?.excludeIps ?? [])], ["203.0.113.9"]);
    assert.deepEqual([...(sweepRequests[0]?.excludeKeys ?? [])], ["vpngate:leased.vpngate.net"]);
    assert.deepEqual(supervisor.released, ["vpngate:de1.vpngate.net"]);
    assert.equal(supervisor.cleanupCalls, 1);
    const key = formatProxyKey(proxy);
    const live = reports.slice(0, -1);
    assert.equal(live.every((report) => report.egressProxyKey === key), true);
    assert.equal(reports.at(-1)?.proxyKey, key);
  } finally {
    await proxyServer.close();
    await relay.close();
  }
});

test("a tunnel drop after selection ends the cycle with a named reason and selects no new egress", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(6),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const proxyServer = await startFakeProxy({ protocol: "socks5" });
  const proxy: ProxyConfig = {
    protocol: "socks5",
    host: "127.0.0.1",
    port: proxyServer.port,
  };
  const de = vpnNode();
  const supervisor = fakeSupervisor(proxy, [de]);
  const reports: RunnerReport[] = [];
  let providerFetches = 0;
  let sweepCalls = 0;
  let dropped = false;
  const { options } = await baseOptions(relay, proxyServer, {
    holdMinutes: 0.05,
    report: (report) => {
      reports.push(report);
      if (report.phase === "holding" && !dropped) {
        dropped = true;
        const tunnel = tunnelFor(de, proxy);
        supervisor.emitDown(tunnel.health(), "openvpn exited 1");
      }
    },
    egress: {
      vpnGate: {
        provider: {
          async fetchList() {
            providerFetches += 1;
            return {
              nodes: [de],
              outcome: "fresh",
              error: null,
              lastGoodAt: 1_700_000_000_000,
            };
          },
        },
        supervisor: supervisor.supervisor,
        probe: async (candidate) => okProbe(candidate, de.address),
      },
      sweep: async () => {
        sweepCalls += 1;
        return sweepCandidate(proxy);
      },
      directEgressIp: OWN_IP,
      loadExclusions: async () => ({
        excludeIps: new Set<string>(),
        excludeKeys: new Set<string>(),
      }),
    },
  });
  try {
    const result = await runSlot(options);
    assert.equal(dropped, true, "the tunnel drop was observed during the hold");
    assert.equal(result.reason, "egress-tunnel-lost");
    assert.equal(result.recycle, true, "a fresh Slot takes over on a new egress");
    assert.equal(providerFetches, 1, "the cycle did not select a second egress");
    assert.equal(sweepCalls, 0, "the cycle did not switch to a sweep proxy");
    assert.deepEqual(supervisor.acquired, ["de1.vpngate.net"]);
    assert.equal(supervisor.cleanupCalls, 1);
    assert.equal(reports.at(-1)?.proxyOutcome, "egress-tunnel-lost");
  } finally {
    await proxyServer.close();
    await relay.close();
  }
});

test("a Tuxler login rejection after selection ends the cycle with login-rejected and no new egress", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(6),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const proxyServer = await startFakeProxy({ protocol: "socks5" });
  const proxy: ProxyConfig = {
    protocol: "socks5",
    host: "127.0.0.1",
    port: proxyServer.port,
  };
  const de = vpnNode();
  const supervisor = fakeSupervisor(proxy, [de]);
  let providerFetches = 0;
  let sweepCalls = 0;
  let bucketProxy: ProxyConfig | undefined;
  const { options } = await baseOptions(relay, proxyServer, {
    bucketReader: async (bucketOptions) => {
      bucketProxy = bucketOptions.proxy;
      throw new TuxlerSessionError("login-rejected", "the relay refused the login");
    },
    egress: {
      vpnGate: {
        provider: {
          async fetchList() {
            providerFetches += 1;
            return {
              nodes: [de],
              outcome: "fresh",
              error: null,
              lastGoodAt: 1_700_000_000_000,
            };
          },
        },
        supervisor: supervisor.supervisor,
        probe: async (candidate) => okProbe(candidate, de.address),
      },
      sweep: async () => {
        sweepCalls += 1;
        return sweepCandidate(proxy);
      },
      directEgressIp: OWN_IP,
      loadExclusions: async () => ({
        excludeIps: new Set<string>(),
        excludeKeys: new Set<string>(),
      }),
    },
  });
  try {
    const result = await runSlot(options);
    assert.equal(result.reason, "login-rejected");
    assert.equal(result.recycle, false);
    assert.deepEqual(bucketProxy, proxy, "the selected egress carried the login attempt");
    assert.equal(providerFetches, 1);
    assert.equal(sweepCalls, 0);
    assert.equal(supervisor.cleanupCalls, 1);
  } finally {
    await proxyServer.close();
    await relay.close();
  }
});

test("a root session login rejection through the selected egress ends the cycle with login-rejected", async () => {
  const relay = await FakeRelay.start({
    loginRejection: "unauthorized",
    changes: distinctChanges(6),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const proxyServer = await startFakeProxy({ protocol: "socks5" });
  const proxy: ProxyConfig = {
    protocol: "socks5",
    host: "127.0.0.1",
    port: proxyServer.port,
  };
  const de = vpnNode();
  const supervisor = fakeSupervisor(proxy, [de]);
  let providerFetches = 0;
  let sweepCalls = 0;
  const { options } = await baseOptions(relay, proxyServer, {
    password: "wrong-password",
    egress: {
      vpnGate: {
        provider: {
          async fetchList() {
            providerFetches += 1;
            return {
              nodes: [de],
              outcome: "fresh",
              error: null,
              lastGoodAt: 1_700_000_000_000,
            };
          },
        },
        supervisor: supervisor.supervisor,
        probe: async (candidate) => okProbe(candidate, de.address),
      },
      sweep: async () => {
        sweepCalls += 1;
        return sweepCandidate(proxy);
      },
      directEgressIp: OWN_IP,
      loadExclusions: async () => ({
        excludeIps: new Set<string>(),
        excludeKeys: new Set<string>(),
      }),
    },
  });
  try {
    const result = await runSlot(options);
    assert.equal(result.reason, "login-rejected");
    assert.equal(result.recycle, false);
    assert.equal(providerFetches, 1);
    assert.equal(sweepCalls, 0);
    assert.equal(supervisor.cleanupCalls, 1);
  } finally {
    await proxyServer.close();
    await relay.close();
  }
});

test("an explicit proxy pin keeps manual selection behaviour and skips runner egress selection", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(6),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const proxyServer = await startFakeProxy({ protocol: "socks5" });
  const proxy: ProxyConfig = {
    protocol: "socks5",
    host: "127.0.0.1",
    port: proxyServer.port,
  };
  const supervisor = fakeSupervisor(proxy, [vpnNode()]);
  let providerFetches = 0;
  let sweepCalls = 0;
  const reports: RunnerReport[] = [];
  const egress: RunnerEgressOptions = {
    vpnGate: {
      provider: {
        async fetchList() {
          providerFetches += 1;
          return { nodes: [vpnNode()], outcome: "fresh", error: null, lastGoodAt: 1 };
        },
      },
      supervisor: supervisor.supervisor,
      probe: async (candidate) => okProbe(candidate, "192.0.2.10"),
    },
    sweep: async () => {
      sweepCalls += 1;
      return sweepCandidate(proxy);
    },
    directEgressIp: OWN_IP,
  };
  const { options, bucketProxies } = await baseOptions(relay, proxyServer, {
    proxy,
    report: (report) => reports.push(report),
    egress,
  });
  try {
    const result = await runSlot(options);
    assert.equal(result.reason, "hold-complete");
    assert.deepEqual(bucketProxies, [proxy]);
    assert.equal(providerFetches, 0, "runner selection did not override the explicit proxy");
    assert.equal(sweepCalls, 0);
    const key = formatProxyKey(proxy);
    assert.equal(reports.at(-1)?.proxyKey, key);
    assert.equal(supervisor.cleanupCalls, 1, "the supervisor still received cleanup ownership");
  } finally {
    await proxyServer.close();
    await relay.close();
  }
});
