import assert from "node:assert/strict";
import { test } from "node:test";

import type { CommandRecord } from "@tuxpool/protocol";
import { commandStatusText, latestSlotCommand } from "./slot-controls-model.ts";

const NOW = 1_700_000_000_000;

function command(overrides: Partial<CommandRecord>): CommandRecord {
  return {
    id: "cmd-1",
    action: "stop",
    slot: "slot-0",
    arg: null,
    params: null,
    issuedAt: NOW,
    issuedBy: "ui",
    status: "delivered",
    result: null,
    ...overrides,
  };
}

test("command status never invents an ack", () => {
  assert.equal(commandStatusText(command({ status: "queued" })), "queued");
  assert.equal(commandStatusText(command({ status: "delivered" })), "delivered");
  assert.equal(
    commandStatusText(command({ status: "delivered", result: "workflow dispatched" })),
    "delivered: workflow dispatched",
  );
  assert.equal(
    commandStatusText(command({ status: "failed", result: "slot is already connected" })),
    "failed: slot is already connected",
  );
  assert.equal(
    commandStatusText(command({ status: "acked", result: "stopped by runner" })),
    "acked: stopped by runner",
  );
});

test("the snapshot is the only command source", () => {
  const authoritative = command({ id: "cmd-1", status: "acked", result: "stopped by runner" });
  const older = command({ id: "cmd-0", issuedAt: NOW - 1_000, status: "delivered" });

  const resolved = latestSlotCommand([older, authoritative], "slot-0");
  assert.equal(resolved?.id, "cmd-1");
  assert.equal(resolved?.status, "acked");
  assert.equal(resolved?.result, "stopped by runner");
});

test("the newest command for a slot wins", () => {
  const older = command({ id: "old", issuedAt: NOW - 1_000, status: "acked" });
  const newer = command({ id: "new", issuedAt: NOW, status: "delivered" });

  assert.equal(latestSlotCommand([older, newer], "slot-0")?.id, "new");
  assert.equal(latestSlotCommand([older, newer], "slot-1"), null);
});

test("a cross-slot lookup can narrow to one action", () => {
  const stop = command({ id: "stop", action: "stop", issuedAt: NOW });
  const rotate = command({
    id: "rotate",
    action: "rotate",
    slot: "slot-1",
    issuedAt: NOW + 1_000,
  });

  assert.equal(latestSlotCommand([stop, rotate], null, "rotate")?.id, "rotate");
  assert.equal(latestSlotCommand([stop, rotate], null, "rotate")?.slot, "slot-1");
});
