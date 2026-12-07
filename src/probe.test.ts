/**
 * The live exit probe.
 *
 * An exit is verified only when traffic through its own tunnel reaches the probe
 * endpoint and the endpoint sees that exit's IP and the requested country. These
 * tests inject a fake probe, so none of them touches the network; the real dial
 * lives in `defaultProbe`.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { ChangeLedger, TreeBuilder, type ProbeInput, type ProbeResult } from "./tree.ts";
import { IpLedger } from "./ip-ledger.ts";
import { FakeRelay, type FakeChange } from "./tuxler/fake-relay.ts";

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

type FakeProbe = (input: ProbeInput) => Promise<ProbeResult>;

interface BuilderOptions {
  branch?: number;
  changes?: ChangeLedger;
  ledger?: IpLedger;
}

function makeBuilder(relay: FakeRelay, probe: FakeProbe, options: BuilderOptions = {}): TreeBuilder {
  return new TreeBuilder({
    email: EMAIL,
    password: PASSWORD,
    relayHost: "server1.ipsharkk.com",
    depth: 1,
    branch: options.branch ?? 1,
    // `any` keeps build-time validation off the real ASN lookup. The probe result
    // is the evidence under test here.
    country: "any",
    pacingMs: 0,
    changeTimeoutMs: 2_000,
    concurrency: 3,
    ledger: options.ledger ?? new IpLedger(),
    ...(options.changes === undefined ? {} : { changes: options.changes }),
    probe,
    resolveEndpoint: relay.resolve,
  });
}

const probeOk: FakeProbe = async (input) => ({
  kind: "ok",
  ip: input.ip,
  country: "US",
});

test("a probe that sees the exit IP and US marks the exit verified", async () => {
  const relay = await FakeRelay.start({ changes: distinctChanges(12), tunnelHosts: TUNNELS });
  const builder = makeBuilder(relay, probeOk);
  try {
    const report = await builder.build();

    assert.equal(report.ready, 2);
    const leaf = report.exits.find((exit) => exit.depth === 1)!;
    assert.equal(leaf.probeOk, true);
    assert.equal(leaf.probedIp, leaf.ip);
    assert.equal(leaf.probedCountry, "US");
    assert.equal(leaf.probeFailure, null);
    assert.equal(leaf.probeFailures, 0);
    assert.notEqual(leaf.lastProbeAt, null);
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("a definitive country mismatch at build retries then dies without being ready", async () => {
  const relay = await FakeRelay.start({ changes: distinctChanges(12), tunnelHosts: TUNNELS });
  const builder = makeBuilder(relay, async (input) => ({
    kind: "mismatch",
    ip: input.ip,
    country: "DE",
    detail: "endpoint saw DE",
  }));
  try {
    const report = await builder.build();

    assert.equal(report.ready, 0);
    assert.equal(report.leasable, 0);
    assert.equal(relay.stats().changeRequests, 3, "one change plus two retries");
    const root = builder.tree.find((node) => node.id === "root")!;
    assert.equal(root.status, "dead");
    assert.equal(root.probeOk, false);
    assert.equal(root.probedCountry, "DE");
    assert.equal(root.probeFailures, 3);
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("a tunnel failure at build is definitive and retries into death", async () => {
  const relay = await FakeRelay.start({ changes: distinctChanges(12), tunnelHosts: TUNNELS });
  const builder = makeBuilder(relay, async () => ({
    kind: "tunnel",
    detail: "dial ECONNREFUSED",
  }));
  try {
    const report = await builder.build();

    assert.equal(report.ready, 0);
    assert.equal(relay.stats().changeRequests, 3);
    const root = builder.tree.find((node) => node.id === "root")!;
    assert.equal(root.status, "dead");
    assert.equal(root.probeFailure, "dial ECONNREFUSED");
    assert.equal(root.probeFailures, 3);
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("an endpoint failure leaves the exit ready but unverified", async () => {
  const relay = await FakeRelay.start({ changes: distinctChanges(12), tunnelHosts: TUNNELS });
  const builder = makeBuilder(relay, async () => ({
    kind: "endpoint",
    detail: "endpoint answered HTTP 503",
  }));
  try {
    const report = await builder.build();

    assert.equal(report.ready, 2, "an endpoint outage must not kill the forest");
    assert.equal(relay.stats().changeRequests, 2, "an endpoint failure is not retried");
    const leaf = report.exits.find((exit) => exit.depth === 1)!;
    assert.equal(leaf.probeOk, false);
    assert.equal(leaf.probeFailure, "endpoint answered HTTP 503");
    assert.equal(leaf.probeFailures, 0);
    assert.notEqual(leaf.lastProbeAt, null);
    assert.equal(builder.tree.find((node) => node.id === "root")!.status, "ready");
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("two definitive hold failures replace a leaf when its parent bucket has allowance", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
  const changes = new ChangeLedger(10);
  const failing = new Set<string>();
  const builder = makeBuilder(
    relay,
    async (input) => {
      if (failing.has(input.ip)) {
        return { kind: "mismatch", ip: input.ip, country: "DE", detail: "endpoint saw DE" };
      }
      return { kind: "ok", ip: input.ip, country: "US" };
    },
    { changes },
  );
  try {
    const report = await builder.build();
    const leaf = report.exits.find((exit) => exit.depth === 1)!;
    assert.equal((builder.changeAllowance(leaf.id) ?? 0) > 0, true);
    failing.add(leaf.ip);

    const first = await builder.probeHeld();
    assert.equal(first.removed.length, 0);
    assert.equal(builder.tree.find((node) => node.id === leaf.id)!.probeFailures, 1);

    const second = await builder.probeHeld();
    assert.equal(second.removed.length, 1);
    assert.deepEqual(second.removed[0], { ip: leaf.ip, port: leaf.port });

    const after = builder.snapshot();
    assert.equal(after.exits.some((exit) => exit.ip === leaf.ip), false);
    assert.equal(after.exits.length, 2, "the root and a fresh leaf are held under it");
    assert.equal(after.exits.find((exit) => exit.depth === 1)!.probeOk, true);
    assert.equal(builder.tree.find((node) => node.id === leaf.id)!.status, "dead");
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("a leaf with no parent allowance is dropped instead of replaced", async () => {
  const relay = await FakeRelay.start({
    changes: distinctChanges(12),
    changesUsed: 0,
    changesLimit: 10,
    // The root's own bucket has one change left, and the child spends it.
    viaExitChangesUsed: 9,
    tunnelHosts: TUNNELS,
  });
  const changes = new ChangeLedger(10);
  const failing = new Set<string>();
  const builder = makeBuilder(
    relay,
    async (input) => {
      if (failing.has(input.ip)) {
        return { kind: "tunnel", detail: "tunnel closed" };
      }
      return { kind: "ok", ip: input.ip, country: "US" };
    },
    { changes },
  );
  try {
    const report = await builder.build();
    const leaf = report.exits.find((exit) => exit.depth === 1)!;
    assert.equal(builder.changeAllowance(leaf.id), 0);
    assert.equal(relay.stats().changeRequests, 2, "one root and one child");
    failing.add(leaf.ip);

    await builder.probeHeld();
    const second = await builder.probeHeld();

    assert.equal(second.removed.length, 1);
    assert.deepEqual(second.removed[0], { ip: leaf.ip, port: leaf.port });
    assert.equal(relay.stats().changeRequests, 2, "no replacement change was bought");
    assert.equal(builder.tree.find((node) => node.id === leaf.id)!.status, "dead");
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("a failing parent drops its whole subtree and reports every exit", async () => {
  const relay = await FakeRelay.start({ changes: distinctChanges(12), tunnelHosts: TUNNELS });
  const failing = new Set<string>();
  const builder = makeBuilder(
    relay,
    async (input) => {
      if (failing.has(input.ip)) {
        return { kind: "mismatch", ip: input.ip, country: "DE", detail: "endpoint saw DE" };
      }
      return { kind: "ok", ip: input.ip, country: "US" };
    },
    { branch: 2 },
  );
  try {
    const report = await builder.build();
    const root = builder.tree.find((node) => node.id === "root")!;
    const children = builder.tree.filter((node) => node.parent === root.id);
    assert.equal(children.length, 2);
    assert.equal(report.exits.length, 3, "the root and both children are exits");
    failing.add(root.ip!);

    await builder.probeHeld();
    const second = await builder.probeHeld();

    assert.equal(second.removed.length, 3, "the root and both of its children");
    const removedIps = new Set(second.removed.map((exit) => exit.ip));
    assert.equal(removedIps.has(root.ip!), true);
    for (const child of children) assert.equal(removedIps.has(child.ip!), true);

    assert.equal(builder.snapshot().ready, 0);
    assert.equal(builder.snapshot().leasable, 0);
    for (const node of builder.tree) assert.equal(node.status, "dead");
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("a build-time timeout leaves the node ready and unverified without a retry", async () => {
  const relay = await FakeRelay.start({ changes: distinctChanges(12), tunnelHosts: TUNNELS });
  const builder = makeBuilder(relay, async () => ({ kind: "timeout", detail: "timeout" }));
  try {
    const report = await builder.build();

    assert.equal(report.ready, 2, "a timeout is not treated as a rejected change");
    assert.equal(relay.stats().changeRequests, 2, "one root and one child, no retries");
    for (const node of builder.tree) {
      assert.equal(node.status, "ready");
      assert.equal(node.probeOk, false);
      assert.equal(node.probeFailures, 0);
      assert.equal(node.probeFailure, "timeout");
    }
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("a timeout outside an outage round counts and retires on the second round", async () => {
  const relay = await FakeRelay.start({ changes: distinctChanges(12), tunnelHosts: TUNNELS });
  const timingOut = new Set<string>();
  const builder = makeBuilder(relay, async (input) => {
    if (timingOut.has(input.ip)) return { kind: "timeout", detail: "timeout" };
    return { kind: "ok", ip: input.ip, country: "US" };
  });
  try {
    const report = await builder.build();
    const leaf = report.exits.find((exit) => exit.depth === 1)!;
    timingOut.add(leaf.ip);

    const first = await builder.probeHeld();
    assert.equal(first.outage, false, "the root still answered");
    assert.equal(first.timeout, 1);
    assert.equal(first.removed.length, 0);
    const once = builder.tree.find((node) => node.id === leaf.id)!;
    assert.equal(once.probeFailures, 1);
    assert.equal(once.probeOk, false);

    const second = await builder.probeHeld();
    assert.equal(second.removed.length, 1);
    assert.deepEqual(second.removed[0], { ip: leaf.ip, port: leaf.port });
    assert.equal(builder.tree.find((node) => node.id === leaf.id)!.status, "dead");
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("an all-timeout round retires nothing and clears every verified state", async () => {
  const relay = await FakeRelay.start({ changes: distinctChanges(12), tunnelHosts: TUNNELS });
  let allTimeout = false;
  const builder = makeBuilder(
    relay,
    async (input) => {
      if (allTimeout) return { kind: "timeout", detail: "timeout" };
      return { kind: "ok", ip: input.ip, country: "US" };
    },
    { branch: 2 },
  );
  try {
    const report = await builder.build();
    assert.equal(report.ready, 3);
    for (const node of builder.tree) assert.equal(node.probeOk, true);

    allTimeout = true;
    const round = await builder.probeHeld();

    assert.equal(round.outage, true);
    assert.equal(round.timeout, 3);
    assert.equal(round.removed.length, 0);
    assert.equal(builder.snapshot().ready, 3);
    for (const node of builder.tree) {
      assert.equal(node.probeOk, false);
      assert.equal(node.probeFailures, 0);
    }
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("an endpoint failure clears verification without counting or retiring", async () => {
  const relay = await FakeRelay.start({ changes: distinctChanges(12), tunnelHosts: TUNNELS });
  const endpointIps = new Set<string>();
  const builder = makeBuilder(relay, async (input) => {
    if (endpointIps.has(input.ip)) {
      return { kind: "endpoint", detail: "endpoint answered HTTP 503" };
    }
    return { kind: "ok", ip: input.ip, country: "US" };
  });
  try {
    const report = await builder.build();
    const leaf = report.exits.find((exit) => exit.depth === 1)!;
    assert.equal(leaf.probeOk, true);
    endpointIps.add(leaf.ip);

    const round = await builder.probeHeld();
    assert.equal(round.outage, false, "the root's probe still passed");
    assert.equal(round.endpoint, 1);
    assert.equal(round.removed.length, 0);

    const node = builder.tree.find((entry) => entry.id === leaf.id)!;
    assert.equal(node.probeOk, false);
    assert.equal(node.probeFailures, 0);
    assert.equal(node.probeFailure, "endpoint answered HTTP 503");
    assert.equal(builder.tree.find((entry) => entry.id === "root")!.probeOk, true);
  } finally {
    builder.stop();
    await relay.close();
  }
});

test("an all-endpoint round is an outage and retires nothing", async () => {
  const relay = await FakeRelay.start({ changes: distinctChanges(12), tunnelHosts: TUNNELS });
  const builder = makeBuilder(relay, async () => ({ kind: "endpoint", detail: "timeout" }), {
    branch: 2,
  });
  try {
    const report = await builder.build();
    assert.equal(report.ready, 3, "the root and two children are ready but unverified");

    for (let round = 0; round < 3; round += 1) {
      const result = await builder.probeHeld();
      assert.equal(result.outage, true);
      assert.equal(result.removed.length, 0);
    }

    assert.equal(builder.snapshot().ready, 3);
    for (const node of builder.tree) {
      assert.equal(node.probeFailures, 0);
      assert.equal(node.probeOk, false);
    }
  } finally {
    builder.stop();
    await relay.close();
  }
});
