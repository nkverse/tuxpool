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
