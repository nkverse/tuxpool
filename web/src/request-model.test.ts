import assert from "node:assert/strict";
import { test } from "node:test";

import type { CommandRecord } from "@tuxpool/protocol";
import type { RequestState } from "@tuxpool/protocol/machines";
import {
  REQUEST_TIMED_OUT_REASON,
  requestErrorText,
  requestProgressText,
  snapshotRequestEvent,
} from "./request-model.ts";

const NOW = 1_700_000_000_000;

function command(overrides: Partial<CommandRecord> = {}): CommandRecord {
  return {
    id: "server-1",
    action: "start",
    slot: "slot-0",
    arg: "US",
    params: null,
    issuedAt: NOW,
    issuedBy: "ui",
    status: "delivered",
    result: null,
    ...overrides,
  };
}

function state(overrides: Partial<RequestState> = {}): RequestState {
  return {
    status: "submitting",
    commandId: "local-1",
    deadlineAt: NOW + 30_000,
    reason: null,
    ...overrides,
  };
}

test("a delivered snapshot record resolves the submission it names", () => {
  assert.deepEqual(snapshotRequestEvent(command({ status: "delivered" }), "local-1"), {
    type: "ACCEPT",
    commandId: "local-1",
  });
  assert.deepEqual(snapshotRequestEvent(command({ status: "acked" }), "local-1"), {
    type: "ACCEPT",
    commandId: "local-1",
  });
});

test("a failed snapshot record rejects with the server's reason", () => {
  assert.deepEqual(
    snapshotRequestEvent(
      command({ status: "failed", result: "slot is already connected" }),
      "local-1",
    ),
    { type: "REJECT", reason: "slot is already connected" },
  );
  assert.deepEqual(
    snapshotRequestEvent(command({ status: "failed", result: null }), "local-1"),
    { type: "REJECT", reason: "The pool refused this action." },
  );
});

test("only a refusal or a timeout needs an error treatment", () => {
  assert.equal(requestErrorText(state()), null);
  assert.equal(requestErrorText(state({ status: "accepted" })), null);
  assert.equal(
    requestErrorText(state({ status: "rejected", reason: "slot is not connected" })),
    "slot is not connected",
  );
  assert.equal(
    requestErrorText(state({ status: "timed-out" })),
    REQUEST_TIMED_OUT_REASON,
  );
});

test("a submission that has not reached the snapshot reads as sending", () => {
  assert.equal(requestProgressText("start"), "Sending Start…");
  assert.equal(requestProgressText("rotate"), "Sending Rotate…");
  assert.equal(requestProgressText("drain"), "Sending Drain…");
});
