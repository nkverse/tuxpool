/**
 * The slot machine's public behaviour, with no browser, server or network.
 *
 * The state machine is the definition: these tests drive the same surface the
 * pool will drive (a persisted `SlotState`, an event, a new `SlotState`) and
 * assert only what an operator or a maintainer can observe. Runtime and intent
 * are exercised independently so a runner event can never rewrite intent.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createActor } from "xstate";

import {
  SLOT_DEADLINES,
  deliveryDeadlineMs,
  runtimeDeadlineMs,
  type RuntimeState,
} from "../deadlines.ts";
import {
  applySlotEvent,
  createSlotMachine,
  sendSlotEvent,
  slotActions,
  slotState,
  type SlotEvent,
  type SlotState,
} from "./slot.ts";
import { canDrain, canStart, canStop } from "./slot-policy.ts";

const NOW = 1_000_000;
const AT = NOW + 5_000;

function slot(overrides: Partial<SlotState> = {}): SlotState {
  return {
    intent: "running",
    runtime: "awaiting-supervisor",
    runtimeSince: NOW,
    deadlineAt: null,
    ...overrides,
  };
}

function stateKey(state: SlotState): string {
  return [state.intent, state.runtime, state.runtimeSince, state.deadlineAt ?? "none"].join("|");
}

function apply(state: SlotState, event: SlotEvent, now = AT) {
  return applySlotEvent(state, event, now);
}

function stopped(): SlotState {
  return slot({ intent: "stopped", runtime: "stopped", deadlineAt: null });
}

function stopping(): SlotState {
  return slot({
    intent: "stopped",
    runtime: "stopping",
    deadlineAt: NOW + SLOT_DEADLINES.stopping,
  });
}

function dispatched(): SlotState {
  return slot({ deadlineAt: NOW + SLOT_DEADLINES.awaitingSupervisor });
}

function building(): SlotState {
  return slot({ runtime: "building", deadlineAt: NOW + SLOT_DEADLINES.building });
}

function holding(): SlotState {
  return slot({ runtime: "holding", deadlineAt: null });
}

function draining(): SlotState {
  return slot({ runtime: "draining", deadlineAt: NOW + SLOT_DEADLINES.draining });
}

function lost(): SlotState {
  return slot({ runtime: "lost", deadlineAt: null });
}

test("the deadline table is the only copy of each window", () => {
  assert.deepEqual(SLOT_DEADLINES, {
    awaitingSupervisor: 600_000,
    building: 1_200_000,
    stopping: 120_000,
    draining: 600_000,
    deliveryInHolding: 120_000,
    deliveryInBuilding: 1_200_000,
  });
  assert.equal(runtimeDeadlineMs("awaiting-supervisor"), SLOT_DEADLINES.awaitingSupervisor);
  assert.equal(runtimeDeadlineMs("building"), SLOT_DEADLINES.building);
  assert.equal(runtimeDeadlineMs("holding"), null);
  assert.equal(runtimeDeadlineMs("stopping"), SLOT_DEADLINES.stopping);
  assert.equal(runtimeDeadlineMs("draining"), SLOT_DEADLINES.draining);
  assert.equal(runtimeDeadlineMs("stopped"), null);
  assert.equal(runtimeDeadlineMs("lost"), null);
  assert.equal(runtimeDeadlineMs("awaiting-supervisor", 1, 123_000), 123_000);
  assert.equal(runtimeDeadlineMs("awaiting-supervisor", 0.5, 123_000), 61_500);
  assert.equal(runtimeDeadlineMs("building", 1, 123_000), SLOT_DEADLINES.building);
  assert.equal(deliveryDeadlineMs("holding"), SLOT_DEADLINES.deliveryInHolding);
  assert.equal(deliveryDeadlineMs("building"), SLOT_DEADLINES.deliveryInBuilding);
  assert.equal(deliveryDeadlineMs("awaiting-supervisor"), SLOT_DEADLINES.deliveryInHolding);
});

interface EdgeCase {
  name: string;
  from: SlotState;
  event: SlotEvent;
  to: RuntimeState;
  intent: SlotState["intent"];
  deadlineAt: number | null;
}

const legalEdges: EdgeCase[] = [
  {
    name: "awaiting-supervisor + runner connected → building",
    from: slot(),
    event: { type: "RUNNER_CONNECTED", at: AT },
    to: "building",
    intent: "running",
    deadlineAt: AT + SLOT_DEADLINES.building,
  },
  {
    name: "awaiting-supervisor (dispatched) + deadline → lost",
    from: dispatched(),
    event: { type: "DEADLINE_ELAPSED", at: dispatched().deadlineAt! },
    to: "lost",
    intent: "running",
    deadlineAt: null,
  },
  {
    name: "awaiting-supervisor + stop acked → stopped",
    from: slot(),
    event: { type: "STOP_ACKED", at: AT },
    to: "stopped",
    intent: "stopped",
    deadlineAt: null,
  },
  {
    name: "awaiting-supervisor + stop accepted → stopped",
    from: slot(),
    event: { type: "STOP_ACCEPTED" },
    to: "stopped",
    intent: "stopped",
    deadlineAt: null,
  },
  {
    name: "awaiting-supervisor + start accepted (start now) → awaiting-supervisor",
    from: slot(),
    event: { type: "START_ACCEPTED" },
    to: "awaiting-supervisor",
    intent: "running",
    deadlineAt: AT + SLOT_DEADLINES.awaitingSupervisor,
  },
  {
    name: "building + report holding → holding",
    from: building(),
    event: { type: "RUNNER_REPORTED", phase: "holding", at: AT },
    to: "holding",
    intent: "running",
    deadlineAt: null,
  },
  {
    name: "building + drain acked → draining",
    from: building(),
    event: { type: "DRAIN_ACKED", at: AT },
    to: "draining",
    intent: "running",
    deadlineAt: AT + SLOT_DEADLINES.draining,
  },
  {
    name: "building + stop acked → stopping",
    from: building(),
    event: { type: "STOP_ACKED", at: AT },
    to: "stopping",
    intent: "stopped",
    deadlineAt: AT + SLOT_DEADLINES.stopping,
  },
  {
    name: "building + stop accepted → stopping",
    from: building(),
    event: { type: "STOP_ACCEPTED" },
    to: "stopping",
    intent: "stopped",
    deadlineAt: AT + SLOT_DEADLINES.stopping,
  },
  {
    name: "building + runner disconnected → lost",
    from: building(),
    event: { type: "RUNNER_DISCONNECTED", at: AT },
    to: "lost",
    intent: "running",
    deadlineAt: null,
  },
  {
    name: "building + deadline → lost",
    from: building(),
    event: { type: "DEADLINE_ELAPSED", at: building().deadlineAt! },
    to: "lost",
    intent: "running",
    deadlineAt: null,
  },
  {
    name: "holding + report holding → holding",
    from: holding(),
    event: { type: "RUNNER_REPORTED", phase: "holding", at: AT },
    to: "holding",
    intent: "running",
    deadlineAt: null,
  },
  {
    name: "holding + drain acked → draining",
    from: holding(),
    event: { type: "DRAIN_ACKED", at: AT },
    to: "draining",
    intent: "running",
    deadlineAt: AT + SLOT_DEADLINES.draining,
  },
  {
    name: "holding + stop acked → stopping",
    from: holding(),
    event: { type: "STOP_ACKED", at: AT },
    to: "stopping",
    intent: "stopped",
    deadlineAt: AT + SLOT_DEADLINES.stopping,
  },
  {
    name: "holding + stop accepted → stopping",
    from: holding(),
    event: { type: "STOP_ACCEPTED" },
    to: "stopping",
    intent: "stopped",
    deadlineAt: AT + SLOT_DEADLINES.stopping,
  },
  {
    name: "holding + runner disconnected → lost",
    from: holding(),
    event: { type: "RUNNER_DISCONNECTED", at: AT },
    to: "lost",
    intent: "running",
    deadlineAt: null,
  },
  {
    // No deadline: nothing was dispatched for the replacement yet, so the pool
    // dispatcher owes the slot a start on its next pass instead of waiting
    // out a dispatch window that never began.
    name: "draining + runner disconnected → awaiting-supervisor without a deadline",
    from: draining(),
    event: { type: "RUNNER_DISCONNECTED", at: AT },
    to: "awaiting-supervisor",
    intent: "running",
    deadlineAt: null,
  },
  {
    name: "awaiting-supervisor (dispatched) + run observed → awaiting-supervisor with a fresh deadline",
    from: dispatched(),
    event: { type: "RUN_OBSERVED", at: AT },
    to: "awaiting-supervisor",
    intent: "running",
    deadlineAt: AT + SLOT_DEADLINES.awaitingSupervisor,
  },
  {
    // No run is coming, so the window closes now: intent stays running and
    // the slot is dispatchable again on the next reconcile instead of
    // waiting out a dispatch window that never began.
    name: "awaiting-supervisor (dispatched) + dispatch failed → lost without a deadline",
    from: dispatched(),
    event: { type: "DISPATCH_FAILED", at: AT },
    to: "lost",
    intent: "running",
    deadlineAt: null,
  },
  {
    name: "draining + deadline → lost",
    from: draining(),
    event: { type: "DEADLINE_ELAPSED", at: draining().deadlineAt! },
    to: "lost",
    intent: "running",
    deadlineAt: null,
  },
  {
    name: "stopping + command acked → stopped",
    from: stopping(),
    event: { type: "COMMAND_ACKED", at: AT },
    to: "stopped",
    intent: "stopped",
    deadlineAt: null,
  },
  {
    name: "stopping + runner disconnected → stopped",
    from: stopping(),
    event: { type: "RUNNER_DISCONNECTED", at: AT },
    to: "stopped",
    intent: "stopped",
    deadlineAt: null,
  },
  {
    name: "stopping + deadline → stopped",
    from: stopping(),
    event: { type: "DEADLINE_ELAPSED", at: stopping().deadlineAt! },
    to: "stopped",
    intent: "stopped",
    deadlineAt: null,
  },
  {
    name: "stopped + start accepted → awaiting-supervisor",
    from: stopped(),
    event: { type: "START_ACCEPTED" },
    to: "awaiting-supervisor",
    intent: "running",
    deadlineAt: AT + SLOT_DEADLINES.awaitingSupervisor,
  },
  {
    name: "lost + start accepted → awaiting-supervisor",
    from: lost(),
    event: { type: "START_ACCEPTED" },
    to: "awaiting-supervisor",
    intent: "running",
    deadlineAt: AT + SLOT_DEADLINES.awaitingSupervisor,
  },
  {
    name: "lost + stop accepted → stopped",
    from: lost(),
    event: { type: "STOP_ACCEPTED" },
    to: "stopped",
    intent: "stopped",
    deadlineAt: null,
  },
  {
    name: "stopped + config added → awaiting-supervisor without a deadline",
    from: stopped(),
    event: { type: "CONFIG_ADDED", at: AT },
    to: "awaiting-supervisor",
    intent: "running",
    deadlineAt: null,
  },
  {
    name: "awaiting-supervisor + config removed → stopped",
    from: slot(),
    event: { type: "CONFIG_REMOVED", at: AT },
    to: "stopped",
    intent: "stopped",
    deadlineAt: null,
  },
  {
    name: "holding + config removed → stopping",
    from: holding(),
    event: { type: "CONFIG_REMOVED", at: AT },
    to: "stopping",
    intent: "stopped",
    deadlineAt: AT + SLOT_DEADLINES.stopping,
  },
  {
    name: "draining + config removed → stopping",
    from: draining(),
    event: { type: "CONFIG_REMOVED", at: AT },
    to: "stopping",
    intent: "stopped",
    deadlineAt: AT + SLOT_DEADLINES.stopping,
  },
];

for (const edge of legalEdges) {
  test(`legal runtime edge: ${edge.name}`, () => {
    const before = edge.from;
    const result = apply(before, edge.event);
    const eventAt = "at" in edge.event ? edge.event.at : AT;
    assert.equal(result.accepted, true, `${edge.name} was refused`);
    assert.equal(result.state.runtime, edge.to);
    assert.equal(result.state.intent, edge.intent);
    assert.equal(result.state.deadlineAt, edge.deadlineAt);
    if (result.state.runtime !== before.runtime) {
      assert.equal(result.state.runtimeSince, eventAt, "runtimeSince is the transition time");
    } else {
      assert.equal(result.state.runtimeSince, before.runtimeSince, "runtimeSince is preserved");
    }
  });
}

test("a runner may connect to a lost slot, but not a stopped one", () => {
  const before = lost();
  const connected = apply(before, { type: "RUNNER_CONNECTED", at: AT });
  assert.equal(connected.accepted, true);
  assert.equal(connected.state.intent, "running");
  assert.equal(connected.state.runtime, "building");
  assert.equal(connected.state.runtimeSince, AT);
  assert.equal(connected.state.deadlineAt, AT + SLOT_DEADLINES.building);

  const stoppedIntent = slot({ intent: "stopped", runtime: "lost", deadlineAt: null });
  const refused = apply(stoppedIntent, { type: "RUNNER_CONNECTED", at: AT });
  assert.equal(refused.accepted, false);
  assert.deepEqual(refused.state, stoppedIntent);
});

test("dispatch failed is a no-op once the slot is no longer awaiting", () => {
  // A runner that connected while the dispatch was in flight has already
  // moved the runtime on: the failure must not pull it back to lost.
  for (const from of [building(), holding(), draining(), lost(), stopped()]) {
    const result = apply(from, { type: "DISPATCH_FAILED", at: AT });
    assert.equal(result.accepted, false, `${from.runtime} accepted DISPATCH_FAILED`);
    assert.deepEqual(result.state, from);
  }

  // Nor may it rewrite a stopped intent that is somehow still awaiting.
  const stoppedWhileAwaiting = slot({ intent: "stopped" });
  const refused = apply(stoppedWhileAwaiting, { type: "DISPATCH_FAILED", at: AT });
  assert.equal(refused.accepted, false);
  assert.deepEqual(refused.state, stoppedWhileAwaiting);

  // And a failed dispatch leaves the slot startable again.
  const failed = apply(dispatched(), { type: "DISPATCH_FAILED", at: AT });
  assert.equal(failed.accepted, true);
  assert.equal(failed.state.intent, "running");
  assert.equal(apply(failed.state, { type: "START_ACCEPTED" }).accepted, true);
});

interface IllegalCase {
  name: string;
  from: SlotState;
  event: SlotEvent;
}

const illegalCases: IllegalCase[] = [
  { name: "start while holding", from: holding(), event: { type: "START_ACCEPTED" } },
  { name: "start while building", from: building(), event: { type: "START_ACCEPTED" } },
  { name: "start while draining", from: draining(), event: { type: "START_ACCEPTED" } },
  { name: "start while stopping", from: stopping(), event: { type: "START_ACCEPTED" } },
  {
    name: "second drain while draining",
    from: draining(),
    event: { type: "DRAIN_ACKED", at: AT },
  },
  {
    name: "drain while awaiting",
    from: slot(),
    event: { type: "DRAIN_ACKED", at: AT },
  },
  {
    name: "drain while stopping",
    from: stopping(),
    event: { type: "DRAIN_ACKED", at: AT },
  },
  {
    name: "drain while stopped",
    from: stopped(),
    event: { type: "DRAIN_ACKED", at: AT },
  },
  {
    name: "drain while lost",
    from: lost(),
    event: { type: "DRAIN_ACKED", at: AT },
  },
  {
    name: "stop accepted while draining",
    from: draining(),
    event: { type: "STOP_ACCEPTED" },
  },
  {
    name: "stop accepted while stopping",
    from: stopping(),
    event: { type: "STOP_ACCEPTED" },
  },
  {
    name: "stop accepted while stopped",
    from: stopped(),
    event: { type: "STOP_ACCEPTED" },
  },
  {
    name: "stop acked while draining",
    from: draining(),
    event: { type: "STOP_ACKED", at: AT },
  },
  {
    name: "stop acked while stopping",
    from: stopping(),
    event: { type: "STOP_ACKED", at: AT },
  },
  {
    name: "stop acked while stopped",
    from: stopped(),
    event: { type: "STOP_ACKED", at: AT },
  },
  {
    name: "stop acked while lost",
    from: lost(),
    event: { type: "STOP_ACKED", at: AT },
  },
  {
    name: "command acked while awaiting",
    from: slot(),
    event: { type: "COMMAND_ACKED", at: AT },
  },
  {
    name: "command acked while building",
    from: building(),
    event: { type: "COMMAND_ACKED", at: AT },
  },
  {
    name: "command acked while holding",
    from: holding(),
    event: { type: "COMMAND_ACKED", at: AT },
  },
  {
    name: "command acked while draining",
    from: draining(),
    event: { type: "COMMAND_ACKED", at: AT },
  },
  {
    name: "command acked while lost",
    from: lost(),
    event: { type: "COMMAND_ACKED", at: AT },
  },
  {
    name: "command acked while stopped",
    from: stopped(),
    event: { type: "COMMAND_ACKED", at: AT },
  },
  {
    name: "second runner connects while building",
    from: building(),
    event: { type: "RUNNER_CONNECTED", at: AT },
  },
  {
    name: "second runner connects while holding",
    from: holding(),
    event: { type: "RUNNER_CONNECTED", at: AT },
  },
  {
    name: "second runner connects while draining",
    from: draining(),
    event: { type: "RUNNER_CONNECTED", at: AT },
  },
  {
    name: "runner connects while stopping",
    from: stopping(),
    event: { type: "RUNNER_CONNECTED", at: AT },
  },
  {
    name: "runner connects while stopped",
    from: stopped(),
    event: { type: "RUNNER_CONNECTED", at: AT },
  },
  {
    name: "report holding while awaiting",
    from: slot(),
    event: { type: "RUNNER_REPORTED", phase: "holding", at: AT },
  },
  {
    name: "report building while holding",
    from: holding(),
    event: { type: "RUNNER_REPORTED", phase: "building", at: AT },
  },
  {
    name: "report holding while draining",
    from: draining(),
    event: { type: "RUNNER_REPORTED", phase: "holding", at: AT },
  },
  {
    name: "report holding while stopping",
    from: stopping(),
    event: { type: "RUNNER_REPORTED", phase: "holding", at: AT },
  },
  {
    name: "report holding while stopped",
    from: stopped(),
    event: { type: "RUNNER_REPORTED", phase: "holding", at: AT },
  },
  {
    name: "runner disconnects while awaiting",
    from: slot(),
    event: { type: "RUNNER_DISCONNECTED", at: AT },
  },
  {
    name: "runner disconnects while stopped",
    from: stopped(),
    event: { type: "RUNNER_DISCONNECTED", at: AT },
  },
  {
    name: "runner disconnects while lost",
    from: lost(),
    event: { type: "RUNNER_DISCONNECTED", at: AT },
  },
  {
    name: "deadline while holding",
    from: holding(),
    event: { type: "DEADLINE_ELAPSED", at: AT + 999_999 },
  },
  {
    name: "deadline while lost",
    from: lost(),
    event: { type: "DEADLINE_ELAPSED", at: AT + 999_999 },
  },
  {
    name: "deadline while stopped",
    from: stopped(),
    event: { type: "DEADLINE_ELAPSED", at: AT + 999_999 },
  },
  {
    name: "deadline while awaiting without a dispatch",
    from: slot(),
    event: { type: "DEADLINE_ELAPSED", at: AT + 999_999 },
  },
  {
    name: "deadline before the window closes",
    from: dispatched(),
    event: { type: "DEADLINE_ELAPSED", at: NOW + 1 },
  },
  {
    name: "run observed while holding",
    from: holding(),
    event: { type: "RUN_OBSERVED", at: AT },
  },
  {
    name: "run observed while stopped",
    from: stopped(),
    event: { type: "RUN_OBSERVED", at: AT },
  },
  {
    name: "config added while running",
    from: holding(),
    event: { type: "CONFIG_ADDED", at: AT },
  },
  {
    name: "config removed while already stopped",
    from: stopped(),
    event: { type: "CONFIG_REMOVED", at: AT },
  },
];

for (const illegal of illegalCases) {
  test(`illegal event leaves both regions untouched: ${illegal.name}`, () => {
    const result = apply(illegal.from, illegal.event);
    assert.equal(result.accepted, false, `${illegal.name} was accepted`);
    assert.deepEqual(result.state, illegal.from);
  });
}

test("a refused event is visible instead of silently dropped", () => {
  const before = holding();
  const refused = apply(before, { type: "START_ACCEPTED" });
  assert.equal(refused.accepted, false);
  assert.deepEqual(refused.state, before);

  const accepted = apply(before, { type: "RUNNER_REPORTED", phase: "holding", at: AT });
  assert.equal(accepted.accepted, true);
  assert.equal(stateKey(accepted.state), stateKey(before), "a legal self-report is accepted");
});

test("runner events change runtime but never intent", () => {
  const states: SlotState[] = [
    slot(),
    dispatched(),
    building(),
    holding(),
    draining(),
    stopping(),
    stopped(),
    lost(),
  ];
  const runnerEvents: SlotEvent[] = [
    { type: "RUNNER_CONNECTED", at: AT },
    { type: "RUNNER_REPORTED", phase: "building", at: AT },
    { type: "RUNNER_REPORTED", phase: "holding", at: AT },
    { type: "RUNNER_REPORTED", phase: "draining", at: AT },
    { type: "RUNNER_DISCONNECTED", at: AT },
  ];
  for (const from of states) {
    for (const event of runnerEvents) {
      const result = apply(from, event);
      assert.equal(
        result.state.intent,
        from.intent,
        `${event.type} changed intent from ${from.runtime}`,
      );
    }
  }
});

test("slotActions is the one permission table, in start/stop/drain/rotate order", () => {
  const facts = (connected: boolean, allowance: number | null = null) => ({
    connected,
    allowance,
  });

  const awaiting = slotActions(slot(), facts(false));
  assert.deepEqual(
    awaiting.map((entry) => entry.action),
    ["start", "stop", "drain", "rotate"],
  );
  assert.deepEqual(awaiting[0], {
    action: "start",
    enabled: true,
    label: "Dispatch again",
    reason: null,
  });
  assert.deepEqual(slotActions(stopped(), facts(false))[0], {
    action: "start",
    enabled: true,
    label: "Start",
    reason: null,
  });
  assert.deepEqual(slotActions(holding(), facts(true))[0], {
    action: "start",
    enabled: false,
    label: "Start",
    reason: "slot is already connected",
  });

  assert.equal(slotActions(slot(), facts(false))[1]?.enabled, true);
  assert.deepEqual(slotActions(lost(), facts(false))[0], {
    action: "start",
    enabled: true,
    label: "Start now",
    reason: null,
  });
  assert.equal(slotActions(stopped(), facts(false))[1]?.reason, "slot is already stopped");
  assert.equal(slotActions(draining(), facts(true))[1]?.reason, "slot is draining");
  assert.equal(slotActions(stopping(), facts(true))[1]?.reason, "slot is stopping");
  assert.equal(slotActions(lost(), facts(false))[1]?.enabled, true);

  assert.equal(slotActions(slot(), facts(false))[2]?.reason, "slot is not connected");
  assert.equal(slotActions(holding(), facts(true))[2]?.enabled, true);
  assert.equal(slotActions(draining(), facts(true))[2]?.reason, "slot is already draining");

  assert.equal(
    slotActions(holding(), facts(false, 10))[3]?.reason,
    "slot is not connected",
  );
  assert.equal(
    slotActions(holding(), facts(true, 0))[3]?.reason,
    "no change allowance left on this bucket",
  );
  assert.equal(slotActions(stopping(), facts(true, 10))[3]?.reason, "slot is stopping");
  assert.equal(slotActions(holding(), facts(true, 10))[3]?.enabled, true);
});

test("the shared policy and the published actions cannot disagree", () => {
  // Intent already stopped while the runtime is draining: the machine's
  // DRAIN_ACKED guard and the published drain action both refuse.
  const stoppedWhileDraining = slot({
    intent: "stopped",
    runtime: "draining",
    deadlineAt: NOW + SLOT_DEADLINES.draining,
  });
  assert.equal(canDrain(stoppedWhileDraining), false);
  const drain = slotActions(stoppedWhileDraining, {
    connected: true,
    allowance: null,
  }).find((entry) => entry.action === "drain");
  assert.equal(drain?.enabled, false);
  assert.equal(apply(stoppedWhileDraining, { type: "DRAIN_ACKED", at: AT }).accepted, false);

  // Start is legal from the state alone; a live socket is the external fact
  // that makes the published action refuse it.
  const awaiting = slot();
  assert.equal(canStart(awaiting), true);
  const start = slotActions(awaiting, { connected: true, allowance: null }).find(
    (entry) => entry.action === "start",
  );
  assert.equal(start?.enabled, false);
  assert.equal(start?.reason, "slot is already connected");

  // Stop also carries its intent condition in the shared predicate.
  assert.equal(canStop(awaiting), true);
  assert.equal(canStop({ ...awaiting, intent: "stopped" }), false);
});

test("a deadline scale shortens every computed window uniformly", () => {
  const scale = 0.25;
  const options = { deadlineScale: scale };

  const started = applySlotEvent(stopped(), { type: "START_ACCEPTED" }, AT, options);
  assert.equal(started.state.deadlineAt, AT + SLOT_DEADLINES.awaitingSupervisor * scale);

  const connected = applySlotEvent(
    dispatched(),
    { type: "RUNNER_CONNECTED", at: AT },
    AT,
    options,
  );
  assert.equal(connected.state.deadlineAt, AT + SLOT_DEADLINES.building * scale);

  const drained = applySlotEvent(holding(), { type: "DRAIN_ACKED", at: AT }, AT, options);
  assert.equal(drained.state.deadlineAt, AT + SLOT_DEADLINES.draining * scale);

  const stoppingState = applySlotEvent(building(), { type: "STOP_ACCEPTED" }, AT, options);
  assert.equal(stoppingState.state.deadlineAt, AT + SLOT_DEADLINES.stopping * scale);

  const actor = createActor(createSlotMachine(dispatched(), options)).start();
  actor.send({ type: "RUNNER_CONNECTED", at: AT });
  assert.equal(
    slotState(actor.getSnapshot()).deadlineAt,
    AT + SLOT_DEADLINES.building * scale,
  );
});

test("a configured awaiting window replaces the table window for a dispatch", () => {
  const started = applySlotEvent(stopped(), { type: "START_ACCEPTED" }, AT, {
    awaitingMs: 123_000,
  });
  assert.equal(started.accepted, true);
  assert.equal(started.state.deadlineAt, AT + 123_000);

  const observed = applySlotEvent(dispatched(), { type: "RUN_OBSERVED", at: AT }, AT, {
    awaitingMs: 123_000,
  });
  assert.equal(observed.accepted, true);
  assert.equal(observed.state.deadlineAt, AT + 123_000);

  // An invalid override falls back to the table window, never to no deadline.
  const fallback = applySlotEvent(stopped(), { type: "START_ACCEPTED" }, AT, {
    awaitingMs: Number.NaN,
  });
  assert.equal(fallback.state.deadlineAt, AT + SLOT_DEADLINES.awaitingSupervisor);
});

test("a stopped slot has no deadline and ignores DEADLINE_ELAPSED", () => {
  const before = stopped();
  assert.equal(before.deadlineAt, null);
  for (const event of [
    { type: "DEADLINE_ELAPSED", at: NOW + 86_400_000 },
    { type: "STOP_ACCEPTED" },
    { type: "STOP_ACKED", at: AT },
    { type: "COMMAND_ACKED", at: AT },
    { type: "RUNNER_DISCONNECTED", at: AT },
    { type: "RUNNER_REPORTED", phase: "holding", at: AT },
  ] satisfies SlotEvent[]) {
    const result = apply(before, event);
    assert.equal(result.accepted, false);
    assert.deepEqual(result.state, before);
  }
});

test("an added slot waits without a deadline while a dispatched one has the window", () => {
  const added = slot();
  assert.deepEqual(added, {
    intent: "running",
    runtime: "awaiting-supervisor",
    runtimeSince: NOW,
    deadlineAt: null,
  });

  const started = apply(added, { type: "START_ACCEPTED" });
  assert.equal(started.accepted, true);
  assert.equal(started.state.runtime, "awaiting-supervisor");
  assert.equal(started.state.deadlineAt, AT + SLOT_DEADLINES.awaitingSupervisor);
});

const deadlineScenarios: Array<{ name: string; from: SlotState; to: RuntimeState }> = [
  { name: "awaiting-supervisor", from: dispatched(), to: "lost" },
  { name: "building", from: building(), to: "lost" },
  { name: "draining", from: draining(), to: "lost" },
  { name: "stopping", from: stopping(), to: "stopped" },
];

for (const scenario of deadlineScenarios) {
  test(`deadline for ${scenario.name} advances to ${scenario.to} under mocked timers`, (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"], now: NOW });
    const actor = createActor(createSlotMachine(scenario.from)).start();
    const deadlineAt = scenario.from.deadlineAt!;
    setTimeout(() => {
      actor.send({ type: "DEADLINE_ELAPSED", at: deadlineAt });
    }, deadlineAt - NOW);

    t.mock.timers.tick(deadlineAt - NOW - 1);
    assert.equal(slotState(actor.getSnapshot()).runtime, scenario.from.runtime);

    t.mock.timers.tick(1);
    assert.equal(slotState(actor.getSnapshot()).runtime, scenario.to);
    assert.equal(slotState(actor.getSnapshot()).deadlineAt, null);
  });
}

test("the XState actor restores SlotState and exposes refusal", () => {
  const before = building();
  const actor = createActor(createSlotMachine(before)).start();
  assert.deepEqual(slotState(actor.getSnapshot()), before);

  assert.equal(
    sendSlotEvent(actor, { type: "RUNNER_REPORTED", phase: "holding", at: AT }, AT),
    true,
  );
  assert.deepEqual(slotState(actor.getSnapshot()), {
    intent: "running",
    runtime: "holding",
    runtimeSince: AT,
    deadlineAt: null,
  });

  const frozen = slotState(actor.getSnapshot());
  assert.equal(sendSlotEvent(actor, { type: "START_ACCEPTED" }, AT + 1), false);
  assert.deepEqual(slotState(actor.getSnapshot()), frozen);
});

test("no path reaches holding without a runner report, and none reaches stopped from a start", () => {
  interface Node {
    state: SlotState;
    path: SlotEvent[];
  }

  const start: Node = { state: slot(), path: [] };
  const seen = new Set<string>();
  const queue: Node[] = [start];
  const stoppedPaths: Node[] = [];
  const holdingPaths: Node[] = [];
  const maxDepth = 9;

  while (queue.length > 0) {
    const node = queue.shift()!;
    if (node.path.length >= maxDepth) continue;
    const depth = node.path.length;
    const at = NOW + depth * 1_000;

    const events: SlotEvent[] = [
      { type: "START_ACCEPTED" },
      { type: "STOP_ACCEPTED" },
      { type: "RUNNER_CONNECTED", at },
      { type: "RUNNER_REPORTED", phase: "building", at },
      { type: "RUNNER_REPORTED", phase: "holding", at },
      { type: "RUNNER_REPORTED", phase: "draining", at },
      { type: "RUNNER_DISCONNECTED", at },
      { type: "DRAIN_ACKED", at },
      { type: "STOP_ACKED", at },
      { type: "COMMAND_ACKED", at },
      { type: "CONFIG_ADDED", at },
      { type: "CONFIG_REMOVED", at },
    ];
    if (node.state.deadlineAt !== null) {
      events.push({
        type: "DEADLINE_ELAPSED",
        at: Math.max(at, node.state.deadlineAt),
      });
    }

    for (const event of events) {
      const result = apply(node.state, event, at);
      if (!result.accepted) continue;
      const path = [...node.path, event];
      const next: Node = { state: result.state, path };
      const key = `${stateKey(next.state)}@${depth + 1}`;
      if (seen.has(key)) continue;
      seen.add(key);

      if (next.state.runtime === "holding") {
        holdingPaths.push(next);
      }
      if (next.state.runtime === "stopped") {
        stoppedPaths.push(next);
      }
      queue.push(next);
    }
  }

  assert.ok(holdingPaths.length > 0, "the walk reaches holding");
  assert.ok(stoppedPaths.length > 0, "the walk reaches stopped");

  for (const path of holdingPaths) {
    const entry = path.path.at(-1)!;
    assert.equal(
      entry.type,
      "RUNNER_REPORTED",
      `holding reached through ${entry.type}`,
    );
    assert.equal(
      entry.type === "RUNNER_REPORTED" ? entry.phase : null,
      "holding",
      "holding requires a runner report that says holding",
    );
  }

  const stopEvents = new Set(["STOP_ACCEPTED", "STOP_ACKED", "CONFIG_REMOVED"]);
  for (const path of stoppedPaths) {
    assert.ok(
      path.path.some((event) => stopEvents.has(event.type)),
      `stopped reached from ${path.path.map((event) => event.type).join(" → ")}`,
    );
  }
});
