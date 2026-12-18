/**
 * The one decision that stops a `LIMITS` reply from being read as an empty bucket.
 *
 * Live probes got `IP_NOT_CHANGED_LIMITS` on `0/10` buckets and it charged
 * nothing, so the reply is a throttle while allowance remains. Only when the
 * runner's shared allowance is actually gone does it mean the bucket is spent.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { limitIsThrottle, TreeBuilder, type ProbeResult, type TreeReport } from "./tree.ts";
import { FakeRelay, type FakeChange } from "./tuxler/fake-relay.ts";

/** These tests are about tree shape, so every exit is pre-verified without a network probe. */
const probeOk = async (input: { ip: string }): Promise<ProbeResult> => ({
  kind: "ok",
  ip: input.ip,
  country: "US",
});

test("a limit reply is a throttle while allowance remains", () => {
  assert.equal(limitIsThrottle(5), true);
  assert.equal(limitIsThrottle(1), true);
});

test("a limit reply with no allowance left is the bucket being spent", () => {
  assert.equal(limitIsThrottle(0), false);
});

test("an unmetered bucket never turns a limit reply into budget-exhaustion", () => {
  assert.equal(limitIsThrottle(null), true);
});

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

async function withTree(
  options: { depth: number; branch: number },
  run: (builder: TreeBuilder, report: TreeReport) => Promise<void>,
): Promise<void> {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    tunnelHosts: TUNNELS,
  });
  const builder = new TreeBuilder({
    email: EMAIL,
    password: PASSWORD,
    relayHost: "server1.ipsharkk.com",
    depth: options.depth,
    branch: options.branch,
    country: "any",
    pacingMs: 0,
    changeTimeoutMs: 2_000,
    probe: probeOk,
    resolveEndpoint: relay.resolve,
  });
  try {
    await run(builder, await builder.build());
  } finally {
    builder.stop();
    await relay.close();
  }
}

test("a BANNED_IP_HOSTING session fails the tree by name without spending a change", async () => {
  const relay = await FakeRelay.start({
    hostingBan: true,
    changes: [{ kind: "silent" }],
    tunnelHosts: TUNNELS,
  });
  const builder = new TreeBuilder({
    email: EMAIL,
    password: PASSWORD,
    relayHost: "server1.ipsharkk.com",
    depth: 1,
    branch: 2,
    country: "any",
    pacingMs: 0,
    changeTimeoutMs: 2_000,
    probe: probeOk,
    resolveEndpoint: relay.resolve,
  });
  try {
    const report = await builder.build();
    assert.equal(report.hostingBanned, true);
    assert.equal(report.ready, 0);
    assert.equal(report.changesSpent, 0, "a banned egress spends no metered change");
    assert.equal(report.failures["hosting-banned"], 1);
    assert.equal(builder.tree.find((node) => node.id === "root")?.lastError, "hosting-banned");
    assert.equal(relay.stats().loginAttempts, 1, "the banned root is not retried");
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("replacing a ready leaf buys a fresh child under the same parent", async () => {
  await withTree({ depth: 1, branch: 1 }, async (builder, report) => {
    const leaf = report.exits.find((exit) => exit.depth === 1)!;
    const before = builder.snapshot();

    const replacement = await builder.replace(leaf.id);

    assert.notEqual(replacement, null);
    assert.notEqual(replacement!.id, leaf.id);
    assert.equal(replacement!.status, "ready");
    assert.equal(replacement!.parent, "root");
    assert.deepEqual(builder.tree.find((node) => node.id === "root")!.children, [
      replacement!.id,
    ]);
    assert.equal(builder.snapshot().leasable, before.leasable);
  });
});

test("a productive root is reported as a leasable exit beside its children", async () => {
  await withTree({ depth: 1, branch: 2 }, async (_builder, report) => {
    assert.equal(report.ready, 3, "one root and two children");
    assert.equal(report.leaves, 2, "only the childless nodes are leaves");
    assert.equal(report.leasable, 3, "the root is leased while its session is held");
    assert.equal(report.uniqueIps, 3);
    assert.equal(report.exits.length, 3);

    const root = report.exits.find((exit) => exit.id === "root")!;
    assert.equal(root.depth, 0);
    assert.equal(root.leasable, true);
    assert.equal(root.children, 2);
    assert.equal(root.relayHost, "server1.ipsharkk.com");
    assert.deepEqual(root.via, [], "a root is dialled directly, with no chain");

    const children = report.exits.filter((exit) => exit.depth === 1);
    assert.equal(children.length, 2);
    for (const child of children) {
      assert.equal(child.leasable, true);
      assert.equal(child.children, 0);
      assert.deepEqual(
        child.via,
        [{ relayHost: root.relayHost, port: root.port, ip: root.ip }],
        "a child carries the parent chain a consumer must dial",
      );
    }
  });
});

test("a parent cannot be replaced", async () => {
  await withTree({ depth: 1, branch: 1 }, async (builder) => {
    const before = builder.tree.map((node) => ({
      id: node.id,
      parent: node.parent,
      children: [...node.children],
      status: node.status,
    }));

    const replacement = await builder.replace("root");

    assert.equal(replacement, null);
    assert.deepEqual(
      builder.tree.map((node) => ({
        id: node.id,
        parent: node.parent,
        children: [...node.children],
        status: node.status,
      })),
      before,
    );
  });
});

test("a dead or unknown node cannot be replaced", async () => {
  await withTree({ depth: 1, branch: 1 }, async (builder, report) => {
    const leaf = report.exits.find((exit) => exit.depth === 1)!;
    builder.dropNode(leaf.id);
    const nodes = builder.tree.length;

    assert.equal(await builder.replace(leaf.id), null);
    assert.equal(await builder.replace("no-such-node"), null);
    assert.equal(builder.tree.length, nodes);
  });
});
