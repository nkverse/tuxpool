/**
 * The runner's change accounting: a root exit's bucket is its own.
 *
 * A slot's home bucket pays for roots. The children of a root are metered on that
 * root's egress address (docs/measurements.md §2), so `roots × branch` leasable
 * exits cost `roots` home changes. Sharing one home allowance with the children
 * was the bug these tests pin: `roots: 10, branch: 5` stopped at ten changes.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { BucketState } from "./bucket.ts";
import { CommandInbox } from "./pool/command-inbox.ts";
import type { CommandRecord } from "./pool/protocol.ts";
import {
  MemoryRegistry,
  type ExitRecord,
  type PoolRegistry,
  type RegisterResult,
} from "./pool/registry.ts";
import { runSlot, type SlotOptions } from "./runner.ts";
import {
  ChangeLedger,
  TreeBuilder,
  type ProbeResult,
  type TreeReport,
} from "./tree.ts";
import { IpLedger } from "./ip-ledger.ts";
import { FakeRelay, type FakeChange } from "./tuxler/fake-relay.ts";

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

    assert.equal(report.leasable, 3, "the root is leasable beside its two children");
    assert.equal(relay.stats().changeRequests, 3, "one root change and two children");
    assert.equal(
      builder.tree.filter((node) => node.lastError === "budget-exhausted").length,
      3,
      "the other three children never open a change",
    );
    assert.equal(changes.homeRemaining, 9, "only the root touched home");
    assert.equal(changes.remaining, 9);
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("an unmetered account reports no allowance figure at all", () => {
  const changes = new ChangeLedger(null);

  changes.spend(null);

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

  async unregister(ip: string, port: number, slot: string): Promise<boolean> {
    this.unregistered.push({ ip, port, slot });
    return this.inner.unregister(ip, port, slot);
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

test("a shadowed productive root leaves the pool with its whole subtree", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const registry = new RecordingRegistry();
  const now = Date.now();
  try {
    // An earlier live record on the root's IP wins the pool's reconcile, so the
    // root this runner built is shadowed.
    await registry.register({
      ip: "198.51.100.10",
      port: 40_000,
      country: "US",
      city: null,
      slot: "other",
      bucket: null,
      live: true,
      firstSeen: now - 60_000,
      lastSeen: now,
    });

    const result = await runSlot({ ...slotOptions(relay), registry, slot: "local" });

    assert.equal(result.leasable, 0, "a shadowed root takes its children with it");
    const removed = registry.unregistered
      .filter((entry) => entry.slot === "local")
      .map((entry) => entry.ip)
      .sort();
    assert.deepEqual(
      removed,
      ["198.51.100.10", "198.51.100.11", "198.51.100.12"],
      "the root and both children are unregistered",
    );
    assert.equal(
      registry.registered.filter((record) => record.slot === "local").length,
      1,
      "only the root reached the registry before the subtree left",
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
 * hold begins. `report` fires at the first publish, which is after the build, so
 * a failing probe can never poison the initial tree.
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

  override async unregister(ip: string, port: number, slot: string): Promise<boolean> {
    this.calls.push({ kind: "unregister", ip, depth: null });
    return super.unregister(ip, port, slot);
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

async function refillRelay(): Promise<FakeRelay> {
  return FakeRelay.start({
    changes: distinctChanges(30),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
}

test("a retired child is replaced under its root without touching the home bucket", async () => {
  const relay = await refillRelay();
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
      report: () => {
        state.holding = true;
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
  const relay = await refillRelay();
  const registry = new RefillRegistry();
  const state = { holding: false };
  try {
    const result = await runSlot({
      ...refillOptions(relay),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.10"]), state),
      report: () => {
        state.holding = true;
      },
    });

    assert.equal(relay.stats().changeRequests, 6, "one new root plus its two children");
    assert.equal(result.leasable, 3, "the new tree replaces the dead one");
    assert.equal(result.reports.length, 2, "the refilled tree reports alongside the build");
    const local = registry.registered.filter((record) => record.slot === "local");
    assert.deepEqual(
      local.filter((record) => record.depth === 0).map((record) => record.ip),
      ["198.51.100.10", "198.51.100.13"],
      "a second root tree was bought, not the old one reattached",
    );
    assert.deepEqual(
      local.filter((record) => record.depth === 1).map((record) => record.ip).sort(),
      ["198.51.100.11", "198.51.100.12", "198.51.100.14", "198.51.100.15"],
      "the new root brought its own children",
    );
    // A dead root's addresses must be gone before the new tree is allowed in.
    const old = new Set(["198.51.100.10", "198.51.100.11", "198.51.100.12"]);
    const lastOldUnregister = registry.calls.reduce(
      (last, call, index) => (call.kind === "unregister" && old.has(call.ip) ? index : last),
      -1,
    );
    const firstNewRegister = registry.calls.findIndex(
      (call) => call.kind === "register" && call.ip === "198.51.100.13",
    );
    assert.ok(lastOldUnregister !== -1 && firstNewRegister !== -1);
    assert.ok(
      lastOldUnregister < firstNewRegister,
      "the dead subtree is unregistered before the new root registers",
    );
  } finally {
    await relay.close();
  }
});

test("with roots: 1 and a rich home bucket, refill restores and never grows a second root", async () => {
  const relay = await refillRelay();
  const registry = new RefillRegistry();
  const state = { holding: false };
  try {
    const result = await runSlot({
      ...refillOptions(relay),
      registry,
      slot: "local",
      probe: holdingProbe(new Set(["198.51.100.10"]), state),
      report: () => {
        state.holding = true;
      },
    });

    assert.equal(result.reports.length, 2, "exactly one tree was bought to restore the floor");
    assert.equal(relay.stats().changeRequests, 6, "growth past the configured root floor is refused");
    assert.equal(
      registry.registered.filter((record) => record.slot === "local" && record.depth === 0).length,
      2,
      "the original root and its one replacement, never a third",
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
      report: () => {
        state.holding = true;
      },
    });
    const [ack] = await Promise.all(acks);

    assert.equal(ack, "stopped");
    assert.equal(relay.stats().changeRequests, 12, "one refill tree, then no second purchase");
    assert.equal(result.reason, "stop-requested");
    assert.equal(result.recycle, false);
    assert.equal(result.leasable, 6, "the surviving tree and the one refill tree are held");
    const localRoots = registry.registered
      .filter((record) => record.slot === "local" && record.depth === 0)
      .map((record) => record.ip);
    assert.deepEqual(
      [...new Set(localRoots)],
      ["198.51.100.10", "198.51.100.13", "198.51.100.16", "198.51.100.19"],
      "the pass stopped before buying the second missing root",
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
      report: () => {
        state.holding = true;
      },
    });
    const [ack] = await Promise.all(acks);

    assert.equal(ack, "draining");
    assert.equal(relay.stats().changeRequests, 12, "drain stops the second purchase");
    assert.equal(result.reason, "drained");
    assert.equal(result.recycle, true);
    assert.equal(result.leasable, 6, "the health it already held is kept to the end");
  } finally {
    await relay.close();
  }
});

test("a slot with no spendable home bucket holds its exits and buys nothing", async () => {
  const relay = await refillRelay();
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
      report: () => {
        state.holding = true;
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

test("a refill pass with nothing to restore does not spin", async () => {
  const relay = await refillRelay();
  const registry = new RefillRegistry();
  // Many probe ticks with a rich home bucket and a full forest: a pass that has
  // nothing to restore must return immediately rather than buy another root.
  const result = await runSlot({
    ...refillOptions(relay, { holdMinutes: 0.02, tickMs: 2 }),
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
  const relay = await refillRelay();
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
      report: () => {
        state.holding = true;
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
      report: () => {
        state.holding = true;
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
