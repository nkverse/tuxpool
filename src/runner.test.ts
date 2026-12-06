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
      assert.equal(report.leasable, 5, `root ${root}: five leasable leaves`);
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
      15,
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

    assert.equal(report.leasable, 2);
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
