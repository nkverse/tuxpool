import assert from "node:assert/strict";
import { test } from "node:test";

import type { CommandRecord, CommandStatus } from "@tuxpool/protocol";
import {
  commandRowModel,
  commandRowModels,
} from "./command-log-model.ts";

const AT = 1_700_000_000_000;

function command(overrides: Partial<CommandRecord>): CommandRecord {
  return {
    id: "cmd-1",
    action: "stop",
    slot: "slot-0",
    arg: null,
    params: null,
    issuedAt: AT,
    issuedBy: "ui",
    status: "delivered",
    result: null,
    ...overrides,
  };
}

test("row order follows the snapshot: newest last, never re-sorted", () => {
  const rows = commandRowModels([
    command({ id: "oldest", issuedAt: AT - 2_000, status: "acked" }),
    command({ id: "middle", issuedAt: AT - 1_000, status: "delivered" }),
    command({ id: "newest", issuedAt: AT, status: "queued" }),
  ]);

  assert.deepEqual(
    rows.map(row => row.id),
    ["oldest", "middle", "newest"],
  );
});

test("each status renders its exact word and a distinct tone", () => {
  const statuses: CommandStatus[] = ["queued", "delivered", "acked", "failed"];
  const rows = statuses.map(status =>
    commandRowModel(command({ status, result: null })),
  );

  assert.deepEqual(
    rows.map(row => row.statusLabel),
    ["queued", "delivered", "acked", "failed"],
  );
  assert.deepEqual(
    rows.map(row => row.statusTone),
    ["warning", "neutral", "success", "error"],
  );
  assert.equal(new Set(rows.map(row => row.statusTone)).size, 4);
  assert.deepEqual(
    rows.map(row => row.isPulsing),
    [true, true, false, false],
    "queued and delivered pulse; acked and failed do not",
  );
});

test("a result is shown exactly, and an absent one stays visible as a dash", () => {
  const acked = commandRowModel(
    command({ status: "acked", result: "stopped by runner" }),
  );
  const queued = commandRowModel(command({ status: "queued", result: null }));

  assert.equal(acked.resultLabel, "stopped by runner");
  assert.equal(queued.resultLabel, "—");
});

test("a command without a slot or issuer never invents one", () => {
  const row = commandRowModel(command({ slot: null, issuedBy: "alarm" }));

  assert.equal(row.slotLabel, "—");
  assert.equal(row.issuerLabel, "alarm");
});

test("action and issuer are the server's own words", () => {
  const row = commandRowModel(
    command({ action: "rotate", issuedBy: "runner", arg: "203.0.113.7" }),
  );

  assert.equal(row.actionLabel, "rotate");
  assert.equal(row.issuerLabel, "runner");
});

test("the issued instant is carried on the row, including a bad one", () => {
  assert.equal(commandRowModel(command({ issuedAt: AT })).issuedAt, AT);
  assert.ok(
    Number.isNaN(commandRowModel(command({ issuedAt: Number.NaN })).issuedAt),
  );
});
