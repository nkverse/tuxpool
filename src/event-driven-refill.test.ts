/**
 * Event-driven refill and publish (ticket 04).
 *
 * The 30-second probe sweep, heartbeat, and hold tick remain only as
 * backstops. When a tree reports an exit ready or definitively dead, the
 * runner settles/unregisters and publishes in that same turn, and a death
 * runs a refill decision immediately instead of waiting for a cadence.
 *
 * Every test drives the production `runSlot` seam with a fake relay, an
 * injected probe, an injected bucket reader, and a recording registry.
 * Cadence knobs are set far beyond the hold wherever a cadence must not be
 * what makes the assertion pass, so a pass proves the event — not a timer —
 * did the work. No live host is contacted.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { BucketState } from "./bucket.ts";
import { CommandInbox } from "./pool/command-inbox.ts";
import type { CommandRecord, RunnerReport } from "./pool/protocol.ts";
import {
  MemoryRegistry,
  type ExitRecord,
  type PoolRegistry,
  type RegisterResult,
} from "./pool/registry.ts";
import { runSlot, type SlotOptions } from "./runner.ts";
import { FakeRelay, type FakeChange } from "./tuxler/fake-relay.ts";

const EMAIL = "operator@example.test";
const PASSWORD = "correct-horse-battery";

/** A child session reaches the fake relay through its parent's exit. */
const TUNNELS = {
  "server1.ipsharkk.com": "forward" as const,
  "127.0.0.1": "forward" as const,
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function distinctChanges(count: number): FakeChange[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: "changed" as const,
    ip: `198.51.100.${10 + index}`,
  }));
}

function controlCommand(
  action: "stop" | "rotate",
  arg: string | null = null,
): CommandRecord {
  return {
    id: `cmd-${action}`,
    action,
    slot: "local",
    arg,
    params: null,
    issuedAt: Date.now(),
    issuedBy: "ui",
    status: "queued",
    result: null,
  };
}

const freshBucket = (changesLimit = 10): BucketState => ({
  clientIp: "203.0.113.9",
  changesUsed: 0,
  changesLimit,
  premium: false,
  resetAt: null,
  tier: "free",
});

/** A registry that remembers every call, so ordering and timing are observable. */
class RecordingRegistry implements PoolRegistry {
  private readonly inner = new MemoryRegistry();
  readonly registered: ExitRecord[] = [];
  readonly unregistered: Array<{ ip: string; port: number; slot: string; at: number }> = [];
  heartbeatCalls = 0;

  async register(record: ExitRecord, now?: number): Promise<RegisterResult> {
    this.registered.push(record);
    return this.inner.register(record, now);
  }

  async heartbeat(slot: string, now?: number): Promise<void> {
    this.heartbeatCalls += 1;
    return this.inner.heartbeat(slot, now);
  }

  async prune(ttlMs: number, now?: number): Promise<ExitRecord[]> {
    return this.inner.prune(ttlMs, now);
  }

  async unregister(ip: string, port: number, slot: string): Promise<boolean> {
    this.unregistered.push({ ip, port, slot, at: Date.now() });
    return this.inner.unregister(ip, port, slot);
  }

  async list(): Promise<ExitRecord[]> {
    return this.inner.list();
  }
}

async function waitUntil(
  condition: () => boolean,
  timeoutMs = 3_000,
  stepMs = 5,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await sleep(stepMs);
  }
  return condition();
}

function slotOptions(relay: FakeRelay, extra: Partial<SlotOptions> = {}): SlotOptions {
  return {
    email: EMAIL,
    password: PASSWORD,
    relayHost: "127.0.0.1",
    roots: 1,
    branch: 2,
    country: "any",
    holdMinutes: 0.01,
    pacingMs: 0,
    tickMs: 5,
    rotateBelow: 0,
    resolveEndpoint: relay.resolve,
    bucketReader: async () => freshBucket(),
    log: () => {},
    ...extra,
  };
}

test("an exit-ready event settles the exit before its tree finishes building", async () => {
  // Two Changes on the Root Bucket: the two build Children, no growth.
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 8,
    tunnelHosts: TUNNELS,
  });
  const registry = new RecordingRegistry();
  // The second child's probe is gated: while it is blocked the tree cannot
  // complete, so anything registered in that window settled on the ready
  // event, not on a cadence or at tree completion.
  let releaseGate = (): void => {};
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const probedIps = new Map<string, string>();
  const slot = runSlot({
    ...slotOptions(relay),
    registry,
    slot: "local",
    probe: async (input) => {
      probedIps.set(input.node, input.ip);
      if (input.node === "root/1") await gate;
      return { kind: "ok", ip: input.ip, country: "US" };
    },
  });
  try {
    const firstChildIp = (): string | undefined => probedIps.get("root/0");
    const settled = await waitUntil(() =>
      registry.registered.some(
        (record) => record.slot === "local" && record.depth === 1 && record.ip === firstChildIp(),
      ),
    );
    assert.ok(
      settled,
      "the first ready child is registered while its sibling's probe is still gated",
    );
  } finally {
    releaseGate();
    await slot;
    await relay.close();
  }
});

test("a shadowed ready exit during the build triggers a refill before the build completes", async () => {
  // Home bucket pays for exactly the two build Roots; each Root bucket pays
  // for its two build Children plus one replacement. Root 0's first Child
  // (.11) is shadowed by an older live record, so its ready reaction drops
  // it mid-build and requests a refill. With a one-purchase pass budget the
  // refill buys the replacement Child (.13) before Root 1 builds: Root 1's
  // first Child probe (.15) must already see the refill's building reports
  // on top of Root 0's, not Root 0's alone.
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 7,
    tunnelHosts: TUNNELS,
  });
  const registry = new RecordingRegistry();
  const reports: RunnerReport[] = [];
  let buildingReportsAtProbe15: number | null = null;
  try {
    await registry.register({
      ip: "198.51.100.11",
      port: 40_000,
      country: "US",
      city: null,
      slot: "other",
      bucket: null,
      live: true,
      firstSeen: Date.now() - 60_000,
      lastSeen: Date.now(),
    } as never);
    const result = await runSlot({
      ...slotOptions(relay, {
        roots: 2,
        branch: 2,
        refillBudget: 1,
        bucketReader: async () => freshBucket(2),
        probeIntervalMs: 60_000,
        heartbeatMs: 60_000,
      }),
      registry,
      slot: "local",
      probe: async (input) => {
        if (input.ip === "198.51.100.15" && buildingReportsAtProbe15 === null) {
          buildingReportsAtProbe15 = reports.filter(
            (report) => report.phase === "building",
          ).length;
        }
        return { kind: "ok", ip: input.ip, country: "US" };
      },
      report: (report) => {
        reports.push(report);
      },
    });
    assert.equal(result.reason, "hold-complete");
    assert.ok(
      (buildingReportsAtProbe15 ?? 0) >= 2,
      "the refill bought and published between Root 0 and Root 1",
    );
    assert.equal(relay.stats().changeRequests, 7);
  } finally {
    await relay.close();
  }
});

test("a definitive exit death publishes in the same turn, with no heartbeat advancing", async () => {
  // Two Changes on the Root Bucket: the two build Children. One home Change:
  // the build Root. After the build neither bucket can pay, so the refill
  // decision this death triggers must buy nothing.
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 8,
    tunnelHosts: TUNNELS,
  });
  const registry = new RecordingRegistry();
  const state = { holding: false };
  const reports: Array<{ at: number; report: RunnerReport }> = [];
  try {
    const result = await runSlot({
      ...slotOptions(relay, {
        bucketReader: async () => freshBucket(1),
        // Detection sweeps stay quick; the heartbeat must never fire in this
        // hold, so only the death event can publish the hole.
        probeIntervalMs: 25,
        heartbeatMs: 60_000,
        holdMinutes: 0.04,
      }),
      registry,
      slot: "local",
      probe: async (input) => {
        if (state.holding && input.ip === "198.51.100.11") {
          return { kind: "tunnel", detail: "held exit 198.51.100.11 is gone" };
        }
        return { kind: "ok", ip: input.ip, country: "US" };
      },
      report: (report) => {
        reports.push({ at: Date.now(), report });
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(result.reason, "hold-complete");
    assert.equal(
      relay.stats().changeRequests,
      3,
      "the refill decision ran in the death turn and bought nothing: both buckets are spent",
    );
    assert.ok(
      registry.unregistered.some((entry) => entry.ip === "198.51.100.11"),
      "the dead child left the registry",
    );

    const holding = reports.filter((entry) => entry.report.phase === "holding");
    const holdStartedAt = holding[0]!.at;
    const deathPublish = holding.find(
      (entry) => entry.report.leasable === 2 && entry.at < holdStartedAt + 1_500,
    );
    assert.ok(
      deathPublish !== undefined,
      "a holding report shows the hole (2 leasable) long before the final report, " +
        "with the 60 s heartbeat never advancing",
    );
  } finally {
    await relay.close();
  }
});

test("a single transient probe failure does not kill an exit", async () => {
  // Same spent buckets as the death test: a mistaken retirement could not be
  // bought back, so a wrong kill is visible as a hole and an unregister.
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 8,
    tunnelHosts: TUNNELS,
  });
  const registry = new RecordingRegistry();
  const state = { holding: false };
  const failedOnce = new Set<string>();
  const reports: RunnerReport[] = [];
  try {
    const result = await runSlot({
      ...slotOptions(relay, {
        bucketReader: async () => freshBucket(1),
        probeIntervalMs: 25,
        heartbeatMs: 60_000,
        holdMinutes: 0.04,
      }),
      registry,
      slot: "local",
      probe: async (input) => {
        if (state.holding && input.ip === "198.51.100.11" && !failedOnce.has(input.ip)) {
          failedOnce.add(input.ip);
          return { kind: "tunnel", detail: "one transient failure" };
        }
        return { kind: "ok", ip: input.ip, country: "US" };
      },
      report: (report) => {
        reports.push(report);
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(result.reason, "hold-complete");
    assert.equal(
      relay.stats().changeRequests,
      3,
      "no replacement was bought for a one-failure streak",
    );
    // The slot's final release unregisters every held exit just before
    // returning; a death unregister would land seconds earlier, mid-hold.
    const endedAt = Date.now();
    assert.ok(
      registry.unregistered
        .filter((entry) => entry.ip === "198.51.100.11")
        .every((entry) => entry.at >= endedAt - 200),
      "one definitive failure never unregisters the exit during the hold",
    );
    assert.ok(
      reports
        .filter((report) => report.phase === "holding")
        .every((report) => report.leasable === 3),
      "no holding report ever shows a hole for the transient failure",
    );
  } finally {
    await relay.close();
  }
});

test("with no exit events in the hold, the heartbeat backstop still reconciles", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 8,
    tunnelHosts: TUNNELS,
  });
  const registry = new RecordingRegistry();
  const reports: RunnerReport[] = [];
  try {
    const result = await runSlot({
      ...slotOptions(relay, {
        // The probe sweep never fires in this hold; only the heartbeat
        // backstop can settle and publish after the hold starts.
        probeIntervalMs: 60_000,
        heartbeatMs: 25,
        holdMinutes: 0.04,
      }),
      registry,
      slot: "local",
      probe: async (input) => ({ kind: "ok" as const, ip: input.ip, country: "US" }),
      report: (report) => {
        reports.push(report);
      },
    });

    assert.equal(result.reason, "hold-complete");
    assert.ok(
      registry.heartbeatCalls >= 2,
      `the backstop heartbeat ran during the hold (saw ${registry.heartbeatCalls})`,
    );
    assert.ok(
      reports.filter((report) => report.phase === "holding").length >= 3,
      "the backstop heartbeat published holding reports after the hold-start report",
    );
  } finally {
    await relay.close();
  }
});

test("a command landing in the inbox wakes the hold loop without the tick advancing", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 9,
    tunnelHosts: TUNNELS,
  });
  const inbox = new CommandInbox();
  let scheduled = false;
  let pushedAt = 0;
  const slotPromise = runSlot({
    ...slotOptions(relay, {
      branch: 1,
      bucketReader: async () => freshBucket(1),
      // The tick is far beyond the hold: only the inbox wake can apply the
      // stop before the hold would end on its own.
      tickMs: 4_000,
      probeIntervalMs: 60_000,
      heartbeatMs: 60_000,
      holdMinutes: 0.05,
    }),
    inbox,
    slot: "local",
    probe: async (input) => ({ kind: "ok" as const, ip: input.ip, country: "US" }),
    report: (report) => {
      if (report.phase === "holding" && !scheduled) {
        scheduled = true;
        setTimeout(() => {
          pushedAt = Date.now();
          void inbox.push(controlCommand("stop"));
        }, 150);
      }
    },
  });
  try {
    const result = await Promise.race([
      slotPromise,
      sleep(2_500).then(() => null),
    ]);
    assert.ok(result !== null, "the slot ended within 2.5 s of the stop landing");
    assert.equal(result.reason, "stop-requested");
    assert.ok(
      Date.now() - pushedAt < 2_000,
      "the stop applied in the turn it landed, not at the 4 s tick",
    );
  } finally {
    await slotPromise;
    await relay.close();
  }
});

test("a rotated exit-ready publishes in the same turn, with no heartbeat advancing", async () => {
  // Three Changes on the Root Bucket: two build Children and the replacement.
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 7,
    tunnelHosts: TUNNELS,
  });
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const reports: RunnerReport[] = [];
  let scheduled = false;
  let ackPromise: Promise<string> | null = null;
  const slotPromise = runSlot({
    ...slotOptions(relay, {
      bucketReader: async () => freshBucket(1),
      probeIntervalMs: 60_000,
      heartbeatMs: 60_000,
      holdMinutes: 0.05,
    }),
    registry,
    inbox,
    slot: "local",
    probe: async (input) => ({ kind: "ok" as const, ip: input.ip, country: "US" }),
    report: (report) => {
      reports.push(report);
      if (report.phase === "holding" && !scheduled) {
        scheduled = true;
        setTimeout(() => {
          ackPromise = inbox.push(controlCommand("rotate", "198.51.100.11"));
        }, 150);
      }
    },
  });
  try {
    const published = await waitUntil(
      () => reports.filter((report) => report.phase === "holding").length >= 2,
      1_500,
    );
    assert.ok(ackPromise !== null, "the rotate command was pushed during the hold");
    assert.equal(await ackPromise, "replaced 198.51.100.11");
    assert.ok(
      published,
      "a second holding report published the rotation before any cadence advanced",
    );
    assert.equal(relay.stats().changeRequests, 4, "the replacement child was bought once");
    assert.ok(
      registry.registered.some((record) => record.ip === "198.51.100.13" && record.depth === 1),
      "the replacement child registered with a new IP",
    );
    await slotPromise;
  } finally {
    await slotPromise;
    await relay.close();
  }
});
