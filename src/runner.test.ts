/**
 * The runner's change accounting: a root exit's bucket is its own.
 *
 * A slot's home bucket pays for roots. The children of a root are metered on that
 * root's egress address (docs/measurements.md §2), so `roots × branch` leasable
 * exits cost `roots` home changes. Sharing one home allowance with the children
 * was the bug these tests pin: `roots: 10, branch: 5` stopped at ten changes.
 *
 * This file takes about a minute end to end: most cases hold a Slot for a
 * fraction of a minute of real time (`holdMinutes` 0.005-0.1) while refill and
 * cooldown choreography plays out over real loopback sockets, and several
 * cases assert on real elapsed time. The holds are the behaviour under test,
 * so they stay real-time; the suite's per-file `--test-timeout` in
 * `package.json` is 180 s to leave margin over that runtime.
 */
import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";

import { BucketUnreadableError, type BucketState } from "./bucket.ts";
import { CommandInbox } from "./pool/command-inbox.ts";
import type { CommandRecord, RunnerReport } from "./pool/protocol.ts";
import {
  MemoryRegistry,
  type ExitRecord,
  type PoolRegistry,
  type RegisterResult,
  type UnregisterRequest,
} from "./pool/registry.ts";
import {
  MAX_BRANCH,
  MAX_ROOTS,
  runSlot,
  type PoolState,
  type SlotOptions,
} from "./runner.ts";
import {
  ChangeLedger,
  TreeBuilder,
  type ProbeResult,
  type TreeReport,
} from "./tree.ts";
import { IpLedger } from "./ip-ledger.ts";
import { SupplyTracker } from "./supply.ts";
import { FakeRelay, type FakeChange } from "./tuxler/fake-relay.ts";
import { TuxlerSessionError } from "./tuxler/control.ts";

const EMAIL = "operator@example.test";
const PASSWORD = "correct-horse-battery";

/** These tests are about accounting, so every exit is pre-verified without a network probe. */
const probeOk = async (input: { ip: string }): Promise<ProbeResult> => ({
  kind: "ok",
  ip: input.ip,
  country: "US",
});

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

function makeBuilder(
  relay: FakeRelay,
  changes: ChangeLedger,
  ledger: IpLedger,
  branch: number,
  supply?: SupplyTracker,
): TreeBuilder {
  return new TreeBuilder({
    email: EMAIL,
    password: PASSWORD,
    relayHost: "server1.ipsharkk.com",
    depth: 1,
    branch,
    country: "any",
    pacingMs: 0,
    changeTimeoutMs: 2_000,
    concurrency: 3,
    ledger,
    changes,
    probe: probeOk,
    resolveEndpoint: relay.resolve,
    ...(supply === undefined ? {} : { supply }),
  });
}

test("each root exit buys its own children, not the home bucket", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(60),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const ledger = new IpLedger();
  const changes = new ChangeLedger(10);
  const builders: TreeBuilder[] = [];
  try {
    for (let root = 0; root < 10; root += 1) {
      const builder = makeBuilder(relay, changes, ledger, 5);
      builders.push(builder);
      const report = await builder.build();
      assert.equal(report.ready, 6, `root ${root}: one root and five children`);
      assert.equal(report.leaves, 5, `root ${root}: five childless exits`);
      assert.equal(report.leasable, 6, `root ${root}: the root and five children are leasable`);
      assert.equal(report.changesSpent, 6, `root ${root}: one root + five child changes`);
    }

    // The old accounting stopped at ten changes instead of sixty.
    assert.equal(relay.stats().changeRequests, 60);
    assert.equal(changes.homeRemaining, 0);
    assert.equal(changes.spent, 60);
    // Ten roots spent their ten home changes; each exit has five of its ten left.
    assert.equal(changes.remaining, 50);
  } finally {
    for (const builder of builders) builder.stop();
    await relay.close();
  }
});

test("the home bucket pays only for roots; each root's bucket pays its children", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(18),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const ledger = new IpLedger();
  const changes = new ChangeLedger(10);
  const builders: TreeBuilder[] = [];
  const reports: TreeReport[] = [];
  try {
    for (let root = 0; root < 3; root += 1) {
      const builder = makeBuilder(relay, changes, ledger, 5);
      builders.push(builder);
      reports.push(await builder.build());
    }

    assert.equal(relay.stats().changeRequests, 18);
    assert.equal(
      reports.reduce((total, report) => total + report.leasable, 0),
      18,
    );
    assert.equal(changes.homeRemaining, 7);
    // Home 7 + three exit buckets at 5 each. The children never touched home.
    assert.equal(changes.remaining, 22);
  } finally {
    for (const builder of builders) builder.stop();
    await relay.close();
  }
});

test("an exhausted parent bucket marks its remaining children and leaves home alone", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    // The exit already spent eight of its own ten before this tree used it.
    viaExitChangesUsed: 8,
    tunnelHosts: TUNNELS,
  });
  const ledger = new IpLedger();
  const changes = new ChangeLedger(10);
  const builder = makeBuilder(relay, changes, ledger, 5);
  try {
    const report = await builder.build();

    const ready = builder.tree.filter((node) => node.status === "ready");
    const dead = builder.tree.filter((node) => node.status === "dead");
    assert.equal(report.leasable, 3, "the root is leasable beside its two children");
    assert.equal(ready.length, 3, "exactly the root and its two children are ready");
    assert.equal(relay.stats().changeRequests, 3, "one root change and two children");
    // The other three Children found the Bucket spent and bought nothing. Which of
    // them hit the zero gate (`budget-exhausted`) and which saw the tracker already
    // exhausted (`supply-exhausted`) depends on scheduling, so the observable fact
    // is a spent-Bucket reason and no Change, not a count of one string.
    assert.equal(dead.length, 3, "the other three children are dead");
    const spentReasons = new Set(["budget-exhausted", "supply-exhausted"]);
    for (const node of dead) {
      assert.ok(
        node.lastError !== null && spentReasons.has(node.lastError),
        `${node.id} stops with a spent-Bucket reason, got ${node.lastError}`,
      );
    }
    assert.equal(changes.homeRemaining, 9, "only the root touched home");
    assert.equal(changes.remaining, 9);
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("an unmetered account reports no allowance figure at all", () => {
  const changes = new ChangeLedger(null);

  // An unmetered Bucket reserves nothing; the metered reply still commits a spend.
  assert.equal(changes.reserve(null), true);
  changes.commit(null);

  assert.equal(changes.spent, 1);
  assert.equal(changes.remaining, null);
});

const idleBucket = (): BucketState => ({
  clientIp: "203.0.113.9",
  changesUsed: 0,
  changesLimit: 10,
  premium: false,
  resetAt: null,
  tier: "free",
});

/** A registry that remembers every call, so unregister is observable after the slot ends. */
class RecordingRegistry implements PoolRegistry {
  private readonly inner = new MemoryRegistry();
  readonly registered: ExitRecord[] = [];
  readonly unregistered: Array<{ ip: string; port: number; slot: string }> = [];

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
    this.unregistered.push({ ip: request.ip, port: request.port, slot: request.slot });
    return this.inner.unregister(request);
  }

  async list(): Promise<ExitRecord[]> {
    return this.inner.list();
  }
}

/** One root with two children: the shape these registry tests need. */
function slotOptions(relay: FakeRelay, extra: Partial<SlotOptions> = {}): SlotOptions {
  return {
    email: EMAIL,
    password: PASSWORD,
    relayHost: "127.0.0.1",
    roots: 1,
    branch: 2,
    country: "any",
    holdMinutes: 0,
    pacingMs: 0,
    resolveEndpoint: relay.resolve,
    probe: probeOk,
    bucketReader: async () => idleBucket(),
    log: () => {},
    ...extra,
  };
}

test("bucket-day counters attribute changes and acquisitions per bucket and day window", async () => {
  const lines: string[] = [];
  const reports: RunnerReport[] = [];
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 8,
    resetAt: "2026-11-26T08:26:00-05:00",
    tunnelHosts: TUNNELS,
  });
  try {
    const result = await runSlot({
      ...slotOptions(relay, {
        bucketReader: async () => ({
          ...idleBucket(),
          changesLimit: 10,
          resetAt: "2026-11-25T13:26:00.000Z",
        }),
        log: (line) => lines.push(line),
      }),
      report: (report) => reports.push(report),
    });

    assert.equal(result.reason, "hold-complete");
    assert.equal(relay.stats().changeRequests, 3, "one root and two children, unchanged");
    assert.deepEqual(result.bucketDays, [
      {
        bucket: "198.51.100.10",
        day: "2026-11-26",
        changesSpent: 2,
        exitsAcquired: 2,
      },
      {
        bucket: "203.0.113.9",
        day: "2026-11-25",
        changesSpent: 1,
        exitsAcquired: 1,
      },
    ]);

    const logged = lines
      .filter((line) => line.startsWith("bucket-day: "))
      .map((line) => JSON.parse(line.slice("bucket-day: ".length)) as unknown);
    assert.deepEqual(logged, result.bucketDays, "each bucket-day is logged with attribution");
    assert.deepEqual(
      reports.at(-1)?.bucketDays,
      result.bucketDays,
      "the runner report carries the same counters",
    );
  } finally {
    await relay.close();
  }
});

function rotateCommand(arg: string): CommandRecord {
  return {
    id: `cmd-${arg}`,
    action: "rotate",
    slot: "local",
    arg,
    params: null,
    issuedAt: Date.now(),
    issuedBy: "ui",
    status: "queued",
    result: null,
  };
}

test("a hosting-banned bucket stops the slot without recycling or spending a change", async () => {
  const relay = await FakeRelay.start({ changes: distinctChanges(3), tunnelHosts: TUNNELS });
  try {
    const result = await runSlot({
      ...slotOptions(relay, {
        bucketReader: async () => {
          throw new TuxlerSessionError(
            "hosting-banned",
            "the relay marked this egress IP as hosting (BANNED_IP_HOSTING); exit traffic is blocked",
          );
        },
      }),
    });
    assert.equal(result.recycle, false);
    assert.equal(result.reason, "hosting-banned");
    assert.equal(result.changesSpent, 0);
    assert.equal(result.leasable, 0);
    assert.equal(relay.stats().changeRequests, 0, "no relay session or change is started");
  } finally {
    await relay.close();
  }
});

test("a partially spent bucket is refused when the relaxation flag is off", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(2),
    changesUsed: 3,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  try {
    const result = await runSlot(
      slotOptions(relay, {
        roots: 1,
        branch: 1,
        bucketReader: async () => ({ ...idleBucket(), changesUsed: 3, changesLimit: 10 }),
      }),
    );
    assert.equal(result.recycle, true);
    assert.equal(result.reason, "egress-ip-reused");
    assert.equal(result.leasable, 0);
    assert.equal(result.changesSpent, 0);
    assert.equal(relay.stats().changeRequests, 0, "the untouched-only gate refuses before any purchase");
  } finally {
    await relay.close();
  }
});

test("a pre-spent bucket starts with the relaxation flag on and spends only its remaining allowance", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 8,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  try {
    const result = await runSlot(
      slotOptions(relay, {
        roots: 3,
        branch: 1,
        allowPartiallySpentBucket: true,
        bucketReader: async () => ({ ...idleBucket(), changesUsed: 8, changesLimit: 10 }),
      }),
    );
    // 8 of 10 already spent: only the remaining 2 home changes may buy roots,
    // even though the slot asked for 3. Each bought root still builds its Child
    // on the exit's own bucket.
    assert.equal(result.leasable, 4, "two root trees are leasable on the reused bucket");
    assert.equal(result.reason, "budget-exhausted", "the third Root was refused by the remaining allowance");
    assert.equal(result.recycle, true);
    assert.equal(relay.stats().changeRequests, 4, "two home roots and their two Children");
    assert.equal(result.changesSpent, 4);
  } finally {
    await relay.close();
  }
});

test("the relaxation flag still refuses zero remaining, unknown used or limit, and unreadable buckets", async () => {
  const refusals: BucketState[] = [
    { ...idleBucket(), changesUsed: 10, changesLimit: 10 },
    { ...idleBucket(), changesUsed: 11, changesLimit: 10 },
    { ...idleBucket(), changesUsed: null, changesLimit: 10 },
    { ...idleBucket(), changesUsed: null, changesLimit: null },
    { ...idleBucket(), changesUsed: 3, changesLimit: null },
    { ...idleBucket(), changesUsed: 3, changesLimit: -1 },
  ];
  for (const bucket of refusals) {
    const result = await runSlot({
      email: EMAIL,
      password: PASSWORD,
      roots: 1,
      branch: 1,
      country: "any",
      holdMinutes: 0,
      allowPartiallySpentBucket: true,
      bucketReader: async () => bucket,
      log: () => {},
    });
    assert.equal(result.recycle, true, `used=${bucket.changesUsed} limit=${bucket.changesLimit} recycles`);
    assert.equal(result.reason, "egress-ip-reused", `used=${bucket.changesUsed} limit=${bucket.changesLimit}`);
    assert.equal(result.leasable, 0);
    assert.equal(result.changesSpent, 0);
  }
  const unreadable = await runSlot({
    email: EMAIL,
    password: PASSWORD,
    roots: 1,
    branch: 1,
    country: "any",
    holdMinutes: 0,
    allowPartiallySpentBucket: true,
    bucketReader: async () => {
      throw new BucketUnreadableError("the relay reported no bucket");
    },
    log: () => {},
  });
  assert.equal(unreadable.recycle, true);
  assert.equal(unreadable.reason, "bucket-unreadable");
  assert.equal(unreadable.leasable, 0);
  assert.equal(unreadable.changesSpent, 0);
});

test("a hosting ban during the build stops the slot after one root", async () => {
  const relay = await FakeRelay.start({
    hostingBan: true,
    changes: [{ kind: "silent" }],
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  try {
    const result = await runSlot(slotOptions(relay, { roots: 3, branch: 2 }));
    assert.equal(result.recycle, false);
    assert.equal(result.reason, "hosting-banned");
    assert.equal(result.changesSpent, 0);
    assert.equal(result.leasable, 0);
    assert.equal(relay.stats().loginAttempts, 1, "a banned root does not start another root");
  } finally {
    await relay.close();
  }
});

test("a shadowed build root is replaced by a fresh Root tree instead of ending build-failed", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    // Each Root Bucket has exactly the two Changes its Children need, so the
    // replacement tree is all that can be bought: no growth muddies the count.
    viaExitChangesUsed: 8,
    tunnelHosts: TUNNELS,
  });
  const registry = new RecordingRegistry();
  const now = Date.now();
  try {
    // An earlier live record on the root's IP wins the pool's reconcile, so the
    // root this runner built is shadowed at the first settle.
    await registry.register({
      ip: "198.51.100.10",
      port: 40_000,
      country: "US",
      city: null,
      slot: "other",
      source: "tuxler",
      bucket: null,
      live: true,
      firstSeen: now - 60_000,
      lastSeen: now,
    });

    const result = await runSlot({
      // Two home Changes: the build's Root and its replacement, and no more.
      ...slotOptions(relay, { bucketReader: async () => ({ ...idleBucket(), changesLimit: 2 }) }),
      registry,
      slot: "local",
    });

    // The build's only Root left with its subtree, and the slot bought a new tree
    // in the same tick rather than reporting build-failed with nothing leasable.
    assert.equal(result.leasable, 3, "a fresh Root tree replaced the shadowed one");
    assert.equal(result.reason, "hold-complete");
    const local = registry.registered.filter((record) => record.slot === "local");
    assert.deepEqual(
      [...new Set(local.filter((record) => record.depth === 0).map((record) => record.ip))],
      ["198.51.100.10", "198.51.100.13"],
      "the shadowed Root was replaced by a whole new depth-1 tree",
    );
    // The shadowed subtree leaves first; the replacement tree is only released at
    // the end of the slot, like every other held exit.
    assert.deepEqual(
      registry.unregistered
        .filter((entry) => entry.slot === "local")
        .slice(0, 3)
        .map((entry) => entry.ip)
        .sort(),
      ["198.51.100.10", "198.51.100.11", "198.51.100.12"],
      "the shadowed subtree still left the pool",
    );
  } finally {
    await relay.close();
  }
});

test("rotating a productive root is refused by name and changes nothing", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const acks: Array<Promise<string>> = [];
  let queued = false;
  try {
    const result = await runSlot({
      ...slotOptions(relay),
      registry,
      slot: "local",
      inbox,
      report: () => {
        // The hold's first publish runs before the boundary that applies commands.
        if (queued) return;
        queued = true;
        acks.push(inbox.push(rotateCommand("198.51.100.10")));
      },
    });
    const [ack] = await Promise.all(acks);

    assert.equal(
      ack,
      "cannot rotate an exit that carries 2 child(ren); rotate a child or drain",
    );
    assert.equal(result.leasable, 3, "the root and both children are still held");
    assert.equal(relay.stats().changeRequests, 3, "no replacement change was bought");
    assert.deepEqual(
      registry.registered
        .filter((record) => record.slot === "local")
        .map((record) => record.ip)
        .sort(),
      ["198.51.100.10", "198.51.100.11", "198.51.100.12"],
      "the tree is untouched by the refused rotate",
    );
  } finally {
    await relay.close();
  }
});

test("rotating a child replaces only that child, and the root registers its probe", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const registry = new RecordingRegistry();
  const inbox = new CommandInbox();
  const acks: Array<Promise<string>> = [];
  let queued = false;
  try {
    await runSlot({
      ...slotOptions(relay),
      registry,
      slot: "local",
      inbox,
      report: () => {
        if (queued) return;
        queued = true;
        acks.push(inbox.push(rotateCommand("198.51.100.11")));
      },
    });
    const [ack] = await Promise.all(acks);

    assert.equal(ack, "replaced 198.51.100.11");
    assert.equal(relay.stats().changeRequests, 4, "the child's replacement is one change");

    const local = registry.registered.filter((record) => record.slot === "local");
    assert.equal(local[0]!.ip, "198.51.100.10");
    assert.equal(local[0]!.depth, 0, "the root is registered as a depth-0 exit");
    assert.equal(typeof local[0]!.relayHost, "string");
    assert.deepEqual(local[0]!.via, [], "a root carries no parent chain");
    const childRecord = local.find((record) => record.depth === 1)!;
    assert.equal(childRecord.via?.length, 1, "a child carries its parent chain");
    assert.equal(childRecord.via?.[0]?.ip, local[0]!.ip);
    assert.equal(local[0]!.probeOk, true, "the root's probe evidence reaches the registry");
    assert.notEqual(local[0]!.lastProbeAt, null);
    assert.equal(local[0]!.probedIp, "198.51.100.10");
    assert.deepEqual(
      local.map((record) => record.ip).sort(),
      ["198.51.100.10", "198.51.100.11", "198.51.100.12", "198.51.100.13"],
      "a fresh child joined the two survivors",
    );
    assert.deepEqual(
      registry.unregistered[0],
      {
        ip: "198.51.100.11",
        port: local.find((record) => record.ip === "198.51.100.11")!.port,
        slot: "local",
      },
      "the old child leaves the registry at rotate time, not at the end",
    );
  } finally {
    await relay.close();
  }
});

// ---------------------------------------------------------------------------
// Refill on death (ticket 02).
//
// Every test drives the same `runSlot` seam a production runner uses: the fake
// relay, an injected probe, the injected bucket reader and the shared registry.
// Nothing here reads a builder's private map, so what is asserted is what an
// operator sees: relay change requests, registry records, and the slot result.
// ---------------------------------------------------------------------------

/**
 * A probe that is healthy during the build and fails the named exits once the
 * hold begins. Tests flip `holding` only on a report whose phase is `holding`
 * (building reports now publish during the build), so a failing probe can
 * never poison the initial tree.
 */
function holdingProbe(dead: ReadonlySet<string>, state: { holding: boolean }) {
  return async (input: { ip: string }): Promise<ProbeResult> => {
    if (state.holding && dead.has(input.ip)) {
      return { kind: "tunnel", detail: `held exit ${input.ip} is gone` };
    }
    return { kind: "ok", ip: input.ip, country: "US" };
  };
}

interface RegistryCall {
  kind: "register" | "unregister";
  ip: string;
  depth: number | null;
}

/** Records register/unregister order so a test can see when an address left. */
class RefillRegistry extends RecordingRegistry {
  readonly calls: RegistryCall[] = [];
  onRegister?: (record: ExitRecord) => void;

  override async register(record: ExitRecord, now?: number): Promise<RegisterResult> {
    this.calls.push({ kind: "register", ip: record.ip, depth: record.depth ?? null });
    this.onRegister?.(record);
    return super.register(record, now);
  }

  override async unregister(request: UnregisterRequest): Promise<boolean> {
    this.calls.push({ kind: "unregister", ip: request.ip, depth: null });
    return super.unregister(request);
  }
}

/**
 * Slot defaults for the refill tests. The hold is a fraction of a minute and the
 * tick is milliseconds so a two-sweep death is quick; `probeIntervalMs: 0` probes
 * every tick. These are the same options a runner passes, nothing test-only below
 * the seam.
 */
function refillOptions(relay: FakeRelay, extra: Partial<SlotOptions> = {}): SlotOptions {
  return {
    email: EMAIL,
    password: PASSWORD,
    relayHost: "127.0.0.1",
    roots: 1,
    branch: 2,
    country: "any",
    holdMinutes: 0.02,
    pacingMs: 0,
    tickMs: 5,
    probeIntervalMs: 0,
    resolveEndpoint: relay.resolve,
    probe: probeOk,
    bucketReader: async () => idleBucket(),
    log: () => {},
    ...extra,
  };
}

function controlCommand(action: "stop" | "drain"): CommandRecord {
  return {
    id: `cmd-${action}`,
    action,
    slot: "local",
    arg: null,
    params: null,
    issuedAt: Date.now(),
    issuedBy: "ui",
    status: "queued",
    result: null,
  };
}

/**
 * The shared refill relay. `viaExitChangesUsed` is the Changes already spent in the
 * Bucket each exit hands to its Children, so it sizes how far Child growth may go;
 * a test whose subject is not growth passes the exact spend its scenario makes.
 */
async function refillRelay(viaExitChangesUsed = 0): Promise<FakeRelay> {
  return FakeRelay.start({
    changes: distinctChanges(30),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed,
    tunnelHosts: TUNNELS,
  });
}

test("a retired child is replaced under its root without touching the home bucket", async () => {
  // Three Changes on the Root Bucket: two build Children and the replacement.
  const relay = await refillRelay(7);
  const registry = new RefillRegistry();
  const state = { holding: false };
  try {
    const result = await runSlot({
      // One home change: the root spends it. A child replacement paid by the root's
      // own bucket must still succeed, which is how an operator sees home unchanged.
      ...refillOptions(relay, { bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }) }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.11"]), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(relay.stats().changeRequests, 4, "the retired child is bought again");
    assert.equal(result.leasable, 3, "the root and two children are still leasable");
    const local = registry.registered.filter((record) => record.slot === "local");
    assert.ok(
      local.some((record) => record.ip === "198.51.100.13" && record.depth === 1),
      "the replacement child registers with a new IP",
    );
    assert.ok(
      registry.unregistered.some((entry) => entry.ip === "198.51.100.11"),
      "the dead child leaves the registry",
    );
  } finally {
    await relay.close();
  }
});

test("a retired root is replaced by a whole new tree from the home bucket", async () => {
  // Two Changes per Root Bucket: each tree's two build Children, no growth.
  const relay = await refillRelay(8);
  const registry = new RefillRegistry();
  const state = { holding: false };
  try {
    const result = await runSlot({
      // Two home Changes: the build's Root and its replacement. The rest of the
      // Allowance would otherwise be spent growing Roots past the floor (ticket 04).
      ...refillOptions(relay, {
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 2 }),
      }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.10"]), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(relay.stats().changeRequests, 6, "one new root plus its two children");
    assert.equal(result.leasable, 3, "the new tree replaces the dead one");
    assert.equal(result.reports.length, 2, "the refilled tree reports alongside the build");
    const local = registry.registered.filter((record) => record.slot === "local");
    assert.deepEqual(
      [...new Set(local.filter((record) => record.depth === 0).map((record) => record.ip))],
      ["198.51.100.10", "198.51.100.13"],
      "a second root tree was bought, not the old one reattached",
    );
    assert.deepEqual(
      [...new Set(local.filter((record) => record.depth === 1).map((record) => record.ip))].sort(),
      ["198.51.100.11", "198.51.100.12", "198.51.100.14", "198.51.100.15"],
      "the new root brought its own children",
    );
    // Growth can buy the new tree on the first failed probe, before the second one
    // confirms the death. What must hold either way is that the dead Root's whole
    // subtree leaves the registry and the slot is left with the new, whole tree.
    const unregistered = registry.unregistered.map((entry) => entry.ip);
    for (const dead of ["198.51.100.10", "198.51.100.11", "198.51.100.12"]) {
      assert.ok(unregistered.includes(dead), `${dead} left the registry with its subtree`);
    }
  } finally {
    await relay.close();
  }
});

test("with roots: 1 and a productive home bucket, refill grows a second Root and its Children", async () => {
  // Two Changes per Root Bucket: the two build Children of each tree, no growth.
  const relay = await refillRelay(8);
  const registry = new RefillRegistry();
  try {
    const result = await runSlot({
      // Two home Changes: the build's Root and one grown Root. The grown tree's
      // Children are paid by its own Bucket, so the home remainder ends at zero and
      // the slot stops exactly one Root past the configured floor.
      ...refillOptions(relay, {
        holdMinutes: 0.01,
        tickMs: 2,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 2 }),
      }),
      registry,
      slot: "local",
    });

    assert.equal(result.reports.length, 2, "the floor root and one grown root tree");
    assert.equal(relay.stats().changeRequests, 6, "the grown root brought its two children");
    const local = registry.registered.filter((record) => record.slot === "local");
    assert.deepEqual(
      local.filter((record) => record.depth === 0).map((record) => record.ip),
      ["198.51.100.10", "198.51.100.13"],
      "a second depth-1 tree was bought beyond the floor, not a third",
    );
    assert.deepEqual(
      local
        .filter((record) => record.depth === 1)
        .map((record) => record.ip)
        .sort(),
      ["198.51.100.11", "198.51.100.12", "198.51.100.14", "198.51.100.15"],
      "the grown root registered its own Children",
    );
  } finally {
    await relay.close();
  }
});

test("stop issued during a refill pass stops further root purchases", async () => {
  const relay = await refillRelay();
  const registry = new RefillRegistry();
  const inbox = new CommandInbox();
  const state = { holding: false };
  const acks: Array<Promise<string>> = [];
  const knownRoots = new Set<string>();
  let stopQueued = false;
  registry.onRegister = (record) => {
    if (record.depth !== 0) return;
    const isNew = !knownRoots.has(record.ip);
    knownRoots.add(record.ip);
    // The first depth-0 address that appears after the hold starts is a refill
    // purchase. Stop there: the pass must apply the command before the next buy.
    if (!state.holding || !isNew || stopQueued) return;
    stopQueued = true;
    acks.push(inbox.push(controlCommand("stop")));
  };
  try {
    const result = await runSlot({
      ...refillOptions(relay, { roots: 3 }),
      registry,
      slot: "local",
      inbox,
      probe: holdingProbe(new Set(["198.51.100.10", "198.51.100.13"]), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });
    const [ack] = await Promise.all(acks);

    assert.equal(ack, "stopped");
    assert.equal(
      relay.stats().changeRequests,
      12,
      "one refill tree, then the command stops the second purchase",
    );
    assert.equal(result.reason, "stop-requested");
    assert.equal(result.recycle, false);
    assert.equal(
      result.leasable,
      12,
      "the three build trees and the refill tree are held",
    );
    const localRoots = registry.registered
      .filter((record) => record.slot === "local" && record.depth === 0)
      .map((record) => record.ip);
    assert.deepEqual(
      [...new Set(localRoots)],
      ["198.51.100.10", "198.51.100.13", "198.51.100.16", "198.51.100.19"],
      "the pass stopped before buying a second refill Root",
    );
  } finally {
    await relay.close();
  }
});

test("drain issued during a refill pass prevents new root purchases but keeps holding", async () => {
  const relay = await refillRelay();
  const registry = new RefillRegistry();
  const inbox = new CommandInbox();
  const state = { holding: false };
  const acks: Array<Promise<string>> = [];
  const knownRoots = new Set<string>();
  let drainQueued = false;
  registry.onRegister = (record) => {
    if (record.depth !== 0) return;
    const isNew = !knownRoots.has(record.ip);
    knownRoots.add(record.ip);
    if (!state.holding || !isNew || drainQueued) return;
    drainQueued = true;
    acks.push(inbox.push(controlCommand("drain")));
  };
  try {
    const result = await runSlot({
      ...refillOptions(relay, { roots: 3 }),
      registry,
      slot: "local",
      inbox,
      probe: holdingProbe(new Set(["198.51.100.10", "198.51.100.13"]), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });
    const [ack] = await Promise.all(acks);

    assert.equal(ack, "draining");
    assert.equal(
      relay.stats().changeRequests,
      12,
      "one refill tree, then drain stops the second purchase",
    );
    assert.equal(result.reason, "drained");
    assert.equal(result.recycle, true);
    assert.equal(result.leasable, 6, "the health it already held is kept to the end");
  } finally {
    await relay.close();
  }
});

test("a slot with no spendable home bucket holds its exits and buys nothing", async () => {
  // Two Changes per Root Bucket: the two build Children of each tree, no growth.
  const relay = await refillRelay(8);
  const registry = new RefillRegistry();
  const state = { holding: false };
  try {
    const result = await runSlot({
      // Two home changes, both spent on the two initial roots: no allowance remains
      // when one root dies, so the refill pass must not even attempt a purchase.
      ...refillOptions(relay, {
        roots: 2,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 2 }),
      }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.10"]), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(relay.stats().changeRequests, 6, "the spent home bucket buys no replacement root");
    assert.equal(result.leasable, 3, "the productive tree is still held");
    assert.equal(result.reason, "hold-complete");
    const local = registry.registered.filter((record) => record.slot === "local");
    assert.deepEqual(
      [...new Set(local.map((record) => record.ip))].sort(),
      [
        "198.51.100.10",
        "198.51.100.11",
        "198.51.100.12",
        "198.51.100.13",
        "198.51.100.14",
        "198.51.100.15",
      ],
      "nothing beyond the initial forest was ever bought",
    );
  } finally {
    await relay.close();
  }
});

test("a refill pass with nothing to spend does not spin", async () => {
  // Two Changes on the Root Bucket: the build's two Children, no growth.
  const relay = await refillRelay(8);
  const registry = new RefillRegistry();
  // Many probe ticks with a spent home bucket and a full forest: a pass with
  // nothing to restore must return immediately rather than spin or buy.
  const result = await runSlot({
    ...refillOptions(relay, {
      holdMinutes: 0.02,
      tickMs: 2,
      bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
    }),
    registry,
    slot: "local",
  });
  try {
    assert.equal(relay.stats().changeRequests, 3, "no change was spent on an unnecessary pass");
    assert.equal(result.leasable, 3);
    assert.equal(result.reason, "hold-complete");
  } finally {
    await relay.close();
  }
});

test("a shadowed refill purchase is dropped, never registered as a duplicate", async () => {
  // Two Changes per Root Bucket: each bought tree's two build Children, no growth.
  const relay = await refillRelay(8);
  const registry = new RefillRegistry();
  const state = { holding: false };
  const now = Date.now();
  try {
    // Another slot already holds the address the refill root will be given. It is
    // live and older, so the registry must shadow the refill purchase.
    await registry.register({
      ip: "198.51.100.13",
      port: 40_000,
      country: "US",
      city: null,
      slot: "other",
      source: "tuxler",
      bucket: null,
      live: true,
      firstSeen: now - 60_000,
      lastSeen: now,
    });

    const result = await runSlot({
      // Exactly two home changes: the initial root and one refill root, so a
      // shadowed purchase cannot be retried for the rest of the hold.
      ...refillOptions(relay, { bucketReader: async () => ({ ...idleBucket(), changesLimit: 2 }) }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.10"]), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(relay.stats().changeRequests, 6, "the shadowed tree was bought once");
    assert.equal(result.leasable, 0, "the shadowed tree did not stay in the pool");
    assert.deepEqual(
      (await registry.list()).map((record) => ({ ip: record.ip, slot: record.slot })),
      [{ ip: "198.51.100.13", slot: "other" }],
      "the pool keeps the older live copy, not the refill duplicate",
    );
    assert.ok(
      registry.unregistered.some((entry) => entry.ip === "198.51.100.13"),
      "the shadowed root is unregistered immediately",
    );
    assert.equal(
      registry.registered.filter((record) => record.slot === "local" && record.ip === "198.51.100.14")
        .length,
      0,
      "its children are never registered behind a shadowed root",
    );
  } finally {
    await relay.close();
  }
});

test("holdMinutes: 0 still buys once and stops", async () => {
  const relay = await refillRelay();
  const registry = new RefillRegistry();
  const state = { holding: false };
  try {
    const result = await runSlot({
      ...refillOptions(relay, { holdMinutes: 0 }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.10"]), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(relay.stats().changeRequests, 3, "the build buys once and the hold never probes");
    assert.equal(result.leasable, 3);
    assert.equal(result.changesSpent, 3);
    assert.equal(result.reason, "hold-complete");
    assert.equal(
      registry.registered.filter((record) => record.slot === "local").length,
      3,
      "the built tree is settled exactly as before",
    );
  } finally {
    await relay.close();
  }
});

// ---------------------------------------------------------------------------
// Saturation, exhaustion and supply reporting (ticket 03).
//
// The rule comes from docs/measurements.md §13: a fresh Root returned a distinct
// IP for every metered Change, and every "repeat" was the exit the previous buy
// had just delivered, answered without moving the Bucket counter. A strike is
// therefore a **metered** Change that produced no unique live Exit. Repeats are
// unmoved requests: they keep the Bucket's quiet window, cost nothing and never
// strike. The tuning values stay the tracker's defaults (K = 3, 5 minutes); the
// slot tests pass millisecond cooldowns instead of sleeping.
// ---------------------------------------------------------------------------

async function registerOther(registry: RefillRegistry, ips: string[]): Promise<void> {
  const now = Date.now();
  for (const [index, ip] of ips.entries()) {
    await registry.register({
      ip,
      port: 40_100 + index,
      country: "US",
      city: null,
      slot: "other",
      source: "tuxler",
      bucket: null,
      live: true,
      firstSeen: now - 60_000,
      lastSeen: now,
    });
  }
}

test("K shadowed purchases saturate home, the slot holds, and it resumes after the cooldown", async () => {
  // One Change per Root Bucket: the single build Child, no growth.
  const relay = await refillRelay(9);
  const registry = new RefillRegistry();
  const state = { holding: false };
  const reports: RunnerReport[] = [];
  try {
    // Three fresh refill Roots are already held by another live Slot, so each is a
    // metered Change that produced no unique live Exit: one strike per purchase.
    await registerOther(registry, ["198.51.100.12", "198.51.100.14", "198.51.100.16"]);

    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 1,
        branch: 1,
        holdMinutes: 0.05,
        saturationCooldownMs: 400,
        // Five home Changes: the build's Root, three shadowed Roots and the Root
        // bought after the cooldown. Growth past the floor cannot extend the run.
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 5 }),
      }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.10"]), state),
      report: (report) => {
        reports.push(report);
        if (report.phase === "holding") state.holding = true;
      },
    });

    // Build: root .10 + child .11. Three shadowed refill trees cost Change 3-8.
    // The ninth and tenth buys are the Cooldown's productive root and its child.
    assert.equal(relay.stats().changeRequests, 10, "three shadowed buys, then one productive buy");
    assert.equal(result.leasable, 2, "the resumed tree is the only holding left");
    assert.equal(result.reason, "hold-complete", "a saturated slot keeps holding");

    const unregistered = registry.unregistered.map((entry) => entry.ip);
    for (const shadowed of ["198.51.100.12", "198.51.100.14", "198.51.100.16"]) {
      assert.ok(unregistered.includes(shadowed), `${shadowed} left the registry immediately`);
    }
    const local = registry.registered.filter((record) => record.slot === "local");
    assert.ok(
      local.some((record) => record.ip === "198.51.100.18" && record.depth === 0),
      "the cooldown bought a new Root",
    );

    // The live Root Bucket stays reachable, so the slot-wide state is still
    // `filling`; what the report must carry is home's stopped streak and its cost.
    const paused = reports.find((report) => report.emptyPurchases === 3);
    assert.ok(paused !== undefined, "the report carries the stopped home streak");
    assert.equal(paused.emptyChanges, 3, "three Changes spent on empty purchases");
    assert.equal(
      paused.supplyReason,
      "cooling-down",
      "home saturation is named as cooling down while its cooldown runs",
    );
    assert.equal(typeof paused.cooldownEndsAt, "number", "the cooldown end is reported");
    assert.ok(
      (paused.cooldownEndsAt ?? 0) > 0,
      "the reported cooldown end is a future deadline, not a blank",
    );
    assert.ok(
      (paused.cooldownsUsed ?? 0) >= 1,
      "the cooldown count the home Bucket entered is reported",
    );
    assert.equal(typeof paused.lastProductiveAt, "number", "the last productive buy is reported");

    // Nothing was bought for the cooldown, and the resume waited it out.
    const times = relay.stats().changeRequestTimes;
    assert.ok(times.length === 10);
    assert.ok(
      (times[8] ?? 0) - (times[7] ?? 0) >= 200,
      "the next Root buy came after the cooldown, not during it",
    );
  } finally {
    await relay.close();
  }
});

test("an unmetered repeat-by-IP is retried after the quiet window without charging the ledger", async () => {
  const relay = await FakeRelay.start({
    // The second Root asks again inside the quiet window and the relay answers with
    // the exit it just delivered; the third reply is the metered move.
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.11" },
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.12" },
      { kind: "changed", ip: "198.51.100.13" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  try {
    const result = await runSlot({
      ...refillOptions(relay, { roots: 2, branch: 1, holdMinutes: 0, pacingMs: 120 }),
      slot: "local",
    });

    assert.equal(relay.stats().changeRequests, 5, "the repeat was asked again, not dropped");
    assert.equal(
      result.changesSpent,
      4,
      "only the four metered replies were charged; the repeat cost nothing",
    );
    assert.equal(result.leasable, 4, "both roots and both children are held");
    const times = relay.stats().changeRequestTimes;
    assert.ok(
      (times[3] ?? 0) - (times[2] ?? 0) >= 100,
      "the repeat was retried after the Bucket's quiet window",
    );

    const roots = result.reports
      .flatMap((report) => report.exits)
      .filter((exit) => exit.depth === 0)
      .map((exit) => exit.ip)
      .sort();
    assert.deepEqual(roots, ["198.51.100.10", "198.51.100.12"], "the next metered buy succeeded");
  } finally {
    await relay.close();
  }
});

test("a silent attempt is charged as a Change and never counted as a strike", async () => {
  const relay = await FakeRelay.start({
    // The first Change goes unanswered; the retry in the same acquisition is metered.
    changes: [{ kind: "silent" }, { kind: "changed", ip: "198.51.100.10" }],
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  // One strike would saturate home and refuse the retry, so a bought exit proves
  // silence did not advance the streak.
  const supply = new SupplyTracker({ strikes: 1, cooldownMs: 1_000 });
  const changes = new ChangeLedger(10);
  const builder = new TreeBuilder({
    email: EMAIL,
    password: PASSWORD,
    relayHost: "server1.ipsharkk.com",
    depth: 1,
    branch: 0,
    country: "any",
    pacingMs: 0,
    changeTimeoutMs: 300,
    ledger: new IpLedger(),
    changes,
    supply,
    probe: probeOk,
    resolveEndpoint: relay.resolve,
  });
  try {
    const report = await builder.build();

    assert.equal(report.ready, 1, "the retried Change bought the exit");
    assert.equal(
      report.changesSpent,
      2,
      "the silent attempt is a Change and is recorded, like the metered retry",
    );
    assert.equal(changes.homeRemaining, 8, "both Changes came out of the home Bucket");
    const summary = supply.summary(Date.now(), ["home"]);
    assert.equal(summary.state, "filling", "silence did not strike the Bucket");
    assert.equal(summary.emptyChanges, 0, "silence says nothing about the Bucket's supply");
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("a second silent attempt ends the acquisition instead of burning a third Change", async () => {
  const relay = await FakeRelay.start({
    // Two silences, then a buyable exit: the acquisition must stop after the
    // second silence (one retry), leaving the Change and the exit unspent.
    changes: [{ kind: "silent" }, { kind: "silent" }, { kind: "changed", ip: "198.51.100.10" }],
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const changes = new ChangeLedger(10);
  const builder = new TreeBuilder({
    email: EMAIL,
    password: PASSWORD,
    relayHost: "server1.ipsharkk.com",
    depth: 1,
    branch: 0,
    country: "any",
    pacingMs: 0,
    changeTimeoutMs: 300,
    ledger: new IpLedger(),
    changes,
    probe: probeOk,
    resolveEndpoint: relay.resolve,
  });
  try {
    const report = await builder.build();

    assert.equal(report.ready, 0, "two silences in one acquisition buy nothing");
    assert.equal(report.changesSpent, 2, "exactly the silent attempt and its one retry were charged");
    assert.equal(changes.homeRemaining, 8, "the third Change stays in the home Bucket for a later pass");
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("a Bucket whose ledger reaches zero reports exhausted, not filling", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(4),
    changesUsed: 0,
    changesLimit: 10,
    // The Root Bucket's last Change buys its only Child: both Buckets end spent.
    viaExitChangesUsed: 9,
    tunnelHosts: TUNNELS,
  });
  const reports: RunnerReport[] = [];
  try {
    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 1,
        branch: 1,
        holdMinutes: 0,
        bucketReader: async () => ({
          ...idleBucket(),
          changesLimit: 1,
          // A future relay reset keeps the exhaustion in force for this run.
          resetAt: "2099-01-01T00:00:00Z",
        }),
      }),
      slot: "local",
      report: (report) => reports.push(report),
    });

    assert.equal(result.leasable, 2, "the Root and its Child were bought");
    assert.equal(result.reason, "hold-complete");
    assert.equal(reports.at(-1)?.supply, "exhausted", "spent is spent, not filling");
    assert.equal(
      reports.at(-1)?.supplyReason,
      "exhausted",
      "the named supply reason matches the exhausted supply state",
    );
  } finally {
    await relay.close();
  }
});

test("a unique live Exit between empty purchases resets the streak", async () => {
  const relay = await FakeRelay.start({
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.11" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const supply = new SupplyTracker({ strikes: 3, cooldownMs: 1_000 });
  const ledger = new IpLedger();
  const changes = new ChangeLedger(10);
  // The first metered Change is dead on probe; the retry is a unique live Exit.
  const probe = async (input: { ip: string }): Promise<ProbeResult> =>
    input.ip === "198.51.100.10"
      ? { kind: "tunnel", detail: "dead on arrival" }
      : { kind: "ok", ip: input.ip, country: "US" };
  const builder = new TreeBuilder({
    email: EMAIL,
    password: PASSWORD,
    relayHost: "server1.ipsharkk.com",
    depth: 1,
    branch: 0,
    country: "any",
    pacingMs: 0,
    changeTimeoutMs: 2_000,
    ledger,
    changes,
    supply,
    probe,
    resolveEndpoint: relay.resolve,
  });
  try {
    const report = await builder.build();

    assert.equal(report.ready, 1, "the retry produced a live exit");
    assert.equal(report.exits[0]?.ip, "198.51.100.11");
    assert.equal(report.changesSpent, 2, "both metered Changes were charged");
    const summary = supply.summary(Date.now(), ["home"]);
    assert.equal(summary.state, "filling", "one dead purchase did not saturate the Bucket");
    assert.equal(summary.meteredEmpty, 0, "the live Exit reset the streak");
    assert.equal(summary.emptyChanges, 1, "the dead purchase is still counted as empty");
    assert.notEqual(summary.lastProductiveAt, null);
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("two children under one Root are spaced by that Root Bucket's quiet window", async () => {
  const relay = await refillRelay();
  try {
    await runSlot({
      ...refillOptions(relay, { roots: 1, branch: 2, holdMinutes: 0, pacingMs: 120 }),
      slot: "local",
    });

    assert.equal(relay.stats().changeRequests, 3, "one Root and two Children");
    const times = relay.stats().changeRequestTimes;
    // Home pays for the Root; the Root's own Bucket pays both Children, so only
    // the sibling gap is paced.
    assert.ok((times[1] ?? 0) - (times[0] ?? 0) < 100, "a Root does not wait on home's old clock");
    assert.ok(
      (times[2] ?? 0) - (times[1] ?? 0) >= 100,
      "the second Child waited the Root Bucket's quiet window",
    );
  } finally {
    await relay.close();
  }
});

test("a Root purchase does not inherit a Child's clock on a different Bucket", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(10),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const supply = new SupplyTracker();
  const ledger = new IpLedger();
  const changes = new ChangeLedger(10);
  const first = new TreeBuilder({
    email: EMAIL,
    password: PASSWORD,
    relayHost: "server1.ipsharkk.com",
    depth: 1,
    branch: 2,
    country: "any",
    pacingMs: 100,
    changeTimeoutMs: 2_000,
    ledger,
    changes,
    supply,
    probe: probeOk,
    resolveEndpoint: relay.resolve,
  });
  const second = new TreeBuilder({
    email: EMAIL,
    password: PASSWORD,
    relayHost: "server1.ipsharkk.com",
    depth: 1,
    branch: 2,
    country: "any",
    pacingMs: 100,
    changeTimeoutMs: 2_000,
    ledger,
    changes,
    supply,
    probe: probeOk,
    resolveEndpoint: relay.resolve,
  });
  try {
    await first.build();
    await second.build();

    assert.equal(relay.stats().changeRequests, 6, "two Roots and two Children each");
    const times = relay.stats().changeRequestTimes;
    // first: root at 0, child A immediately, child B at +100. second: root on home,
    // whose own clock is the first Root at 0, so it issues at ~+100 — not at the
    // last Child's +100 plus another window.
    assert.ok(
      (times[3] ?? 0) - (times[2] ?? 0) < 80,
      "the second Root did not inherit the first Root's last Child clock",
    );
    assert.ok(
      (times[5] ?? 0) - (times[4] ?? 0) >= 80,
      "the second Root's Children were paced on their own Bucket",
    );
  } finally {
    first.stop();
    second.stop();
    await relay.close();
  }
});

test("a limit on the Bucket's last Change is retried and the next metered reply buys the Child", async () => {
  const relay = await FakeRelay.start({
    // The Root's Bucket has exactly one Change left. A `limit` on it is a
    // throttle, not proof the Bucket is spent: the retry is metered and bought.
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "limit" },
      { kind: "changed", ip: "198.51.100.11" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 9,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  try {
    const result = await runSlot({
      ...refillOptions(relay, { roots: 1, branch: 1, holdMinutes: 0, pacingMs: 80 }),
      registry,
      slot: "local",
    });

    assert.equal(relay.stats().changeRequests, 3, "the limit was retried, not treated as exhausted");
    assert.equal(result.leasable, 2, "the Root and the retried Child are held");
    assert.ok(
      registry.registered.some(
        (record) => record.slot === "local" && record.ip === "198.51.100.11" && record.depth === 1,
      ),
      "the metered reply after the throttle bought the Child",
    );
    const times = relay.stats().changeRequestTimes;
    assert.ok(
      (times[2] ?? 0) - (times[1] ?? 0) >= 60,
      "the retry came after the Bucket's quiet window",
    );
  } finally {
    await relay.close();
  }
});

test("a limit on every retry exhausts a Bucket with allowance, so a later replacement asks nothing", async () => {
  const relay = await FakeRelay.start({
    // The Root Bucket keeps allowance (three Changes seeded, two spent on the
    // Children), yet the relay answers `limit` on every throttled retry. After the
    // retry budget the Bucket is exhausted; the next dead Child is not even asked.
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.11" },
      { kind: "changed", ip: "198.51.100.12" },
      { kind: "limit" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 7,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  const state = { holding: false };
  try {
    const result = await runSlot({
      // One home Change: the Root. Growth past the floor is blocked, so the run
      // measures only the refused Child replacements.
      ...refillOptions(relay, {
        roots: 1,
        branch: 2,
        holdMinutes: 0.03,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
      }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.11", "198.51.100.12"]), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(
      relay.stats().changeRequests,
      6,
      "one Root, two Children, three throttled limits; the second replacement made no request",
    );
    assert.equal(result.leasable, 1, "only the Root is left; both Children are gone");
    assert.equal(result.reason, "hold-complete", "the slot still holds its healthy Root");
  } finally {
    await relay.close();
  }
});

test("not-available with allowance marks the Bucket exhausted, so a later replacement asks nothing", async () => {
  const relay = await FakeRelay.start({
    // `not-available` refuses the Bucket rather than the request, so it is terminal
    // even while the ledger still shows allowance. The next dead Child is not asked.
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.11" },
      { kind: "changed", ip: "198.51.100.12" },
      { kind: "not-available" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 7,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  const state = { holding: false };
  try {
    const result = await runSlot({
      // One home Change: the Root. Growth past the floor is blocked, so the run
      // measures only the refused Child replacements.
      ...refillOptions(relay, {
        roots: 1,
        branch: 2,
        holdMinutes: 0.03,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
      }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.11", "198.51.100.12"]), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(
      relay.stats().changeRequests,
      4,
      "one Root, two Children, one `not-available`; the second replacement made no request",
    );
    assert.equal(result.leasable, 1, "only the Root is left; the refusal was not retried");
    assert.deepEqual(
      [
        ...new Set(
          registry.registered
            .filter((record) => record.slot === "local")
            .map((record) => record.ip),
        ),
      ],
      ["198.51.100.10", "198.51.100.11", "198.51.100.12"],
      "no replacement Child was registered against the exhausted Bucket",
    );
  } finally {
    await relay.close();
  }
});

test("a limit answered while allowance remains is retried as a throttle, not exhausted", async () => {
  const relay = await FakeRelay.start({
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.11" },
      { kind: "limit" },
      { kind: "changed", ip: "198.51.100.12" },
      { kind: "changed", ip: "198.51.100.13" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    // One Change per Root Bucket: the single build Child, no growth.
    viaExitChangesUsed: 9,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  const state = { holding: false };
  try {
    const result = await runSlot({
      // Two home Changes: the build's Root and the retried replacement Root.
      ...refillOptions(relay, {
        roots: 1,
        branch: 1,
        holdMinutes: 0.02,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 2 }),
      }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.10"]), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(relay.stats().changeRequests, 5, "the throttled Root buy was retried and succeeded");
    assert.equal(result.leasable, 2, "the refill tree is held");
    assert.ok(
      registry.registered.some(
        (record) => record.slot === "local" && record.ip === "198.51.100.12" && record.depth === 0,
      ),
      "the retry bought the new Root tree",
    );
  } finally {
    await relay.close();
  }
});

test("a duplicate that replaces a dead holder is accepted and is not an empty purchase", async () => {
  const relay = await FakeRelay.start({
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.11" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const ledger = new IpLedger();
  // Another Slot held this address and stopped answering: the newer copy wins.
  ledger.claim("198.51.100.10", { id: "other:root", isLive: () => false });
  const supply = new SupplyTracker({ strikes: 1, cooldownMs: 1_000 });
  const changes = new ChangeLedger(10);
  const builder = makeBuilder(relay, changes, ledger, 0, supply);
  try {
    const report = await builder.build();

    assert.equal(report.ready, 1, "the takeover was accepted, not struck into saturation");
    assert.equal(report.exits[0]?.ip, "198.51.100.10");
    assert.equal(report.changesSpent, 1);
    const summary = supply.summary(Date.now(), ["home"]);
    assert.equal(summary.state, "filling");
    assert.equal(summary.meteredEmpty, 0, "a takeover is not an empty purchase");
    assert.equal(ledger.report().takeovers, 1);
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("a second duplicate verdict ends the acquisition instead of burning a third Change", async () => {
  const relay = await FakeRelay.start({
    // Two addresses a live owner already holds, then a distinct one: the
    // acquisition must stop after the second duplicate (one retry).
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.11" },
      { kind: "changed", ip: "198.51.100.12" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const ledger = new IpLedger();
  for (const ip of ["198.51.100.10", "198.51.100.11"]) {
    ledger.claim(ip, { id: `other:${ip}`, isLive: () => true });
  }
  const supply = new SupplyTracker();
  const changes = new ChangeLedger(10);
  const builder = makeBuilder(relay, changes, ledger, 0, supply);
  try {
    const report = await builder.build();

    assert.equal(report.ready, 0, "two duplicates in one acquisition buy nothing");
    assert.equal(
      report.changesSpent,
      2,
      "the distinct third buy is never spent inside this acquisition",
    );
    assert.equal(changes.homeRemaining, 8, "the saved Change stays for a later pass");
    const summary = supply.summary(Date.now(), ["home"]);
    assert.equal(summary.emptyChanges, 2, "each duplicate still strikes the Bucket once");
    assert.equal(
      summary.state,
      "filling",
      "two strikes do not saturate home (K = 3), so a later pass can still buy",
    );
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("one duplicate retry can still buy a distinct exit", async () => {
  const relay = await FakeRelay.start({
    // The first Change returns an address a live owner holds; the retry
    // returns a distinct one and must be accepted.
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.12" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const ledger = new IpLedger();
  ledger.claim("198.51.100.10", { id: "other:root", isLive: () => true });
  const changes = new ChangeLedger(10);
  const builder = makeBuilder(relay, changes, ledger, 0);
  try {
    const report = await builder.build();

    assert.equal(report.ready, 1, "the retried buy acquired the distinct exit");
    assert.equal(report.exits[0]?.ip, "198.51.100.12");
    assert.equal(report.changesSpent, 2, "the duplicate and its retry were both charged");
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("one saturated Root Bucket does not block another Root's child replacement", async () => {
  const relay = await FakeRelay.start({
    // Root 1's Child is answered with Root 1's own live IP: a metered duplicate.
    // With K = 1 that Root Bucket is saturated; Root 2's Bucket is untouched.
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.12" },
      { kind: "changed", ip: "198.51.100.13" },
      { kind: "changed", ip: "198.51.100.14" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 8,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  const state = { holding: false };
  try {
    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 2,
        branch: 1,
        holdMinutes: 0.02,
        saturationStrikes: 1,
        // Both initial Roots spend the home Allowance, so no growth competes with
        // the Root Bucket replacement this test measures. Each Root Bucket has
        // exactly its build Child and one replacement, so Child growth has nothing
        // left to spend either.
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 2 }),
      }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.13"]), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(relay.stats().changeRequests, 5, "root1's duplicate was not retried after saturation");
    assert.ok(
      registry.registered.some(
        (record) => record.slot === "local" && record.ip === "198.51.100.14" && record.depth === 1,
      ),
      "root2's dead Child was replaced while root1's Bucket was saturated",
    );
    assert.equal(result.leasable, 3, "both Roots and the replacement Child are held");
  } finally {
    await relay.close();
  }
});

test("home saturation leaves a productive Root Bucket able to replace its dead Child", async () => {
  // Once holding, Root 1's Child and Root 2 die. The first refill pass runs
  // before those retirements are confirmed: at branch: 1 it buys no Child, so
  // it goes straight to a home Root tree. That Root is the address another
  // live Slot already holds, so the strike lands on home. Root 1's Child
  // retirement then leaves it below branch, and its replacement is bought
  // from Root 1's own Bucket while home is saturated.
  const relay = await FakeRelay.start({
    changes: distinctChanges(40),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 4,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  const state = { holding: false };
  const reports: RunnerReport[] = [];
  try {
    // The growth Root that home will buy is already held by another live Slot, so
    // home saturates with K = 1. Root 1 stays productive; its own Child dying must
    // still be replaced from Root 1's Bucket.
    await registerOther(registry, ["198.51.100.14"]);

    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 2,
        branch: 1,
        holdMinutes: 0.05,
        // Pin the pass budget rather than depending on the raised default.
        refillBudget: 5,
        saturationStrikes: 1,
        saturationCooldownMs: 400,
        // Four home Changes: two build Roots, the shadowed growth and the Root
        // bought after the cooldown. Growth stops when that Allowance is spent.
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 4 }),
      }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.11", "198.51.100.12"]), state),
      report: (report) => {
        reports.push(report);
        if (report.phase === "holding") state.holding = true;
      },
    });

    // Build .10/.11 and .12/.13, the shadowed home Root .14 and its Child .15,
    // then Root 1's replacement Child .16; after the cooldown home buys .17
    // and its Child .18. Restoration spends the Root Bucket, never home.
    assert.ok(
      registry.unregistered.some((entry) => entry.ip === "198.51.100.11"),
      "Root 1's dead Child left the pool",
    );
    const local = registry.registered.filter((record) => record.slot === "local");
    assert.ok(
      local.some((record) => record.ip === "198.51.100.16" && record.depth === 1),
      "Root 1's replacement Child was bought from its own Bucket",
    );
    assert.ok(
      reports.some((report) => report.emptyPurchases === 1 && report.emptyChanges === 1),
      "one home Change was spent on the shadowed growth Root",
    );
    assert.ok(
      local.some((record) => record.ip === "198.51.100.17" && record.depth === 0),
      "after the cooldown a Root is bought again",
    );
    const replacementAt = registry.calls.findIndex(
      (call) => call.kind === "register" && call.ip === "198.51.100.16",
    );
    const resumedAt = registry.calls.findIndex(
      (call) => call.kind === "register" && call.ip === "198.51.100.17",
    );
    assert.ok(
      replacementAt !== -1 && replacementAt < resumedAt,
      "the replacement Child was bought while home was still saturated",
    );
    const times = relay.stats().changeRequestTimes;
    assert.ok(
      (times[7] ?? 0) - (times[4] ?? 0) >= 300,
      "the resumed Root came after the cooldown, not during it",
    );
    assert.equal(result.reason, "hold-complete");
  } finally {
    await relay.close();
  }
});

// ---------------------------------------------------------------------------
// Growth past the floor (ticket 04).
//
// `roots` and `branch` are floors and initial shape, not ceilings. While the home
// Bucket is `filling`, has Allowance and the slot holds fewer than `MAX_ROOTS`
// live Roots, each refill pass keeps buying whole depth-1 Trees. A pass is still
// bounded by `REFILL_PASS_BUDGET`, so growth continues on later probe sweeps; it
// stops on a spent Allowance, on saturation/exhaustion, on `stop`/`drain`, and at
// the Root maximum. Each test sizes the home Allowance so the run measures one
// stop rule rather than growing to the cap first.
// ---------------------------------------------------------------------------

test("root growth stops after K metered-empty purchases and resumes after the cooldown", async () => {
  // One Change per Root Bucket: the single build Child, no Child growth.
  const relay = await refillRelay(9);
  const registry = new RefillRegistry();
  const reports: RunnerReport[] = [];
  try {
    // The two Roots that growth will try next are already held by another live
    // Slot. With K = 2, the second shadowed purchase saturates home; after the
    // cooldown the next pass grows a productive Root again.
    await registerOther(registry, ["198.51.100.14", "198.51.100.16"]);

    const result = await runSlot({
      // Five home Changes: build, one productive growth, two shadowed growths, then
      // the productive Root bought after the cooldown.
      ...refillOptions(relay, {
        roots: 1,
        branch: 1,
        holdMinutes: 0.06,
        tickMs: 3,
        saturationStrikes: 2,
        saturationCooldownMs: 200,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 5 }),
      }),
      registry,
      slot: "local",
      report: (report) => {
        reports.push(report);
      },
    });

    // Build 2 requests, growth .12/.13, .14/.15, .16/.17, then the resumed .18/.19.
    assert.equal(relay.stats().changeRequests, 10, "growth paused during the cooldown");

    const local = registry.registered.filter((record) => record.slot === "local");
    assert.deepEqual(
      local
        .filter((record) => record.depth === 0)
        .map((record) => record.ip),
      ["198.51.100.10", "198.51.100.12", "198.51.100.14", "198.51.100.16", "198.51.100.18"],
      "a productive Root was grown before and after the cooldown",
    );
    const unregistered = registry.unregistered.map((entry) => entry.ip);
    for (const shadowed of ["198.51.100.14", "198.51.100.16"]) {
      assert.ok(unregistered.includes(shadowed), `${shadowed} left the registry immediately`);
    }

    const paused = reports.find((report) => report.emptyPurchases === 2);
    assert.ok(paused !== undefined, "the report carries the two empty home purchases");
    assert.equal(paused.emptyChanges, 2, "two home Changes were spent on empty purchases");

    const times = relay.stats().changeRequestTimes;
    assert.ok(times.length === 10);
    assert.ok(
      (times[8] ?? 0) - (times[6] ?? 0) >= 150,
      "the resumed Root came after the cooldown, not during it",
    );
    assert.equal(result.reason, "hold-complete", "a saturated slot keeps holding");
  } finally {
    await relay.close();
  }
});

test("root growth stops at the home bucket's Allowance", async () => {
  // One Change per Root Bucket: the single build Child, no Child growth.
  const relay = await refillRelay(9);
  const registry = new RefillRegistry();
  try {
    const result = await runSlot({
      // Four home Changes: the build's Root plus three grown Roots. The fourth
      // purchase leaves home spent, so a fifth Root is never asked for.
      ...refillOptions(relay, {
        roots: 1,
        branch: 1,
        holdMinutes: 0.03,
        tickMs: 2,
        // A one-tree pass budget: growth continues on later sweeps until the
        // Allowance is spent, exactly as the raised default would end.
        refillBudget: 1,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 4 }),
      }),
      registry,
      slot: "local",
    });

    assert.equal(result.reports.length, 4, "the floor plus three grown Root trees");
    assert.equal(relay.stats().changeRequests, 8, "four Roots and one Child each");
    assert.deepEqual(
      registry.registered
        .filter((record) => record.slot === "local" && record.depth === 0)
        .map((record) => record.ip),
      ["198.51.100.10", "198.51.100.12", "198.51.100.14", "198.51.100.16"],
      "growth stopped when the home Allowance was spent",
    );
    assert.equal(result.reason, "hold-complete");
  } finally {
    await relay.close();
  }
});

test("root growth stops at the Root maximum with Allowance still left", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(60),
    changesUsed: 0,
    changesLimit: 10,
    // One Change per Root Bucket: the single build Child, no Child growth.
    viaExitChangesUsed: 9,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  try {
    const result = await runSlot({
      // Thirty home Changes, more than the Root maximum: only the cap can stop
      // growth, so the run proves the cap is not merely a spent Allowance.
      ...refillOptions(relay, {
        roots: 1,
        branch: 1,
        holdMinutes: 0.1,
        tickMs: 5,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 30 }),
      }),
      registry,
      slot: "local",
    });

    assert.equal(MAX_ROOTS, 20, "the Root maximum is the configured 20");
    assert.equal(result.reports.length, MAX_ROOTS, "growth stopped exactly at the maximum");
    assert.equal(
      relay.stats().changeRequests,
      MAX_ROOTS * 2,
      "twenty Roots and one Child each; a twenty-first Root was never bought",
    );
    assert.equal(
      registry.registered.filter((record) => record.slot === "local" && record.depth === 0).length,
      MAX_ROOTS,
      "the registry holds exactly the maximum number of Roots",
    );
    assert.equal(result.reason, "hold-complete");
  } finally {
    await relay.close();
  }
});

test("a spent or exhausted home bucket buys no Root", async () => {
  // Spent: the home Allowance covers only the build's Root, so a death cannot be
  // replaced even though the slot holds far below the Root maximum.
  {
    // One Change per Root Bucket: the single build Child, no growth.
    const relay = await refillRelay(9);
    const registry = new RefillRegistry();
    const state = { holding: false };
    try {
      const result = await runSlot({
        ...refillOptions(relay, {
          roots: 1,
          branch: 1,
          holdMinutes: 0.03,
          tickMs: 2,
          bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
        }),
        registry,
        slot: "local",
        probe: holdingProbe(new Set(["198.51.100.10"]), state),
        report: (report) => {
          if (report.phase === "holding") state.holding = true;
        },
      });

      assert.equal(relay.stats().changeRequests, 2, "a spent home bucket bought no Root");
      assert.equal(
        registry.registered.filter((record) => record.slot === "local" && record.depth === 0).length,
        1,
        "no replacement or grown Root registered",
      );
      // The dead Root left the pool empty while home is spent, so the rotation
      // policy ends the Cycle rather than holding an empty Slot (ticket 01).
      assert.equal(result.reason, "budget-exhausted");
    } finally {
      await relay.close();
    }
  }

  // Exhausted: home still shows Allowance in the ledger, but the relay refuses the
  // Bucket, so later passes must not ask again.
  {
    const relay = await FakeRelay.start({
      changes: [
        { kind: "changed", ip: "198.51.100.10" },
        { kind: "changed", ip: "198.51.100.11" },
        { kind: "not-available" },
      ],
      changesUsed: 0,
      changesLimit: 10,
      // One Change per Root Bucket: the single build Child, no growth.
      viaExitChangesUsed: 9,
      tunnelHosts: TUNNELS,
    });
    const registry = new RefillRegistry();
    const state = { holding: false };
    try {
      const result = await runSlot({
        ...refillOptions(relay, { roots: 1, branch: 1, holdMinutes: 0.03, tickMs: 2 }),
        registry,
        slot: "local",
        probe: holdingProbe(new Set(["198.51.100.10"]), state),
        report: (report) => {
          if (report.phase === "holding") state.holding = true;
        },
      });

      assert.equal(
        relay.stats().changeRequests,
        3,
        "one refused Root buy exhausted home; later passes asked nothing",
      );
      assert.equal(
        registry.registered.filter((record) => record.slot === "local" && record.depth === 0).length,
        1,
        "no Root was registered after the refusal",
      );
      // The refusal is dryness, and the dead Root left zero leasable Exits: the
      // Cycle ends instead of holding an empty Slot (ticket 01).
      assert.equal(result.reason, "budget-exhausted");
    } finally {
      await relay.close();
    }
  }
});

test("stop and drain interrupt a Root-buying growth pass", async () => {
  for (const action of ["stop", "drain"] as const) {
    const relay = await refillRelay();
    const registry = new RefillRegistry();
    const inbox = new CommandInbox();
    const state = { holding: false };
    const acks: Array<Promise<string>> = [];
    let queued = false;
    const knownRoots = new Set<string>();
    registry.onRegister = (record) => {
      if (record.depth !== 0) return;
      const isNew = !knownRoots.has(record.ip);
      knownRoots.add(record.ip);
      // The first *new* Root registered after the build is a growth purchase (a
      // settle re-registers the one already held). Queue the command there: the
      // pass must apply it before buying another tree.
      if (!state.holding || !isNew || queued) return;
      queued = true;
      acks.push(inbox.push(controlCommand(action)));
    };
    try {
      const result = await runSlot({
        ...refillOptions(relay, { roots: 1, branch: 2, holdMinutes: 0.03, tickMs: 2 }),
        registry,
        slot: "local",
        inbox,
        report: (report) => {
          if (report.phase === "holding") state.holding = true;
        },
      });
      const [ack] = await Promise.all(acks);

      assert.equal(ack, action === "stop" ? "stopped" : "draining");
      assert.equal(
        relay.stats().changeRequests,
        6,
        `${action}: one grown Root tree, then no second purchase`,
      );
      assert.equal(result.reason, action === "stop" ? "stop-requested" : "drained");
      assert.equal(result.recycle, action === "drain");
      assert.equal(
        result.leasable,
        6,
        `${action}: the build and the grown tree are held`,
      );
    } finally {
      await relay.close();
    }
  }
});

// ---------------------------------------------------------------------------
// Child refill up to `branch` (ticket 05, as capped).
//
// `branch` is both the starting shape and the refill target. While a live
// Root's own Bucket is `filling` and has Allowance, each refill pass buys one
// more Child under it only while the Root holds fewer than `branch` Children
// (a replacement after a retirement, since the count then sits below it);
// it never grows a Root past `branch` toward `MAX_BRANCH`, which remains the
// tree builder's hard backstop. The pass budget is shared with Root
// purchases, a saturated or spent Root Bucket only stops its own growth, and a
// Child is always metered on its Root's Bucket, never on home.
// ---------------------------------------------------------------------------

/** The distinct addresses a registry saw, in first-seen order: a settle re-registers. */
function addressed(records: ExitRecord[]): string[] {
  return [...new Set(records.map((record) => record.ip))];
}

test("addChild buys on the Root Bucket and never touches home allowance", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(20),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const ledger = new IpLedger();
  const changes = new ChangeLedger(2);
  const builder = makeBuilder(relay, changes, ledger, 1);
  try {
    const report = await builder.build();
    assert.equal(report.ready, 2, "one Root and its branch: 1 Child");
    assert.equal(changes.homeRemaining, 1, "the Root spent one home Change");

    const rootId = report.exits.find((exit) => exit.depth === 0)?.id;
    assert.ok(rootId !== undefined, "the built Root is ready");
    const root = builder.tree.find((node) => node.id === rootId);
    assert.ok(root !== undefined, "the Root node is held");
    const own = builder.ownSupplyKey(rootId);
    assert.ok(own !== null, "the Root hands a Bucket to its Children");
    assert.equal(changes.remainingFor(own), 9, "the build Child was metered on the Root Bucket");

    const first = await builder.addChild(rootId);
    const second = await builder.addChild(rootId);
    assert.ok(first !== null && second !== null, "two more Children were bought");
    assert.deepEqual(root.children, ["root/0", first.id, second.id], "each Child joined its Root");
    assert.equal(changes.homeRemaining, 1, "growing Children never spends home");
    assert.equal(changes.remainingFor(own), 7, "both Children were metered on the Root Bucket");
    assert.equal(
      builder.snapshot().exits.filter((exit) => exit.depth === 1).length,
      3,
      "three Children are ready under the Root",
    );

    // The acquisition path is the only one: a missing parent, a dead parent and a
    // non-Root parent are all refused without a purchase.
    assert.equal(await builder.addChild("root/missing"), null, "a missing parent is refused");
    assert.equal(await builder.addChild(first.id), null, "a Child is not a growth parent");
    assert.equal(
      relay.stats().changeRequests,
      4,
      "the refusals bought nothing: Root, build Child and two grown Children only",
    );
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("refill does not grow a Root beyond branch: 1 even when its Bucket can pay", async () => {
  const relay = await refillRelay();
  const registry = new RefillRegistry();
  try {
    const result = await runSlot({
      // One home Change: only the build's Root. The Root Bucket has Changes to
      // spare, but refill must not spend them growing past branch.
      ...refillOptions(relay, {
        roots: 1,
        branch: 1,
        holdMinutes: 0.03,
        tickMs: 2,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
      }),
      registry,
      slot: "local",
    });

    const local = registry.registered.filter((record) => record.slot === "local");
    assert.deepEqual(
      addressed(local.filter((record) => record.depth === 0)),
      ["198.51.100.10"],
      "home bought only the build's Root",
    );
    const children = addressed(local.filter((record) => record.depth === 1));
    assert.equal(children.length, 1, "Children are pinned at branch: refill bought none beyond it");
    assert.equal(
      relay.stats().changeRequests,
      2,
      "only the build's Root and its one Child were ever bought",
    );
    assert.equal(result.leasable, 2, "the Root and its branch Child are held");
    assert.equal(result.reason, "hold-complete");
  } finally {
    await relay.close();
  }
});

test("Child growth stops after K metered-empty purchases and resumes after the cooldown", async () => {
  const relay = await FakeRelay.start({
    // Build .10/.11/.12. Once holding, the second build Child (.12) dies, so
    // the Root sits below branch: 2 and refill may buy again. Its next two
    // metered buys repeat live held IPs (the surviving Child .11, then the
    // Root .10), so each is an empty purchase and a strike. After the
    // cooldown the next metered buy is the productive replacement Child.
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.11" },
      { kind: "changed", ip: "198.51.100.12" },
      { kind: "changed", ip: "198.51.100.11" },
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.13" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    // Five Changes on the Root Bucket: the two build Children, the two empty
    // purchases and the resumed Child. The resumed purchase spends the last
    // Change, so no further growth buy can follow it.
    viaExitChangesUsed: 5,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  const reports: RunnerReport[] = [];
  const state = { holding: false };
  try {
    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 1,
        branch: 2,
        holdMinutes: 0.06,
        tickMs: 3,
        saturationStrikes: 2,
        saturationCooldownMs: 200,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
      }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.12"]), state),
      report: (report) => {
        reports.push(report);
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(relay.stats().changeRequests, 6, "growth paused for the cooldown, then resumed");
    const children = addressed(
      registry.registered.filter((record) => record.slot === "local" && record.depth === 1),
    );
    assert.deepEqual(
      children,
      ["198.51.100.11", "198.51.100.12", "198.51.100.13"],
      "only the build Children and the replacement were bought",
    );
    const times = relay.stats().changeRequestTimes;
    assert.ok(times.length === 6);
    assert.ok(
      (times[5] ?? 0) - (times[4] ?? 0) >= 150,
      "the resumed Child came after the cooldown, not during it",
    );
    assert.equal(
      result.leasable,
      3,
      "the Root, the surviving build Child and the replacement are held",
    );
    assert.equal(result.reason, "hold-complete", "a saturated Root Bucket keeps holding");
  } finally {
    await relay.close();
  }
});

test("Child growth stops at branch, whatever the Root Bucket's Allowance", async () => {
  // Allowance to spare: the Root Bucket has two Changes left after the
  // build's Child spends one, but branch: 1 is already reached, so refill
  // buys nothing more.
  {
    const relay = await FakeRelay.start({
      changes: distinctChanges(10),
      changesUsed: 0,
      changesLimit: 10,
      viaExitChangesUsed: 8,
      tunnelHosts: TUNNELS,
    });
    const registry = new RefillRegistry();
    try {
      const result = await runSlot({
        ...refillOptions(relay, {
          roots: 1,
          branch: 1,
          holdMinutes: 0.03,
          tickMs: 2,
          bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
        }),
        registry,
        slot: "local",
      });

      assert.equal(
        addressed(
          registry.registered.filter((record) => record.slot === "local" && record.depth === 1),
        ).length,
        1,
        "only the build Child: branch stopped growth with Allowance to spare",
      );
      assert.equal(
        relay.stats().changeRequests,
        2,
        "the Root and the build Child only; the spare Allowance was never spent",
      );
      assert.equal(result.leasable, 2);
    } finally {
      await relay.close();
    }
  }

  // Cap: the Root Bucket has far more Changes than Children allowed, so only
  // the branch target can stop refill growth.
  {
    const relay = await FakeRelay.start({
      changes: distinctChanges(40),
      changesUsed: 0,
      changesLimit: 30,
      viaExitChangesUsed: 0,
      tunnelHosts: TUNNELS,
    });
    const registry = new RefillRegistry();
    try {
      const result = await runSlot({
        ...refillOptions(relay, {
          roots: 1,
          branch: 1,
          holdMinutes: 0.05,
          tickMs: 2,
          bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
        }),
        registry,
        slot: "local",
      });

      assert.equal(MAX_BRANCH, 10, "the Child hard backstop is the configured 10");
      assert.equal(
        relay.stats().changeRequests,
        2,
        "one Root and its branch: 1 Child; refill never bought toward MAX_BRANCH",
      );
      assert.equal(
        addressed(
          registry.registered.filter((record) => record.slot === "local" && record.depth === 1),
        ).length,
        1,
        "the Root stopped at branch, far below the Child maximum",
      );
      assert.equal(result.leasable, 2);
    } finally {
      await relay.close();
    }
  }
});

test("one saturated Root Bucket does not block a productive sibling Root Bucket", async () => {
  const relay = await FakeRelay.start({
    // Once holding, each Root's build Child dies, leaving both Roots below
    // branch: 1. Root 1's first refill buy repeats Root 1's own live IP: a
    // metered empty purchase, which saturates its Bucket with K = 1. Root 2's
    // refill then buys its replacement Child on its own Bucket.
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.11" },
      { kind: "changed", ip: "198.51.100.12" },
      { kind: "changed", ip: "198.51.100.13" },
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.14" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    // Two Changes per Root Bucket: Root 1 spends one on its build Child and one
    // on the strike; Root 2 spends one on its build Child and one on the
    // replacement Child.
    viaExitChangesUsed: 8,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  const reports: RunnerReport[] = [];
  const state = { holding: false };
  try {
    const result = await runSlot({
      // Both initial Roots spend the home Allowance, so Root growth cannot
      // compete with the Child refill this test measures.
      ...refillOptions(relay, {
        roots: 2,
        branch: 1,
        holdMinutes: 0.05,
        tickMs: 3,
        saturationStrikes: 1,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 2 }),
      }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.11", "198.51.100.13"]), state),
      report: (report) => {
        reports.push(report);
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(
      relay.stats().changeRequests,
      6,
      "Root 1's saturated Bucket was not retried; Root 2's Child was bought",
    );
    const local = registry.registered.filter((record) => record.slot === "local");
    assert.deepEqual(
      addressed(local.filter((record) => record.depth === 0)),
      ["198.51.100.10", "198.51.100.12"],
      "both Roots were built and neither grew a new Root",
    );
    assert.deepEqual(
      addressed(local.filter((record) => record.depth === 1)),
      ["198.51.100.11", "198.51.100.13", "198.51.100.14"],
      "Root 2 replaced its Child while Root 1's Bucket was saturated",
    );
    assert.equal(result.leasable, 3, "both Roots and the replacement Child are held");
    assert.equal(result.reason, "hold-complete");
  } finally {
    await relay.close();
  }
});

test("stop and drain interrupt a Child-buying growth pass", async () => {
  for (const action of ["stop", "drain"] as const) {
    const relay = await FakeRelay.start({
      changes: distinctChanges(40),
      changesUsed: 0,
      changesLimit: 30,
      tunnelHosts: TUNNELS,
    });
    const registry = new RefillRegistry();
    const inbox = new CommandInbox();
    const state = { holding: false };
    const acks: Array<Promise<string>> = [];
    let queued = false;
    registry.onRegister = (record) => {
      // The first Child registered after the build is the replacement bought
      // once the build Child retires below branch. Queue the command there:
      // the pass must apply it before buying another Child.
      if (record.depth !== 1 || !state.holding || queued) return;
      queued = true;
      acks.push(inbox.push(controlCommand(action)));
    };
    try {
      const result = await runSlot({
        ...refillOptions(relay, {
          roots: 1,
          branch: 1,
          holdMinutes: 0.05,
          tickMs: 2,
          bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
        }),
        registry,
        slot: "local",
        inbox,
        probe: holdingProbe(new Set(["198.51.100.11"]), state),
        report: (report) => {
          if (report.phase === "holding") state.holding = true;
        },
      });
      const [ack] = await Promise.all(acks);

      assert.equal(ack, action === "stop" ? "stopped" : "draining");
      assert.equal(
        relay.stats().changeRequests,
        3,
        `${action}: one replacement Child, then no second buy`,
      );
      assert.equal(result.reason, action === "stop" ? "stop-requested" : "drained");
      assert.equal(result.recycle, action === "drain");
      assert.equal(
        result.leasable,
        2,
        `${action}: the Root and the replacement Child are held`,
      );
    } finally {
      await relay.close();
    }
  }
});

// ---------------------------------------------------------------------------
// Early rotation (supply-rotation ticket 01).
//
// A Slot stops holding when it can no longer grow: its own Bucket (the one named
// by its egress IP, and the only source of new Roots) is dry, and the pool is
// under the configured starting shape. These tests drive the same `runSlot` seam
// as the rest of the file and assert only what an operator sees: how long the
// hold ran, why it ended, whether the workflow would recycle, what the relay was
// asked to spend, and the log line that explains it.
// ---------------------------------------------------------------------------

/**
 * How long the Slot held, with the build's own duration removed. A rotation ends
 * the hold on the first tick; a full hold spends `holdMinutes`. Normalising by
 * the build keeps the assertion honest on a slow machine.
 */
function heldFor(started: number, reports: TreeReport[]): number {
  const buildMs = Math.max(0, ...reports.map((report) => report.durationMs));
  return Date.now() - started - buildMs;
}

test("a spent own Bucket below the shape rotates within a tick and stops the Child spend", async () => {
  // One home Change buys the build's Root and its branch: 1 Child, metered on
  // the Root Bucket, which then still has nine Changes. The threshold is above
  // the largest forest one Root can reach, so the pool stays below shape and
  // the spent own Bucket rotates instead of holding.
  const relay = await refillRelay(0);
  const lines: string[] = [];
  let changesAtRotation = -1;
  const started = Date.now();
  try {
    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 3,
        branch: 0,
        rotateBelow: 20,
        holdMinutes: 0.02,
        tickMs: 10,
        probeIntervalMs: 0,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
        log: (line) => {
          if (line.startsWith("rotate:")) changesAtRotation = relay.stats().changeRequests;
          lines.push(line);
        },
      }),
      slot: "local",
    });

    assert.equal(result.reason, "budget-exhausted");
    assert.equal(result.recycle, true, "the workflow sends a fresh runner");
    assert.equal(result.reports[0]?.leasable, 2, "the build held its Root and Child");
    assert.equal(
      result.leasable,
      2,
      "at branch, hold ticks bought no Children before rotating",
    );
    assert.ok(changesAtRotation > 1, "the rotation tick's Change count was captured");
    assert.equal(
      relay.stats().changeRequests,
      changesAtRotation,
      "rotation bought nothing after the tick it fired on",
    );
    assert.ok(
      heldFor(started, result.reports) < 400,
      "the Cycle ended within a tick, not at holdMinutes",
    );
    assert.ok(
      lines.includes(
        `rotate: own Bucket exhausted, ${result.leasable} leasable under 20, ` +
          "recycling for a fresh egress IP",
      ),
      `the rotation line explains itself; got ${JSON.stringify(lines)}`,
    );
  } finally {
    await relay.close();
  }
});

test("rotation publishes the forest the Slot actually held", async () => {
  // The Root Bucket's two Changes are spent on the build's branch: 2 Children,
  // then the spent own Bucket rotates. The cockpit's last report must be that
  // forest, published after the rotation, not the hold's opening publish.
  const relay = await refillRelay(8);
  const events: string[] = [];
  try {
    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 4,
        branch: 2,
        holdMinutes: 0.005,
        tickMs: 10,
        probeIntervalMs: 0,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
        log: (line) => {
          if (line.startsWith("rotate:")) events.push("rotate");
        },
      }),
      slot: "local",
      report: (report) => events.push(`report:${report.phase}:${report.leasable}`),
    });

    assert.equal(result.reason, "budget-exhausted");
    assert.equal(result.leasable, 3, "the Root and its two build Children");
    const rotateAt = events.indexOf("rotate");
    assert.ok(rotateAt >= 0, `the Slot rotated; got ${JSON.stringify(events)}`);
    assert.ok(
      events.slice(rotateAt).some((event) => event.startsWith("report:")),
      `a report followed the rotation; got ${JSON.stringify(events)}`,
    );
    assert.equal(
      events.at(-1),
      `report:holding:${result.leasable}`,
      "the last report is the state the Slot held",
    );
  } finally {
    await relay.close();
  }
});

test("a spent own Bucket with the pool at the threshold holds the full holdMinutes", async () => {
  // Build .10/.11, then refuse the next Root: home is dry while its ledger still
  // shows allowance, so a runner that ignored the refusal would ask again on every
  // hold tick. The pool is exactly the requested shape, so the Slot holds.
  const relay = await FakeRelay.start({
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.11" },
      { kind: "not-available" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    // One Change per Root Bucket: the single build Child, no growth.
    viaExitChangesUsed: 9,
    tunnelHosts: TUNNELS,
  });
  const state = { holding: false };
  let heldProbes = 0;
  const started = Date.now();
  try {
    const result = await runSlot({
      // One home Change: one Root and its Child. The second Root was refused, so
      // the final reason is budget-exhausted; only the elapsed time says the
      // threshold did not fire early.
      ...refillOptions(relay, {
        roots: 2,
        branch: 1,
        holdMinutes: 0.005,
        tickMs: 10,
        probeIntervalMs: 0,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 10 }),
      }),
      slot: "local",
      probe: async (input): Promise<ProbeResult> => {
        if (state.holding) heldProbes += 1;
        return { kind: "ok", ip: input.ip, country: "US" };
      },
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(result.leasable, 2, "the Root and its Child are the starting shape");
    assert.equal(result.reason, "budget-exhausted");
    assert.equal(result.recycle, true);
    assert.ok(heldProbes > 0, "the hold ran probe/refill ticks");
    assert.ok(
      heldFor(started, result.reports) >= 200,
      "at the threshold the Slot held for holdMinutes instead of rotating",
    );
    assert.equal(
      relay.stats().changeRequests,
      3,
      "the refused Root was the last Change asked for; the spent Bucket was not retried",
    );
  } finally {
    await relay.close();
  }
});

test("every reachable Bucket spent with zero leasable exits ends the hold immediately", async () => {
  // One Change per Root Bucket: the single build Child, no growth.
  const relay = await FakeRelay.start({
    changes: distinctChanges(10),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 9,
    tunnelHosts: TUNNELS,
  });
  const state = { holding: false };
  const started = Date.now();
  try {
    const result = await runSlot({
      // One home Change buys the tree; when the probe retires its Root the pool is
      // empty and the spent Bucket cannot replace it. `rotateBelow: 1` is the
      // "empty pool" threshold, not a special case.
      ...refillOptions(relay, {
        roots: 1,
        branch: 1,
        rotateBelow: 1,
        holdMinutes: 0.005,
        tickMs: 5,
        probeIntervalMs: 0,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
      }),
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.10"]), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(result.leasable, 0, "the dead Root took its Child with it");
    assert.equal(result.reason, "budget-exhausted");
    assert.equal(result.recycle, true);
    assert.equal(relay.stats().changeRequests, 2, "nothing further could be bought");
    assert.ok(heldFor(started, result.reports) < 250, "an empty Slot does not wait out the hold");
  } finally {
    await relay.close();
  }
});

test("relay refusals of the Bucket itself count as dry; a limit with allowance is a throttle", async () => {
  const cases: Array<{ label: string; responses: FakeChange[]; requests: number }> = [
    {
      label: "limit after throttle retries",
      responses: [{ kind: "limit" }, { kind: "limit" }, { kind: "limit" }],
      requests: 4,
    },
    { label: "not-available", responses: [{ kind: "not-available" }], requests: 2 },
    { label: "not-entitled", responses: [{ kind: "not-entitled" }], requests: 2 },
    {
      label: "exit-unavailable with limits",
      responses: [{ kind: "exit-unavailable", limitReached: true }],
      requests: 2,
    },
  ];

  for (const refusal of cases) {
    // One Change per Root Bucket: no Child growth competes with the home refusal.
    const relay = await FakeRelay.start({
      changes: [{ kind: "changed", ip: "198.51.100.10" }, ...refusal.responses],
      changesUsed: 0,
      changesLimit: 10,
      viaExitChangesUsed: 10,
      tunnelHosts: TUNNELS,
    });
    const started = Date.now();
    try {
      const result = await runSlot({
        // The build spends one home Change and leaves nine; the refill Root is
        // refused, which must be dry rather than waited out.
        ...refillOptions(relay, {
          roots: 1,
          branch: 0,
          rotateBelow: 2,
          holdMinutes: 0.005,
          tickMs: 5,
          probeIntervalMs: 0,
          bucketReader: async () => ({ ...idleBucket(), changesLimit: 10 }),
        }),
        slot: "local",
      });

      assert.equal(result.leasable, 1, `${refusal.label}: the Root is still held`);
      assert.equal(result.reason, "budget-exhausted", refusal.label);
      assert.equal(result.recycle, true, `${refusal.label}: a refusal is not waited out`);
      assert.ok(
        heldFor(started, result.reports) < 300,
        `${refusal.label}: the Cycle ends at once`,
      );
      assert.ok(
        relay.stats().changeRequests <= refusal.requests,
        `${refusal.label}: no Change was asked for after the Bucket was refused`,
      );
    } finally {
      await relay.close();
    }
  }
});

test("a limit answered with allowance still left is retried as a throttle, not dry", async () => {
  const relay = await FakeRelay.start({
    // The refill Root is throttled once and the retry is productive; the Slot then
    // keeps buying. A dry reading would have rotated with the pool far below 1000.
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "limit" },
      { kind: "changed", ip: "198.51.100.12" },
      { kind: "changed", ip: "198.51.100.13" },
      { kind: "changed", ip: "198.51.100.14" },
      { kind: "changed", ip: "198.51.100.15" },
      { kind: "changed", ip: "198.51.100.16" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 10,
    tunnelHosts: TUNNELS,
  });
  try {
    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 1,
        branch: 0,
        rotateBelow: 1_000,
        // One hold tick, longer than the hold itself: the refill pass runs once.
        holdMinutes: 0.005,
        tickMs: 400,
        probeIntervalMs: 0,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 10 }),
      }),
      slot: "local",
    });

    assert.equal(result.reason, "hold-complete", "a throttle is not dryness");
    assert.equal(result.recycle, true);
    assert.ok(relay.stats().changeRequests >= 3, "the throttled Root was retried, not dropped");
    assert.ok(result.leasable > 1, "the retry and later purchases grew the pool");
  } finally {
    await relay.close();
  }
});

test("an unmetered own Bucket holds its full time and is never treated as spent", async () => {
  const relay = await refillRelay(10);
  const reports: RunnerReport[] = [];
  const started = Date.now();
  try {
    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 1,
        branch: 0,
        rotateBelow: 3,
        holdMinutes: 0.005,
        tickMs: 5,
        probeIntervalMs: 60_000,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: null }),
      }),
      slot: "local",
      report: (report) => reports.push(report),
    });

    assert.equal(result.leasable, 2, "the Root and its Child are held on an unmetered account");
    assert.equal(result.reason, "hold-complete", "an unmetered Bucket is not spent");
    assert.equal(result.recycle, true);
    assert.ok(heldFor(started, result.reports) >= 200, "the whole hold ran");
    assert.equal(relay.stats().changeRequests, 2, "no Change was needed during the hold");
    assert.equal(
      reports.at(-1)?.leasable,
      result.leasable,
      "the hold-complete path published the forest it held",
    );
    assert.equal(reports.at(-1)?.phase, "holding", "the last report is the hold's own state");
  } finally {
    await relay.close();
  }
});

test("a relay reset announced before the hold ends reopens the Bucket instead of rotating", async () => {
  const state = { holding: false };
  const relay = await FakeRelay.start({
    // Build .10/.11, refuse the next home Root, then buy a productive Replacement.
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.11" },
      { kind: "not-available" },
      { kind: "changed", ip: "198.51.100.12" },
      { kind: "changed", ip: "198.51.100.13" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 9,
    tunnelHosts: TUNNELS,
  });
  const started = Date.now();
  try {
    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 1,
        branch: 1,
        rotateBelow: 3,
        // The first tick is later than the announced reset, so the exhausted Bucket
        // is `filling` by the time rotation is asked. Without the reset, the pool
        // at 2 leasable under 3 would have rotated.
        holdMinutes: 0.008,
        tickMs: 200,
        probeIntervalMs: 0,
        bucketReader: async () => ({
          ...idleBucket(),
          changesLimit: 2,
          resetAt: new Date(Date.now() + 100).toISOString(),
        }),
        log: () => {},
      }),
      registry: undefined,
      slot: "local",
      probe: holdingProbe(new Set(), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(result.reason, "hold-complete", "the reset made rotating unnecessary");
    assert.equal(result.recycle, true);
    assert.ok(heldFor(started, result.reports) >= 300, "the Slot kept holding");
    assert.ok(result.leasable >= 4, "it bought a fresh Root tree after the reset");
    assert.ok(
      relay.stats().changeRequests >= 5,
      "the reopened Bucket was asked for a Change, and paid for it",
    );
  } finally {
    await relay.close();
  }
});

test("the threshold edge: 0 disables, non-finite falls back, huge rotates", async () => {
  const cases: Array<{ rotateBelow: number; rotates: boolean }> = [
    { rotateBelow: 0, rotates: false },
    { rotateBelow: Number.NaN, rotates: true },
    { rotateBelow: Number.POSITIVE_INFINITY, rotates: true },
    { rotateBelow: 5_000, rotates: true },
  ];

  for (const edge of cases) {
    const relay = await refillRelay(10);
    const started = Date.now();
    try {
      const result = await runSlot({
        // One home Change: one Root, pool 1. The default threshold is roots: 3, so
        // a fallback rotates; a clamped 0 holds.
        ...refillOptions(relay, {
          roots: 3,
          branch: 0,
          rotateBelow: edge.rotateBelow,
          holdMinutes: 0.005,
          tickMs: 5,
          probeIntervalMs: 60_000,
          bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
        }),
        slot: "local",
      });

      assert.equal(result.reason, "budget-exhausted");
      assert.equal(result.leasable, 1);
      const held = heldFor(started, result.reports);
      if (edge.rotates) {
        assert.ok(held < 200, `rotateBelow ${String(edge.rotateBelow)} rotated early`);
      } else {
        assert.ok(held >= 200, `rotateBelow ${String(edge.rotateBelow)} held the full time`);
      }
      assert.ok(
        relay.stats().changeRequests <= 2,
        `rotateBelow ${String(edge.rotateBelow)} bought nothing it could not pay for`,
      );
    } finally {
      await relay.close();
    }
  }
});

test("drain with a spent Bucket and a below-threshold pool finishes the hold", async () => {
  const relay = await refillRelay(10);
  const inbox = new CommandInbox();
  const acks: Array<Promise<string>> = [];
  const reports: RunnerReport[] = [];
  const started = Date.now();
  let queued = false;
  try {
    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 3,
        branch: 0,
        holdMinutes: 0.005,
        tickMs: 10,
        probeIntervalMs: 60_000,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
      }),
      slot: "local",
      inbox,
      report: (report) => {
        reports.push(report);
        if (queued) return;
        queued = true;
        acks.push(inbox.push(controlCommand("drain")));
      },
    });
    const [ack] = await Promise.all(acks);

    assert.equal(ack, "draining");
    assert.equal(result.reason, "drained");
    assert.equal(result.recycle, true);
    assert.equal(result.leasable, 1, "the health it held is kept to the end");
    assert.ok(
      heldFor(started, result.reports) >= 200,
      "draining is not silently converted into an early recycle",
    );
    assert.equal(reports.at(-1)?.phase, "draining", "the drain path published its own state");
    assert.equal(reports.at(-1)?.leasable, result.leasable, "and the forest it held");
  } finally {
    await relay.close();
  }
});

test("drain stops new exit-fill and tunnel acquisition while finishing the hold", async () => {
  const relay = await refillRelay(0);
  const inbox = new CommandInbox();
  const acks: Array<Promise<string>> = [];
  let exitFillCalls = 0;
  let queued = false;
  try {
    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 1,
        branch: 0,
        holdMinutes: 0.01,
        tickMs: 5,
        probeIntervalMs: 60_000,
      }),
      slot: "local",
      inbox,
      exitFillPool: {
        async fetchExitFillCandidates() {
          exitFillCalls += 1;
          return { records: [], cooling: [] };
        },
        async reportVerdicts() {},
      },
      exitFillFeeds: [],
      report: (report) => {
        if (queued || report.phase !== "holding") return;
        queued = true;
        acks.push(inbox.push(controlCommand("drain")));
      },
    });
    const [ack] = await Promise.all(acks);

    assert.equal(ack, "draining");
    assert.equal(exitFillCalls, 0, "drain prevents any new exit-fill or tunnel acquisition pass");
    assert.equal(result.reason, "drained");
    assert.equal(result.recycle, true);
    assert.ok(result.leasable >= 1, "the held exits finish the hold");
  } finally {
    await relay.close();
  }
});

test("stop during a below-threshold hold wins with stop-requested and no recycle", async () => {
  const relay = await refillRelay(10);
  const inbox = new CommandInbox();
  const acks: Array<Promise<string>> = [];
  const reports: RunnerReport[] = [];
  const started = Date.now();
  let queued = false;
  try {
    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 3,
        branch: 0,
        holdMinutes: 0.05,
        tickMs: 10,
        probeIntervalMs: 60_000,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
      }),
      slot: "local",
      inbox,
      report: (report) => {
        reports.push(report);
        if (queued) return;
        queued = true;
        acks.push(inbox.push(controlCommand("stop")));
      },
    });
    const [ack] = await Promise.all(acks);

    assert.equal(ack, "stopped");
    assert.equal(result.reason, "stop-requested");
    assert.equal(result.recycle, false, "a stopped Slot must not come back as a new runner");
    assert.equal(result.leasable, 1);
    assert.ok(Date.now() - started < 1_000, "stop is immediate");
    assert.equal(reports.at(-1)?.phase, "stopped", "the stop path published its own state");
    assert.equal(reports.at(-1)?.leasable, result.leasable, "and the forest it held");
  } finally {
    await relay.close();
  }
});

// ---------------------------------------------------------------------------
// Re-saturation (supply-rotation ticket 02).
//
// A Bucket that saturates once gets its cooldown and a fair second chance; the
// Slot holds through it and resumes buying. A Bucket that comes back metered-empty
// after that cooldown is dry. The exception is a first cooldown that would outlast
// the hold: waiting for it protects nothing. These cases drive `runSlot` so the
// decision is proven where every other hold behaviour is proven.
// ---------------------------------------------------------------------------

test("a first cooldown with a below-threshold pool holds and resumes buying", async () => {
  const lines: string[] = [];
  const relay = await FakeRelay.start({
    // Build .10; the first refill Root .12 is shadowed; after the cooldown the
    // retry buys .14, and the pass then spends the last Change on .16.
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.12" },
      { kind: "changed", ip: "198.51.100.14" },
      { kind: "changed", ip: "198.51.100.16" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    // The Root Bucket has no Allowance, so nothing but home can be bought.
    viaExitChangesUsed: 10,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  const state = { holding: false };
  const started = Date.now();
  try {
    await registerOther(registry, ["198.51.100.12"]);

    const result = await runSlot({
      // Four home Changes: the build, the shadowed first attempt, and two Roots
      // after the cooldown. The pool stays below the requested shape of 3
      // throughout the first cooldown, so only the cooldown rule can keep it
      // holding.
      ...refillOptions(relay, {
        roots: 1,
        branch: 0,
        rotateBelow: 3,
        holdMinutes: 0.02,
        tickMs: 5,
        probeIntervalMs: 0,
        saturationStrikes: 1,
        saturationCooldownMs: 200,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 4 }),
        log: (line) => lines.push(line),
      }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(result.reason, "hold-complete", "a first cooldown is not dryness");
    assert.equal(result.recycle, true);
    assert.equal(result.leasable, 3, "the build Root and both resumed Roots are held");
    assert.equal(relay.stats().changeRequests, 4, "the cooldown spent nothing, then retried");
    const times = relay.stats().changeRequestTimes;
    assert.ok(
      (times[2] ?? 0) - (times[1] ?? 0) >= 150,
      "the retry came after the cooldown, not during it",
    );
    assert.ok(
      registry.registered.some(
        (record) => record.slot === "local" && record.ip === "198.51.100.14" && record.depth === 0,
      ),
      "the resumed Bucket bought a new Root",
    );
    assert.ok(
      !lines.some((line) => line.startsWith("rotate:")),
      `a first cooldown that fits the hold rotates nothing; got ${JSON.stringify(lines)}`,
    );
    assert.ok(
      heldFor(started, result.reports) >= 700,
      "the Slot held to holdMinutes, it did not end early",
    );
  } finally {
    await relay.close();
  }
});

test("a post-cooldown metered empty with a below-threshold pool recycles", async () => {
  const lines: string[] = [];
  const relay = await FakeRelay.start({
    // Build .10; .12 is the first cooldown; .14 comes back metered-empty after it.
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.12" },
      { kind: "changed", ip: "198.51.100.14" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 10,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  const state = { holding: false };
  const started = Date.now();
  try {
    await registerOther(registry, ["198.51.100.12", "198.51.100.14"]);

    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 1,
        branch: 0,
        rotateBelow: 3,
        holdMinutes: 0.02,
        tickMs: 5,
        probeIntervalMs: 0,
        saturationStrikes: 1,
        saturationCooldownMs: 200,
        // Allowance remains after the retry: the rotation is the cooldown rule,
        // not a spent ledger.
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 10 }),
        log: (line) => lines.push(line),
      }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(result.reason, "budget-exhausted");
    assert.equal(result.recycle, true, "a stuck Bucket sends a fresh runner");
    assert.equal(result.leasable, 1, "only the build Root is still held");
    assert.equal(relay.stats().changeRequests, 3, "one retry after the cooldown, then rotation");
    assert.ok(
      heldFor(started, result.reports) < 900,
      "the Cycle ended after the retry, not at holdMinutes",
    );
    assert.ok(
      lines.includes(
        "rotate: own Bucket re-saturated, 1 leasable under 3, recycling for a fresh egress IP",
      ),
      `the rotation line names the re-saturation; got ${JSON.stringify(lines)}`,
    );
  } finally {
    await relay.close();
  }
});

test("the same post-cooldown metered empty at the threshold keeps holding", async () => {
  const lines: string[] = [];
  const relay = await FakeRelay.start({
    // Build .10; .12 and .14 are both metered-empty home Roots. .16 is the
    // productive Root the third cooldown could buy, but the hold ends first.
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.12" },
      { kind: "changed", ip: "198.51.100.14" },
      { kind: "changed", ip: "198.51.100.16" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 10,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  const state = { holding: false };
  const started = Date.now();
  try {
    await registerOther(registry, ["198.51.100.12", "198.51.100.14"]);

    const result = await runSlot({
      // The build holds 1 leasable Exit, exactly the requested shape, so the same
      // re-saturation that rotates the test above must not throw the pool away.
      ...refillOptions(relay, {
        roots: 1,
        branch: 0,
        rotateBelow: 1,
        holdMinutes: 0.02,
        tickMs: 5,
        probeIntervalMs: 0,
        saturationStrikes: 1,
        saturationCooldownMs: 200,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 4 }),
        log: (line) => lines.push(line),
      }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(result.reason, "hold-complete", "the pool is at the shape asked for");
    assert.equal(result.recycle, true);
    assert.equal(result.leasable, 2, "the build Root and the Root bought after the cooldown");
    assert.equal(relay.stats().changeRequests, 4);
    assert.ok(
      heldFor(started, result.reports) >= 700,
      "at the threshold the Slot held to holdMinutes",
    );
    assert.ok(
      !lines.some((line) => line.startsWith("rotate:")),
      `a dry Bucket with a full pool rotates nothing; got ${JSON.stringify(lines)}`,
    );
  } finally {
    await relay.close();
  }
});

test("an expired cooldown alone rotates nothing", async () => {
  const lines: string[] = [];
  const relay = await FakeRelay.start({
    // Build .10/.11; the build Child .11 is already held by another live Slot, so
    // its drop forces the pre-hold refill. That refill buys .12, also shadowed,
    // which saturates home before the hold begins. No probe sweep runs during the
    // hold, so the cooldown simply expires without a retry.
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.11" },
      { kind: "changed", ip: "198.51.100.12" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    // One Change for the build Child, none for growth.
    viaExitChangesUsed: 9,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  const state = { holding: false };
  const started = Date.now();
  try {
    await registerOther(registry, ["198.51.100.11", "198.51.100.12"]);

    const result = await runSlot({
      // `probeIntervalMs` is longer than the whole hold: the Shadowed home buy
      // happened before the hold, and nothing asks home for another Change after
      // the cooldown elapses. The Bucket is `filling` with one cooldown used.
      ...refillOptions(relay, {
        roots: 1,
        branch: 1,
        rotateBelow: 3,
        holdMinutes: 0.02,
        tickMs: 5,
        probeIntervalMs: 60_000,
        saturationStrikes: 1,
        saturationCooldownMs: 100,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 10 }),
        log: (line) => lines.push(line),
      }),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(), state),
      report: (report) => {
        if (report.phase === "holding") state.holding = true;
      },
    });

    assert.equal(result.reason, "hold-complete", "time alone is not a re-saturation");
    assert.equal(result.recycle, true);
    assert.equal(result.leasable, 1, "the build Root is still held");
    assert.ok(
      !lines.some((line) => line.startsWith("rotate:")),
      `an expired cooldown rotates nothing; got ${JSON.stringify(lines)}`,
    );
    assert.ok(heldFor(started, result.reports) >= 700, "the Slot held its full time");
  } finally {
    await relay.close();
  }
});

test("a first cooldown that outlasts the hold rotates immediately", async () => {
  const lines: string[] = [];
  const relay = await FakeRelay.start({
    changes: [
      { kind: "changed", ip: "198.51.100.10" },
      { kind: "changed", ip: "198.51.100.12" },
    ],
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 10,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  const started = Date.now();
  try {
    await registerOther(registry, ["198.51.100.12"]);

    const result = await runSlot({
      // A ten-second cooldown against a 1.2-second hold: waiting for it protects
      // nothing, so the first saturation is the one case that rotates at once.
      ...refillOptions(relay, {
        roots: 1,
        branch: 0,
        rotateBelow: 3,
        holdMinutes: 0.02,
        tickMs: 5,
        probeIntervalMs: 0,
        saturationStrikes: 1,
        saturationCooldownMs: 10_000,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 10 }),
        log: (line) => lines.push(line),
      }),
      registry,
      slot: "local",
    });

    assert.equal(result.reason, "budget-exhausted");
    assert.equal(result.recycle, true);
    assert.equal(result.leasable, 1, "the build Root is still held");
    assert.equal(relay.stats().changeRequests, 2, "nothing is bought for a cooldown that cannot finish");
    assert.ok(
      heldFor(started, result.reports) < 700,
      "the Cycle ended at the first cooldown, not at holdMinutes",
    );
    assert.ok(
      lines.includes(
        "rotate: own Bucket cooldown outlasts hold, 1 leasable under 3, " +
          "recycling for a fresh egress IP",
      ),
      `the rotation line names the exception; got ${JSON.stringify(lines)}`,
    );
  } finally {
    await relay.close();
  }
});

test("each root built during the build publishes a building report with its exits already registered", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const registry = new RecordingRegistry();
  const reports: RunnerReport[] = [];
  const registeredAtReport: number[] = [];
  try {
    const result = await runSlot({
      ...slotOptions(relay, { roots: 3, branch: 1 }),
      registry,
      slot: "local",
      report: (report) => {
        reports.push(report);
        registeredAtReport.push(
          registry.registered.filter((record) => record.slot === "local").length,
        );
      },
    });

    const building = reports.filter((report) => report.phase === "building");
    assert.deepEqual(
      building.map((report) => report.leasable),
      [2, 4, 6],
      "one superseding building report per root, carrying the cumulative forest",
    );
    assert.deepEqual(
      building.map((report) => report.uniqueIps),
      [2, 4, 6],
      "unique IPs grow with each root settled during the build",
    );
    assert.deepEqual(
      building.map((report) => report.changesSpent),
      [2, 4, 6],
      "spend so far is visible after every root, not only at hold start",
    );
    const buildingIndexes = reports
      .map((report, index) => (report.phase === "building" ? index : -1))
      .filter((index) => index >= 0);
    assert.deepEqual(
      buildingIndexes.map((index) => registeredAtReport[index]),
      [2, 4, 6],
      "each root's exits are registered before its building report publishes",
    );
    assert.ok(
      building.every((report) => report.supplyReason === "filling"),
      "a filling supply names itself while the build is progressing",
    );
    assert.equal(result.leasable, 6);
  } finally {
    await relay.close();
  }
});

test("a refill that spends the last Change rotates in the same tick and reports the spend", async () => {
  const relay = await refillRelay(10);
  const registry = new RefillRegistry();
  const started = Date.now();
  try {
    const result = await runSlot({
      // Two home Changes: the build's Root and one refill Root, which leaves the
      // Bucket spent while the pool is under the configured shape.
      ...refillOptions(relay, {
        roots: 1,
        branch: 0,
        rotateBelow: 4,
        holdMinutes: 0.005,
        tickMs: 5,
        probeIntervalMs: 0,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 2 }),
      }),
      registry,
      slot: "local",
    });

    assert.equal(result.reason, "budget-exhausted");
    assert.equal(result.recycle, true);
    assert.equal(result.leasable, 2, "the build's Root and the refill's Root are leasable");
    assert.equal(
      result.changesSpent,
      2,
      "the Change the refill spent is reported, not lost by the early end",
    );
    assert.equal(relay.stats().changeRequests, 2);
    assert.ok(
      registry.registered.some(
        (record) => record.slot === "local" && record.ip === "198.51.100.11" && record.depth === 0,
      ),
      "the refill Root was bought before the decision was taken",
    );
    assert.ok(
      heldFor(started, result.reports) < 300,
      "the decision ran in the same tick as the purchase",
    );
  } finally {
    await relay.close();
  }
});

// ---------------------------------------------------------------------------
// Minimal floor and demand-gated growth (demand-driven-pool ticket 04).
//
// Flag on: startup builds one Root plus the configured branch floor (0 or 1).
// Growth buys one exit at a time only while pool demand exceeds leasable exits,
// rechecks after every settled purchase, and replaces a dead exit only when
// demand is still unmet. Flag off keeps the previous proactive shape.
// ---------------------------------------------------------------------------

test("flag on builds only the minimal floor at startup", async () => {
  for (const [floorBranch, expectedChildren] of [
    [0, 0],
    [1, 1],
  ] as const) {
    const relay = await FakeRelay.start({
      changes: distinctChanges(20),
      changesUsed: 0,
      changesLimit: 10,
      tunnelHosts: TUNNELS,
    });
    try {
      const result = await runSlot(
        refillOptions(relay, {
          roots: 5,
          branch: 3,
          branchFloor: floorBranch,
          demandDrivenGrowth: true,
          holdMinutes: 0,
          poolState: { demand: 0, leasable: 0, leased: 0 },
        }),
      );

      assert.equal(
        result.reports.length,
        1,
        `floor branch ${floorBranch}: one root tree, not the configured five`,
      );
      assert.equal(
        relay.stats().changeRequests,
        1 + expectedChildren,
        `floor branch ${floorBranch}: one root plus its floor children only`,
      );
      assert.equal(
        result.leasable,
        1 + expectedChildren,
        `floor branch ${floorBranch}: the floor is leasable`,
      );
      assert.equal(
        result.reports[0]?.exits.filter((exit) => exit.depth === 1).length,
        expectedChildren,
        `floor branch ${floorBranch}: children are capped by the branch floor`,
      );
    } finally {
      await relay.close();
    }
  }
});

test("flag off builds the previous proactive shape at startup", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(20),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  try {
    const result = await runSlot(
      refillOptions(relay, {
        roots: 2,
        branch: 2,
        branchFloor: 0,
        demandDrivenGrowth: false,
        holdMinutes: 0,
        poolState: { demand: 0, leasable: 0, leased: 0 },
      }),
    );

    assert.equal(result.reports.length, 2, "two roots built up front");
    assert.equal(relay.stats().changeRequests, 6, "both roots and both children each");
    assert.equal(result.leasable, 6);
  } finally {
    await relay.close();
  }
});

test("demand met at the minimal floor buys nothing", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(20),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  try {
    const result = await runSlot(
      refillOptions(relay, {
        roots: 5,
        branch: 2,
        branchFloor: 0,
        demandDrivenGrowth: true,
        holdMinutes: 0.02,
        tickMs: 2,
        probeIntervalMs: 0,
        poolState: { demand: 1, leasable: 1, leased: 0 },
      }),
    );

    assert.equal(relay.stats().changeRequests, 1, "no purchase beyond the floor Root");
    assert.equal(result.leasable, 1);
    assert.equal(result.reason, "hold-complete");
  } finally {
    await relay.close();
  }
});

test("demand-gated growth rechecks demand after each purchase settles", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(20),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const poolState: PoolState = { demand: 2, leasable: 0, leased: 0 };
  try {
    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 5,
        branch: 2,
        branchFloor: 0,
        demandDrivenGrowth: true,
        holdMinutes: 0,
        poolState,
      }),
      report: (report) => {
        if (poolState.demand === 0) return;
        if (report.leasable >= 2) {
          poolState.demand = 2;
          poolState.leasable = 2;
        }
      },
    });

    assert.equal(
      relay.stats().changeRequests,
      2,
      "the first child purchase met demand; no root purchase followed",
    );
    assert.equal(result.leasable, 2, "the floor Root and one child are held");
    assert.equal(result.reports.length, 1, "no extra Root tree was bought");
  } finally {
    await relay.close();
  }
});

test("unmet demand grows children and roots alternately on their own buckets", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(40),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 8,
    tunnelHosts: TUNNELS,
  });
  const registry = new RefillRegistry();
  try {
    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 5,
        branch: 2,
        branchFloor: 0,
        demandDrivenGrowth: true,
        holdMinutes: 0,
        poolState: { demand: 100, leasable: 0, leased: 0 },
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 3 }),
      }),
      registry,
      slot: "local",
    });

    assert.equal(relay.stats().changeRequests, 9, "three roots and their six children");
    assert.equal(result.reports.length, 3, "floor root plus two grown root trees");
    assert.equal(result.leasable, 9);
    const byBucket = new Map(result.bucketDays.map((counter) => [counter.bucket, counter]));
    assert.equal(byBucket.get("203.0.113.9")?.changesSpent, 3, "home paid for the three roots");
    assert.equal(byBucket.get("203.0.113.9")?.exitsAcquired, 3, "home acquired only roots");
    const rootIps = result.reports.map(
      (report) => report.exits.find((exit) => exit.depth === 0)?.ip ?? "",
    );
    assert.equal(rootIps.length, 3, "three live roots");
    for (const bucket of rootIps) {
      assert.equal(byBucket.get(bucket)?.changesSpent, 2, `${bucket} paid for its children`);
      assert.equal(byBucket.get(bucket)?.exitsAcquired, 2, `${bucket} acquired only children`);
    }
    const registeredDepths = registry.calls
      .filter((call) => call.kind === "register")
      .map((call) => call.depth);
    assert.deepEqual(
      registeredDepths.slice(0, 5),
      [0, 1, 0, 1, 0],
      "growth alternates child then grown root, child first, with root-only root purchases",
    );
    assert.equal(registeredDepths.length, 9);
  } finally {
    await relay.close();
  }
});

test("demand-gated growth preserves per-bucket pacing and charging", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(20),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 8,
    tunnelHosts: TUNNELS,
  });
  try {
    const result = await runSlot(
      refillOptions(relay, {
        roots: 5,
        branch: 2,
        branchFloor: 0,
        demandDrivenGrowth: true,
        pacingMs: 120,
        holdMinutes: 0,
        poolState: { demand: 100, leasable: 0, leased: 0 },
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
      }),
    );

    assert.equal(relay.stats().changeRequests, 3, "one root and its two grown children");
    assert.equal(result.reports.length, 1, "growth stayed on the floor root tree");
    assert.equal(result.leasable, 3, "the root and its two children are held");
    const times = relay.stats().changeRequestTimes;
    assert.ok(
      (times[2] ?? 0) - (times[1] ?? 0) >= 100,
      "the second child waited the root bucket's quiet window",
    );
    const byBucket = new Map(result.bucketDays.map((counter) => [counter.bucket, counter]));
    assert.equal(byBucket.get("203.0.113.9")?.changesSpent, 1, "home paid only for the root");
    assert.equal(byBucket.get("198.51.100.10")?.changesSpent, 2, "the root bucket paid the children");
  } finally {
    await relay.close();
  }
});

test("a death in surplus buys no replacement; a death leaving demand unmet does", async () => {
  for (const deadLeavesDemandUnmet of [false, true]) {
    const relay = await FakeRelay.start({
      changes: distinctChanges(12),
      changesUsed: 0,
      changesLimit: 10,
      tunnelHosts: TUNNELS,
    });
    const registry = new RefillRegistry();
    const state = { holding: false };
    const poolState: PoolState = deadLeavesDemandUnmet
      ? { demand: 3, leasable: 1, leased: 0 }
      : { demand: 0, leasable: 2, leased: 0 };
    try {
      const result = await runSlot({
        ...refillOptions(relay, {
          roots: 5,
          branch: 1,
          branchFloor: 1,
          demandDrivenGrowth: true,
          rotateBelow: 0,
          holdMinutes: 0.02,
          tickMs: 5,
          probeIntervalMs: 0,
          poolState,
          bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
        }),
        registry,
        slot: "local",
        probe: holdingProbe(new Set(["198.51.100.11"]), state),
        report: (report) => {
          if (report.phase === "holding") state.holding = true;
        },
      });

      if (deadLeavesDemandUnmet) {
        assert.equal(relay.stats().changeRequests, 3, "one replacement child was bought");
        assert.ok(
          registry.registered.some(
            (record) => record.slot === "local" && record.ip === "198.51.100.12" && record.depth === 1,
          ),
          "the replacement child registered",
        );
        assert.equal(result.leasable, 2, "the root and its replacement are held");
      } else {
        assert.equal(relay.stats().changeRequests, 2, "no replacement was bought in surplus");
        assert.equal(
          registry.registered.some(
            (record) => record.slot === "local" && record.ip === "198.51.100.12",
          ),
          false,
          "no replacement child registered",
        );
        assert.equal(result.leasable, 1, "only the surviving root is held");
      }
    } finally {
      await relay.close();
    }
  }
});

test("a demand-met minimal slot holds when its home bucket is dry; unmet demand still rotates", async () => {
  for (const demandUnmet of [false, true]) {
    const relay = await FakeRelay.start({
      changes: distinctChanges(4),
      changesUsed: 0,
      changesLimit: 10,
      viaExitChangesUsed: 10,
      tunnelHosts: TUNNELS,
    });
    const lines: string[] = [];
    const started = Date.now();
    try {
      const result = await runSlot(
        refillOptions(relay, {
          roots: 3,
          branch: 1,
          branchFloor: 0,
          demandDrivenGrowth: true,
          rotateBelow: 3,
          holdMinutes: 0.01,
          tickMs: 5,
          probeIntervalMs: 60_000,
          poolState: demandUnmet
            ? { demand: 2, leasable: 0, leased: 0 }
            : { demand: 0, leasable: 1, leased: 0 },
          bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
          log: (line) => lines.push(line),
        }),
      );

      if (demandUnmet) {
        assert.equal(result.reason, "budget-exhausted", "unmet demand rotates");
        assert.equal(result.recycle, true);
        assert.ok(heldFor(started, result.reports) < 400, "the dry home rotated early");
        assert.ok(
          lines.some((line) => line.startsWith("rotate: own Bucket exhausted")),
          `the rotation line names the dry home; got ${JSON.stringify(lines)}`,
        );
      } else {
        assert.equal(result.reason, "hold-complete", "demand met keeps the minimal slot");
        assert.equal(result.recycle, true);
        assert.ok(heldFor(started, result.reports) >= 400, "the slot held its whole hold");
        assert.equal(
          lines.some((line) => line.startsWith("rotate:")),
          false,
          `demand met does not rotate for low root count; got ${JSON.stringify(lines)}`,
        );
      }
    } finally {
      await relay.close();
    }
  }
});

test("snapshot-realistic leased exits count as supply: demand 2, leased 2, leasable 0 buys nothing and does not rotate", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(4),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 10,
    tunnelHosts: TUNNELS,
  });
  const lines: string[] = [];
  const started = Date.now();
  try {
    const result = await runSlot(
      refillOptions(relay, {
        roots: 3,
        branch: 1,
        branchFloor: 0,
        demandDrivenGrowth: true,
        rotateBelow: 3,
        holdMinutes: 0.01,
        tickMs: 5,
        probeIntervalMs: 60_000,
        poolState: { demand: 2, leased: 2, leasable: 0 },
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 1 }),
        log: (line) => lines.push(line),
      }),
    );

    assert.equal(relay.stats().changeRequests, 1, "only the floor root was bought");
    assert.equal(result.reason, "hold-complete", "demand 2 met by 2 leased exits holds");
    assert.equal(result.recycle, true);
    assert.ok(heldFor(started, result.reports) >= 400, "the slot held its whole hold");
    assert.equal(result.leasable, 1, "the floor root remains held");
    assert.equal(
      lines.some((line) => line.startsWith("rotate:")),
      false,
      `leased supply must count toward demand; got ${JSON.stringify(lines)}`,
    );
  } finally {
    await relay.close();
  }
});

test("unmet demand of 1 with branch 2 buys a root-only change and stops once met", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(10),
    changesUsed: 0,
    changesLimit: 10,
    viaExitChangesUsed: 10,
    tunnelHosts: TUNNELS,
  });
  const poolState: PoolState = { demand: 2, leasable: 0, leased: 1 };
  try {
    const result = await runSlot({
      ...refillOptions(relay, {
        roots: 5,
        branch: 2,
        branchFloor: 0,
        demandDrivenGrowth: true,
        holdMinutes: 0,
        poolState,
        bucketReader: async () => ({ ...idleBucket(), changesLimit: 10 }),
      }),
      report: (report) => {
        if (report.leasable >= 2) poolState.leased = 2;
      },
    });

    assert.equal(relay.stats().changeRequests, 2, "floor root plus one root-only growth change");
    assert.equal(result.reports.length, 2, "two root trees, no extra children");
    assert.equal(
      result.reports.every((report) => report.exits.filter((exit) => exit.depth === 1).length === 0),
      true,
      "the grown root adds only its root exit, not its branch-2 children",
    );
    assert.equal(result.leasable, 2);
  } finally {
    await relay.close();
  }
});

test("live reports carry the credential-free egress proxy key and the final report clears it", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(6),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const proxyServer = net.createServer((client) => {
    let buffer = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      client.off("data", onData);
      const head = buffer.subarray(0, headerEnd).toString("latin1");
      const first = head.split("\r\n")[0] ?? "";
      const match = /^CONNECT (\S+):(\d+) HTTP\/1\.[01]$/.exec(first);
      if (match === null) {
        client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
        return;
      }
      const upstream = net.connect(Number(match[2]), match[1]!, () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        const rest = buffer.subarray(headerEnd + 4);
        if (rest.length > 0) upstream.write(rest);
        client.pipe(upstream);
        upstream.pipe(client);
      });
      upstream.on("error", () => client.destroy());
    };
    client.on("data", onData);
    client.on("error", () => client.destroy());
  });
  await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", () => resolve()));
  const address = proxyServer.address();
  const proxyPort = address !== null && typeof address === "object" ? address.port : 1;
  const reports: RunnerReport[] = [];
  try {
    const result = await runSlot({
      ...slotOptions(relay, {
        proxy: {
          protocol: "http",
          host: "127.0.0.1",
          port: proxyPort,
          username: "secret-user",
          password: "secret-pass",
        },
        holdMinutes: 0.005,
        tickMs: 5,
        heartbeatMs: 20,
        probeIntervalMs: 60_000,
      }),
      report: (report) => reports.push(report),
    });
    assert.equal(result.reason, "hold-complete");
    const key = `http:127.0.0.1:${proxyPort}`;
    const live = reports.slice(0, -1);
    assert.ok(live.length > 0, "the run published at least one live report");
    assert.equal(
      live.every((report) => report.egressProxyKey === key),
      true,
      "every live report carries the selected proxy key",
    );
    const last = reports.at(-1);
    assert.equal(last?.egressProxyKey, null, "the final report clears the slot egress key");
    assert.equal(last?.proxyKey, key);
    const serialized = JSON.stringify(reports);
    assert.equal(serialized.includes("secret-user"), false);
    assert.equal(serialized.includes("secret-pass"), false);
  } finally {
    await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    await relay.close();
  }
});

test("runner reports the selected proxy key and outcome when the bucket read fails", async () => {
  const reports: RunnerReport[] = [];
  const proxy = {
    protocol: "socks5" as const,
    host: "192.0.2.200",
    port: 1080,
    username: "secret-user",
    password: "secret-pass",
  };
  const result = await runSlot({
    email: EMAIL,
    password: PASSWORD,
    roots: 1,
    branch: 1,
    country: "any",
    holdMinutes: 0,
    proxy,
    bucketReader: async () => {
      throw new Error("proxy refused the connection");
    },
    report: (report) => reports.push(report),
    log: () => {},
  });
  assert.equal(result.reason, "bucket-unreadable");
  const last = reports.at(-1);
  assert.equal(last?.proxyKey, "socks5:192.0.2.200:1080");
  assert.equal(last?.proxyOutcome, "bucket-unreadable");
  const serialized = JSON.stringify(reports);
  assert.equal(serialized.includes("secret-user"), false);
  assert.equal(serialized.includes("secret-pass"), false);
});

test("an egress-ip-reused bucket reports its proxy outcome as hard-cooldown feedback", async () => {
  const reports: RunnerReport[] = [];
  const result = await runSlot({
    email: EMAIL,
    password: PASSWORD,
    roots: 1,
    branch: 1,
    country: "any",
    holdMinutes: 0,
    proxy: { protocol: "http", host: "192.0.2.201", port: 3128 },
    bucketReader: async () => ({ ...idleBucket(), changesUsed: 10, changesLimit: 10 }),
    report: (report) => reports.push(report),
    log: () => {},
  });
  assert.equal(result.reason, "egress-ip-reused");
  const last = reports.at(-1);
  assert.equal(last?.proxyKey, "http:192.0.2.201:3128");
  assert.equal(last?.proxyOutcome, "egress-ip-reused");
});


test("a demand change updates the runner's pool state without changing buying behaviour", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const poolState: PoolState = { demand: 0, leasable: 3, leased: 0 };
  const reports: RunnerReport[] = [];
  try {
    const result = await runSlot({
      ...slotOptions(relay),
      holdMinutes: 0.03,
      tickMs: 5,
      heartbeatMs: 20,
      probeIntervalMs: 60_000,
      poolState,
      report: (report) => {
        reports.push(report);
        if (report.phase === "holding" && poolState.demand === 0) {
          poolState.demand = 5;
        }
      },
    });

    const holding = reports.filter((report) => report.phase === "holding");
    const met = holding.find((report) => report.demand === 0);
    const unmet = holding.find((report) => report.demand === 5);
    assert.ok(met !== undefined, "a holding report before the demand change carries demand 0");
    assert.equal(met.poolLeasable, 3);
    assert.equal(met.demandExceedsLeasable, false);
    assert.ok(unmet !== undefined, "a later holding report carries the injected demand");
    assert.equal(unmet.poolLeasable, 3);
    assert.equal(unmet.demandExceedsLeasable, true, "demand above leasable is observable");
    assert.equal(
      relay.stats().changeRequests,
      3,
      "demand above leasable buys nothing in this prefactor",
    );
    assert.equal(result.leasable, 3, "the held forest is unchanged");
  } finally {
    await relay.close();
  }
});

test("repeated root login failures report the root-login-failed proxy outcome", async () => {
  const relay = await FakeRelay.start({ changes: distinctChanges(2), tunnelHosts: TUNNELS });
  const probeServer = net.createServer();
  await new Promise<void>((resolve) => probeServer.listen(0, "127.0.0.1", () => resolve()));
  const address = probeServer.address();
  const closedPort =
    address !== null && typeof address === "object" ? address.port : 1;
  await new Promise<void>((resolve) => probeServer.close(() => resolve()));
  try {
    const reports: RunnerReport[] = [];
    const result = await runSlot({
      ...slotOptions(relay, {
        roots: 2,
        branch: 1,
        proxy: { protocol: "socks5", host: "127.0.0.1", port: closedPort },
      }),
      report: (report) => reports.push(report),
    });
    assert.equal(result.reason, "build-failed");
    assert.equal(result.changesSpent, 0);
    const last = reports.at(-1);
    assert.equal(last?.proxyKey, `socks5:127.0.0.1:${closedPort}`);
    assert.equal(last?.proxyOutcome, "root-login-failed");
  } finally {
    await relay.close();
  }
});
