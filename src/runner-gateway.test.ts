/**
 * A Slot's Gateway, driven over the fake relay.
 *
 * The Gateway belongs to the Slot, so its life is the hold's life: it starts once
 * the Slot holds an Exit, serves the address the report publishes, and stops
 * before the last report says the Cycle is over.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import test from "node:test";

import type { BucketState } from "./bucket.ts";
import {
  LEASE_TOKEN_VERSION,
  signLeaseToken,
  type GatewayAddress,
  type ProxyCandidateRecord,
} from "./pool/protocol.ts";
import type { RunnerReport } from "./pool/protocol.ts";
import { CommandInbox } from "./pool/command-inbox.ts";
import {
  MemoryRegistry,
  type ExitRecord,
  type PoolRegistry,
  type RegisterResult,
  type UnregisterRequest,
} from "./pool/registry.ts";
import { runSlot, type SlotOptions } from "./runner.ts";
import { startFakeProxy } from "./fixtures/fake-proxy.ts";
import type { ProbeResult } from "./tree.ts";
import type { TunnelSpawn } from "./tunnel.ts";
import { FakeRelay, type FakeChange } from "./tuxler/fake-relay.ts";
import { initialExitFillFeedWindowOffset } from "./tuxler/exit-fill.ts";
import type {
  ExitFillCandidateClient,
  ExitFillEchoFn,
} from "./tuxler/exit-fill.ts";
import type {
  PoolProxyResponse,
  ProxyVerdictReport,
} from "./tuxler/sweep.ts";
import type { AsnLookup } from "./tuxler/validate.ts";
import type { VpnGateListResult, VpnGateNode } from "./vpngate/provider.ts";
import type {
  VpnTunnel,
  VpnTunnelHealth,
  VpnTunnelSupervisorStatus,
} from "./vpngate/tunnel-supervisor.ts";
import type { VpnGateExitSupervisor } from "./vpngate/us-exits.ts";

const EMAIL = "operator@example.test";
const PASSWORD = "correct-horse-battery";
const LEASE_SECRET = "slot-lease-secret";
const TUNNEL_FIXTURE = fileURLToPath(new URL("./fixtures/fake-ssh.mjs", import.meta.url));

const probeOk = async (input: { ip: string }): Promise<ProbeResult> => ({
  kind: "ok",
  ip: input.ip,
  country: "US",
});

const TUNNELS = {
  "server1.ipsharkk.com": "forward" as const,
  "127.0.0.1": "forward" as const,
  "chatty.example.test": "echo" as const,
};

const idleBucket = (): BucketState => ({
  clientIp: "203.0.113.9",
  changesUsed: 0,
  changesLimit: 10,
  premium: false,
  resetAt: null,
  tier: "free",
});

function distinctChanges(count: number): FakeChange[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: "changed" as const,
    ip: `198.51.100.${10 + index}`,
  }));
}

interface TunnelSeam {
  spawn: TunnelSpawn;
  calls: string[][];
}

/**
 * A real fixture child in place of ssh. By default it allocates the Gateway's
 * own port, so a report's address is reachable from the test process and the
 * reporter proves a published address rather than a loopback short cut.
 */
function tunnelSeam(env: Record<string, string> = {}): TunnelSeam {
  const calls: string[][] = [];
  return {
    calls,
    spawn: (_command, args, options) => {
      calls.push([...args]);
      return spawn(process.execPath, [TUNNEL_FIXTURE, ...args], {
        ...options,
        env: { ...process.env, FAKE_SSH_ALLOCATED: "gateway", ...env },
      });
    },
  };
}

/** Slot defaults for the gateway tests; the hold is milliseconds, not minutes. */
function options(relay: FakeRelay, extra: Partial<SlotOptions> = {}): SlotOptions {
  return {
    email: EMAIL,
    password: PASSWORD,
    relayHost: "127.0.0.1",
    roots: 1,
    branch: 2,
    country: "any",
    holdMinutes: 0.003,
    pacingMs: 0,
    tickMs: 5,
    probeIntervalMs: 0,
    resolveEndpoint: relay.resolve,
    probe: probeOk,
    bucketReader: async () => idleBucket(),
    tunnel: { host: "relay.example.test", user: "operator", spawn: tunnelSeam().spawn },
    log: () => {},
    ...extra,
  };
}

async function refillRelay(): Promise<FakeRelay> {
  return FakeRelay.start({
    changes: distinctChanges(30),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
}

/** Keeps every registration, so the token can name a child's registry key. */
class RecordingRegistry implements PoolRegistry {
  private readonly inner = new MemoryRegistry();
  readonly registered: ExitRecord[] = [];
  readonly unregistered: Array<{
    ip: string;
    port: number;
    slot: string;
    identity?: string;
    probeFailure?: string | null;
    probeOk?: boolean;
  }> = [];

  async register(record: ExitRecord, now?: number): Promise<RegisterResult> {
    this.registered.push(record);
    return this.inner.register(record, now);
  }

  async heartbeat(slot: string, now?: number): Promise<void> {
    return this.inner.heartbeat(slot, now);
  }

  async prune(ttlMs: number, now?: number): Promise<ExitRecord[]> {
    return this.inner.prune(ttlMs, now);
  }

  async unregister(request: UnregisterRequest): Promise<boolean> {
    const { ip, port, slot, identity, probe } = request;
    this.unregistered.push({
      ip,
      port,
      slot,
      ...(identity === undefined ? {} : { identity }),
      ...(probe === undefined
        ? {}
        : {
            ...(probe.probeFailure === undefined
              ? {}
              : { probeFailure: probe.probeFailure }),
            ...(probe.probeOk === undefined ? {} : { probeOk: probe.probeOk }),
          }),
    });
    return this.inner.unregister(request);
  }

  async list(): Promise<ExitRecord[]> {
    return this.inner.list();
  }
}

/** A TCP connection against the address a report published. */
function reachable(address: GatewayAddress): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: address.host, port: address.port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

function nextChunk(socket: net.Socket): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const cleanup = (): void => {
      socket.off("data", onData);
      socket.off("close", onClose);
      socket.off("error", onClose);
    };
    const onData = (chunk: Buffer): void => {
      cleanup();
      resolve(chunk);
    };
    const onClose = (): void => {
      cleanup();
      resolve(null);
    };
    socket.on("data", onData);
    socket.on("close", onClose);
    socket.on("error", onClose);
  });
}

async function readBytes(socket: net.Socket, size: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  while (length < size) {
    const chunk = await nextChunk(socket);
    if (chunk === null) throw new Error(`socket closed after ${length} of ${size} bytes`);
    chunks.push(chunk);
    length += chunk.length;
  }
  return Buffer.concat(chunks).subarray(0, size);
}

/** One leased CONNECT through the Slot's Gateway, echoed back by the fake relay. */
async function leaseEcho(
  address: GatewayAddress,
  exit: string,
  host: string,
): Promise<string> {
  const token = await signLeaseToken(LEASE_SECRET, {
    version: LEASE_TOKEN_VERSION,
    lease: "lease-child",
    slot: "local",
    exit,
    expiresAt: Date.now() + 60_000,
  });
  const socket = net.connect({ host: address.host, port: address.port });
  socket.setNoDelay(true);
  try {
    await once(socket, "connect");
    socket.write(Buffer.from([0x05, 0x01, 0x02]));
    assert.deepEqual([...(await readBytes(socket, 2))], [0x05, 0x02]);

    const username = Buffer.from("lease-child", "latin1");
    const password = Buffer.from(token, "latin1");
    socket.write(
      Buffer.concat([
        Buffer.from([0x01, username.length]),
        username,
        Buffer.from([password.length]),
        password,
      ]),
    );
    assert.deepEqual([...(await readBytes(socket, 2))], [0x01, 0x00]);

    const name = Buffer.from(host, "latin1");
    socket.write(
      Buffer.concat([
        Buffer.from([0x05, 0x01, 0x00, 0x03, name.length]),
        name,
        Buffer.from([0x00, 0x50]),
      ]),
    );
    const reply = await readBytes(socket, 10);
    assert.equal(reply[1], 0x00, "the lease is granted");

    const payload = Buffer.from("hello-through-the-child", "latin1");
    socket.write(payload);
    return (await readBytes(socket, payload.length)).toString("latin1");
  } finally {
    socket.destroy();
  }
}

test("a slot that holds an exit reports the gateway that serves it", async () => {
  const relay = await refillRelay();
  const reports: RunnerReport[] = [];
  let listening: Promise<boolean> | null = null;
  try {
    const result = await runSlot({
      ...options(relay),
      slot: "local",
      leaseSecret: LEASE_SECRET,
      report: (report) => {
        reports.push(report);
        const gateway = report.gateway ?? null;
        if (gateway !== null && listening === null) listening = reachable(gateway);
      },
    });

    const served = reports
      .map((report) => report.gateway ?? null)
      .find((gateway) => gateway !== null);
    assert.ok(served !== null && served !== undefined, "a holding report publishes an address");
    assert.ok(
      reports
        .filter((report) => report.gateway !== null)
        .every((report) => report.gatewayReason === null),
      "a published gateway carries no gateway-null reason",
    );
    assert.equal(served.host, "127.0.0.1");
    assert.ok(served.port > 0);
    assert.equal(await listening, true, "the published port accepts a connection while held");
    assert.ok(result.leasable > 0, "the address belongs to a Slot that still holds exits");
  } finally {
    await relay.close();
  }
});

test("the gateway stops when the cycle ends and the slot reports no address", async () => {
  const relay = await refillRelay();
  const reports: RunnerReport[] = [];
  let served: GatewayAddress | null = null;
  try {
    await runSlot({
      ...options(relay, { holdMinutes: 0.002 }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
      report: (report) => {
        reports.push(report);
        served = report.gateway ?? served;
      },
    });

    const address = served;
    assert.ok(address !== null, "the slot published an address before it ended");
    assert.equal(reports.at(-1)?.gateway, null, "the final report carries no address");
    assert.equal(await reachable(address), false, "the gateway port is closed");
  } finally {
    await relay.close();
  }
});

test("the holding report carries the hold deadline and the final report clears it", async () => {
  const relay = await refillRelay();
  const reports: RunnerReport[] = [];
  try {
    await runSlot({
      ...options(relay, { holdMinutes: 0.01 }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
      report: (report) => reports.push(report),
    });

    const holding = reports.filter((report) => report.gateway !== null);
    assert.ok(holding.length > 0, "the slot reported its hold");
    const deadlines = new Set(holding.map((report) => report.holdUntil));
    assert.equal(deadlines.size, 1, "every holding report names the same deadline");
    const [deadline] = [...deadlines];
    assert.equal(typeof deadline, "number", "a holding report carries its hold deadline");
    assert.equal(reports.at(-1)?.holdUntil, null, "the final report clears it");
    assert.equal(reports.at(-1)?.gateway, null, "the final report carries no address");
    assert.ok(
      reports
        .filter((report) => report.phase === "building")
        .every((report) => report.holdUntil === null),
      "before the hold there is no deadline to report",
    );
  } finally {
    await relay.close();
  }
});

test("a blank lease secret starts no gateway and reports no address", async () => {
  const relay = await refillRelay();
  const reports: RunnerReport[] = [];
  try {
    await runSlot({
      ...options(relay, { holdMinutes: 0.002 }),
      slot: "local",
      report: (report) => reports.push(report),
    });

    assert.ok(reports.length > 0, "the slot reported its hold");
    assert.ok(
      reports.every((report) => report.gateway === null),
      "no lease key means no address",
    );
    assert.ok(
      reports.every((report) => report.gatewayReason === "lease-credential-missing"),
      "a blank lease secret is named as the reason no address is published",
    );
  } finally {
    await relay.close();
  }
});

test("a tunnel that dies publishes no gateway and the slot keeps holding", async () => {
  const relay = await refillRelay();
  const seam = tunnelSeam({ FAKE_SSH_EXIT_AFTER_MS: "150" });
  const reports: RunnerReport[] = [];
  try {
    const result = await runSlot({
      ...options(relay, {
        holdMinutes: 0.02,
        tickMs: 10,
        tunnel: { host: "relay.example.test", user: "operator", spawn: seam.spawn },
      }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
      report: (report) => reports.push(report),
    });

    const first = reports.findIndex((report) => report.gateway !== null);
    assert.ok(first >= 0, "the tunnel published an address");
    const died = reports.findIndex(
      (report, index) => index > first && report.gateway === null,
    );
    assert.ok(died > first, "the tunnel's death published no address");
    assert.equal(reports[died]?.phase, "holding", "the slot was still in its hold");
    assert.ok(
      reports.slice(died).every((report) => report.gateway === null),
      "no address is published after the tunnel died",
    );
    assert.ok(
      reports.slice(died).every((report) => report.gatewayReason === "tunnel-failed"),
      "a died tunnel is named as the reason no address is published",
    );
    assert.ok(result.leasable > 0, "the slot still holds its exits");
  } finally {
    await relay.close();
  }
});

test("blank relay config leaves the local gateway unpublished", async () => {
  const relay = await refillRelay();
  const seam = tunnelSeam();
  const reports: RunnerReport[] = [];
  try {
    const result = await runSlot({
      ...options(relay, {
        holdMinutes: 0.002,
        tunnel: { host: " ", user: "", spawn: seam.spawn },
      }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
      report: (report) => reports.push(report),
    });

    assert.equal(seam.calls.length, 0, "no ssh process is started");
    assert.ok(reports.length > 0, "the slot reported its hold");
    assert.ok(
      reports.every((report) => report.gateway === null),
      "no tunnel config means no published address",
    );
    assert.ok(
      reports.every((report) => report.gatewayReason === "tunnel-not-published"),
      "an unconfigured tunnel is named as not yet published, not failed",
    );
    assert.ok(result.leasable > 0, "the slot still holds its exits");
  } finally {
    await relay.close();
  }
});

test("an invalid tunnel is no supply without ending the cycle", async () => {
  const relay = await refillRelay();
  const seam = tunnelSeam({ FAKE_SSH_SILENT: "1", FAKE_SSH_EXIT_AFTER_MS: "10" });
  const reports: RunnerReport[] = [];
  try {
    const result = await runSlot({
      ...options(relay, {
        holdMinutes: 0.002,
        tunnel: { host: "relay.example.test", user: "operator", spawn: seam.spawn },
      }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
      report: (report) => reports.push(report),
    });

    assert.equal(seam.calls.length, 1, "one attempt, never a retry loop");
    assert.ok(
      reports.every((report) => report.gateway === null),
      "a refused tunnel publishes no address",
    );
    assert.ok(
      reports.at(-1)?.gatewayReason === "tunnel-failed",
      "a tunnel that could not start is named as failed",
    );
    assert.ok(result.leasable > 0, "the cycle continues with its exits");
  } finally {
    await relay.close();
  }
});

test("a routed slot reports the stable endpoint and never the relay port", async () => {
  const relay = await refillRelay();
  const seam = tunnelSeam();
  const routes: { slot: string; port: number }[] = [];
  const reports: RunnerReport[] = [];
  const fetches: string[] = [];
  try {
    const result = await runSlot({
      ...options(relay, {
        holdMinutes: 0.02,
        heartbeatMs: 40,
        tunnel: {
          host: "relay.example.test",
          user: "operator",
          requestedPort: 39100,
          spawn: seam.spawn,
        },
        relay: {
          stable: { host: "relay.example.test", port: 1080 },
          token: "route-token",
          acceptTimeoutMs: 20,
          pickLocalPort: async () => 18787,
          fetch: async (input, init) => {
            fetches.push(String(input));
            routes.push(JSON.parse(String(init?.body)) as { slot: string; port: number });
            return new Response("{}", { status: 200 });
          },
        },
      }),
      slot: "slot-3",
      leaseSecret: LEASE_SECRET,
      report: (report) => reports.push(report),
    });

    const published = reports
      .map((report) => report.gateway ?? null)
      .filter((gateway) => gateway !== null);
    assert.ok(published.length > 0, "the slot reported the stable endpoint");
    assert.ok(
      published.every(
        (gateway) => gateway.host === "relay.example.test" && gateway.port === 1080,
      ),
      "every reported gateway is the stable endpoint",
    );
    assert.ok(
      published.every((gateway) => gateway.port !== 39100),
      "the allocated relay port never reaches a report",
    );
    assert.deepEqual(routes[0], { slot: "slot-3", port: 39100 });
    assert.ok(
      fetches.every((url) => url === "http://127.0.0.1:18787/v1/route"),
      "the admin is reached over the loopback local forward",
    );
    assert.ok(routes.length > 1, "the route is refreshed on each heartbeat");
    assert.ok(result.leasable > 0, "the slot still holds its exits");
  } finally {
    await relay.close();
  }
});

test("a lease token for a child exit is dialled through its ancestors", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  let exchange: Promise<string> | null = null;
  try {
    await runSlot({
      ...options(relay, { holdMinutes: 0.02 }),
      registry,
      slot: "local",
      leaseSecret: LEASE_SECRET,
      report: (report) => {
        const gateway = report.gateway ?? null;
        if (gateway === null || exchange !== null) return;
        const child = registry.registered.find(
          (record) => record.slot === "local" && record.depth === 1,
        );
        if (child === undefined) return;
        exchange = leaseEcho(gateway, `${child.ip}:${child.port}`, "chatty.example.test");
      },
    });

    const pending = exchange;
    assert.ok(pending !== null, "the gateway and a child exit were published");
    assert.equal(await pending, "hello-through-the-child");
  } finally {
    await relay.close();
  }
});

async function waitUntil(
  condition: () => boolean,
  timeoutMs = 4_000,
  stepMs = 5,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  return condition();
}

function exitFillRecord(
  protocol: "socks5" | "http",
  host: string,
  port: number,
  overrides: Partial<ProxyCandidateRecord> = {},
): ProxyCandidateRecord {
  return {
    key: `${protocol}:${host}:${port}`,
    source: "stormsia",
    exitSource: null,
    protocol,
    host,
    port,
    username: "candidate-user",
    password: "candidate-pass",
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
    ...overrides,
  };
}

function exitFillClient(records: ProxyCandidateRecord[]): {
  client: ExitFillCandidateClient;
  verdicts: ProxyVerdictReport[];
  egressKeys: Array<string | null>;
  onFetch?: () => void;
} {
  const verdicts: ProxyVerdictReport[] = [];
  const egressKeys: Array<string | null> = [];
  const holder: {
    client: ExitFillCandidateClient;
    verdicts: ProxyVerdictReport[];
    egressKeys: Array<string | null>;
    onFetch?: () => void;
  } = {
    verdicts,
    egressKeys,
    client: {
      async fetchExitFillCandidates(egressProxyKey): Promise<PoolProxyResponse> {
        egressKeys.push(egressProxyKey);
        holder.onFetch?.();
        return { records, cooling: [] };
      },
      async reportVerdicts(reports) {
        verdicts.push(...reports);
      },
    },
  };
  return holder;
}

const lookupUsConsumer: AsnLookup = async () => ({
  asn: 7922,
  prefix: "192.0.2.0/24",
  country: "US",
  name: "COMCAST-7922 - Comcast Cable Communications, LLC",
});

function stopCommandRecord(): Parameters<CommandInbox["push"]>[0] {
  return {
    id: `cmd-stop-${Date.now()}`,
    action: "stop",
    slot: "local",
    arg: null,
    params: null,
    issuedAt: Date.now(),
    issuedBy: "ui",
    status: "queued",
    result: null,
  };
}

function startTcpEcho(): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
      socket.pipe(socket);
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("no echo port");
      resolve({
        port: address.port,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

for (const protocol of ["socks5", "http"] as const) {
  test(`a credentialed ${protocol} exit-fill candidate registers and leases through the Slot Gateway without leaking credentials`, async () => {
    const relay = await refillRelay();
    const registry = new RecordingRegistry();
    const inbox = new CommandInbox();
    const echoServer = await startTcpEcho();
    const egressProxy = await startFakeProxy({ protocol });
    const candidateUser = `candidate-user-${protocol}`;
    const candidatePass = `candidate-pass-${protocol}`;
    const upstreamProxy = await startFakeProxy({
      protocol,
      requireAuth: { username: candidateUser, password: candidatePass },
      forwardTo: { host: "127.0.0.1", port: echoServer.port },
    });
    const client = exitFillClient([
      exitFillRecord(protocol, "127.0.0.1", upstreamProxy.port, {
        username: candidateUser,
        password: candidatePass,
      }),
    ]);
    const reports: RunnerReport[] = [];
    const logs: string[] = [];
    let holdingAddress: GatewayAddress | null = null;
    let holdingBeforeFetch = false;
    let echoStarted = false;
    let releaseEcho = (): void => {};
    const echoGate = new Promise<void>((resolve) => {
      releaseEcho = resolve;
    });
    client.onFetch = () => {
      holdingBeforeFetch =
        reports.some((report) => report.phase === "holding" && report.gateway !== null) &&
        holdingAddress !== null;
    };
    const echo: ExitFillEchoFn = async () => {
      echoStarted = true;
      await echoGate;
      return { kind: "ok", ip: "198.51.100.200", country: "US" };
    };
    const egressConfig = {
      protocol,
      host: "127.0.0.1",
      port: egressProxy.port,
    };
    try {
      const running = runSlot({
        ...options(relay, {
          holdMinutes: 0.1,
          tickMs: 5,
          exitFillPool: client.client,
          exitFillFeeds: [],
          exitFillEcho: echo,
          exitFillLookup: lookupUsConsumer,
          inbox,
          log: (line) => logs.push(line),
          report: (report) => {
            reports.push(report);
            if (
              report.gateway !== null &&
              report.gateway !== undefined &&
              holdingAddress === null
            ) {
              holdingAddress = report.gateway;
            }
          },
          proxy: egressConfig,
          registry,
        }),
        slot: "local",
        leaseSecret: LEASE_SECRET,
      });

      const held = await waitUntil(() => holdingAddress !== null, 4_000);
      assert.equal(held, true, "the Holding report published the Gateway before the fill");
      assert.equal(
        registry.registered.some((record) => record.source === "p2p-residential"),
        false,
        "no candidate is registered before its echo resolves",
      );
      const started = await waitUntil(() => echoStarted, 2_000);
      assert.equal(started, true, "the background exit-fill pass started after Holding");
      assert.equal(holdingBeforeFetch, true, "the pass read Pool memory after Holding was reported");
      releaseEcho();

      const registered = await waitUntil(() => {
        return registry.registered.some((record) => record.source === "p2p-residential");
      }, 3_000);
      assert.equal(registered, true, "the passing candidate registered as a P2P Exit");
      const record = registry.registered.find((entry) => entry.source === "p2p-residential");
      assert.ok(record !== undefined);
      const identity = `p2p:${protocol}:127.0.0.1:${upstreamProxy.port}`;
      assert.equal(record.ip, "198.51.100.200");
      assert.equal(record.port, upstreamProxy.port);
      assert.equal(record.protocol, protocol);
      assert.equal(record.host, "127.0.0.1");
      assert.equal(record.feed, "stormsia");
      assert.equal(record.source, "p2p-residential");
      assert.equal(record.depth, 0);
      assert.deepEqual(record.via, []);
      assert.equal(record.probeOk, true);
      assert.equal(record.probeFailure, null);
      assert.equal(record.country, "United States");
      assert.equal(record.requestedCountry, "US");
      assert.equal(record.relayCountryIso, "US");
      assert.equal(record.registryCountry, "US");
      assert.equal(record.probedCountry, "US");
      assert.equal(record.probedIp, "198.51.100.200");
      assert.equal(record.bucket, "203.0.113.9");
      assert.equal(record.slot, "local");
      assert.ok(
        typeof record.lastProbeAt === "number" &&
          typeof record.probeExpiresAt === "number" &&
          record.probeExpiresAt > record.lastProbeAt,
      );
      assert.deepEqual(record.firstSeen !== undefined, true);
      assert.deepEqual(
        client.egressKeys[0],
        `${protocol}:127.0.0.1:${egressProxy.port}`,
        "the candidate request carried the runner's credential-free egress key",
      );
      assert.equal(client.verdicts.some((verdict) => verdict.verdict === "unbanned"), true);

      const address = holdingAddress;
      assert.ok(address !== null);
      const reply = await leaseEcho(address, identity, "chatty.example.test");
      assert.equal(reply, "hello-through-the-child");
      assert.equal(upstreamProxy.requests.length, 1, "the leased dial used the P2P upstream");
      assert.equal(upstreamProxy.requests[0]?.host, "chatty.example.test");
      assert.deepEqual(upstreamProxy.auth[0], {
        username: candidateUser,
        password: candidatePass,
      });

      const serialized = JSON.stringify({
        reports,
        registered: registry.registered,
        listed: await registry.list(),
        verdicts: client.verdicts.map(
          ({ username: _username, password: _password, ...rest }) => rest,
        ),
      });
      for (const secret of [candidateUser, candidatePass]) {
        assert.equal(serialized.includes(secret), false, `credential ${secret} stayed out of data`);
        assert.equal(
          logs.join("\n").includes(secret),
          false,
          `credential ${secret} stayed out of logs`,
        );
      }
      const stopped = inbox.push(stopCommandRecord());
      await running;
      assert.equal(await stopped, "stopped");
      assert.equal(
        registry.unregistered.some((entry) => entry.identity === identity),
        true,
        "stopping the Slot unregisters the namespaced P2P identity",
      );
      assert.equal(
        (await registry.list()).some((entry) => entry.source === "p2p-residential"),
        false,
      );
    } finally {
      await relay.close();
      await upstreamProxy.close();
      await egressProxy.close();
      await echoServer.close();
    }
  });
}

test("empty Pool memory falls back to an injected feed and leases the feed-attributed P2P Exit without leaking credentials", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const echoServer = await startTcpEcho();
  const feedUser = "feed-proxy-user";
  const feedPass = "feed-proxy-pass";
  const upstreamProxy = await startFakeProxy({
    protocol: "socks5",
    requireAuth: { username: feedUser, password: feedPass },
    forwardTo: { host: "127.0.0.1", port: echoServer.port },
  });
  const feedPaths: string[] = [];
  const feedServer = http.createServer((request, response) => {
    feedPaths.push(request.url ?? "");
    response.writeHead(200, { "content-type": "text/plain" });
    response.end(
      `socks5://${feedUser}:${feedPass}@127.0.0.1:${upstreamProxy.port}\n`,
    );
  });
  feedServer.listen(0, "127.0.0.1");
  await once(feedServer, "listening");
  const feedAddress = feedServer.address();
  if (feedAddress === null || typeof feedAddress === "string") throw new Error("no feed port");
  const client = exitFillClient([]);
  const reports: RunnerReport[] = [];
  const logs: string[] = [];
  let holdingAddress: GatewayAddress | null = null;
  let recorded = false;
  const echo: ExitFillEchoFn = async () => {
    recorded = true;
    return { kind: "ok", ip: "198.51.100.240", country: "US" };
  };
  try {
    const running = runSlot({
      ...options(relay, {
        holdMinutes: 0.1,
        tickMs: 5,
        exitFillPool: client.client,
        exitFillFeeds: [
          { name: "stormsia", url: `http://127.0.0.1:${feedAddress.port}/list.txt` },
        ],
        exitFillEcho: echo,
        exitFillLookup: lookupUsConsumer,
        inbox,
        log: (line) => logs.push(line),
        report: (report) => {
          reports.push(report);
          if (
            report.gateway !== null &&
            report.gateway !== undefined &&
            holdingAddress === null
          ) {
            holdingAddress = report.gateway;
          }
        },
        registry,
      }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
    });

    const registered = await waitUntil(() => {
      return registry.registered.some((record) => record.source === "p2p-residential");
    }, 4_000);
    assert.equal(registered, true, "the feed candidate registered as a P2P Exit");
    assert.equal(recorded, true);
    assert.deepEqual(feedPaths, ["/list.txt"], "memory was empty so the injected feed was fetched");
    const record = registry.registered.find((entry) => entry.source === "p2p-residential");
    assert.ok(record !== undefined);
    const identity = `p2p:socks5:127.0.0.1:${upstreamProxy.port}`;
    assert.equal(record.feed, "stormsia", "the feed registry name is the secondary attribution");
    assert.equal(record.ip, "198.51.100.240");
    assert.equal(record.protocol, "socks5");
    assert.equal(record.host, "127.0.0.1");
    assert.equal(record.port, upstreamProxy.port);
    assert.equal(
      client.verdicts.some(
        (verdict) => verdict.source === "stormsia" && verdict.exitSource === "p2p-residential",
      ),
      true,
    );

    const address = holdingAddress;
    assert.ok(address !== null);
    const reply = await leaseEcho(address, identity, "chatty.example.test");
    assert.equal(reply, "hello-through-the-child");
    assert.equal(upstreamProxy.requests.length, 1);
    assert.deepEqual(upstreamProxy.auth[0], { username: feedUser, password: feedPass });

    const serialized = JSON.stringify({
      reports,
      registered: registry.registered,
      listed: await registry.list(),
      verdicts: client.verdicts.map(
        ({ username: _username, password: _password, ...rest }) => rest,
      ),
    });
    for (const secret of [feedUser, feedPass]) {
      assert.equal(serialized.includes(secret), false, `credential ${secret} stayed out of data`);
      assert.equal(logs.join("\n").includes(secret), false, `credential ${secret} stayed out of logs`);
    }
    await inbox.push(stopCommandRecord());
    await running;
  } finally {
    await relay.close();
    await upstreamProxy.close();
    await echoServer.close();
    await new Promise<void>((resolve) => feedServer.close(() => resolve()));
  }
});

test("a candidate failing any qualification rule is rejected and never registered", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const logs: string[] = [];
  let tuxlerIp = "198.51.100.10";
  const records = [
    exitFillRecord("socks5", "fail.example.test", 20_001, {
      username: "leak-user-1",
      password: "leak-pass-1",
    }),
    exitFillRecord("socks5", "fail.example.test", 20_002, {
      username: "leak-user-2",
      password: "leak-pass-2",
    }),
    exitFillRecord("socks5", "fail.example.test", 20_003, {
      username: "leak-user-3",
      password: "leak-pass-3",
    }),
    exitFillRecord("socks5", "fail.example.test", 20_004, {
      username: "leak-user-4",
      password: "leak-pass-4",
    }),
    exitFillRecord("socks5", "fail.example.test", 20_005, {
      username: "leak-user-5",
      password: "leak-pass-5",
    }),
    exitFillRecord("socks5", "fail.example.test", 20_006, {
      username: "leak-user-6",
      password: "leak-pass-6",
    }),
  ];
  const client = exitFillClient(records);
  const echo: ExitFillEchoFn = async ({ proxy }) => {
    tuxlerIp = registry.registered.find((record) => record.source === "tuxler")?.ip ?? tuxlerIp;
    const port = proxy.port;
    if (port === 20_001) {
      return {
        kind: "tunnel",
        detail: `unreachable with ${proxy.password ?? ""}`,
      };
    }
    if (port === 20_002) {
      return { kind: "ok", ip: "198.51.100.202", country: "DE" };
    }
    if (port === 20_003) {
      return { kind: "ok", ip: "198.51.100.203", country: "US" };
    }
    if (port === 20_004) {
      return { kind: "ok", ip: "198.51.100.204", country: "US" };
    }
    if (port === 20_005) {
      return { kind: "ok", ip: "203.0.113.9", country: "US" };
    }
    return { kind: "ok", ip: tuxlerIp, country: "US" };
  };
  const lookup: AsnLookup = async (ip) => {
    if (ip === "198.51.100.203") {
      return {
        asn: 3320,
        prefix: "198.51.100.0/24",
        country: "DE",
        name: "DTAG Internet service provider",
      };
    }
    if (ip === "198.51.100.204") {
      return {
        asn: 14061,
        prefix: "198.51.100.0/24",
        country: "US",
        name: "DigitalOcean, LLC",
      };
    }
    return lookupUsConsumer(ip);
  };
  try {
    const running = runSlot({
      ...options(relay, {
        holdMinutes: 0.1,
        tickMs: 5,
        exitFillPool: client.client,
        exitFillFeeds: [],
        exitFillEcho: echo,
        exitFillLookup: lookup,
        inbox,
        log: (line) => logs.push(line),
      }),
      slot: "local",
      registry,
    });
    const reported = await waitUntil(() => client.verdicts.length >= records.length, 4_000);
    assert.equal(reported, true, "every failing candidate reported a verdict");
    await inbox.push(stopCommandRecord());
    await running;
    assert.equal(
      registry.registered.some((record) => record.source === "p2p-residential"),
      false,
      "no rejected candidate was registered",
    );
    const byKey = new Map(
      client.verdicts.map((verdict) => [`${verdict.protocol}:${verdict.host}:${verdict.port}`, verdict]),
    );
    assert.equal(byKey.get("socks5:fail.example.test:20001")?.verdict, "error");
    assert.equal(byKey.get("socks5:fail.example.test:20002")?.verdict, "mismatch");
    assert.equal(byKey.get("socks5:fail.example.test:20003")?.verdict, "mismatch");
    assert.equal(byKey.get("socks5:fail.example.test:20004")?.verdict, "banned");
    assert.equal(byKey.get("socks5:fail.example.test:20005")?.verdict, "mismatch");
    assert.equal(byKey.get("socks5:fail.example.test:20006")?.verdict, "mismatch");
    const serialized = JSON.stringify(
      client.verdicts.map(({ username: _username, password: _password, ...rest }) => rest),
    );
    for (let index = 1; index <= records.length; index += 1) {
      const user = `leak-user-${index}`;
      const pass = `leak-pass-${index}`;
      assert.equal(serialized.includes(user), false);
      assert.equal(serialized.includes(pass), false);
      assert.equal(logs.join("\n").includes(user), false);
      assert.equal(logs.join("\n").includes(pass), false);
    }
  } finally {
    await relay.close();
  }
});

test("stopping the Slot aborts an in-flight exit-fill pass and ends held P2P Exits", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const logs: string[] = [];
  const records = [
    exitFillRecord("socks5", "pass.example.test", 21_001, {
      username: "stop-user-pass",
      password: "stop-pass-pass",
    }),
    exitFillRecord("http", "slow.example.test", 21_002, {
      username: "stop-user-slow",
      password: "stop-pass-slow",
    }),
  ];
  const client = exitFillClient(records);
  let slowStarted = false;
  let slowAborted = false;
  let heldIdentity = "p2p:socks5:pass.example.test:21001";
  const echo: ExitFillEchoFn = async ({ proxy, signal }) => {
    if (proxy.port === 21_002) {
      slowStarted = true;
      await new Promise<void>((resolve) => {
        if (signal?.aborted === true) {
          slowAborted = true;
          resolve();
          return;
        }
        signal?.addEventListener(
          "abort",
          () => {
            slowAborted = true;
            resolve();
          },
          { once: true },
        );
      });
      return { kind: "ok", ip: "198.51.100.221", country: "US" };
    }
    return { kind: "ok", ip: "198.51.100.220", country: "US" };
  };
  try {
    const running = runSlot({
      ...options(relay, {
        holdMinutes: 0.1,
        tickMs: 5,
        exitFillPool: client.client,
        exitFillFeeds: [],
        exitFillEcho: echo,
        exitFillLookup: lookupUsConsumer,
        inbox,
        log: (line) => logs.push(line),
      }),
      slot: "local",
      registry,
    });
    const registered = await waitUntil(
      () =>
        registry.registered.some((record) => record.source === "p2p-residential") && slowStarted,
      4_000,
    );
    assert.equal(registered, true, "one candidate registered while the second probe is in flight");
    const heldRecord = registry.registered.find((record) => record.source === "p2p-residential");
    assert.ok(heldRecord !== undefined);
    heldIdentity = `p2p:${heldRecord.protocol}:${heldRecord.host}:${heldRecord.port}`;
    const stopped = inbox.push(stopCommandRecord());
    const result = await running;
    assert.equal(await stopped, "stopped");
    assert.equal(result.reason, "stop-requested");
    assert.equal(slowAborted, true, "the in-flight probe was aborted");
    assert.equal(
      registry.registered.some(
        (record) => record.source === "p2p-residential" && record.port === 21_002,
      ),
      false,
      "an aborted probe never registers afterwards",
    );
    assert.equal(
      registry.unregistered.some((entry) => entry.identity === heldIdentity),
      true,
      "the held P2P identity was unregistered on stop",
    );
    assert.equal(
      (await registry.list()).some((record) => record.source === "p2p-residential"),
      false,
    );
  } finally {
    await relay.close();
  }
});

test("rotation ends held P2P Exits with their namespaced identity", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const client = exitFillClient([
    exitFillRecord("socks5", "rotate.example.test", 22_001, {
      username: "rotate-user",
      password: "rotate-pass",
    }),
  ]);
  try {
    const result = await runSlot({
      ...options(relay, {
        roots: 1,
        branch: 1,
        rotateBelow: 1_000,
        holdMinutes: 0.02,
        tickMs: 40,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
        exitFillPool: client.client,
        exitFillFeeds: [],
        exitFillEcho: async () => ({
          kind: "ok",
          ip: "198.51.100.230",
          country: "US",
        }),
        exitFillLookup: lookupUsConsumer,
        inbox,
        log: () => {},
      }),
      slot: "local",
      registry,
    });
    assert.equal(result.reason, "budget-exhausted");
    assert.equal(result.recycle, true, "rotation asks the workflow for a fresh egress IP");
    const held = registry.registered.find((record) => record.source === "p2p-residential");
    assert.ok(held !== undefined, "the qualifying P2P Exit registered before rotation");
    const identity = `p2p:${held.protocol}:${held.host}:${held.port}`;
    assert.equal(
      registry.unregistered.some((entry) => entry.identity === identity),
      true,
      "rotation unregistered the held P2P identity",
    );
    assert.equal(
      (await registry.list()).some((record) => record.source === "p2p-residential"),
      false,
    );
  } finally {
    await relay.close();
  }
});

test("held P2P exits count in Runner reports, final result and demand-gated growth without touching Tuxler accounting", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const reports: RunnerReport[] = [];
  const client = exitFillClient([
    exitFillRecord("socks5", "127.0.0.1", 24_001, {
      username: "held-p2p-user",
      password: "held-p2p-pass",
    }),
  ]);
  const p2pRegistered = { value: false };
  const register = registry.register.bind(registry);
  registry.register = async (record: ExitRecord, now?: number) => {
    const result = await register(record, now);
    if (record.source === "p2p-residential") p2pRegistered.value = true;
    return result;
  };
  const poolState = { demand: 0, leasable: 0, leased: 0 };
  try {
    const running = runSlot({
      ...options(relay, {
        roots: 1,
        branch: 1,
        branchFloor: 0,
        demandDrivenGrowth: true,
        holdMinutes: 0.1,
        tickMs: 10,
        probeIntervalMs: 0,
        poolState,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 10 }),
        exitFillPool: client.client,
        exitFillEcho: async () => ({
          kind: "ok",
          ip: "198.51.100.200",
          country: "US",
        }),
        exitFillLookup: lookupUsConsumer,
        inbox,
        log: () => {},
        report: (report) => {
          reports.push(report);
          // Mirror the Pool snapshot's supply view from this Slot's report.
          poolState.leasable = report.leasable;
          if (p2pRegistered.value) poolState.demand = 2;
        },
      }),
      slot: "local",
      registry,
    });

    const sawP2pSupply = await waitUntil(
      () =>
        reports.some(
          (report) =>
            report.phase === "holding" &&
            report.leasable === 2 &&
            report.uniqueIps === 2 &&
            report.changesSpent === 1,
        ),
      3_000,
    );
    const stopped = inbox.push(stopCommandRecord());
    const result = await running;
    assert.equal(await stopped, "stopped");
    assert.equal(
      sawP2pSupply,
      true,
      "a holding report counted the held P2P Exit as leasable supply",
    );
    assert.equal(
      relay.stats().changeRequests,
      1,
      "demand met by the held P2P Exit bought no extra Tuxler exit",
    );
    assert.equal(result.reason, "stop-requested");
    assert.equal(result.leasable, 2, "the final SlotResult counts both sources");
    assert.equal(result.uniqueIps, 2, "the final SlotResult counts both source IPs");
    assert.equal(result.changesSpent, 1, "only the Tuxler root spent a Change");
    assert.equal(result.bucketDays.length, 1, "only the Tuxler home bucket has a day counter");
    assert.equal(result.bucketDays[0]?.bucket, "203.0.113.9");
    assert.equal(result.bucketDays[0]?.changesSpent, 1);
    assert.equal(result.bucketDays[0]?.exitsAcquired, 1);
    assert.ok(
      reports.every(
        (report) =>
          report.changesSpent === 1 &&
          report.allowance === 9 &&
          JSON.stringify(report.bucketDays) === JSON.stringify(result.bucketDays),
      ),
      "P2P fill and registration leave changesSpent, allowance and bucketDays unchanged",
    );
    assert.equal(reports.at(-1)?.leasable, 2, "the final report carries both sources");
    assert.equal(reports.at(-1)?.uniqueIps, 2);
    assert.equal(
      registry.unregistered.some((entry) => entry.identity === "p2p:socks5:127.0.0.1:24001"),
      true,
      "stopping the Slot ends the held P2P Exit",
    );
  } finally {
    await relay.close();
  }
});

test("the Runner rotation shape gate counts held P2P Exits as leasable supply", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const lines: string[] = [];
  const client = exitFillClient([
    exitFillRecord("socks5", "127.0.0.1", 24_002, {
      username: "rotate-p2p-user",
      password: "rotate-p2p-pass",
    }),
  ]);
  try {
    const result = await runSlot({
      ...options(relay, {
        roots: 1,
        branch: 1,
        rotateBelow: 3,
        holdMinutes: 0.03,
        tickMs: 40,
        probeIntervalMs: 60_000,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
        exitFillPool: client.client,
        exitFillEcho: async () => ({
          kind: "ok",
          ip: "198.51.100.201",
          country: "US",
        }),
        exitFillLookup: lookupUsConsumer,
        log: (line) => lines.push(line),
      }),
      slot: "local",
      registry,
    });

    assert.equal(
      result.reason,
      "hold-complete",
      "two Tuxler exits plus one P2P exit meet the rotation shape gate of three",
    );
    assert.equal(lines.some((line) => line.startsWith("rotate:")), false);
    assert.equal(result.leasable, 3, "both Tuxler and P2P supply count");
    assert.equal(result.uniqueIps, 3);
    assert.equal(result.changesSpent, 2, "the Tuxler root and child spent the only Changes");
    assert.equal(
      result.bucketDays.reduce((total, counter) => total + counter.changesSpent, 0),
      2,
      "P2P supply adds no bucket-day spend",
    );
  } finally {
    await relay.close();
  }
});

test("exit-fill never bypasses the spent-bucket gate or changes Tuxler accounting", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const client = exitFillClient([
    exitFillRecord("socks5", "127.0.0.1", 24_003, {
      username: "spent-p2p-user",
      password: "spent-p2p-pass",
    }),
  ]);
  try {
    const result = await runSlot({
      ...options(relay, {
        holdMinutes: 0.02,
        tickMs: 5,
        probeIntervalMs: 0,
        bucketReader: async () => ({ ...idleBucket(), changesUsed: 1, changesLimit: 10 }),
        exitFillPool: client.client,
        exitFillEcho: async () => ({
          kind: "ok",
          ip: "198.51.100.202",
          country: "US",
        }),
        exitFillLookup: lookupUsConsumer,
        log: () => {},
      }),
      slot: "local",
      registry,
    });

    assert.equal(result.reason, "egress-ip-reused");
    assert.equal(result.recycle, true);
    assert.equal(relay.stats().changeRequests, 0, "a spent bucket spends no Tuxler Change");
    assert.equal(client.egressKeys.length, 0, "exit-fill never ran for a spent bucket");
    assert.equal(registry.registered.length, 0, "no P2P Exit registered");
    assert.equal(result.leasable, 0);
    assert.equal(result.changesSpent, 0);
    assert.deepEqual(result.bucketDays, []);
  } finally {
    await relay.close();
  }
});

test("a P2P Exit survives one probe failure then dies, ends dead, leaves the dial map and refills while holding", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const echoServer = await startTcpEcho();
  const proxy1 = await startFakeProxy({
    protocol: "socks5",
    requireAuth: { username: "p1-user", password: "p1-pass" },
    forwardTo: { host: "127.0.0.1", port: echoServer.port },
  });
  const proxy2 = await startFakeProxy({
    protocol: "socks5",
    requireAuth: { username: "p2-user", password: "p2-pass" },
    forwardTo: { host: "127.0.0.1", port: echoServer.port },
  });
  const batches = [
    [
      exitFillRecord("socks5", "127.0.0.1", proxy1.port, {
        username: "p1-user",
        password: "p1-pass",
      }),
    ],
    [
      exitFillRecord("socks5", "127.0.0.1", proxy2.port, {
        username: "p2-user",
        password: "p2-pass",
        source: "reused",
      }),
    ],
  ];
  let fetchCalls = 0;
  const verdicts: ProxyVerdictReport[] = [];
  const client: ExitFillCandidateClient = {
    async fetchExitFillCandidates(): Promise<PoolProxyResponse> {
      const batch = batches[Math.min(fetchCalls, batches.length - 1)] ?? [];
      fetchCalls += 1;
      return { records: batch, cooling: [] };
    },
    async reportVerdicts(reports) {
      verdicts.push(...reports);
    },
  };
  const logs: string[] = [];
  const reports: RunnerReport[] = [];
  let holdingAddress: GatewayAddress | null = null;
  let livenessCalls = 0;
  let secondProbeStarted = false;
  let releaseSecondProbe = (): void => {};
  const secondProbeGate = new Promise<void>((resolve) => {
    releaseSecondProbe = resolve;
  });
  const qualificationEcho: ExitFillEchoFn = async ({ proxy }) => {
    if (proxy.port === proxy1.port) {
      return { kind: "ok", ip: "198.51.100.200", country: "US" };
    }
    if (proxy.port === proxy2.port) {
      return { kind: "ok", ip: "198.51.100.201", country: "US" };
    }
    return { kind: "tunnel", detail: "unexpected candidate" };
  };
  const livenessProbe: ExitFillEchoFn = async ({ proxy }) => {
    if (proxy.port === proxy1.port) {
      livenessCalls += 1;
      if (livenessCalls === 1) {
        return { kind: "tunnel", detail: "first liveness failure p1-pass" };
      }
      secondProbeStarted = true;
      await secondProbeGate;
      return { kind: "tunnel", detail: "second liveness failure p1-pass" };
    }
    if (proxy.port === proxy2.port) {
      return { kind: "ok", ip: "198.51.100.201", country: "US" };
    }
    return { kind: "tunnel", detail: "unexpected liveness probe" };
  };
  let stopPromise: Promise<string> | null = null;
  const running = runSlot({
    ...options(relay, {
      holdMinutes: 0.05,
      tickMs: 5,
      probeIntervalMs: 20,
      heartbeatMs: 60_000,
      bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
      exitFillPool: client,
      exitFillFeeds: [],
      exitFillEcho: qualificationEcho,
      exitFillProbe: livenessProbe,
      exitFillLookup: lookupUsConsumer,
      inbox,
      log: (line) => logs.push(line),
      report: (report) => {
        reports.push(report);
        if (report.gateway !== null && report.gateway !== undefined && holdingAddress === null) {
          holdingAddress = report.gateway;
        }
      },
      registry,
    }),
    slot: "local",
    leaseSecret: LEASE_SECRET,
  });
  try {
    const initialRegistered = await waitUntil(
      () =>
        holdingAddress !== null &&
        registry.registered.some(
          (record) =>
            record.source === "p2p-residential" && record.port === proxy1.port,
        ),
      4_000,
    );
    assert.equal(initialRegistered, true, "the P2P Exit registered after Holding");
    const identity1 = `p2p:socks5:127.0.0.1:${proxy1.port}`;
    const identity2 = `p2p:socks5:127.0.0.1:${proxy2.port}`;
    const firstFailure = await waitUntil(
      () =>
        livenessCalls >= 1 &&
        logs.some((line) => line.startsWith("p2p probe:") && line.includes("1 definitive")),
      2_000,
    );
    assert.equal(firstFailure, true, "the first definitive P2P probe failure was observed");
    assert.equal(
      (await registry.list()).some((record) => record.source === "p2p-residential"),
      true,
      "one definitive failure leaves the P2P Exit held",
    );
    assert.equal(
      registry.unregistered.some((entry) => entry.identity === identity1),
      false,
      "one definitive failure does not unregister the P2P Exit",
    );
    const address = holdingAddress;
    assert.ok(address !== null);
    assert.equal(
      await leaseEcho(address, identity1, "chatty.example.test"),
      "hello-through-the-child",
      "the exit still dials through the Gateway after one failed probe",
    );

    const secondStarted = await waitUntil(() => secondProbeStarted, 2_000);
    assert.equal(secondStarted, true, "the next liveness sweep started");
    releaseSecondProbe();
    const diedAndRefilled = await waitUntil(
      () =>
        registry.unregistered.some((entry) => entry.identity === identity1) &&
        registry.registered.some(
          (record) => record.source === "p2p-residential" && record.port === proxy2.port,
        ),
      4_000,
    );
    assert.equal(diedAndRefilled, true, "the second failure died and refilled while holding");

    const death = registry.unregistered.find((entry) => entry.identity === identity1);
    assert.equal(death?.probeOk, false);
    assert.equal(typeof death?.probeFailure, "string");
    assert.equal(death?.probeFailure?.includes("second liveness failure"), true);
    assert.equal(death?.probeFailure?.includes("p1-pass"), false, "death detail is redacted");
    assert.equal(fetchCalls, 2, "the refill pass asked Pool memory for replacements");
    assert.equal(
      (await registry.list()).some((record) => record.port === proxy1.port),
      false,
      "the dead P2P Exit left the registry and leasable supply",
    );
    await assert.rejects(
      () => leaseEcho(address, identity1, "chatty.example.test"),
      "the dead P2P Exit left the Gateway dial map",
    );
    assert.equal(
      await leaseEcho(address, identity2, "chatty.example.test"),
      "hello-through-the-child",
      "the replacement P2P Exit serves leases through its upstream proxy",
    );
    assert.equal(proxy1.requests.length, 1);
    assert.equal(proxy2.requests.length, 1, "the replacement upstream proxy carries the lease");
    assert.equal(relay.stats().changeRequests, 3, "P2P death and refill spent no Tuxler Changes");

    const serialized = JSON.stringify({
      logs,
      reports,
      registered: registry.registered,
      unregistered: registry.unregistered,
      verdicts: verdicts.map(
        ({ username: _username, password: _password, ...rest }) => rest,
      ),
    });
    for (const secret of ["p1-user", "p1-pass", "p2-user", "p2-pass"]) {
      assert.equal(serialized.includes(secret), false, `${secret} never leaked`);
    }
    stopPromise = inbox.push(stopCommandRecord());
    const result = await running;
    assert.equal(await stopPromise, "stopped");
    assert.equal(result.reason, "stop-requested");
    assert.equal(result.changesSpent, 3, "P2P death and refill left Tuxler changes spent unchanged");
    assert.equal(relay.stats().changeRequests, 3);
    assert.equal(
      registry.unregistered.some((entry) => entry.identity === identity2),
      true,
      "stopping the Slot cleans up the replacement P2P Exit",
    );
    assert.equal(
      (await registry.list()).some((record) => record.source === "p2p-residential"),
      false,
      "no P2P Exit remains in the registry after cleanup",
    );
    assert.equal(
      reports.filter((report) => report.phase === "holding").every((report) => report.changesSpent === 3),
      true,
      "holding reports left Tuxler changes spent unchanged",
    );
  } finally {
    releaseSecondProbe();
    if (stopPromise === null) {
      stopPromise = inbox.push(stopCommandRecord());
    }
    await stopPromise;
    await running;
    await proxy1.close();
    await proxy2.close();
    await echoServer.close();
    await relay.close();
  }
});

test("a P2P refill pass has its own time box, concurrency 8, no fixed cap and checks memory before feeds", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const feedEvents: number[] = [];
  const events: string[] = [];
  let feedRequests = 0;
  const feedServer = http.createServer((_request, response) => {
    feedRequests += 1;
    feedEvents.push(feedRequests);
    events.push(`feed-fetch:${feedRequests}`);
    response.writeHead(200, { "content-type": "text/plain" });
    response.end(feedRequests === 2 ? "socks5://127.0.0.1:25999\n" : "");
  });
  feedServer.listen(0, "127.0.0.1");
  await once(feedServer, "listening");
  const feedAddress = feedServer.address();
  if (feedAddress === null || typeof feedAddress === "string") throw new Error("no feed port");
  const initialPort = 25_000;
  const feedPort = 25_999;
  const refillPorts = Array.from({ length: 12 }, (_, index) => 25_100 + index);
  const portIp = new Map<number, string>([[initialPort, "198.51.100.111"], [feedPort, "198.51.100.222"]]);
  refillPorts.forEach((port, index) => portIp.set(port, `198.51.100.${130 + index}`));
  const batches = [
    [exitFillRecord("socks5", "init.example.test", initialPort, { source: "stormsia" })],
    refillPorts.map((port, index) =>
      exitFillRecord("socks5", `mem${index}.example.test`, port, { source: "reused" }),
    ),
  ];
  let fetchCalls = 0;
  const client: ExitFillCandidateClient = {
    async fetchExitFillCandidates(): Promise<PoolProxyResponse> {
      const batch = batches[Math.min(fetchCalls, batches.length - 1)] ?? [];
      fetchCalls += 1;
      return { records: batch, cooling: [] };
    },
    async reportVerdicts() {},
  };
  const refillDelay = 15;
  let activeRefillProbes = 0;
  let maxActiveRefillProbes = 0;
  const qualificationEcho: ExitFillEchoFn = async ({ proxy }) => {
    const port = proxy.port;
    const ip = portIp.get(port);
    if (ip === undefined) return { kind: "tunnel", detail: "unknown candidate" };
    const isRefillMemory = refillPorts.includes(port);
    if (isRefillMemory) {
      activeRefillProbes += 1;
      maxActiveRefillProbes = Math.max(maxActiveRefillProbes, activeRefillProbes);
      events.push(`probe-start:${port}`);
    }
    await new Promise((resolve) => setTimeout(resolve, isRefillMemory ? refillDelay : 1));
    if (isRefillMemory) {
      activeRefillProbes -= 1;
      events.push(`probe-end:${port}`);
    }
    return { kind: "ok", ip, country: "US" };
  };
  let triggerDeath = false;
  const livenessProbe: ExitFillEchoFn = async ({ proxy }) => {
    const port = proxy.port;
    const ip = portIp.get(port);
    if (ip === undefined) return { kind: "tunnel", detail: "unknown liveness candidate" };
    if (port === initialPort && triggerDeath) {
      return { kind: "tunnel", detail: "dead after initial fill" };
    }
    return { kind: "ok", ip, country: "US" };
  };
  let stopPromise: Promise<string> | null = null;
  const running = runSlot({
    ...options(relay, {
      holdMinutes: 0.1,
      tickMs: 5,
      probeIntervalMs: 20,
      heartbeatMs: 60_000,
      bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
      exitFillPool: client,
      exitFillFeeds: [
        { name: "stormsia", url: `http://127.0.0.1:${feedAddress.port}/list.txt` },
      ],
      exitFillEcho: qualificationEcho,
      exitFillProbe: livenessProbe,
      exitFillLookup: lookupUsConsumer,
      exitFillTimeBoxMs: 400,
      inbox,
      log: () => {},
      registry,
    }),
    slot: "local",
    leaseSecret: LEASE_SECRET,
  });
  try {
    const initialDone = await waitUntil(
      () =>
        fetchCalls >= 1 &&
        feedRequests >= 1 &&
        registry.registered.some(
          (record) => record.source === "p2p-residential" && record.port === initialPort,
        ),
      4_000,
    );
    assert.equal(initialDone, true, "the initial fill pass completed before the refill");
    events.length = 0;
    const initialFeedEvents = feedEvents.length;
    await new Promise((resolve) => setTimeout(resolve, 450));
    triggerDeath = true;
    const refilled = await waitUntil(
      () =>
        registry.unregistered.some((entry) =>
          entry.identity === `p2p:socks5:init.example.test:${initialPort}`,
        ) &&
        refillPorts.every((port) =>
          registry.registered.some(
            (record) => record.source === "p2p-residential" && record.port === port,
          ),
        ) &&
        registry.registered.some(
          (record) => record.source === "p2p-residential" && record.port === feedPort,
        ),
      4_000,
    );
    assert.equal(refilled, true, "the refill pass replaced the dead P2P Exit with no fixed cap");
    assert.equal(fetchCalls, 2, "the refill asked Pool memory again");
    assert.equal(maxActiveRefillProbes, 8, "the refill pass ran at concurrency 8");
    assert.equal(
      events.filter((event) => event.startsWith("probe-start:")).length,
      12,
      "every memory candidate was probed",
    );
    const feedFetchEvent = feedRequests > initialFeedEvents;
    assert.equal(feedFetchEvent, true, "the refill fell back to the feed after memory");
    const refillFeedIndex = events.indexOf("feed-fetch:2");
    const lastMemoryProbeEnd = Math.max(
      ...refillPorts.map((port) => events.indexOf(`probe-end:${port}`)),
    );
    assert.ok(
      refillFeedIndex >= 0 && lastMemoryProbeEnd >= 0 && lastMemoryProbeEnd < refillFeedIndex,
      "every memory probe completed before the refill feed fetch",
    );
    assert.equal(relay.stats().changeRequests, 3, "the refill pass spent no Tuxler Changes");
    stopPromise = inbox.push(stopCommandRecord());
    const result = await running;
    assert.equal(await stopPromise, "stopped");
    assert.equal(result.reason, "stop-requested");
    assert.equal(result.changesSpent, 3);
  } finally {
    triggerDeath = true;
    if (stopPromise === null) stopPromise = inbox.push(stopCommandRecord());
    await stopPromise;
    await running;
    await new Promise<void>((resolve) => feedServer.close(() => resolve()));
    await relay.close();
  }
});

test("a Runner rotates the free-feed candidate window from its run id seed between refill passes in one run", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const feedPorts = Array.from({ length: 6 }, (_, index) => 26_100 + index);
  const initialPort = 26_000;
  const feedLines = feedPorts
    .map((port) => `socks5://127.0.0.1:${port}\n`)
    .join("");
  const feedServer = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end(feedLines);
  });
  feedServer.listen(0, "127.0.0.1");
  await once(feedServer, "listening");
  const feedAddress = feedServer.address();
  if (feedAddress === null || typeof feedAddress === "string") throw new Error("no feed port");
  const batches = [[exitFillRecord("socks5", "init.example.test", initialPort)], []];
  let fetchCalls = 0;
  const verdictBatches: number[] = [];
  const client: ExitFillCandidateClient = {
    async fetchExitFillCandidates(): Promise<PoolProxyResponse> {
      const batch = batches[Math.min(fetchCalls, batches.length - 1)] ?? [];
      fetchCalls += 1;
      return { records: batch, cooling: [] };
    },
    async reportVerdicts(reports) {
      verdictBatches.push(reports.length);
    },
  };
  const feedProbes: number[] = [];
  const qualificationEcho: ExitFillEchoFn = async ({ proxy }) => {
    const port = proxy.port;
    if (port === initialPort) {
      return { kind: "ok", ip: "198.51.100.161", country: "US" };
    }
    if (feedPorts.includes(port)) {
      feedProbes.push(port);
      return { kind: "ok", ip: `198.51.100.${port - 26_000}`, country: "DE" };
    }
    return { kind: "tunnel", detail: "unknown candidate" };
  };
  let triggerDeath = false;
  const livenessProbe: ExitFillEchoFn = async ({ proxy }) => {
    if (proxy.port === initialPort) {
      return triggerDeath
        ? { kind: "tunnel", detail: "dead after initial fill" }
        : { kind: "ok", ip: "198.51.100.161", country: "US" };
    }
    return { kind: "ok", ip: `198.51.100.${proxy.port - 26_000}`, country: "US" };
  };
  let stopPromise: Promise<string> | null = null;
  const running = runSlot({
    ...options(relay, {
      holdMinutes: 0.1,
      tickMs: 5,
      probeIntervalMs: 20,
      heartbeatMs: 60_000,
      bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
      exitFillPool: client,
      exitFillFeeds: [
        { name: "stormsia", url: `http://127.0.0.1:${feedAddress.port}/list.txt` },
      ],
      exitFillEcho: qualificationEcho,
      exitFillProbe: livenessProbe,
      exitFillLookup: lookupUsConsumer,
      exitFillFeedCap: 2,
      exitFillVerdictBatchSize: 2,
      exitFillTimeBoxMs: 400,
      inbox,
      log: () => {},
      registry,
    }),
    slot: "local",
    runId: "run-a",
    leaseSecret: LEASE_SECRET,
  });
  try {
    const seededStart = initialExitFillFeedWindowOffset("local", "run-a") % feedPorts.length;
    const firstExpected = [
      feedPorts[seededStart]!,
      feedPorts[(seededStart + 1) % feedPorts.length]!,
    ].sort((a, b) => a - b);
    const secondExpected = [
      feedPorts[(seededStart + 2) % feedPorts.length]!,
      feedPorts[(seededStart + 3) % feedPorts.length]!,
    ].sort((a, b) => a - b);
    const initialWindow = await waitUntil(
      () =>
        registry.registered.some(
          (record) => record.source === "p2p-residential" && record.port === initialPort,
        ) && feedProbes.length >= 2,
      4_000,
    );
    assert.equal(initialWindow, true, "the initial pass probed its two-candidate feed window");
    const firstWindow = [...new Set(feedProbes)].slice(0, 2).sort((a, b) => a - b);
    assert.deepEqual(firstWindow, firstExpected, "the first window is seeded from the run id");

    triggerDeath = true;
    const rotatedWindow = await waitUntil(
      () =>
        new Set(feedProbes).size >= 4 &&
        secondExpected.every((port) => feedProbes.includes(port)),
      4_000,
    );
    assert.equal(rotatedWindow, true, "the refill pass moved to the next feed window");
    const secondWindow = [...new Set(feedProbes)]
      .filter((port) => !firstExpected.includes(port))
      .sort((a, b) => a - b);
    assert.deepEqual(secondWindow, secondExpected, "rotation advanced by the cap");
    assert.equal(fetchCalls, 2, "the refill pass asked Pool memory again");
    assert.ok(verdictBatches.every((size) => size <= 2), "verdict batches stayed bounded");
    stopPromise = inbox.push(stopCommandRecord());
    const result = await running;
    assert.equal(await stopPromise, "stopped");
    assert.equal(result.reason, "stop-requested");
  } finally {
    triggerDeath = true;
    if (stopPromise === null) stopPromise = inbox.push(stopCommandRecord());
    await stopPromise;
    await running;
    await new Promise<void>((resolve) => feedServer.close(() => resolve()));
    await relay.close();
  }
});

function vpnGateUsNode(overrides: Partial<VpnGateNode> = {}): VpnGateNode {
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
    openVpnConfig:
      "client\ndev tun\nproto udp\nremote 192.0.2.10 1194\nnobind\npersist-key\npersist-tun\n",
    ...overrides,
  };
}

function vpnGateSupervisor(
  proxyPort: number | ((node: VpnGateNode) => number),
  capacity = Number.POSITIVE_INFINITY,
): {
  supervisor: VpnGateExitSupervisor;
  acquired: string[];
  released: string[];
  active: Set<string>;
  cleanupCalls: () => number;
  emitDown: (identity: string, detail?: string) => void;
} {
  const acquired: string[] = [];
  const released: string[] = [];
  const active = new Set<string>();
  const listeners = new Set<(health: VpnTunnelHealth, detail: string) => void>();
  let cleanupCalls = 0;
  let cleanupState: VpnTunnelSupervisorStatus["cleanup"] = {
    state: "idle",
    at: null,
    detail: null,
  };
  const portFor = typeof proxyPort === "number" ? () => proxyPort : proxyPort;
  const supervisor: VpnGateExitSupervisor = {
    status(): VpnTunnelSupervisorStatus {
      return {
        cap: 32,
        egressReserved: 1,
        usExitCapacity: 31,
        active: active.size,
        usExits: active.size,
        egress: null,
        tunnels: [],
        skip: null,
        lastFailure: null,
        stopped: cleanupCalls > 0,
        cleanup: cleanupState,
      };
    },
    async acquireUsExit(node): Promise<
      | { status: "ready"; tunnel: VpnTunnel; reused: boolean }
      | { status: "refused"; reason: "us-exit-cap-reached"; detail: string }
    > {
      acquired.push(node.hostname);
      if (active.has(node.hostname)) {
        // A held node is still acquired when a refill fails to exclude it;
        // the runner's tests use this to prove it was excluded before acquire.
        active.add(node.hostname);
      }
      if (!active.has(node.hostname) && active.size >= capacity) {
        return {
          status: "refused",
          reason: "us-exit-cap-reached",
          detail: `capacity ${capacity} reached`,
        };
      }
      active.add(node.hostname);
      const port = portFor(node);
      const identity = `vpngate:${node.hostname}`;
      const endpoint = {
        protocol: "socks5" as const,
        host: "127.0.0.1",
        port,
        url: `socks5://127.0.0.1:${port}`,
      };
      const health = (): VpnTunnelHealth => ({
        identity,
        hostname: node.hostname,
        role: "us-exit",
        state: "ready",
        endpoint,
        detail: null,
      });
      const tunnel: VpnTunnel = {
        identity,
        hostname: node.hostname,
        role: "us-exit",
        endpoint,
        proxy: { protocol: "socks5", host: "127.0.0.1", port },
        namespace: `ns-${node.hostname}`,
        health,
      };
      return { status: "ready", tunnel, reused: false };
    },
    async release(target) {
      const identity = typeof target === "string" ? target : target.identity;
      released.push(identity);
      active.delete(identity.slice("vpngate:".length));
      cleanupState = {
        state: "done",
        at: Date.now(),
        detail: `cleaned ${identity} (stopped)`,
      };
      return true;
    },
    async cleanup() {
      cleanupCalls += 1;
      cleanupState = {
        state: "done",
        at: Date.now(),
        detail: `stopped ${active.size} tunnel(s)`,
      };
    },
    addTunnelDownListener(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    supervisor,
    acquired,
    released,
    active,
    cleanupCalls: () => cleanupCalls,
    emitDown: (identity, detail = "openvpn exited") => {
      const hostname = identity.startsWith("vpngate:")
        ? identity.slice("vpngate:".length)
        : identity;
      active.delete(hostname);
      const health: VpnTunnelHealth = {
        identity: `vpngate:${hostname}`,
        hostname,
        role: "us-exit",
        state: "dead",
        endpoint: null,
        detail,
      };
      for (const listener of [...listeners]) listener(health, detail);
    },
  };
}

test("a VPN Gate US Exit registers with source vpngate, leases through the Gateway dial and cleans up", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const echoServer = await startTcpEcho();
  const localProxy = await startFakeProxy({
    protocol: "socks5",
    forwardTo: { host: "127.0.0.1", port: echoServer.port },
  });
  const usNode = vpnGateUsNode();
  const foreignNode = vpnGateUsNode({
    hostname: "de1.vpngate.net",
    address: "192.0.2.11",
    country: "Germany",
    countryCode: "DE",
    score: 999,
  });
  const harness = vpnGateSupervisor(localProxy.port);
  const verdicts: ProxyVerdictReport[] = [];
  const client: ExitFillCandidateClient = {
    async fetchExitFillCandidates(): Promise<PoolProxyResponse> {
      return { records: [], cooling: [] };
    },
    async reportVerdicts(reports) {
      verdicts.push(...reports);
    },
  };
  const provider = {
    async fetchList(): Promise<VpnGateListResult> {
      return {
        nodes: [foreignNode, usNode],
        outcome: "fresh",
        error: null,
        lastGoodAt: 1_700_000_000_000,
      };
    },
  };
  const reports: RunnerReport[] = [];
  const logs: string[] = [];
  let holdingAddress: GatewayAddress | null = null;
  let stopPromise: Promise<string> | null = null;
  let running: ReturnType<typeof runSlot> | null = null;
  try {
    running = runSlot({
      ...options(relay, {
        holdMinutes: 0.1,
        tickMs: 5,
        exitFillPool: client,
        exitFillFeeds: [],
        exitFillEcho: async () => ({
          kind: "ok",
          ip: "198.51.100.200",
          country: "US",
        }),
        exitFillLookup: lookupUsConsumer,
        vpnGateExits: { provider, supervisor: harness.supervisor },
        inbox,
        registry,
        log: (line) => logs.push(line),
        report: (report) => {
          reports.push(report);
          if (
            report.gateway !== null &&
            report.gateway !== undefined &&
            holdingAddress === null
          ) {
            holdingAddress = report.gateway;
          }
        },
      }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
    });

    const held = await waitUntil(() => holdingAddress !== null, 4_000);
    assert.equal(held, true, "the holding report published the Gateway");
    const registered = await waitUntil(
      () => registry.registered.some((record) => record.source === "vpngate"),
      3_000,
    );
    assert.equal(registered, true, "the passing VPN Gate node registered as an Exit");
    assert.deepEqual(harness.acquired, ["us1.vpngate.net"], "only the US node was tunneled");
    const record = registry.registered.find((entry) => entry.source === "vpngate");
    assert.ok(record !== undefined);
    const identity = "vpngate:us1.vpngate.net";
    assert.equal(record.ip, "198.51.100.200");
    assert.equal(record.host, "us1.vpngate.net");
    assert.equal(record.port, localProxy.port);
    assert.equal(record.protocol, "socks5");
    assert.equal(record.source, "vpngate");
    assert.equal(record.country, "United States");
    assert.equal(record.requestedCountry, "US");
    assert.equal(record.registryCountry, "US");
    assert.equal(record.probedIp, "198.51.100.200");
    assert.equal(record.probeOk, true);
    assert.equal(
      verdicts.some(
        (verdict) =>
          verdict.key === identity &&
          verdict.exitSource === "vpngate" &&
          verdict.verdict === "unbanned",
      ),
      true,
      "the passing node reported an unbanned vpngate memory verdict",
    );
    const healthReport = reports.find(
      (report) =>
        report.phase === "holding" && report.tunnelHealth?.activeUsExitTunnels === 1,
    )?.tunnelHealth;
    assert.ok(healthReport !== undefined, "holding reports carry tunnel health");
    assert.equal(healthReport.cap, 32);
    assert.equal(healthReport.usExitCapacity, 31);
    assert.equal(healthReport.status?.active, 1);
    assert.equal(healthReport.status?.usExits, 1);
    assert.equal(healthReport.status?.stopped, false);
    assert.equal(healthReport.skip, null);
    assert.equal(healthReport.lastFailure, null);

    const address = holdingAddress;
    assert.ok(address !== null);
    const reply = await leaseEcho(address, identity, "chatty.example.test");
    assert.equal(reply, "hello-through-the-child");
    assert.equal(localProxy.requests.length, 1, "the leased dial used the local VPN tunnel");
    assert.deepEqual(localProxy.requests[0], { host: "chatty.example.test", port: 80 });

    stopPromise = inbox.push(stopCommandRecord());
    await running;
    assert.equal(await stopPromise, "stopped");
    assert.equal(harness.released.includes(identity), true, "the tunnel was released at teardown");
    assert.equal(harness.cleanupCalls(), 1, "the supervisor cleaned up at cycle end");
    assert.equal(
      registry.unregistered.some((entry) => entry.identity === identity),
      true,
      "stopping the Slot unregisters the vpngate identity",
    );
    assert.equal(
      (await registry.list()).some((entry) => entry.source === "vpngate"),
      false,
    );
    assert.equal(
      reports.some((report) => report.phase === "holding" && report.leasable >= 2),
      true,
      "held VPN Gate Exits count in Runner leasable supply",
    );
    assert.equal(
      reports.at(-1)?.tunnelHealth?.status?.cleanup.state,
      "done",
      "the final report carries the tunnel cleanup state",
    );
    assert.equal(logs.length > 0, true);
  } finally {
    if (stopPromise === null) stopPromise = inbox.push(stopCommandRecord());
    await stopPromise;
    if (running !== null) await running;
    await localProxy.close();
    await echoServer.close();
    await relay.close();
  }
});

test("a dead VPN Gate tunnel retires, cools and refills from the next eligible US node immediately", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const nodeA = vpnGateUsNode({
    hostname: "us-a.vpngate.net",
    address: "192.0.2.101",
    score: 300,
  });
  const nodeB = vpnGateUsNode({
    hostname: "us-b.vpngate.net",
    address: "192.0.2.102",
    score: 200,
  });
  let fetchCalls = 0;
  const provider = {
    async fetchList(): Promise<VpnGateListResult> {
      fetchCalls += 1;
      return {
        nodes: [nodeA, nodeB],
        outcome: "fresh",
        error: null,
        lastGoodAt: Date.now(),
      };
    },
  };
  const harness = vpnGateSupervisor(
    nodeValue => (nodeValue.hostname === nodeA.hostname ? 42_101 : 42_102),
    1,
  );
  const verdicts: ProxyVerdictReport[] = [];
  const client: ExitFillCandidateClient = {
    async fetchExitFillCandidates(): Promise<PoolProxyResponse> {
      return { records: [], cooling: [] };
    },
    async reportVerdicts(reports) {
      verdicts.push(...reports);
    },
  };
  const reports: RunnerReport[] = [];
  const logs: string[] = [];
  let holdingAddress: GatewayAddress | null = null;
  let stopPromise: Promise<string> | null = null;
  let running: ReturnType<typeof runSlot> | null = null;
  try {
    running = runSlot({
      ...options(relay, {
        holdMinutes: 0.1,
        tickMs: 5,
        probeIntervalMs: 60_000,
        heartbeatMs: 60_000,
        vpnGateRefreshMs: 3_600_000,
        exitFillPool: client,
        exitFillFeeds: [],
        exitFillEcho: async ({ candidate }) => ({
          kind: "ok",
          ip: candidate?.url === "vpngate:us-a.vpngate.net" ? "198.51.100.101" : "198.51.100.102",
          country: "US",
        }),
        exitFillLookup: lookupUsConsumer,
        vpnGateExits: { provider, supervisor: harness.supervisor },
        inbox,
        registry,
        log: (line) => logs.push(line),
        report: (report) => {
          reports.push(report);
          if (report.gateway !== null && report.gateway !== undefined && holdingAddress === null) {
            holdingAddress = report.gateway;
          }
        },
      }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
    });

    const initial = await waitUntil(
      () =>
        holdingAddress !== null &&
        registry.registered.some((record) => record.host === nodeA.hostname),
      4_000,
    );
    assert.equal(initial, true, "the first ranked US node registered");
    assert.equal(harness.acquired.includes(nodeB.hostname), true, "cap refused the second node");

    harness.emitDown("vpngate:us-a.vpngate.net", "openvpn exited");
    const retired = await waitUntil(
      () =>
        registry.unregistered.some(
          (entry) =>
            entry.identity === "vpngate:us-a.vpngate.net" && entry.probeOk === false,
        ) &&
        registry.registered.some((record) => record.host === nodeB.hostname),
      4_000,
    );
    assert.equal(retired, true, "death unregistered node A and refilled from node B");
    assert.equal(
      fetchCalls >= 2,
      true,
      "death triggered a VPN Gate list refresh before the periodic tick",
    );
    const death = registry.unregistered.find(
      (entry) => entry.identity === "vpngate:us-a.vpngate.net",
    );
    assert.equal(death?.probeOk, false);
    assert.equal(death?.probeFailure?.includes("openvpn exited"), true);
    assert.equal(harness.released.includes("vpngate:us-a.vpngate.net"), true);
    assert.equal(
      verdicts.some(
        (verdict) =>
          verdict.key === "vpngate:us-a.vpngate.net" &&
          verdict.exitSource === "vpngate" &&
          verdict.verdict === "error",
      ),
      true,
      "the dead node's candidate was cooled in proxy memory",
    );
    const holding = reports.filter((report) => report.phase === "holding");
    const health = holding.find(
      (report) => report.tunnelHealth?.activeUsExitTunnels === 1,
    )?.tunnelHealth;
    assert.ok(health !== undefined, "holding reports carry tunnel health");
    assert.equal(health.egressNode, "direct");
    assert.equal(health.onlineUsNodes, 2);
    assert.equal(typeof health.lastRefreshAt, "number");
    assert.equal(
      logs.some((line) => line.includes("vpngate probe: vpngate:us-a.vpngate.net dead")),
      true,
    );

    stopPromise = inbox.push(stopCommandRecord());
    await running;
    assert.equal(await stopPromise, "stopped");
  } finally {
    if (stopPromise === null) stopPromise = inbox.push(stopCommandRecord());
    await stopPromise;
    if (running !== null) await running;
    await relay.close();
  }
});

test("held-exit liveness probing covers VPN Gate Exits and replaces one after two failures", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const nodeA = vpnGateUsNode({
    hostname: "us-probe-a.vpngate.net",
    address: "192.0.2.111",
    score: 300,
  });
  const nodeB = vpnGateUsNode({
    hostname: "us-probe-b.vpngate.net",
    address: "192.0.2.112",
    score: 200,
  });
  const provider = {
    async fetchList(): Promise<VpnGateListResult> {
      return {
        nodes: [nodeA, nodeB],
        outcome: "fresh",
        error: null,
        lastGoodAt: Date.now(),
      };
    },
  };
  const harness = vpnGateSupervisor(
    nodeValue => (nodeValue.hostname === nodeA.hostname ? 42_201 : 42_202),
    1,
  );
  const verdicts: ProxyVerdictReport[] = [];
  const client: ExitFillCandidateClient = {
    async fetchExitFillCandidates(): Promise<PoolProxyResponse> {
      return { records: [], cooling: [] };
    },
    async reportVerdicts(reports) {
      verdicts.push(...reports);
    },
  };
  const logs: string[] = [];
  let stopPromise: Promise<string> | null = null;
  let running: ReturnType<typeof runSlot> | null = null;
  try {
    running = runSlot({
      ...options(relay, {
        holdMinutes: 0.1,
        tickMs: 5,
        probeIntervalMs: 20,
        heartbeatMs: 60_000,
        vpnGateRefreshMs: 3_600_000,
        exitFillPool: client,
        exitFillFeeds: [],
        exitFillEcho: async ({ candidate }) => ({
          kind: "ok",
          ip: candidate?.url === "vpngate:us-probe-a.vpngate.net"
            ? "198.51.100.111"
            : "198.51.100.112",
          country: "US",
        }),
        exitFillProbe: async ({ proxy }) =>
          proxy.port === 42_201
            ? { kind: "tunnel", detail: "local tunnel dead" }
            : { kind: "ok", ip: "198.51.100.112", country: "US" },
        exitFillLookup: lookupUsConsumer,
        vpnGateExits: { provider, supervisor: harness.supervisor },
        inbox,
        registry,
        log: (line) => logs.push(line),
      }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
    });

    const replaced = await waitUntil(
      () =>
        registry.unregistered.some(
          (entry) =>
            entry.identity === "vpngate:us-probe-a.vpngate.net" &&
            entry.probeOk === false,
        ) &&
        registry.registered.some((record) => record.host === nodeB.hostname),
      4_000,
    );
    assert.equal(replaced, true, "two liveness failures retired A and refilled B");
    const death = registry.unregistered.find(
      (entry) => entry.identity === "vpngate:us-probe-a.vpngate.net",
    );
    assert.equal(death?.probeFailure?.includes("local tunnel dead"), true);
    assert.equal(
      logs.some(
        (line) => line.startsWith("vpngate probe:") && line.includes("1 retired"),
      ),
      true,
      "the liveness sweep log records the retirement",
    );
    assert.equal(
      verdicts.some(
        (verdict) =>
          verdict.key === "vpngate:us-probe-a.vpngate.net" &&
          verdict.verdict === "error",
      ),
      true,
    );
    stopPromise = inbox.push(stopCommandRecord());
    await running;
    assert.equal(await stopPromise, "stopped");
  } finally {
    if (stopPromise === null) stopPromise = inbox.push(stopCommandRecord());
    await stopPromise;
    if (running !== null) await running;
    await relay.close();
  }
});

test("a hold refresh picks up a newly listed US node and retires a vanished one at its cadence", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const nodeA = vpnGateUsNode({
    hostname: "us-vanish.vpngate.net",
    address: "192.0.2.121",
    score: 300,
  });
  const nodeB = vpnGateUsNode({
    hostname: "us-new.vpngate.net",
    address: "192.0.2.122",
    score: 200,
  });
  let fetchCalls = 0;
  const provider = {
    async fetchList(): Promise<VpnGateListResult> {
      fetchCalls += 1;
      return {
        nodes: fetchCalls === 1 ? [nodeA] : [nodeB],
        outcome: "fresh",
        error: null,
        lastGoodAt: Date.now(),
      };
    },
  };
  const harness = vpnGateSupervisor(
    nodeValue => (nodeValue.hostname === nodeA.hostname ? 42_301 : 42_302),
    4,
  );
  const client: ExitFillCandidateClient = {
    async fetchExitFillCandidates(): Promise<PoolProxyResponse> {
      return { records: [], cooling: [] };
    },
    async reportVerdicts() {},
  };
  const logs: string[] = [];
  let stopPromise: Promise<string> | null = null;
  let running: ReturnType<typeof runSlot> | null = null;
  try {
    running = runSlot({
      ...options(relay, {
        holdMinutes: 0.1,
        tickMs: 10,
        probeIntervalMs: 60_000,
        heartbeatMs: 60_000,
        vpnGateRefreshMs: 80,
        exitFillPool: client,
        exitFillFeeds: [],
        exitFillEcho: async ({ candidate }) => ({
          kind: "ok",
          ip: candidate?.url === "vpngate:us-vanish.vpngate.net"
            ? "198.51.100.121"
            : "198.51.100.122",
          country: "US",
        }),
        exitFillLookup: lookupUsConsumer,
        vpnGateExits: { provider, supervisor: harness.supervisor },
        inbox,
        registry,
        log: (line) => logs.push(line),
      }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
    });

    const initial = await waitUntil(
      () =>
        fetchCalls >= 1 &&
        registry.registered.some((record) => record.host === nodeA.hostname),
      4_000,
    );
    assert.equal(initial, true, "cycle start fetched the list and held node A");
    const refreshed = await waitUntil(
      () =>
        fetchCalls >= 2 &&
        registry.unregistered.some(
          (entry) =>
            entry.identity === "vpngate:us-vanish.vpngate.net" &&
            entry.probeOk === false,
        ) &&
        registry.registered.some((record) => record.host === nodeB.hostname),
      4_000,
    );
    assert.equal(refreshed, true, "the periodic refresh retired A and picked up B");
    const gone = registry.unregistered.find(
      (entry) => entry.identity === "vpngate:us-vanish.vpngate.net",
    );
    assert.equal(gone?.probeFailure?.includes("vanished"), true);
    assert.equal(harness.released.includes("vpngate:us-vanish.vpngate.net"), true);
    assert.equal(
      logs.some((line) => line.startsWith("vpngate: refresh fresh")),
      true,
    );
    stopPromise = inbox.push(stopCommandRecord());
    await running;
    assert.equal(await stopPromise, "stopped");
  } finally {
    if (stopPromise === null) stopPromise = inbox.push(stopCommandRecord());
    await stopPromise;
    if (running !== null) await running;
    await relay.close();
  }
});

test("a VPN Gate candidate whose echoed IP is already held by a P2P Exit is rejected as a duplicate", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const echoServer = await startTcpEcho();
  const localProxy = await startFakeProxy({
    protocol: "socks5",
    forwardTo: { host: "127.0.0.1", port: echoServer.port },
  });
  const existingIp = "198.51.100.210";
  const now = Date.now();
  await registry.register({
    ip: existingIp,
    relayHost: null,
    port: 23_001,
    depth: 0,
    via: [],
    country: "United States",
    city: null,
    slot: "other-slot",
    source: "p2p-residential",
    feed: "feed",
    protocol: "socks5",
    host: "dup-p2p.example.test",
    bucket: "203.0.113.8",
    live: true,
    requestedCountry: "US",
    relayCountryIso: "US",
    registryCountry: "US",
    probedCountry: "US",
    probedIp: existingIp,
    probeOk: true,
    lastProbeAt: now,
    probeExpiresAt: now + 60_000,
    firstSeen: now - 1_000,
    lastSeen: now,
  });
  const harness = vpnGateSupervisor(localProxy.port);
  const verdicts: ProxyVerdictReport[] = [];
  const client: ExitFillCandidateClient = {
    async fetchExitFillCandidates(): Promise<PoolProxyResponse> {
      return { records: [], cooling: [] };
    },
    async reportVerdicts(reports) {
      verdicts.push(...reports);
    },
  };
  const provider = {
    async fetchList(): Promise<VpnGateListResult> {
      return {
        nodes: [vpnGateUsNode({ hostname: "us-dup.vpngate.net" })],
        outcome: "fresh",
        error: null,
        lastGoodAt: now,
      };
    },
  };
  const logs: string[] = [];
  let stopPromise: Promise<string> | null = null;
  let running: ReturnType<typeof runSlot> | null = null;
  try {
    running = runSlot({
      ...options(relay, {
        holdMinutes: 0.1,
        tickMs: 5,
        exitFillPool: client,
        exitFillFeeds: [],
        exitFillEcho: async () => ({
          kind: "ok",
          ip: existingIp,
          country: "US",
        }),
        exitFillLookup: lookupUsConsumer,
        vpnGateExits: { provider, supervisor: harness.supervisor },
        inbox,
        registry,
        log: (line) => logs.push(line),
      }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
    });
    const reported = await waitUntil(
      () =>
        logs.some((line) =>
          line.includes("exit-fill vpngate vpngate:us-dup.vpngate.net verdict=duplicate-ip"),
        ),
      3_000,
    );
    assert.equal(reported, true, "the duplicate rejection carries its named verdict");
    stopPromise = inbox.push(stopCommandRecord());
    await running;
    assert.equal(await stopPromise, "stopped");
    const matches = (await registry.list()).filter((record) => record.ip === existingIp);
    assert.equal(matches.length, 1, "only the existing P2P Exit keeps the IP");
    assert.equal(matches[0]?.source, "p2p-residential");
    assert.equal(
      (await registry.list()).some((record) => record.source === "vpngate"),
      false,
      "no VPN Gate Exit with the duplicate IP was kept",
    );
    assert.equal(
      harness.released.includes("vpngate:us-dup.vpngate.net"),
      true,
      "the rejected tunnel was released",
    );
    assert.equal(
      verdicts.some(
        (verdict) =>
          verdict.key === "vpngate:us-dup.vpngate.net" && verdict.verdict === "excluded",
      ),
      true,
    );
  } finally {
    if (stopPromise === null) stopPromise = inbox.push(stopCommandRecord());
    await stopPromise;
    if (running !== null) await running;
    await localProxy.close();
    await echoServer.close();
    await relay.close();
  }
});
