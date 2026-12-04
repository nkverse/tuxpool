/**
 * The published runtime presentation and deadline window, with no worker.
 *
 * The cockpit renders these two values directly, so they must come from one
 * table and one map: a state can only read one way and only one window.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  runtimeDeadlineMs,
  runtimePresentation,
  type RuntimeState,
  type SlotTone,
} from "./index.ts";
import { SLOT_DEADLINES } from "./deadlines.ts";

const PRESENTATION: Record<RuntimeState, { label: string; tone: SlotTone }> = {
  "awaiting-supervisor": { label: "waiting for supervisor", tone: "warning" },
  building: { label: "building", tone: "warning" },
  holding: { label: "holding", tone: "success" },
  draining: { label: "draining", tone: "warning" },
  stopping: { label: "stopping", tone: "neutral" },
  stopped: { label: "stopped", tone: "neutral" },
  lost: { label: "lost", tone: "error" },
};

test("every runtime state maps to one label and one tone", () => {
  for (const [runtime, expected] of Object.entries(PRESENTATION) as [
    RuntimeState,
    { label: string; tone: SlotTone },
  ][]) {
    assert.deepEqual(runtimePresentation(runtime), expected, runtime);
  }
});

test("runtimeDeadlineMs reads the one table and scales it uniformly", () => {
  assert.equal(runtimeDeadlineMs("awaiting-supervisor"), SLOT_DEADLINES.awaitingSupervisor);
  assert.equal(runtimeDeadlineMs("building"), SLOT_DEADLINES.building);
  assert.equal(runtimeDeadlineMs("stopping"), SLOT_DEADLINES.stopping);
  assert.equal(runtimeDeadlineMs("draining"), SLOT_DEADLINES.draining);
  assert.equal(runtimeDeadlineMs("holding"), null);
  assert.equal(runtimeDeadlineMs("stopped"), null);
  assert.equal(runtimeDeadlineMs("lost"), null);

  assert.equal(
    runtimeDeadlineMs("awaiting-supervisor", 0.02),
    SLOT_DEADLINES.awaitingSupervisor * 0.02,
  );
  assert.equal(runtimeDeadlineMs("building", 0.5), SLOT_DEADLINES.building * 0.5);
  assert.equal(runtimeDeadlineMs("draining", 2), SLOT_DEADLINES.draining * 2);
  assert.equal(runtimeDeadlineMs("holding", 0.02), null);
});

test("an invalid scale falls back to the unscaled window", () => {
  assert.equal(runtimeDeadlineMs("awaiting-supervisor", 0), SLOT_DEADLINES.awaitingSupervisor);
  assert.equal(runtimeDeadlineMs("awaiting-supervisor", -1), SLOT_DEADLINES.awaitingSupervisor);
  assert.equal(
    runtimeDeadlineMs("awaiting-supervisor", Number.NaN),
    SLOT_DEADLINES.awaitingSupervisor,
  );
});
