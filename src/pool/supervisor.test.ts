/**
 * The supervisor's decision logic, tested without a network or GitHub.
 *
 * The scheduled supervisor is the only thing that can resurrect a deliberately
 * stopped slot, so the intent rules are pinned here: fill exactly the configured
 * slots, skip stopped ones, never dispatch a slot outside config, and refuse a
 * snapshot that is not the shape the Pool server promises. The supervisor script is a
 * thin I/O shell around these functions.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { defaultPoolConfig, type PoolConfig } from "./config.ts";
import {
  aliveRun,
  isSlotRunAlive,
  parseSupervisorSnapshot,
  planManualSupervisor,
  planSupervisor,
  type LiveRun,
  type SupervisorSnapshot,
  type SupervisorSpawnState,
} from "./supervisor.ts";

function config(over: Partial<PoolConfig> = {}): PoolConfig {
  return { ...defaultPoolConfig(1_000), ...over };
}

function snapshot(
  slots: Array<{ slot: string; desired?: "running" | "stopped" }>,
  over: Partial<PoolConfig> = {},
): SupervisorSnapshot {
  return {
    config: config(over),
    slots: slots.map((slot) => ({
      slot: slot.slot,
      desired: slot.desired ?? "running",
    })),
  };
}

const noRuns: LiveRun[] = [];
const run = (title: string, status = "in_progress"): LiveRun => ({
  displayTitle: title,
  status,
});

test("fills exactly the configured slots with the configured defaults", () => {
  const plan = planSupervisor(
    snapshot(
      [
        { slot: "slot-a" },
        { slot: "slot-b-2" },
      ],
      {
        slots: ["slot-a", "slot-b-2"],
        defaults: { country: "DE", roots: 7, branch: 3, holdMinutes: 30, maxCycles: 25 },
      },
    ),
    noRuns,
  );

  assert.deepEqual(plan.dispatches, [
    {
      slot: "slot-a",
      workflowSlot: "a",
      roots: 7,
      branch: 3,
      country: "DE",
      holdMinutes: 30,
      maxCycles: 25,
      refillBudget: 10,
      cycle: 1,
    },
    {
      slot: "slot-b-2",
      workflowSlot: "b-2",
      roots: 7,
      branch: 3,
      country: "DE",
      holdMinutes: 30,
      maxCycles: 25,
      refillBudget: 10,
      cycle: 1,
    },
  ]);
  assert.deepEqual(plan.skipped, []);
});

test("a slot whose desired state is stopped is skipped and never dispatched", () => {
  const plan = planSupervisor(
    snapshot(
      [
        { slot: "slot-0", desired: "running" },
        { slot: "slot-1", desired: "stopped" },
      ],
      { slots: ["slot-0", "slot-1"] },
    ),
    noRuns,
  );

  assert.deepEqual(
    plan.dispatches.map((dispatch) => dispatch.slot),
    ["slot-0"],
  );
  assert.deepEqual(plan.skipped, [{ slot: "slot-1", reason: "stopped" }]);
});

test("a config slot with no runtime or intent view defaults to running", () => {
  const plan = planSupervisor(snapshot([]), noRuns);

  assert.deepEqual(
    plan.dispatches.map((dispatch) => dispatch.slot),
    ["slot-0", "slot-1"],
    "the default inventory is the two-slot baseline, both meant to be filled",
  );
});

test("a slot absent from config is never dispatched, even when the snapshot has it", () => {
  const plan = planSupervisor(
    snapshot([{ slot: "slot-removed", desired: "running" }], { slots: ["slot-0"] }),
    noRuns,
  );

  assert.deepEqual(
    plan.dispatches.map((dispatch) => dispatch.slot),
    ["slot-0"],
  );
});

test("a slot with a live workflow run is not dispatched twice", () => {
  const plan = planSupervisor(
    snapshot([{ slot: "slot-0" }, { slot: "slot-1" }], { slots: ["slot-0", "slot-1"] }),
    [run("tuxpool slot 1 c1")],
  );

  assert.deepEqual(
    plan.dispatches.map((dispatch) => dispatch.slot),
    ["slot-0"],
  );
  assert.deepEqual(plan.skipped, [{ slot: "slot-1", reason: "alive" }]);
});

test("liveness requires a live status and the exact slot title, not a prefix collision", () => {
  assert.equal(isSlotRunAlive(run("tuxpool slot 1 c1"), "1"), true);
  assert.equal(isSlotRunAlive(run("tuxpool slot 1 c1", "queued"), "1"), true);
  assert.equal(isSlotRunAlive(run("tuxpool slot 1 c1", "completed"), "1"), false);
  assert.equal(isSlotRunAlive(run("tuxpool slot 10 c1"), "1"), false);
  assert.equal(isSlotRunAlive(run("tuxpool slot 1 c1"), "10"), false);
  assert.equal(isSlotRunAlive(run("other slot 1 c1"), "1"), false);
});

test("a run the pool itself sees alive is the same shape the planner accepts", () => {
  // The alarm synthesizes these from a socket or an outstanding dispatch, so
  // the pool and the script must agree on what "alive" looks like.
  assert.equal(isSlotRunAlive(aliveRun("slot-a"), "a"), true);
  assert.equal(isSlotRunAlive(aliveRun("slot-b-2", "queued"), "b-2"), true);
  const plan = planSupervisor(
    snapshot([{ slot: "slot-a" }], { slots: ["slot-a"] }),
    [aliveRun("slot-a")],
  );
  assert.deepEqual(plan.dispatches, []);
  assert.deepEqual(plan.skipped, [{ slot: "slot-a", reason: "alive" }]);
});

test("a snapshot that is not the promised shape is refused", () => {
  assert.throws(() => parseSupervisorSnapshot(null), /snapshot/i);
  assert.throws(() => parseSupervisorSnapshot({}), /snapshot/i);
  assert.throws(
    () => parseSupervisorSnapshot({ config: { slots: [], defaults: {} }, slots: [] }),
    /defaults\.country/,
  );
  assert.throws(() => parseSupervisorSnapshot({ config: config(), slots: "nope" }), /slots/i);
  assert.throws(
    () =>
      parseSupervisorSnapshot({
        config: config(),
        slots: [{ slot: "slot-0", desired: "paused" }],
      }),
    /desired/i,
  );
});

function spawnState(over: Partial<SupervisorSpawnState> = {}): SupervisorSpawnState {
  return {
    concurrentRunners: 0,
    inventory: 0,
    demand: 3,
    consumedMinutes: 0,
    reservedMinutes: 0,
    ...over,
  };
}

function manualSnapshot(
  slots: Array<{ slot: string; desired?: "running" | "stopped" }>,
  spawn: SupervisorSpawnState,
  over: Partial<PoolConfig> = {},
): SupervisorSnapshot {
  return { ...snapshot(slots, over), spawn };
}

test("the manual path refuses at the configured total slot ceiling", () => {
  const plan = planManualSupervisor(
    manualSnapshot([{ slot: "slot-0" }], spawnState({ concurrentRunners: 8 }), {
      slots: ["slot-0"],
    }),
    noRuns,
  );
  assert.deepEqual(plan.dispatches, []);
  assert.deepEqual(plan.skipped, [{ slot: "slot-0", reason: "concurrency-cap-reached" }]);
});

test("the manual path never counts past the ceiling when approving several slots in one run", () => {
  const plan = planManualSupervisor(
    manualSnapshot(
      [{ slot: "slot-0" }, { slot: "slot-1" }],
      spawnState({
        concurrentRunners: 7,
        demand: 9,
        freshYield: { recentRoots: 10, freshIps: 8, duplicateIps: 2, healthy: true, lastFreshAt: 1 },
      }),
      { slots: ["slot-0", "slot-1"] },
    ),
    noRuns,
  );
  assert.deepEqual(
    plan.dispatches.map((dispatch) => dispatch.slot),
    ["slot-0"],
    "the second approval would be the ninth concurrent runner",
  );
  assert.deepEqual(plan.skipped, [{ slot: "slot-1", reason: "concurrency-cap-reached" }]);
});

test("the manual path observes the snapshot's effective total slot ceiling", () => {
  const snapshotWithEffective: SupervisorSnapshot = {
    ...manualSnapshot(
      [{ slot: "slot-0" }],
      spawnState({
        concurrentRunners: 2,
        demand: 9,
        freshYield: { recentRoots: 10, freshIps: 8, duplicateIps: 2, healthy: true, lastFreshAt: 1 },
      }),
      { slots: ["slot-0"] },
    ),
    effectiveDefaults: {
      autoSpawnEnabled: { value: true, source: "default" },
      maxTotalSlots: { value: 2, source: "environment" },
      vpnTunnelCap: { value: 32, source: "default" },
    },
  };
  const plan = planManualSupervisor(snapshotWithEffective, noRuns);
  assert.deepEqual(plan.dispatches, []);
  assert.deepEqual(plan.skipped, [{ slot: "slot-0", reason: "concurrency-cap-reached" }]);
});

test("the manual path refuses a speculative spawn above demand", () => {
  const plan = planManualSupervisor(
    manualSnapshot([{ slot: "slot-0" }], spawnState({ inventory: 4, demand: 3 }), {
      slots: ["slot-0"],
    }),
    noRuns,
  );
  assert.deepEqual(plan.dispatches, []);
  assert.deepEqual(plan.skipped, [{ slot: "slot-0", reason: "speculative-spawn-refused" }]);
});

test("the manual path paces when the derived reserve would breach the ceiling", () => {
  const plan = planManualSupervisor(
    manualSnapshot([{ slot: "slot-0" }], spawnState({ consumedMinutes: 600 }), {
      slots: ["slot-0"],
      defaults: { country: "US", roots: 10, branch: 10, holdMinutes: 180, maxCycles: 500 },
    }),
    noRuns,
  );
  assert.deepEqual(plan.dispatches, [], "600 consumed plus the 205 derived reserve breaches 720");
  assert.deepEqual(plan.skipped, [{ slot: "slot-0", reason: "runner-minutes-backstop" }]);
});

test("the manual path fails closed when the snapshot carries no spawn state", () => {
  const plan = planManualSupervisor(snapshot([{ slot: "slot-0" }], { slots: ["slot-0"] }), noRuns);
  assert.deepEqual(plan.dispatches, []);
  assert.deepEqual(plan.skipped, [{ slot: "slot-0", reason: "spawn-state-unavailable" }]);
});

test("parsing a snapshot extracts the pool spawn state the manual gate relies on", () => {
  const parsed = parseSupervisorSnapshot({
    now: 1_800_000_000_000,
    counts: { leasable: 2 },
    config: config({ slots: ["slot-0", "slot-1"] }),
    slots: [
      {
        slot: "slot-0",
        desired: "running",
        connected: true,
        runtime: "holding",
        runtimeDeadlineAt: null,
        runnerMinutes: {
          consumedMinutes: 100,
          reservedMinutes: 55,
          ceilingMinutes: 720,
          headroomMinutes: 565,
        },
        spawnDecision: {
          outcome: "refused",
          reason: "yield-too-low",
          concurrentRunners: 1,
          inventory: 2,
          demand: 3,
          freshYield: {
            recentRoots: 4,
            freshIps: 1,
            duplicateIps: 3,
            healthy: false,
            lastFreshAt: null,
          },
        },
      },
      {
        slot: "slot-1",
        desired: "running",
        connected: false,
        runtime: "awaiting-supervisor",
        runtimeDeadlineAt: 1_800_000_600_000,
        runnerMinutes: null,
        spawnDecision: null,
      },
    ],
  });
  assert.deepEqual(parsed.spawn, {
    concurrentRunners: 2,
    inventory: 2,
    demand: 3,
    consumedMinutes: 100,
    reservedMinutes: 55,
    freshYield: {
      recentRoots: 4,
      freshIps: 1,
      duplicateIps: 3,
      healthy: false,
      lastFreshAt: null,
    },
  });
});

test("a valid snapshot is narrowed to the config and per-slot desired state", () => {
  const parsed = parseSupervisorSnapshot({
    version: 1,
    extras: "ignored",
    config: config(),
    slots: [{ slot: "slot-0", desired: "stopped", bucket: null }],
  });

  assert.deepEqual(parsed, {
    config: config(),
    slots: [{ slot: "slot-0", desired: "stopped" }],
  });
});
