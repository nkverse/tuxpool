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
