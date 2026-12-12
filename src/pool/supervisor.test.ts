/**
 * The supervisor's decision logic, tested without a network or GitHub.
 *
 * The scheduled supervisor is the only thing that can resurrect a deliberately
 * stopped slot, so the intent rules are pinned here: fill exactly the configured
 * slots, skip stopped ones, never dispatch a slot outside config, and refuse a
 * snapshot that is not the shape the worker promises. The workflow script is a
 * thin I/O shell around these functions.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { defaultPoolConfig, type PoolConfig } from "./config.ts";
import {
  aliveRun,
  isSlotRunAlive,
  parseSupervisorSnapshot,
  planSupervisor,
  type LiveRun,
  type SupervisorSnapshot,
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
