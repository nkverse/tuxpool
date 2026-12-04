/**
 * The command machine's public behaviour, with no worker, browser or network.
 *
 * A command is not a slot state: it is queued, then delivered, then acked or
 * failed, and the acknowledgement window is read from the runtime state the
 * command landed in. These tests drive the same surface the pool will drive (a
 * persisted `CommandState`, an event, a new `CommandState`) and assert only what
 * an operator or a maintainer can observe.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createActor } from "xstate";

import { SLOT_DEADLINES, deliveryDeadlineMs, type RuntimeState } from "../deadlines.ts";
import {
  applyCommandEvent,
  commandState,
  createCommandMachine,
  sendCommandEvent,
  type CommandEvent,
  type CommandState,
} from "./command.ts";

const NOW = 1_000_000;
const AT = NOW + 5_000;

function queued(): CommandState {
  return { status: "queued", deadlineAt: null, result: null };
}

function apply(state: CommandState, event: CommandEvent, now = NOW) {
  return applyCommandEvent(state, event, now);
}

test("a queued command is delivered, then acked", () => {
  const delivered = apply(queued(), { type: "DELIVERED", runtime: "holding", at: AT });
  assert.equal(delivered.accepted, true);
  assert.deepEqual(delivered.state, {
    status: "delivered",
    deadlineAt: AT + deliveryDeadlineMs("holding"),
    result: null,
  });

  const acked = apply(delivered.state, { type: "ACKED" });
  assert.equal(acked.accepted, true);
  assert.deepEqual(acked.state, { status: "acked", deadlineAt: null, result: null });
});

test("a queued command is delivered, then failed", () => {
  const delivered = apply(queued(), { type: "DELIVERED", runtime: "holding", at: AT });
  const failed = apply(delivered.state, { type: "FAILED", result: "runner refused" });
  assert.equal(failed.accepted, true);
  assert.deepEqual(failed.state, {
    status: "failed",
    deadlineAt: null,
    result: "runner refused",
  });
});

test("a command with nowhere to go fails before delivery", () => {
  const failed = apply(queued(), { type: "FAILED", result: "no connected runner" });
  assert.equal(failed.accepted, true);
  assert.deepEqual(failed.state, {
    status: "failed",
    deadlineAt: null,
    result: "no connected runner",
  });
});

const terminalStates: Array<{ name: string; state: CommandState }> = [
  {
    name: "acked",
    state: { status: "acked", deadlineAt: null, result: null },
  },
  {
    name: "failed",
    state: { status: "failed", deadlineAt: null, result: "runner refused" },
  },
];

const allEvents: CommandEvent[] = [
  { type: "DELIVERED", runtime: "holding", at: AT },
  { type: "DELIVERED", runtime: "building", at: AT },
  { type: "ACKED" },
  { type: "FAILED", result: "runner refused" },
  { type: "DEADLINE_ELAPSED", at: AT + 10_000_000 },
];

for (const terminal of terminalStates) {
  test(`a terminal ${terminal.name} command never leaves`, () => {
    for (const event of allEvents) {
      const result = apply(terminal.state, event);
      assert.equal(result.accepted, false, `${event.type} was accepted from ${terminal.name}`);
      assert.deepEqual(result.state, terminal.state);
    }
  });
}

const illegalCases: Array<{ name: string; from: CommandState; event: CommandEvent }> = [
  { name: "ack before delivery", from: queued(), event: { type: "ACKED" } },
  { name: "failure deadline before delivery", from: queued(), event: { type: "DEADLINE_ELAPSED", at: AT } },
  {
    name: "a second delivery",
    from: { status: "delivered", deadlineAt: AT + 120_000, result: null },
    event: { type: "DELIVERED", runtime: "holding", at: AT },
  },
];

for (const illegal of illegalCases) {
  test(`a refused command event changes nothing: ${illegal.name}`, () => {
    const result = apply(illegal.from, illegal.event);
    assert.equal(result.accepted, false, `${illegal.name} was accepted`);
    assert.deepEqual(result.state, illegal.from);
  });
}

test("a delivered command's deadline comes from the runtime state it landed in", () => {
  for (const runtime of [
    "awaiting-supervisor",
    "building",
    "holding",
    "draining",
    "stopping",
    "stopped",
    "lost",
  ] satisfies RuntimeState[]) {
    const delivered = apply(queued(), { type: "DELIVERED", runtime, at: AT });
    assert.equal(delivered.state.deadlineAt, AT + deliveryDeadlineMs(runtime));
  }
});

const deliveryWindows: Array<{ runtime: RuntimeState; window: number }> = [
  { runtime: "holding", window: SLOT_DEADLINES.deliveryInHolding },
  { runtime: "building", window: SLOT_DEADLINES.deliveryInBuilding },
];

for (const scenario of deliveryWindows) {
  test(`a command delivered into ${scenario.runtime} ages to failed(stale) at its window`, (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"], now: NOW });
    const actor = createActor(createCommandMachine(queued())).start();
    assert.equal(
      sendCommandEvent(actor, { type: "DELIVERED", runtime: scenario.runtime, at: NOW }, NOW),
      true,
    );

    const deadlineAt = commandState(actor.getSnapshot()).deadlineAt!;
    assert.equal(deadlineAt, NOW + scenario.window);
    setTimeout(() => {
      actor.send({ type: "DEADLINE_ELAPSED", at: deadlineAt });
    }, deadlineAt - NOW);

    t.mock.timers.tick(scenario.window - 1);
    const stillDelivered = commandState(actor.getSnapshot());
    assert.equal(stillDelivered.status, "delivered");
    assert.equal(stillDelivered.result, null);

    t.mock.timers.tick(1);
    const stale = commandState(actor.getSnapshot());
    assert.equal(stale.status, "failed");
    assert.match(stale.result ?? "", /stale/i);
    assert.equal(stale.deadlineAt, null);
  });
}

test("a building command outlives the holding window", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"], now: NOW });
  const delivered = apply(queued(), { type: "DELIVERED", runtime: "building", at: NOW });
  const actor = createActor(createCommandMachine(delivered.state)).start();

  t.mock.timers.tick(deliveryDeadlineMs("holding"));
  assert.equal(commandState(actor.getSnapshot()).status, "delivered");
  assert.ok(
    deliveryDeadlineMs("building") > deliveryDeadlineMs("holding"),
    "the building window is the longer one",
  );
});

test("a deadline that has not passed is refused", () => {
  const delivered = apply(queued(), { type: "DELIVERED", runtime: "holding", at: AT });
  const deadlineAt = delivered.state.deadlineAt!;
  const early = apply(delivered.state, { type: "DEADLINE_ELAPSED", at: deadlineAt - 1 });
  assert.equal(early.accepted, false);
  assert.deepEqual(early.state, delivered.state);
});

test("the XState actor restores CommandState and exposes refusal", () => {
  const before = queued();
  const actor = createActor(createCommandMachine(before)).start();
  assert.deepEqual(commandState(actor.getSnapshot()), before);

  assert.equal(sendCommandEvent(actor, { type: "DELIVERED", runtime: "holding", at: AT }, AT), true);
  assert.equal(commandState(actor.getSnapshot()).status, "delivered");

  const frozen = commandState(actor.getSnapshot());
  assert.equal(sendCommandEvent(actor, { type: "ACKED" }, AT + 1), true);
  assert.equal(sendCommandEvent(actor, { type: "ACKED" }, AT + 2), false);
  assert.equal(commandState(actor.getSnapshot()).status, "acked");
  assert.notDeepEqual(commandState(actor.getSnapshot()), frozen);
});
