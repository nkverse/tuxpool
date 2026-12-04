import assert from "node:assert/strict";
import { test } from "node:test";

import type { CommandRecord, SlotView } from "@tuxpool/protocol";
import {
  commandStatusText,
  drainAction,
  latestSlotCommand,
  rotateAction,
  startAction,
  stopAction,
} from "./slot-controls-model.ts";

const NOW = 1_700_000_000_000;

function slot(overrides: Partial<SlotView>): Pick<SlotView, "desired" | "connected"> {
  return { desired: "running", connected: false, ...overrides };
}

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

test("start is disabled while a runner is connected", () => {
  const action = startAction(slot({ connected: true, desired: "running" }));

  assert.equal(action.enabled, false);
  assert.equal(action.reason, "slot is connected");
});

test("start is enabled on a stopped slot with no runner", () => {
  const action = startAction(slot({ connected: false, desired: "stopped" }));

  assert.deepEqual(action, { enabled: true, label: "Start", reason: null });
});

test("a running slot with no runner offers Start now", () => {
  const action = startAction(slot({ connected: false, desired: "running" }));

  assert.deepEqual(action, { enabled: true, label: "Start now", reason: null });
});

test("stop is enabled only while desired is running", () => {
  assert.deepEqual(stopAction(slot({ desired: "running" })), {
    enabled: true,
    label: "Stop",
    reason: null,
  });

  const stopped = stopAction(slot({ desired: "stopped" }));
  assert.equal(stopped.enabled, false);
  assert.equal(stopped.reason, "slot is already stopped");
});

test("drain is disabled when no runner is connected", () => {
  const action = drainAction({ connected: false, phase: "offline" });

  assert.deepEqual(action, {
    enabled: false,
    label: "Drain",
    reason: "slot is not connected",
  });
});

test("drain is disabled while the slot is already draining", () => {
  const action = drainAction({ connected: true, phase: "draining" });

  assert.equal(action.enabled, false);
  assert.equal(action.reason, "slot is already draining");
});

test("drain is enabled on a connected slot that is not draining", () => {
  assert.deepEqual(drainAction({ connected: true, phase: "holding" }), {
    enabled: true,
    label: "Drain",
    reason: null,
  });
});

test("rotate is disabled when no runner is connected", () => {
  const action = rotateAction({ connected: false, live: true, allowance: 5 });

  assert.deepEqual(action, {
    enabled: false,
    label: "Rotate",
    reason: "slot is not connected",
  });
});

test("rotate is disabled for a held exit", () => {
  const action = rotateAction({ connected: true, live: false, allowance: 5 });

  assert.equal(action.enabled, false);
  assert.equal(action.reason, "exit is not leasable");
});

test("rotate is disabled when the bucket has no allowance left", () => {
  const action = rotateAction({ connected: true, live: true, allowance: 0 });

  assert.equal(action.enabled, false);
  assert.equal(action.reason, "no change allowance left on this bucket");
});

test("rotate is enabled for a leasable exit while allowance remains", () => {
  assert.deepEqual(
    rotateAction({ connected: true, live: true, allowance: 1 }),
    { enabled: true, label: "Rotate", reason: null },
  );
});

test("an unmetered allowance does not disable rotate", () => {
  assert.deepEqual(
    rotateAction({ connected: true, live: true, allowance: null }),
    { enabled: true, label: "Rotate", reason: null },
  );
});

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

test("the snapshot record for an id replaces the local response", () => {
  const local = command({ id: "cmd-1", status: "delivered", result: null });
  const authoritative = command({ id: "cmd-1", status: "acked", result: "stopped by runner" });

  const resolved = latestSlotCommand([authoritative], [local], "slot-0");
  assert.equal(resolved?.status, "acked");
  assert.equal(resolved?.result, "stopped by runner");
});

test("the newest command for a slot wins", () => {
  const older = command({ id: "old", issuedAt: NOW - 1_000, status: "acked" });
  const newer = command({ id: "new", issuedAt: NOW, status: "delivered" });

  assert.equal(latestSlotCommand([older, newer], [], "slot-0")?.id, "new");
  assert.equal(latestSlotCommand([older, newer], [], "slot-1"), null);
});

test("a cross-slot lookup can narrow to one action", () => {
  const stop = command({ id: "stop", action: "stop", issuedAt: NOW });
  const rotate = command({
    id: "rotate",
    action: "rotate",
    slot: "slot-1",
    issuedAt: NOW + 1_000,
  });

  assert.equal(latestSlotCommand([stop, rotate], [], null, "rotate")?.id, "rotate");
  assert.equal(latestSlotCommand([stop, rotate], [], null, "rotate")?.slot, "slot-1");
});
