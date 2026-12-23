/**
 * Hold-time probe cadence.
 *
 * The slot workflow opts into a 30-second probe interval; the library default
 * stays 60 seconds. These tests prove the injection point is the only thing that
 * changes behaviour, and that a faster cadence never weakens the death rule:
 * two consecutive definitive failures are still required before an Exit leaves.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { BucketState } from "./bucket.ts";
import { CommandInbox } from "./pool/command-inbox.ts";
import type { ProxyCandidateRecord } from "./pool/protocol.ts";
import {
  MemoryRegistry,
  type ExitRecord,
  type PoolRegistry,
  type RegisterResult,
  type UnregisterRequest,
} from "./pool/registry.ts";
import { runSlot, type SlotOptions } from "./runner.ts";
import {
  ChangeLedger,
  TreeBuilder,
  type ProbeResult,
  type TreeReport,
} from "./tree.ts";
import { IpLedger } from "./ip-ledger.ts";
import {
  type ExitFillCandidateClient,
  type ExitFillEchoFn,
} from "./tuxler/exit-fill.ts";
import { FakeRelay, type FakeChange } from "./tuxler/fake-relay.ts";
import type { PoolProxyResponse, ProxyVerdictReport } from "./tuxler/sweep.ts";
import type { AsnLookup } from "./tuxler/validate.ts";

const EMAIL = "operator@example.test";
const PASSWORD = "correct-horse-battery";

/** A child session reaches the fake relay through its parent's exit. */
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

/** One root with one child: enough to probe, nothing that needs growth. */
const freshBucket = (): BucketState => ({
  clientIp: "203.0.113.9",
  changesUsed: 0,
  changesLimit: 10,
  premium: false,
  resetAt: null,
  tier: "free",
});

function slotOptions(relay: FakeRelay, extra: Partial<SlotOptions> = {}): SlotOptions {
  return {
    email: EMAIL,
    password: PASSWORD,
    relayHost: "127.0.0.1",
    roots: 1,
    branch: 1,
    country: "any",
    holdMinutes: 0.01,
    pacingMs: 0,
    tickMs: 5,
    resolveEndpoint: relay.resolve,
    bucketReader: async () => freshBucket(),
    log: () => {},
    ...extra,
  };
}

test("an explicit probe interval is honoured during the hold", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  // The first publish happens after the build, so the flag separates hold probes
  // from the build's own verification probes.
  const state = { holding: false };
  let heldProbes = 0;
  try {
    const result = await runSlot({
      ...slotOptions(relay, { probeIntervalMs: 25, holdMinutes: 0.02 }),
      probe: async (input): Promise<ProbeResult> => {
        if (state.holding) heldProbes += 1;
        return { kind: "ok", ip: input.ip, country: "US" };
      },
      report: () => {
        state.holding = true;
      },
    });

    assert.equal(result.reason, "hold-complete");
    // At 25 ms with a 1.2 s hold, each of the two exits is probed dozens of times.
    // Ten held-exit probes is a floor no reasonable CI machine can miss — five
    // sweeps of the two exits — and it is far more than the zero a 60-second
    // default would produce.
    assert.ok(
      heldProbes >= 10,
      `expected hold-time probes at the injected 25 ms cadence, saw ${heldProbes}`,
    );
  } finally {
    await relay.close();
  }
});

test("omitting the probe interval keeps the 60-second default", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const state = { holding: false };
  let heldProbes = 0;
  try {
    const result = await runSlot({
      ...slotOptions(relay, { holdMinutes: 0.01 }),
      probe: async (input): Promise<ProbeResult> => {
        if (state.holding) heldProbes += 1;
        return { kind: "ok", ip: input.ip, country: "US" };
      },
      report: () => {
        state.holding = true;
      },
    });

    assert.equal(result.reason, "hold-complete");
    assert.equal(
      heldProbes,
      0,
      "a 600 ms hold must not probe when the interval falls back to 60 s",
    );
  } finally {
    await relay.close();
  }
});

// ---------------------------------------------------------------------------
// Death detection is cadence-independent.
//
// The builder seam is used directly here: it is the same `probeHeld` the runner
// calls each interval, and it makes the one-failure/two-failure boundary exact
// rather than a race against the hold clock.
// ---------------------------------------------------------------------------

function makeBuilder(relay: FakeRelay, probe: (input: { ip: string }) => Promise<ProbeResult>) {
  return new TreeBuilder({
    email: EMAIL,
    password: PASSWORD,
    relayHost: "127.0.0.1",
    depth: 1,
    branch: 1,
    country: "any",
    pacingMs: 0,
    changeTimeoutMs: 2_000,
    concurrency: 3,
    ledger: new IpLedger(),
    changes: new ChangeLedger(10),
    probe,
    resolveEndpoint: relay.resolve,
  });
}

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

function p2pCandidate(host: string, port: number): ProxyCandidateRecord {
  return {
    key: `socks5:${host}:${port}`,
    source: "stormsia",
    exitSource: null,
    protocol: "socks5",
    host,
    port,
    username: "cadence-user",
    password: "cadence-pass",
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

function exitFillClient(records: ProxyCandidateRecord[]): {
  client: ExitFillCandidateClient;
  fetches: () => number;
} {
  let fetches = 0;
  return {
    fetches: () => fetches,
    client: {
      async fetchExitFillCandidates(): Promise<PoolProxyResponse> {
        fetches += 1;
        return { records: fetches === 1 ? records : [], cooling: [] };
      },
      async reportVerdicts(_verdicts: readonly ProxyVerdictReport[]) {},
    },
  };
}

const lookupUsConsumer: AsnLookup = async () => ({
  asn: 7922,
  prefix: "192.0.2.0/24",
  country: "US",
  name: "COMCAST-7922 - Comcast Cable Communications, LLC",
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(
  condition: () => boolean,
  timeoutMs = 2_000,
  stepMs = 5,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await sleep(stepMs);
  }
  return condition();
}

test("a P2P exit uses the same injected probe interval cadence as Tuxler exits", async () => {
  for (const probeIntervalMs of [25, undefined] as const) {
    const relay = await FakeRelay.start({
      changes: distinctChanges(12),
      changesUsed: 0,
      changesLimit: 10,
      tunnelHosts: TUNNELS,
    });
    const registry = new RecordingRegistry();
    const fake = exitFillClient([p2pCandidate("cadence.example.test", 26_001)]);
    let livenessProbes = 0;
    try {
      const result = await runSlot({
        ...slotOptions(relay, {
          holdMinutes: probeIntervalMs === undefined ? 0.01 : 0.02,
          ...(probeIntervalMs === undefined ? {} : { probeIntervalMs }),
          demandDrivenGrowth: true,
          branchFloor: 0,
          probe: async (input) => ({ kind: "ok", ip: input.ip, country: "US" }),
          registry,
          exitFillPool: fake.client,
          exitFillFeeds: [],
          exitFillEcho: async () => ({
            kind: "ok",
            ip: "198.51.100.88",
            country: "US",
          }),
          exitFillProbe: async () => {
            livenessProbes += 1;
            return { kind: "ok", ip: "198.51.100.88", country: "US" };
          },
          exitFillLookup: lookupUsConsumer,
        }),
        slot: "local",
      });
      assert.equal(result.reason, "hold-complete");
      if (probeIntervalMs === undefined) {
        assert.equal(
          livenessProbes,
          0,
          "a 600 ms hold must not probe P2P when the interval falls back to 60 s",
        );
      } else {
        assert.ok(
          livenessProbes >= 10,
          `expected held P2P probes at the injected 25 ms cadence, saw ${livenessProbes}`,
        );
      }
    } finally {
      await relay.close();
    }
  }
});

test("one definitive P2P probe failure stays live, a passing probe resets the streak and the second consecutive failure retires it", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 8,
    tunnelHosts: TUNNELS,
  });
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const fake = exitFillClient([p2pCandidate("streak.example.test", 26_101)]);
  const logs: string[] = [];
  const pending: Array<(result: ProbeResult) => void> = [];
  const livenessProbe: ExitFillEchoFn = () =>
    new Promise<ProbeResult>((resolve) => {
      pending.push(resolve);
    });
  let stopPromise: Promise<string> | null = null;
  const running = runSlot({
    ...slotOptions(relay, {
      holdMinutes: 0.1,
      probeIntervalMs: 15,
      heartbeatMs: 60_000,
      bucketReader: async () => ({ ...freshBucket(), changesLimit: 1 }),
      probe: async (input) => ({ kind: "ok", ip: input.ip, country: "US" }),
      registry,
      inbox,
      log: (line) => logs.push(line),
      exitFillPool: fake.client,
      exitFillFeeds: [],
      exitFillEcho: async () => ({
        kind: "ok",
        ip: "198.51.100.88",
        country: "US",
      }),
      exitFillProbe: livenessProbe,
      exitFillLookup: lookupUsConsumer,
    }),
    slot: "local",
  });
  const identity = "p2p:socks5:streak.example.test:26101";
  const p2pLogs = (): number =>
    logs.filter((line) => line.startsWith("p2p probe:")).length;
  const step = async (result: ProbeResult): Promise<void> => {
    const before = p2pLogs();
    const started = await waitUntil(() => pending.length > 0, 2_000);
    assert.equal(started, true, "a liveness probe started");
    const resolve = pending.shift()!;
    resolve(result);
    const logged = await waitUntil(() => p2pLogs() > before, 2_000);
    assert.equal(logged, true, "the liveness probe round completed");
  };
  try {
    const registered = await waitUntil(
      () =>
        registry.registered.some(
          (record) => record.source === "p2p-residential" && record.port === 26_101,
        ),
      3_000,
    );
    assert.equal(registered, true, "the P2P Exit registered");
    await step({ kind: "tunnel", detail: "first definitive failure" });
    assert.equal(
      (await registry.list()).some((record) => record.source === "p2p-residential"),
      true,
      "one definitive failure leaves the P2P Exit held",
    );
    assert.equal(
      registry.unregistered.some((entry) => entry.identity === identity),
      false,
    );
    await step({ kind: "ok", ip: "198.51.100.88", country: "US" });
    await step({ kind: "tunnel", detail: "failure after a pass" });
    assert.equal(
      registry.unregistered.some((entry) => entry.identity === identity),
      false,
      "a passing probe reset the failure streak",
    );
    await step({ kind: "tunnel", detail: "second consecutive failure" });
    const died = await waitUntil(
      () => registry.unregistered.some((entry) => entry.identity === identity),
      2_000,
    );
    assert.equal(died, true, "the second consecutive definitive failure retired the P2P Exit");
    const death = registry.unregistered.find((entry) => entry.identity === identity);
    assert.equal(death?.probeOk, false);
    assert.equal(death?.probeFailure, "second consecutive failure");
    assert.equal(fake.fetches(), 2, "the death started a P2P refill pass");
    stopPromise = inbox.push({
      id: "cmd-stop",
      action: "stop",
      slot: "local",
      arg: null,
      params: null,
      issuedAt: Date.now(),
      issuedBy: "ui",
      status: "queued",
      result: null,
    });
    const result = await running;
    assert.equal(await stopPromise, "stopped");
    assert.equal(result.reason, "stop-requested");
    assert.equal(result.changesSpent, 2, "P2P death and refill spent no Tuxler Changes");
  } finally {
    for (const resolve of pending.splice(0)) {
      resolve({ kind: "ok", ip: "198.51.100.88", country: "US" });
    }
    if (stopPromise === null) {
      stopPromise = inbox.push({
        id: "cmd-stop-fallback",
        action: "stop",
        slot: "local",
        arg: null,
        params: null,
        issuedAt: Date.now(),
        issuedBy: "ui",
        status: "queued",
        result: null,
      });
    }
    await stopPromise;
    await running;
    await relay.close();
  }
});

test("P2P death and refill in demand-driven mode spend zero Tuxler Changes", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const fake = exitFillClient([p2pCandidate("demand-p2p.example.test", 26_401)]);
  const reports: import("./pool/protocol.ts").RunnerReport[] = [];
  const poolState = { demand: 0, leasable: 0, leased: 0 };
  let stopPromise: Promise<string> | null = null;
  const originalUnregister = registry.unregister.bind(registry);
  registry.unregister = async (request) => {
    const result = await originalUnregister(request);
    if (
      request.identity === "p2p:socks5:demand-p2p.example.test:26401" &&
      request.probe?.probeFailure !== undefined
    ) {
      // The Pool snapshot after a P2P death now shows only the Tuxler supply:
      // demand exceeds it, but that death must not trigger a Tuxler purchase.
      poolState.demand = 2;
      poolState.leasable = 1;
      stopPromise = inbox.push({
        id: "cmd-stop-demand",
        action: "stop",
        slot: "local",
        arg: null,
        params: null,
        issuedAt: Date.now(),
        issuedBy: "ui",
        status: "queued",
        result: null,
      });
    }
    return result;
  };
  const pending: Array<(result: ProbeResult) => void> = [];
  const livenessProbe: ExitFillEchoFn = () =>
    new Promise<ProbeResult>((resolve) => {
      pending.push(resolve);
    });
  let p2pRegistered = false;
  const originalRegister = registry.register.bind(registry);
  registry.register = async (record, now) => {
    const result = await originalRegister(record, now);
    if (record.source === "p2p-residential" && result.status === "kept") {
      p2pRegistered = true;
    }
    return result;
  };
  const running = runSlot({
    ...slotOptions(relay, {
      roots: 1,
      branch: 0,
      branchFloor: 0,
      demandDrivenGrowth: true,
      holdMinutes: 0.1,
      probeIntervalMs: 15,
      heartbeatMs: 60_000,
      poolState,
      bucketReader: async () => ({ ...freshBucket(), changesLimit: 10 }),
      probe: async (input) => ({ kind: "ok", ip: input.ip, country: "US" }),
      registry,
      inbox,
      log: () => {},
      report: (report) => {
        reports.push(report);
        poolState.leasable = report.leasable;
        if (p2pRegistered) poolState.demand = 2;
      },
      exitFillPool: fake.client,
      exitFillFeeds: [],
      exitFillEcho: async () => ({
        kind: "ok",
        ip: "198.51.100.88",
        country: "US",
      }),
      exitFillProbe: livenessProbe,
      exitFillLookup: lookupUsConsumer,
    }),
    slot: "local",
  });
  try {
    const registered = await waitUntil(
      () => registry.registered.some((record) => record.source === "p2p-residential"),
      3_000,
    );
    assert.equal(registered, true, "the P2P Exit registered");
    const metDemand = await waitUntil(() => poolState.demand === 2, 2_000);
    assert.equal(metDemand, true, "demand is met by Tuxler plus the P2P Exit");
    await waitUntil(() => pending.length > 0, 2_000);
    pending.shift()!({ kind: "tunnel", detail: "first failure" });
    await waitUntil(() => pending.length > 0, 2_000);
    pending.shift()!({ kind: "tunnel", detail: "second failure" });
    const died = await waitUntil(
      () =>
        registry.unregistered.some(
          (entry) =>
            entry.identity === "p2p:socks5:demand-p2p.example.test:26401" &&
            entry.probeFailure !== undefined,
        ),
      2_000,
    );
    assert.equal(died, true, "the P2P Exit retired");
    const result = await running;
    if (stopPromise !== null) assert.equal(await stopPromise, "stopped");
    assert.equal(relay.stats().changeRequests, 1, "only the build Root spent a Tuxler Change");
    assert.equal(result.changesSpent, 1);
    const holding = reports.filter((report) => report.phase === "holding");
    assert.ok(holding.length > 0);
    assert.equal(
      holding.every(
        (report) =>
          report.changesSpent === 1 &&
          report.allowance === 9 &&
          JSON.stringify(report.bucketDays) === JSON.stringify(holding[0]!.bucketDays),
      ),
      true,
      "P2P death and refill left Allowance, spent buckets and bucketDays unchanged",
    );
  } finally {
    for (const resolve of pending.splice(0)) {
      resolve({ kind: "ok", ip: "198.51.100.88", country: "US" });
    }
    if (stopPromise === null) {
      stopPromise = inbox.push({
        id: "cmd-stop-demand-final",
        action: "stop",
        slot: "local",
        arg: null,
        params: null,
        issuedAt: Date.now(),
        issuedBy: "ui",
        status: "queued",
        result: null,
      });
    }
    await stopPromise;
    await running;
    await relay.close();
  }
});

test("all-timeout outage rounds and endpoint failures never retire a P2P Exit", async () => {
  for (const kind of ["endpoint", "timeout"] as const) {
    const relay = await FakeRelay.start({
      changes: distinctChanges(12),
      changesUsed: 0,
      changesLimit: 10,
      tunnelHosts: TUNNELS,
    });
    const registry = new RecordingRegistry();
    const fake = exitFillClient([p2pCandidate(`outage-${kind}.example.test`, 26_201)]);
    const logs: string[] = [];
    try {
      const result = await runSlot({
        ...slotOptions(relay, {
          holdMinutes: 0.01,
          probeIntervalMs: 15,
          heartbeatMs: 60_000,
          demandDrivenGrowth: true,
          branchFloor: 0,
          probe: async (input) => ({ kind: "ok", ip: input.ip, country: "US" }),
          registry,
          log: (line) => logs.push(line),
          exitFillPool: fake.client,
          exitFillFeeds: [],
          exitFillEcho: async () => ({
            kind: "ok",
            ip: "198.51.100.89",
            country: "US",
          }),
          exitFillProbe: async () => ({ kind, detail: `${kind} round` }),
          exitFillLookup: lookupUsConsumer,
        }),
        slot: "local",
      });
      assert.equal(result.reason, "hold-complete");
      assert.equal(fake.fetches(), 1, `${kind}: no refill pass was requested`);
      assert.equal(
        registry.unregistered.some((entry) => entry.probeFailure !== undefined),
        false,
        `${kind}: no P2P Exit was retired`,
      );
      assert.ok(
        logs.some((line) => line.startsWith("p2p probe:")),
        `${kind}: liveness rounds ran`,
      );
    } finally {
      await relay.close();
    }
  }
});

test("a P2P timeout outside an all-outage round counts and retires on the second round", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const registry = new RecordingRegistry();
  const fake = exitFillClient([
    p2pCandidate("timeout-a.example.test", 26_301),
    p2pCandidate("timeout-b.example.test", 26_302),
  ]);
  let stopPromise: Promise<string> | null = null;
  const inbox = new CommandInbox();
  const running = runSlot({
    ...slotOptions(relay, {
      holdMinutes: 0.1,
      probeIntervalMs: 15,
      heartbeatMs: 60_000,
      bucketReader: async () => ({ ...freshBucket(), changesLimit: 1 }),
      probe: async (input) => ({ kind: "ok", ip: input.ip, country: "US" }),
      registry,
      inbox,
      exitFillPool: fake.client,
      exitFillFeeds: [],
      exitFillEcho: async ({ proxy }) => ({
        kind: "ok",
        ip: proxy.port === 26_301 ? "198.51.100.91" : "198.51.100.92",
        country: "US",
      }),
      exitFillProbe: async ({ proxy }) =>
        proxy.port === 26_301
          ? { kind: "ok", ip: "198.51.100.91", country: "US" }
          : { kind: "timeout", detail: "single timeout" },
      exitFillLookup: lookupUsConsumer,
    }),
    slot: "local",
  });
  try {
    const timedOutRegistered = await waitUntil(
      () =>
        registry.registered.some(
          (record) => record.source === "p2p-residential" && record.port === 26_301,
        ) &&
        registry.registered.some(
          (record) => record.source === "p2p-residential" && record.port === 26_302,
        ),
      3_000,
    );
    assert.equal(timedOutRegistered, true, "both P2P Exits registered");
    const died = await waitUntil(
      () =>
        registry.unregistered.some(
          (entry) => entry.identity === "p2p:socks5:timeout-b.example.test:26302",
        ),
      2_000,
    );
    assert.equal(died, true, "the second timeout outside an outage round retired it");
    assert.equal(
      registry.unregistered.some(
        (entry) => entry.identity === "p2p:socks5:timeout-a.example.test:26301",
      ),
      false,
      "the passing P2P Exit stayed held",
    );
    stopPromise = inbox.push({
      id: "cmd-stop-timeout",
      action: "stop",
      slot: "local",
      arg: null,
      params: null,
      issuedAt: Date.now(),
      issuedBy: "ui",
      status: "queued",
      result: null,
    });
    await running;
    assert.equal(await stopPromise, "stopped");
  } finally {
    if (stopPromise === null) {
      stopPromise = inbox.push({
        id: "cmd-stop-timeout-fallback",
        action: "stop",
        slot: "local",
        arg: null,
        params: null,
        issuedAt: Date.now(),
        issuedBy: "ui",
        status: "queued",
        result: null,
      });
    }
    await stopPromise;
    await running;
    await relay.close();
  }
});

test("one definitive probe failure does not retire an exit; the second does", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const failing = new Set<string>();
  const builder = makeBuilder(relay, async (input) => {
    if (failing.has(input.ip)) {
      return { kind: "tunnel", detail: `held exit ${input.ip} is gone` };
    }
    return { kind: "ok", ip: input.ip, country: "US" };
  });
  try {
    const report: TreeReport = await builder.build();
    const child = report.exits.find((exit) => exit.depth === 1);
    assert.ok(child !== undefined, "the build must hold one child to probe");
    failing.add(child.ip);

    const first = await builder.probeHeld();
    assert.equal(first.removed.length, 0, "one definitive failure is not a death");
    assert.equal(
      builder.tree.find((node) => node.id === child.id)!.probeFailures,
      1,
      "the first failure starts the streak",
    );
    assert.ok(
      builder.snapshot().exits.some((exit) => exit.ip === child.ip),
      "the exit is still held after one failure",
    );

    const second = await builder.probeHeld();
    assert.equal(second.removed.length, 1, "the second consecutive failure retires it");
    assert.deepEqual(second.removed[0], { ip: child.ip, port: child.port });
    assert.equal(
      builder.snapshot().exits.some((exit) => exit.ip === child.ip),
      false,
      "the retired address leaves the forest",
    );
    assert.equal(
      builder.tree.find((node) => node.id === child.id)!.probeFailures,
      2,
      "the death is recorded as two failures, not one",
    );
  } finally {
    builder.stop();
    await relay.close();
  }
});
