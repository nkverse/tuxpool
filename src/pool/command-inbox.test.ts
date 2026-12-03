import assert from "node:assert/strict";
import test from "node:test";

import { CommandInbox } from "./command-inbox.ts";
import type { CommandRecord } from "./protocol.ts";

function command(over: Partial<CommandRecord> = {}): CommandRecord {
  return {
    id: "cmd-1",
    action: "drain",
    slot: "slot-0",
    arg: null,
    params: null,
    issuedAt: 1,
    issuedBy: "ui",
    status: "delivered",
    result: null,
    ...over,
  };
}

test("push parks the ack until the loop settles it", async () => {
  const inbox = new CommandInbox();
  const ack = inbox.push(command());

  const [pending] = inbox.take();
  assert.equal(pending?.command.id, "cmd-1");
  pending?.settle("draining");

  assert.equal(await ack, "draining");
});

test("take returns each command exactly once", () => {
  const inbox = new CommandInbox();
  void inbox.push(command({ id: "a" }));
  void inbox.push(command({ id: "b" }));

  assert.deepEqual(
    inbox.take().map((entry) => entry.command.id),
    ["a", "b"],
  );
  assert.deepEqual(inbox.take(), []);
});

test("failAll settles whatever the slot never got to", async () => {
  const inbox = new CommandInbox();
  const ack = inbox.push(command({ id: "left" }));

  inbox.failAll("slot ended");
  assert.equal(await ack, "slot ended");
  assert.equal(inbox.size, 0);
});
