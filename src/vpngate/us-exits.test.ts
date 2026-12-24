/**
 * VPN Gate US exits: ranked by quality, one tunnel per eligible US node up to
 * the supervisor's exit share, qualified through echo/own/duplicate/ASN proof,
 * and offered ahead of P2P memory and sweep feeds in the same fill path.
 * Provider, supervisor, echo, registry lookup and proxy client are all fakes.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { ProxyCandidateRecord } from "../pool/protocol.ts";
import {
  parseProbeEndpoint,
  type ProbeResult,
} from "../tree.ts";
import {
  buildVpnGateExitRecord,
  runExitFillPass,
  type ExitFillCandidateClient,
  type ExitFillEchoFn,
  type ExitFillQualified,
} from "../tuxler/exit-fill.ts";
import type {
  PoolProxyResponse,
  ProxyVerdictReport,
  SweepFeed,
} from "../tuxler/sweep.ts";
import type { AsnLookup } from "../tuxler/validate.ts";
import type { VpnGateListResult, VpnGateNode } from "./provider.ts";
import type {
  VpnTunnel,
  VpnTunnelAcquireResult,
  VpnTunnelHealth,
} from "./tunnel-supervisor.ts";
import type { VpnGateExitSupervisor } from "./us-exits.ts";

const OWN_IP = "203.0.113.50";
const OPENVPN_CONFIG =
  "client\ndev tun\nproto udp\nremote 192.0.2.10 1194\nnobind\npersist-key\npersist-tun\n";

function node(overrides: Partial<VpnGateNode> = {}): VpnGateNode {
  return {
    hostname: "us1.vpngate.net",
    address: "192.0.2.10",
    score: 100,
    ping: 20,
    speed: 10_000_000,
    country: "United States",
    countryCode: "US",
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

function providerFor(
  result: VpnGateListResult | (() => Promise<VpnGateListResult>),
) {
  return {
    fetchList: typeof result === "function" ? result : async () => result,
  };
}

function listResult(
  nodes: VpnGateNode[],
  overrides: Partial<VpnGateListResult> = {},
): VpnGateListResult {
  return {
    nodes,
    outcome: "fresh",
    error: null,
    lastGoodAt: 1_700_000_000_000,
    ...overrides,
  };
}

function tunnelFor(
  nodeValue: VpnGateNode,
  port: number,
): VpnTunnel {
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
    role: "us-exit",
    state: "ready",
    endpoint,
    detail: null,
  });
  return {
    identity,
    hostname: nodeValue.hostname,
    role: "us-exit",
    endpoint,
    proxy: { protocol: "socks5", host: "127.0.0.1", port },
    namespace: `ns-${nodeValue.hostname}`,
    health,
  };
}

interface FakeSupervisorOptions {
  /** Concurrent US exit tunnels allowed, matching the real cap minus egress. */
  capacity?: number;
  outcomes?: Record<string, VpnTunnelAcquireResult>;
}

interface FakeSupervisor {
  supervisor: VpnGateExitSupervisor;
  acquired: string[];
  released: string[];
  active: Set<string>;
  cleanupCalls: number;
}

function fakeSupervisor(options: FakeSupervisorOptions = {}): FakeSupervisor {
  let nextPort = 41_000;
  const capacity = options.capacity ?? 31;
  const acquired: string[] = [];
  const released: string[] = [];
  const active = new Set<string>();
  const tunnels = new Map<string, VpnTunnel>();
  const harness: FakeSupervisor = {
    acquired,
    released,
    active,
    cleanupCalls: 0,
    supervisor: {
      async acquireUsExit(nodeValue) {
        acquired.push(nodeValue.hostname);
        const override = options.outcomes?.[nodeValue.hostname];
        if (override !== undefined) return override;
        if (active.has(nodeValue.hostname)) {
          return {
            status: "ready",
            tunnel: tunnels.get(nodeValue.hostname)!,
            reused: true,
          };
        }
        if (active.size >= capacity) {
          return {
            status: "refused",
            reason: "us-exit-cap-reached",
            detail: `US exit tunnel cap ${capacity} reached`,
          };
        }
        nextPort += 1;
        const tunnel = tunnelFor(nodeValue, nextPort);
        tunnels.set(nodeValue.hostname, tunnel);
        active.add(nodeValue.hostname);
        return { status: "ready", tunnel, reused: false };
      },
      async release(target) {
        const identity = typeof target === "string" ? target : target.identity;
        const hostname = identity.startsWith("vpngate:")
          ? identity.slice("vpngate:".length)
          : identity;
        released.push(identity);
        const wasActive = active.delete(hostname);
        tunnels.delete(hostname);
        return wasActive;
      },
    },
  };
  return harness;
}

function poolClient(
  records: ProxyCandidateRecord[] = [],
): {
  client: ExitFillCandidateClient;
  verdicts: ProxyVerdictReport[];
} {
  const verdicts: ProxyVerdictReport[] = [];
  return {
    verdicts,
    client: {
      async fetchExitFillCandidates(): Promise<PoolProxyResponse> {
        return { records, cooling: [] };
      },
      async reportVerdicts(reports) {
        verdicts.push(...reports);
      },
    },
  };
}

function candidateRecord(
  protocol: "socks5" | "http",
  index: number,
): ProxyCandidateRecord {
  return {
    key: `${protocol}:192.0.2.${index}:10${index}`,
    source: "stormsia",
    exitSource: null,
    protocol,
    host: `192.0.2.${index}`,
    port: 10_000 + index,
    country: "US",
    asnOrg: "Comcast",
    asnClass: "consumer",
    uptimePct: null,
    rttMs: null,
    lastSuccessAt: null,
    lastFailureReason: null,
    lastVerdict: null,
    lastSeen: Date.now(),
    cooldownUntil: null,
    status: "known-good",
  };
}

const lookupUsConsumer: AsnLookup = async () => ({
  asn: 7922,
  prefix: "192.0.2.0/24",
  country: "US",
  name: "COMCAST-7922 - Comcast Cable Communications, LLC",
});

test("ranks US nodes, skips the active egress node, opens up to the exit share and registers vpngate Exits", async () => {
  const egressNode = node({
    hostname: "us-egress.vpngate.net",
    address: "192.0.2.11",
    score: 300,
  });
  const high = node({
    hostname: "us-high.vpngate.net",
    address: "192.0.2.12",
    score: 200,
  });
  const mid = node({
    hostname: "us-mid.vpngate.net",
    address: "192.0.2.13",
    score: 100,
  });
  const low = node({
    hostname: "us-low.vpngate.net",
    address: "192.0.2.14",
    score: 10,
  });
  const foreign = node({
    hostname: "de-high.vpngate.net",
    address: "192.0.2.15",
    country: "Germany",
    countryCode: "DE",
    score: 999,
  });
  const supervisor = fakeSupervisor({ capacity: 2 });
  const memory = poolClient();
  const qualified: ExitFillQualified[] = [];
  const logs: string[] = [];
  const echo: ExitFillEchoFn = async ({ candidate }) => ({
    kind: "ok",
    ip:
      candidate?.url === "vpngate:us-high.vpngate.net"
        ? "198.51.100.21"
        : "198.51.100.22",
    country: "US",
  });
  const outcome = await runExitFillPass({
    client: memory.client,
    egressProxyKey: "vpngate:us-egress.vpngate.net",
    feeds: [],
    echo,
    lookup: lookupUsConsumer,
    ownIps: new Set([OWN_IP]),
    heldTuxlerIps: () => new Set(),
    heldExitIps: () => new Set(),
    heldProxyKeys: () => new Set(),
    endpoint: parseProbeEndpoint("http://127.0.0.1/"),
    timeoutMs: 1_000,
    signal: new AbortController().signal,
    log: (line) => logs.push(line),
    onQualified: async (result) => {
      qualified.push(result);
      return true;
    },
    vpnGate: {
      provider: providerFor(listResult([low, foreign, mid, egressNode, high])),
      supervisor: supervisor.supervisor,
      activeEgressIdentity: "vpngate:us-egress.vpngate.net",
    },
  });

  assert.equal(outcome.status, "completed");
  assert.equal(outcome.candidates, 3, "eligible US nodes exclude the egress node");
  assert.equal(outcome.probed, 2);
  assert.equal(outcome.qualified, 2);
  assert.equal(outcome.rejected, 0);
  assert.deepEqual(
    supervisor.acquired.slice(0, 2),
    ["us-high.vpngate.net", "us-mid.vpngate.net"],
    "ranked quality order up to the exit share",
  );
  assert.deepEqual(
    [...supervisor.active].sort(),
    ["us-high.vpngate.net", "us-mid.vpngate.net"],
    "the exit share opens exactly two tunnels; low was refused by the cap",
  );
  assert.equal(supervisor.active.has("us-low.vpngate.net"), false);
  assert.equal(supervisor.active.has("us-egress.vpngate.net"), false);
  assert.equal(supervisor.acquired.includes("de-high.vpngate.net"), false);
  assert.deepEqual(
    qualified.map((entry) => entry.vpnGate?.identity),
    ["vpngate:us-high.vpngate.net", "vpngate:us-mid.vpngate.net"],
  );
  const first = qualified[0]!;
  assert.equal(first.echoedIp, "198.51.100.21");
  assert.equal(first.candidate.source, "vpngate");
  assert.equal(first.vpnGate?.node.hostname, "us-high.vpngate.net");
  const record = buildVpnGateExitRecord({
    qualified: first,
    slot: "local",
    bucket: "203.0.113.9",
    probeExpiresAt: 2_000,
    now: 1_000,
  });
  assert.equal(record.source, "vpngate");
  assert.equal(record.ip, "198.51.100.21");
  assert.equal(record.host, "us-high.vpngate.net");
  assert.equal(record.protocol, "socks5");
  assert.equal(record.port, first.candidate.proxy.port);
  assert.equal(record.depth, 0);
  assert.equal(record.probeOk, true);
  assert.equal(record.live, true);
  assert.equal(memory.verdicts.length, 2, "passing nodes report unbanned memory verdicts");
  assert.equal(memory.verdicts[0]?.key, "vpngate:us-high.vpngate.net");
  assert.equal(memory.verdicts[0]?.exitSource, "vpngate");
  assert.equal(memory.verdicts[0]?.verdict, "unbanned");
  assert.equal(
    logs.some((line) => line.startsWith("exit-fill vpngate vpngate:us-egress.vpngate.net")),
    false,
    "the active egress node is never logged as an exit candidate",
  );
  const qualifiedLine = logs.find(
    (line) => line.includes("exit-fill vpngate vpngate:us-high.vpngate.net") && line.includes("qualified"),
  );
  assert.ok(qualifiedLine !== undefined, "the qualified US exit is logged");
  assert.match(qualifiedLine, /\bip=198\.51\.100\.21\b/);
  assert.match(qualifiedLine, /\bcountry=US\b/);
  assert.match(qualifiedLine, /\bclass=consumer\b/);
  assert.match(qualifiedLine, /asn="[^"]*Comcast/);
});

test("records the US exit leg as could not run when no US node is online", async () => {
  const supervisor = fakeSupervisor();
  const memory = poolClient();
  const logs: string[] = [];
  const outcome = await runExitFillPass({
    client: memory.client,
    egressProxyKey: null,
    echo: async () => {
      throw new Error("echo must not run without an online US node");
    },
    lookup: lookupUsConsumer,
    ownIps: new Set([OWN_IP]),
    heldTuxlerIps: () => new Set(),
    heldExitIps: () => new Set(),
    heldProxyKeys: () => new Set(),
    feeds: [],
    endpoint: parseProbeEndpoint("http://127.0.0.1/"),
    timeoutMs: 1_000,
    signal: new AbortController().signal,
    log: (line) => logs.push(line),
    onQualified: () => true,
    vpnGate: {
      provider: providerFor(
        listResult([
          node({ hostname: "de-only.vpngate.net", country: "Germany", countryCode: "DE" }),
        ]),
      ),
      supervisor: supervisor.supervisor,
      activeEgressIdentity: null,
    },
  });
  assert.equal(outcome.qualified, 0);
  assert.equal(supervisor.acquired.length, 0);
  assert.equal(
    logs.some((line) => line.includes("US exit leg could not run") && line.includes("no online US node")),
    true,
    "an empty US supply is recorded as could not run, never as a pass",
  );
});

test("each qualification failure prevents registration with a named verdict and releases its tunnel", async () => {
  const noSocks = node({ hostname: "us-nosocks.vpngate.net", address: "192.0.2.30" });
  const nonUs = node({ hostname: "us-nonus.vpngate.net", address: "192.0.2.31" });
  const ownIp = node({ hostname: "us-own.vpngate.net", address: "192.0.2.32" });
  const tuxlerDup = node({ hostname: "us-tuxler.vpngate.net", address: "192.0.2.33" });
  const exitDup = node({ hostname: "us-exitdup.vpngate.net", address: "192.0.2.34" });
  const hostile = node({ hostname: "us-hostile.vpngate.net", address: "192.0.2.35" });
  const unclassifiable = node({
    hostname: "us-unknown.vpngate.net",
    address: "192.0.2.36",
  });
  const nonUsRegistry = node({
    hostname: "us-registry.vpngate.net",
    address: "192.0.2.37",
  });
  const nodes = [
    noSocks,
    nonUs,
    ownIp,
    tuxlerDup,
    exitDup,
    hostile,
    unclassifiable,
    nonUsRegistry,
  ];
  const supervisor = fakeSupervisor({
    capacity: 20,
    outcomes: {
      [noSocks.hostname]: {
        status: "failed",
        reason: "endpoint-failed",
        detail: "the local SOCKS5 endpoint did not accept connections",
      },
    },
  });
  const memory = poolClient();
  const qualified: ExitFillQualified[] = [];
  const logs: string[] = [];
  const echoedByUrl: Record<string, ProbeResult> = {
    "vpngate:us-nonus.vpngate.net": {
      kind: "ok",
      ip: "198.51.100.31",
      country: "DE",
    },
    "vpngate:us-own.vpngate.net": {
      kind: "ok",
      ip: OWN_IP,
      country: "US",
    },
    "vpngate:us-tuxler.vpngate.net": {
      kind: "ok",
      ip: "198.51.100.33",
      country: "US",
    },
    "vpngate:us-exitdup.vpngate.net": {
      kind: "ok",
      ip: "198.51.100.34",
      country: "US",
    },
    "vpngate:us-hostile.vpngate.net": {
      kind: "ok",
      ip: "198.51.100.35",
      country: "US",
    },
    "vpngate:us-unknown.vpngate.net": {
      kind: "ok",
      ip: "198.51.100.36",
      country: "US",
    },
    "vpngate:us-registry.vpngate.net": {
      kind: "ok",
      ip: "198.51.100.37",
      country: "US",
    },
  };
  const lookup: AsnLookup = async (ip) => {
    if (ip === "198.51.100.35") {
      return {
        asn: 14061,
        prefix: "198.51.100.0/24",
        country: "US",
        name: "DigitalOcean, LLC",
      };
    }
    if (ip === "198.51.100.36") {
      return {
        asn: 9999,
        prefix: "198.51.100.0/24",
        country: "US",
        name: null,
      };
    }
    if (ip === "198.51.100.37") {
      return {
        asn: 7922,
        prefix: "198.51.100.0/24",
        country: "DE",
        name: "Comcast Cable",
      };
    }
    return {
      asn: 7922,
      prefix: "198.51.100.0/24",
      country: "US",
      name: "Comcast Cable",
    };
  };
  const outcome = await runExitFillPass({
    client: memory.client,
    egressProxyKey: null,
    echo: async ({ candidate }) => {
      const mapped = echoedByUrl[candidate?.url ?? ""];
      if (mapped === undefined) return { kind: "tunnel", detail: "unexpected candidate" };
      return mapped;
    },
    lookup,
    ownIps: new Set([OWN_IP]),
    heldTuxlerIps: () => new Set(["198.51.100.33"]),
    heldExitIps: () => new Set(["198.51.100.34"]),
    heldProxyKeys: () => new Set(),
    endpoint: parseProbeEndpoint("http://127.0.0.1/"),
    timeoutMs: 1_000,
    signal: new AbortController().signal,
    feeds: [],
    log: (line) => logs.push(line),
    onQualified: (result) => {
      qualified.push(result);
      return true;
    },
    vpnGate: {
      provider: providerFor(listResult(nodes)),
      supervisor: supervisor.supervisor,
      activeEgressIdentity: null,
    },
  });

  assert.equal(outcome.qualified, 0, "no failing candidate registered");
  assert.equal(qualified.length, 0);
  assert.equal(outcome.rejected, nodes.length);
  // Every acquired tunnel was released after its qualification rejection.
  for (const nodeValue of nodes.slice(1)) {
    assert.equal(
      supervisor.released.includes(`vpngate:${nodeValue.hostname}`),
      true,
      `${nodeValue.hostname} released`,
    );
  }
  assert.equal(supervisor.active.size, 0, "no rejected tunnel remains open");

  const verdictByHost = new Map(
    memory.verdicts.map((verdict) => [verdict.key, verdict.verdict]),
  );
  assert.equal(verdictByHost.get("vpngate:us-nosocks.vpngate.net"), "error");
  assert.equal(verdictByHost.get("vpngate:us-nonus.vpngate.net"), "mismatch");
  assert.equal(verdictByHost.get("vpngate:us-own.vpngate.net"), "mismatch");
  assert.equal(verdictByHost.get("vpngate:us-tuxler.vpngate.net"), "mismatch");
  assert.equal(verdictByHost.get("vpngate:us-exitdup.vpngate.net"), "mismatch");
  assert.equal(verdictByHost.get("vpngate:us-hostile.vpngate.net"), "banned");
  assert.equal(verdictByHost.get("vpngate:us-unknown.vpngate.net"), "error");
  assert.equal(verdictByHost.get("vpngate:us-registry.vpngate.net"), "mismatch");
  for (const verdict of memory.verdicts) {
    assert.equal(verdict.exitSource, "vpngate");
  }
  const logText = logs.join("\n");
  for (const named of [
    "verdict=no-local-socks",
    "verdict=non-us-echo",
    "verdict=own-egress-ip",
    "verdict=duplicate-ip",
    "verdict=hosting-asn",
    "verdict=unclassifiable-asn",
    "verdict=non-us-registry",
  ]) {
    assert.equal(logText.includes(named), true, `named verdict ${named} logged`);
  }
});

test("VPN Gate US candidates are attempted before P2P memory and sweep feeds while all contribute in the same pass", async () => {
  const vpngateNode = node({ hostname: "us-first.vpngate.net" });
  const supervisor = fakeSupervisor({ capacity: 4 });
  const memory = poolClient([candidateRecord("socks5", 61)]);
  const feeds: SweepFeed[] = [{ name: "stormsia", url: "https://stormsia.example/list.txt" }];
  const events: string[] = [];
  const qualified: ExitFillQualified[] = [];
  const outcome = await runExitFillPass({
    client: memory.client,
    egressProxyKey: null,
    echo: async ({ candidate, proxy }) => {
      events.push(`probe:${candidate?.source ?? "unknown"}:${candidate?.url ?? proxy.port}`);
      if (candidate?.source === "vpngate") {
        return { kind: "ok", ip: "198.51.100.41", country: "US" };
      }
      if (candidate?.proxy.host === "192.0.2.61") {
        return { kind: "ok", ip: "198.51.100.42", country: "US" };
      }
      return { kind: "ok", ip: "198.51.100.43", country: "US" };
    },
    lookup: lookupUsConsumer,
    ownIps: new Set([OWN_IP]),
    heldTuxlerIps: () => new Set(),
    heldExitIps: () => new Set(),
    heldProxyKeys: () => new Set(),
    feeds,
    feedFetch: (async () => {
      events.push("feed-fetch");
      return new Response("socks5://192.0.2.60:1060\n", { status: 200 });
    }) as typeof fetch,
    endpoint: parseProbeEndpoint("http://127.0.0.1/"),
    timeoutMs: 1_000,
    signal: new AbortController().signal,
    log: () => {},
    onQualified: async (result) => {
      qualified.push(result);
      events.push(`qualified:${result.candidate.source}`);
      return true;
    },
    vpnGate: {
      provider: providerFor(listResult([vpngateNode])),
      supervisor: supervisor.supervisor,
      activeEgressIdentity: null,
    },
  });

  assert.equal(outcome.status, "completed");
  assert.equal(outcome.qualified, 3, "VPN Gate, memory and feed all contribute");
  assert.equal(outcome.candidates, 3);
  assert.equal(qualified.length, 3);
  assert.equal(qualified[0]?.vpnGate?.identity, "vpngate:us-first.vpngate.net");
  assert.equal(
    qualified.some((entry) => entry.vpnGate === undefined),
    true,
    "P2P memory and feed candidates still qualify in the same pass",
  );
  const vpngateAt = events.findIndex((event) => event.includes("vpngate"));
  const memoryAt = events.findIndex((event) => event.includes("192.0.2.61"));
  const feedAt = events.indexOf("feed-fetch");
  assert.ok(vpngateAt >= 0 && vpngateAt < memoryAt, "VPN Gate is attempted before memory");
  assert.ok(memoryAt >= 0 && memoryAt < feedAt, "memory completes before the feed fallback");
  assert.equal(memory.verdicts[0]?.key, "vpngate:us-first.vpngate.net");
  assert.equal(memory.verdicts[0]?.exitSource, "vpngate");
  assert.equal(memory.verdicts[0]?.verdict, "unbanned");
});

test("a timing-out VPN Gate phase does not suppress P2P memory or sweep feed contribution", async () => {
  const vpngateNode = node({ hostname: "us-slow.vpngate.net" });
  const supervisor = fakeSupervisor({ capacity: 4 });
  const memory = poolClient([candidateRecord("socks5", 91)]);
  const feeds: SweepFeed[] = [{ name: "stormsia", url: "https://stormsia.example/list.txt" }];
  const qualified: ExitFillQualified[] = [];
  const logs: string[] = [];
  const outcome = await runExitFillPass({
    client: memory.client,
    egressProxyKey: null,
    echo: async ({ candidate, signal }) => {
      if (candidate?.source === "vpngate") {
        await new Promise<never>((_, reject) => {
          if (signal?.aborted === true) {
            reject(new Error("aborted"));
            return;
          }
          signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        });
      }
      return {
        kind: "ok",
        ip: candidate?.proxy.host === "192.0.2.91" ? "198.51.100.61" : "198.51.100.62",
        country: "US",
      };
    },
    lookup: lookupUsConsumer,
    ownIps: new Set([OWN_IP]),
    heldTuxlerIps: () => new Set(),
    heldExitIps: () => new Set(),
    heldProxyKeys: () => new Set(),
    feeds,
    feedFetch: (async () => new Response("socks5://192.0.2.90:1090\n", { status: 200 })) as typeof fetch,
    endpoint: parseProbeEndpoint("http://127.0.0.1/"),
    timeoutMs: 200,
    timeBoxMs: 60,
    signal: new AbortController().signal,
    log: (line) => logs.push(line),
    onQualified: async (result) => {
      qualified.push(result);
      return true;
    },
    vpnGate: {
      provider: providerFor(listResult([vpngateNode])),
      supervisor: supervisor.supervisor,
      activeEgressIdentity: null,
    },
  });

  assert.equal(outcome.status, "time-box");
  assert.equal(outcome.qualified, 2, "P2P memory and sweep feed still contribute");
  assert.deepEqual(
    qualified.map((entry) => entry.candidate.source ?? "unknown"),
    ["stormsia", "stormsia"],
    "both P2P contributions are kept while VPN Gate timed out",
  );
  assert.equal(qualified.some((entry) => entry.vpnGate !== undefined), false);
  assert.equal(
    logs.some((line) => line.includes("vpngate phase hit its time box")),
    true,
  );
});

test("a supervisor skip falls back to P2P memory without failing the pass", async () => {
  const supervisor = fakeSupervisor({
    outcomes: {
      "us-skip.vpngate.net": {
        status: "skipped",
        reason: "sudo-unavailable",
        detail: "passwordless sudo is unavailable",
      },
    },
  });
  const memory = poolClient([candidateRecord("socks5", 71)]);
  const qualified: ExitFillQualified[] = [];
  const logs: string[] = [];
  const outcome = await runExitFillPass({
    client: memory.client,
    egressProxyKey: null,
    echo: async ({ candidate }) => ({
      kind: "ok",
      ip: candidate?.source === "vpngate" ? "198.51.100.51" : "198.51.100.52",
      country: "US",
    }),
    lookup: lookupUsConsumer,
    ownIps: new Set([OWN_IP]),
    heldTuxlerIps: () => new Set(),
    heldExitIps: () => new Set(),
    heldProxyKeys: () => new Set(),
    feeds: [],
    endpoint: parseProbeEndpoint("http://127.0.0.1/"),
    timeoutMs: 1_000,
    signal: new AbortController().signal,
    log: (line) => logs.push(line),
    onQualified: async (result) => {
      qualified.push(result);
      return true;
    },
    vpnGate: {
      provider: providerFor(
        listResult([node({ hostname: "us-skip.vpngate.net", address: "192.0.2.71" })]),
      ),
      supervisor: supervisor.supervisor,
      activeEgressIdentity: null,
    },
  });

  assert.equal(outcome.status, "completed");
  assert.equal(outcome.qualified, 1, "the P2P candidate still qualified");
  assert.equal(qualified[0]?.vpnGate, undefined);
  assert.equal(supervisor.acquired.includes("us-skip.vpngate.net"), true);
  assert.equal(
    logs.some((line) => line.includes("skipped (sudo-unavailable)")),
    true,
  );
});

test("a failed local tunnel reports a named error verdict to proxy memory without credentials", async () => {
  const supervisor = fakeSupervisor({
    outcomes: {
      "us-reject.vpngate.net": {
        status: "failed",
        reason: "readiness-timeout",
        detail: "local endpoint never became ready",
      },
    },
  });
  const memory = poolClient();
  const outcome = await runExitFillPass({
    client: memory.client,
    egressProxyKey: null,
    echo: async () => ({ kind: "ok", ip: "198.51.100.61", country: "US" }),
    lookup: lookupUsConsumer,
    ownIps: new Set([OWN_IP]),
    heldTuxlerIps: () => new Set(),
    heldExitIps: () => new Set(),
    heldProxyKeys: () => new Set(),
    feeds: [],
    endpoint: parseProbeEndpoint("http://127.0.0.1/"),
    timeoutMs: 1_000,
    signal: new AbortController().signal,
    log: () => {},
    onQualified: () => true,
    vpnGate: {
      provider: providerFor(
        listResult([
          node({ hostname: "us-reject.vpngate.net", address: "192.0.2.81" }),
        ]),
      ),
      supervisor: supervisor.supervisor,
      activeEgressIdentity: null,
    },
  });
  assert.equal(outcome.rejected, 1);
  assert.equal(memory.verdicts[0]?.key, "vpngate:us-reject.vpngate.net");
  assert.equal(memory.verdicts[0]?.verdict, "error");
  assert.equal(memory.verdicts[0]?.exitSource, "vpngate");
  const serialized = JSON.stringify(memory.verdicts);
  assert.equal(serialized.includes("password"), false);
});

test("a VPN Gate list fetch failure falls back to P2P memory without failing the pass", async () => {
  const supervisor = fakeSupervisor();
  const memory = poolClient([candidateRecord("socks5", 81)]);
  const qualified: ExitFillQualified[] = [];
  const logs: string[] = [];
  const outcome = await runExitFillPass({
    client: memory.client,
    egressProxyKey: null,
    echo: async () => ({ kind: "ok", ip: "198.51.100.81", country: "US" }),
    lookup: lookupUsConsumer,
    ownIps: new Set([OWN_IP]),
    heldTuxlerIps: () => new Set(),
    heldExitIps: () => new Set(),
    heldProxyKeys: () => new Set(),
    feeds: [],
    endpoint: parseProbeEndpoint("http://127.0.0.1/"),
    timeoutMs: 1_000,
    signal: new AbortController().signal,
    log: (line) => logs.push(line),
    onQualified: async (result) => {
      qualified.push(result);
      return true;
    },
    vpnGate: {
      provider: providerFor(async () => {
        throw new Error("provider offline");
      }),
      supervisor: supervisor.supervisor,
      activeEgressIdentity: null,
    },
  });
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.qualified, 1);
  assert.equal(qualified[0]?.vpnGate, undefined);
  assert.equal(supervisor.acquired.length, 0, "no tunnel was opened without a list");
  assert.equal(
    logs.some((line) => line.includes("US exit list fetch failed")),
    true,
  );
});

test("a refresh reports the fetched US inventory and skips already-held nodes", async () => {
  const held = node({
    hostname: "us-held.vpngate.net",
    address: "192.0.2.91",
    score: 300,
  });
  const fresh = node({
    hostname: "us-new.vpngate.net",
    address: "192.0.2.92",
    score: 100,
  });
  const supervisor = fakeSupervisor({ capacity: 4 });
  const qualified: ExitFillQualified[] = [];
  let seen: { lastGoodAt: number | null; us: string[] } | null = null;
  const outcome = await runExitFillPass({
    client: poolClient().client,
    egressProxyKey: null,
    echo: async ({ candidate }) => ({
      kind: "ok",
      ip: candidate?.url === "vpngate:us-new.vpngate.net" ? "198.51.100.92" : "198.51.100.91",
      country: "US",
    }),
    lookup: lookupUsConsumer,
    ownIps: new Set([OWN_IP]),
    heldTuxlerIps: () => new Set(),
    heldExitIps: () => new Set(),
    heldProxyKeys: () => new Set(),
    feeds: [],
    endpoint: parseProbeEndpoint("http://127.0.0.1/"),
    timeoutMs: 1_000,
    signal: new AbortController().signal,
    log: () => {},
    onQualified: (result) => {
      qualified.push(result);
      return true;
    },
    vpnGate: {
      provider: providerFor(
        listResult([held, fresh], { lastGoodAt: 1_700_000_123_000 }),
      ),
      supervisor: supervisor.supervisor,
      activeEgressIdentity: null,
      excludedIdentities: () => new Set(["vpngate:us-held.vpngate.net"]),
      onList: (list, rankedUs) => {
        seen = {
          lastGoodAt: list.lastGoodAt,
          us: rankedUs.map((entry) => entry.hostname),
        };
      },
    },
  });

  assert.equal(outcome.qualified, 1);
  assert.deepEqual(supervisor.acquired, ["us-new.vpngate.net"], "an already-held node is not re-acquired");
  assert.equal(qualified[0]?.vpnGate?.identity, "vpngate:us-new.vpngate.net");
  assert.deepEqual(seen, {
    lastGoodAt: 1_700_000_123_000,
    us: ["us-held.vpngate.net", "us-new.vpngate.net"],
  });
});

test("a candidate that is not kept releases its tunnel and reports excluded", async () => {
  const supervisor = fakeSupervisor({ capacity: 4 });
  const memory = poolClient();
  const outcome = await runExitFillPass({
    client: memory.client,
    egressProxyKey: null,
    echo: async () => ({ kind: "ok", ip: "198.51.100.71", country: "US" }),
    lookup: lookupUsConsumer,
    ownIps: new Set([OWN_IP]),
    heldTuxlerIps: () => new Set(),
    heldExitIps: () => new Set(),
    heldProxyKeys: () => new Set(),
    feeds: [],
    endpoint: parseProbeEndpoint("http://127.0.0.1/"),
    timeoutMs: 1_000,
    signal: new AbortController().signal,
    log: () => {},
    onQualified: () => false,
    vpnGate: {
      provider: providerFor(
        listResult([node({ hostname: "us-notkept.vpngate.net" })]),
      ),
      supervisor: supervisor.supervisor,
      activeEgressIdentity: null,
    },
  });
  assert.equal(outcome.qualified, 0);
  assert.equal(outcome.rejected, 1);
  assert.deepEqual(supervisor.released, ["vpngate:us-notkept.vpngate.net"]);
  assert.equal(supervisor.active.size, 0);
  assert.equal(memory.verdicts[0]?.verdict, "excluded");
  assert.equal(memory.verdicts[0]?.key, "vpngate:us-notkept.vpngate.net");
});
