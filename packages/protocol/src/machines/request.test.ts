/**
 * The request machine's public behaviour, with no worker, browser or network.
 *
 * A request is the browser's momentary actor for one operator action. It is
 * idle, editing, submitting, then accepted, rejected or timed-out, and it never
 * carries or writes slot state: "Starting…" is this actor, not a runtime.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createActor } from "xstate";

import {
  REQUEST_TIMEOUT_MS,
  applyRequestEvent,
  createRequestMachine,
  requestState,
  sendRequestEvent,
  type RequestEvent,
  type RequestState,
} from "./request.ts";

const NOW = 1_000_000;
const AT = NOW + 5_000;
const COMMAND_ID = "cmd-1";
const OTHER_ID = "cmd-2";

function idle(): RequestState {
  return { status: "idle", commandId: null, deadlineAt: null, reason: null };
}

function apply(state: RequestState, event: RequestEvent, now = AT) {
  return applyRequestEvent(state, event, now);
}

function editing(): RequestState {
  return apply(idle(), { type: "EDIT" }).state;
}

function submitting(commandId = COMMAND_ID): RequestState {
  return apply(editing(), { type: "SUBMIT", commandId, at: AT }).state;
}

test("a request goes idle → editing → submitting → accepted", () => {
  const edited = apply(idle(), { type: "EDIT" });
  assert.equal(edited.accepted, true);
  assert.deepEqual(edited.state, {
    status: "editing",
    commandId: null,
    deadlineAt: null,
    reason: null,
  });

  const submitted = apply(edited.state, { type: "SUBMIT", commandId: COMMAND_ID, at: AT });
  assert.equal(submitted.accepted, true);
  assert.deepEqual(submitted.state, {
    status: "submitting",
    commandId: COMMAND_ID,
    deadlineAt: AT + REQUEST_TIMEOUT_MS,
    reason: null,
  });

  const accepted = apply(submitted.state, { type: "ACCEPT", commandId: COMMAND_ID });
  assert.equal(accepted.accepted, true);
  assert.deepEqual(accepted.state, {
    status: "accepted",
    commandId: COMMAND_ID,
    deadlineAt: null,
    reason: null,
  });
});

test("a submitted request records the server's rejection reason", () => {
  const rejected = apply(submitting(), { type: "REJECT", reason: "slot is already draining" });
  assert.equal(rejected.accepted, true);
  assert.deepEqual(rejected.state, {
    status: "rejected",
    commandId: COMMAND_ID,
    deadlineAt: null,
    reason: "slot is already draining",
  });
});

test("a request times out only at or after its deadline", () => {
  const submitted = submitting();
  const early = apply(submitted, { type: "TIMEOUT", at: submitted.deadlineAt! - 1 });
  assert.equal(early.accepted, false);
  assert.deepEqual(early.state, submitted);

  const timedOut = apply(submitted, { type: "TIMEOUT", at: submitted.deadlineAt! });
  assert.equal(timedOut.accepted, true);
  assert.deepEqual(timedOut.state, {
    status: "timed-out",
    commandId: COMMAND_ID,
    deadlineAt: null,
    reason: null,
  });
});

test("the request timeout is the documented browser window", () => {
  assert.equal(REQUEST_TIMEOUT_MS, 30_000);
});

test("a request times out under mocked timers", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"], now: NOW });
  const actor = createActor(createRequestMachine(idle())).start();
  sendRequestEvent(actor, { type: "EDIT" }, NOW);
  sendRequestEvent(actor, { type: "SUBMIT", commandId: COMMAND_ID, at: NOW }, NOW);

  const deadlineAt = requestState(actor.getSnapshot()).deadlineAt!;
  setTimeout(() => {
    actor.send({ type: "TIMEOUT", at: deadlineAt });
  }, deadlineAt - NOW);

  t.mock.timers.tick(REQUEST_TIMEOUT_MS - 1);
  assert.equal(requestState(actor.getSnapshot()).status, "submitting");

  t.mock.timers.tick(1);
  assert.equal(requestState(actor.getSnapshot()).status, "timed-out");
});

test("an acceptance for another command does not resolve this request", () => {
  const submitted = submitting();
  const mismatched = apply(submitted, { type: "ACCEPT", commandId: OTHER_ID });
  assert.equal(mismatched.accepted, false);
  assert.deepEqual(mismatched.state, submitted);

  const matched = apply(mismatched.state, { type: "ACCEPT", commandId: COMMAND_ID });
  assert.equal(matched.accepted, true);
  assert.equal(matched.state.status, "accepted");
});

const resolved: Array<{ name: string; state: RequestState }> = [
  {
    name: "accepted",
    state: { status: "accepted", commandId: COMMAND_ID, deadlineAt: null, reason: null },
  },
  {
    name: "rejected",
    state: {
      status: "rejected",
      commandId: COMMAND_ID,
      deadlineAt: null,
      reason: "slot is already draining",
    },
  },
  {
    name: "timed-out",
    state: { status: "timed-out", commandId: COMMAND_ID, deadlineAt: null, reason: null },
  },
];

for (const request of resolved) {
  test(`a resolved ${request.name} request returns to idle only through RESET`, () => {
    const ignored: RequestEvent[] = [
      { type: "EDIT" },
      { type: "SUBMIT", commandId: OTHER_ID, at: AT },
      { type: "ACCEPT", commandId: COMMAND_ID },
      { type: "REJECT", reason: "too late" },
      { type: "TIMEOUT", at: AT + REQUEST_TIMEOUT_MS },
    ];
    for (const event of ignored) {
      const result = apply(request.state, event);
      assert.equal(result.accepted, false, `${event.type} was accepted from ${request.name}`);
      assert.deepEqual(result.state, request.state);
    }

    const reset = apply(request.state, { type: "RESET" });
    assert.equal(reset.accepted, true);
    assert.deepEqual(reset.state, idle());

    const retried = apply(reset.state, { type: "EDIT" });
    assert.equal(retried.accepted, true);
    const resubmitted = apply(retried.state, { type: "SUBMIT", commandId: OTHER_ID, at: AT });
    assert.equal(resubmitted.state.status, "submitting");
    assert.equal(resubmitted.state.commandId, OTHER_ID);
  });
}

const illegalCases: Array<{ name: string; from: RequestState; event: RequestEvent }> = [
  { name: "submit before editing", from: idle(), event: { type: "SUBMIT", commandId: COMMAND_ID, at: AT } },
  { name: "accept before submitting", from: editing(), event: { type: "ACCEPT", commandId: COMMAND_ID } },
  { name: "reject before submitting", from: idle(), event: { type: "REJECT", reason: "no" } },
  { name: "timeout before submitting", from: idle(), event: { type: "TIMEOUT", at: AT + REQUEST_TIMEOUT_MS } },
  { name: "reset while editing", from: editing(), event: { type: "RESET" } },
  { name: "reset while submitting", from: submitting(), event: { type: "RESET" } },
  { name: "edit while submitting", from: submitting(), event: { type: "EDIT" } },
];

for (const illegal of illegalCases) {
  test(`a refused request event changes nothing: ${illegal.name}`, () => {
    const result = apply(illegal.from, illegal.event);
    assert.equal(result.accepted, false, `${illegal.name} was accepted`);
    assert.deepEqual(result.state, illegal.from);
  });
}

const REQUEST_KEYS = ["commandId", "deadlineAt", "reason", "status"];

function assertNoSlotState(state: RequestState): void {
  assert.deepEqual(Object.keys(state).sort(), REQUEST_KEYS);
  assert.equal("intent" in state, false, "a request must not carry slot intent");
  assert.equal("runtime" in state, false, "a request must not carry a slot runtime");
  assert.equal("runtimeSince" in state, false, "a request must not carry a slot runtime age");
}

test("a request state never carries slot state through any transition", () => {
  const states: RequestState[] = [
    idle(),
    editing(),
    submitting(),
    ...resolved.map((request) => request.state),
  ];
  const events: RequestEvent[] = [
    { type: "EDIT" },
    { type: "SUBMIT", commandId: COMMAND_ID, at: AT },
    { type: "ACCEPT", commandId: COMMAND_ID },
    { type: "REJECT", reason: "no" },
    { type: "TIMEOUT", at: AT + REQUEST_TIMEOUT_MS },
    { type: "RESET" },
  ];

  for (const state of states) {
    assertNoSlotState(state);
    for (const event of events) {
      assertNoSlotState(apply(state, event).state);
    }
  }
});

test("the XState actor restores RequestState and exposes refusal", () => {
  const before = submitting();
  const actor = createActor(createRequestMachine(before)).start();
  assert.deepEqual(requestState(actor.getSnapshot()), before);

  const frozen = requestState(actor.getSnapshot());
  assert.equal(sendRequestEvent(actor, { type: "ACCEPT", commandId: OTHER_ID }, AT), false);
  assert.deepEqual(requestState(actor.getSnapshot()), frozen);

  assert.equal(sendRequestEvent(actor, { type: "ACCEPT", commandId: COMMAND_ID }, AT), true);
  assert.equal(requestState(actor.getSnapshot()).status, "accepted");
});
