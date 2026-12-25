import assert from "node:assert/strict";
import { test } from "node:test";

import { formatAge } from "./format.ts";
import type { RuntimeState, SlotTone, SlotView } from "@tuxpool/protocol";
import {
  ALLOWANCE_HELP,
  ALLOWANCE_LABEL,
  deriveSlotRows,
  slotRowModel,
} from "./slot-table-model.ts";

const NOW = 1_700_000_000_000;

function slot(overrides: Partial<SlotView>): SlotView {
  return {
    slot: "slot-0",
    desired: "running",
    bucket: null,
    country: null,
    connected: false,
    leasable: 0,
    uniqueIps: 0,
    changesSpent: 0,
    allowance: null,
    runId: null,
    gateway: null,
    holdUntil: null,
    connectedAt: null,
    lastSeen: NOW - 5_000,
    runtime: "awaiting-supervisor",
    runtimeLabel: "waiting for supervisor",
    runtimeTone: "warning",
    runtimeSince: NOW - 5_000,
    runtimeDeadlineMs: null,
    runtimeDeadlineAt: null,
    actions: [],
    ...overrides,
  };
}

test("the row renders the server's label and tone for every runtime state", () => {
  const states: ReadonlyArray<[RuntimeState, string, SlotTone]> = [
    ["awaiting-supervisor", "waiting for supervisor", "warning"],
    ["building", "building", "warning"],
    ["holding", "holding", "success"],
    ["draining", "draining", "warning"],
    ["stopping", "stopping", "neutral"],
    ["stopped", "stopped", "neutral"],
    ["lost", "lost", "error"],
  ];
  const labels = new Set<string>();

  for (const [runtime, label, tone] of states) {
    const row = slotRowModel(
      slot({ runtime, runtimeLabel: label, runtimeTone: tone }),
      NOW,
    );
    assert.equal(row.runtime, runtime);
    assert.equal(row.runtimeLabel, label);
    assert.equal(row.runtimeTone, tone);
    labels.add(row.runtimeLabel);
  }

  assert.equal(labels.size, states.length, "every runtime state has its own label");
});

test("the row copies the server's label and tone instead of deciding locally", () => {
  const row = slotRowModel(
    slot({ runtime: "lost", runtimeLabel: "gone", runtimeTone: "error" }),
    NOW,
  );

  assert.equal(row.runtimeLabel, "gone");
  assert.equal(row.runtimeTone, "error");
});

test("waited and deadline are relative to the published runtime window", () => {
  const row = slotRowModel(
    slot({
      runtime: "awaiting-supervisor",
      runtimeSince: NOW - 90_000,
      runtimeDeadlineMs: 180_000,
      runtimeDeadlineAt: NOW + 90_000,
    }),
    NOW,
  );

  assert.equal(row.waitedLabel, "1m");
  assert.equal(row.deadlineLabel, "1m");
});

test("a slot waiting without a deadline has no deadline label", () => {
  const row = slotRowModel(
    slot({ runtime: "awaiting-supervisor", runtimeSince: NOW - 5_000 }),
    NOW,
  );

  assert.equal(row.waitedLabel, "5s");
  assert.equal(row.deadlineLabel, null);
});

test("an elapsed deadline reads as no time remaining rather than negative", () => {
  const row = slotRowModel(
    slot({
      runtime: "awaiting-supervisor",
      runtimeSince: NOW - 200_000,
      runtimeDeadlineMs: 180_000,
      runtimeDeadlineAt: NOW - 20_000,
    }),
    NOW,
  );

  assert.equal(row.deadlineLabel, "0s");
});

test("intent-only stopped slot shows the server's stopped state and zeros", () => {
  const row = slotRowModel(
    slot({
      desired: "stopped",
      connected: false,
      runtime: "stopped",
      runtimeLabel: "stopped",
      runtimeTone: "neutral",
      changesSpent: 0,
      allowance: null,
      lastSeen: NOW - 120_000,
    }),
    NOW,
  );

  assert.equal(row.runtime, "stopped");
  assert.equal(row.runtimeLabel, "stopped");
  assert.equal(row.runtimeTone, "neutral");
  assert.equal(row.connected, false);
  assert.equal(row.desired, "stopped");
  assert.equal(row.spentLabel, "0");
  assert.equal(row.allowanceLabel, "—");
  assert.equal(row.bucketLabel, "—");
  assert.equal(row.countryLabel, "—");
  assert.equal(row.ageLabel, "2m");
});

test("allowance is unmetered when connected and null", () => {
  const row = slotRowModel(
    slot({ connected: true, runtime: "holding", allowance: null }),
    NOW,
  );

  assert.equal(row.allowanceLabel, "unmetered");
});

test("allowance is the number when connected and metered", () => {
  const row = slotRowModel(
    slot({ connected: true, runtime: "holding", allowance: 42 }),
    NOW,
  );

  assert.equal(row.allowanceLabel, "42");
});

test("disconnected slot never shows a stale allowance", () => {
  const row = slotRowModel(
    slot({ connected: false, desired: "running", allowance: 42 }),
    NOW,
  );

  assert.equal(row.allowanceLabel, "—");
});

test("age counts from connectedAt when connected", () => {
  const row = slotRowModel(
    slot({
      connected: true,
      runtime: "holding",
      connectedAt: NOW - 90_000,
      lastSeen: NOW - 1_000,
    }),
    NOW,
  );

  assert.equal(row.ageLabel, "1m");
});

test("run link points at the matching GitHub run", () => {
  const row = slotRowModel(
    slot({ runId: "123456", connected: true, runtime: "holding" }),
    NOW,
    "cipherlogs/tuxpool",
  );

  assert.equal(
    row.runHref,
    "https://github.com/cipherlogs/tuxpool/actions/runs/123456",
  );
});

test("run link is absent without a run id or repo", () => {
  assert.equal(slotRowModel(slot({ runId: null }), NOW, "o/r").runHref, null);
  assert.equal(slotRowModel(slot({ runId: "1" }), NOW, "").runHref, null);
});

test("the row carries the raw runtime for control decisions", () => {
  assert.equal(
    slotRowModel(slot({ connected: true, runtime: "draining" }), NOW).runtime,
    "draining",
  );
});

test("a config-only slot is awaiting-supervisor from the server presentation and has no actions", () => {
  const [row] = deriveSlotRows(["slot-0"], [], NOW);

  assert.ok(row !== undefined);
  assert.equal(row.slot, "slot-0");
  assert.equal(row.desired, "running");
  assert.equal(row.runtime, "awaiting-supervisor");
  assert.equal(row.runtimeLabel, "waiting for supervisor");
  assert.equal(row.runtimeTone, "warning");
  assert.equal(row.runtimeSince, NOW);
  assert.equal(row.runtimeDeadlineAt, null);
  assert.deepEqual(row.actions, []);
  assert.equal(row.connected, false);
  assert.equal(row.changesSpent, 0);
  assert.equal(row.allowance, null);

  const model = slotRowModel(row, NOW);
  assert.equal(model.runtimeLabel, "waiting for supervisor");
  assert.equal(model.runtimeTone, "warning");
  assert.equal(model.waitedLabel, "0s");
  assert.equal(model.deadlineLabel, null);
  assert.equal(model.allowanceLabel, "—");
  assert.deepEqual(
    {
      desired: model.desired,
      connected: model.connected,
      spent: model.spentLabel,
    },
    { desired: "running", connected: false, spent: "0" },
  );
});

test("configured slots and runtime slots are unioned without duplicates", () => {
  const runtime = slot({
    slot: "slot-1",
    connected: true,
    runtime: "holding",
    runtimeLabel: "holding",
    runtimeTone: "success",
  });
  const rows = deriveSlotRows(
    ["slot-0", "slot-1"],
    [runtime, slot({ slot: "slot-9" })],
    NOW,
  );

  assert.deepEqual(
    rows.map((row) => row.slot),
    ["slot-0", "slot-1", "slot-9"],
  );
  assert.equal(rows.find((row) => row.slot === "slot-1")?.connected, true);
  assert.equal(rows.find((row) => row.slot === "slot-9")?.desired, "running");
});

test("no configured and no runtime slots is the only empty table", () => {
  assert.deepEqual(deriveSlotRows([], [], NOW), []);
});

test("the row names the supply reason a slot reported, including cooling down", () => {
  const filling = slotRowModel(
    slot({ connected: true, runtime: "building", supplyReason: "filling", gatewayReason: "tunnel-not-published" }),
    NOW,
  );
  assert.equal(filling.supplyReasonLabel, "filling");
  assert.equal(filling.supplyReason, "filling");
  assert.equal(filling.cooldownLabel, null);

  const cooling = slotRowModel(
    slot({
      connected: true,
      runtime: "holding",
      supplyReason: "cooling-down",
      cooldownEndsAt: NOW + 120_000,
      cooldownsUsed: 2,
      gateway: { host: "127.0.0.1", port: 41_000 },
    }),
    NOW,
  );
  assert.equal(cooling.supplyReasonLabel, "cooling-down");
  assert.equal(cooling.cooldownLabel, "cooldown ends in 2m · 2 used");
});

test("each gateway-null reason renders as its own named row state", () => {
  const reasons = [
    ["channel-disconnected", "channel disconnected"],
    ["tunnel-not-published", "tunnel not published"],
    ["tunnel-failed", "tunnel failed"],
    ["lease-credential-missing", "lease credential missing"],
  ] as const;
  const labels = new Set<string>();
  for (const [gatewayReason, label] of reasons) {
    const row = slotRowModel(slot({ connected: true, gateway: null, gatewayReason }), NOW);
    assert.equal(row.gatewayReason, gatewayReason);
    assert.equal(row.gatewayReasonLabel, label);
    assert.equal(row.gatewayLabel, label, "no gateway shows its reason, never a blank");
    labels.add(row.gatewayReasonLabel ?? "");
  }
  assert.equal(labels.size, reasons.length, "every reason has a distinct label");

  const published = slotRowModel(
    slot({
      connected: true,
      gateway: { host: "gw.example.test", port: 1080 },
      gatewayReason: null,
    }),
    NOW,
  );
  assert.equal(published.gatewayReasonLabel, null);
  assert.equal(published.gatewayLabel, "gw.example.test:1080");
});

test("the row names channel health, including a retrying first dial", () => {
  const row = slotRowModel(
    slot({
      connected: true,
      gateway: null,
      gatewayReason: "channel-disconnected",
      channel: {
        status: "retrying",
        firstDialFailed: true,
        attempts: 2,
        retrying: true,
        lastError: "first dial failed: connect ECONNREFUSED gw.example.test:1080",
        nextRetryAt: NOW + 60_000,
      },
    }),
    NOW,
  );
  assert.equal(
    row.channelLabel,
    "retrying · first dial failed · attempt 2 · first dial failed: connect ECONNREFUSED gw.example.test:1080",
  );

  const connected = slotRowModel(
    slot({
      connected: true,
      channel: {
        status: "connected",
        firstDialFailed: false,
        attempts: 1,
        retrying: false,
        lastError: null,
      },
    }),
    NOW,
  );
  assert.equal(connected.channelLabel, "connected · attempt 1");

  assert.equal(slotRowModel(slot({ connected: true }), NOW).channelLabel, null);
});

test("the row names the latest spawn decision, its reason, and inventory versus demand", () => {
  const row = slotRowModel(
    slot({
      spawnDecision: {
        outcome: "refused",
        reason: "speculative-spawn-refused",
        concurrentRunners: 2,
        baselineConcurrentRunners: 2,
        maxConcurrentRunners: 5,
        inventory: 4,
        demand: 3,
        freshYield: {
          recentRoots: 10,
          freshIps: 8,
          duplicateIps: 2,
          healthy: true,
          lastFreshAt: NOW - 60_000,
        },
      },
    }),
    NOW,
  );
  assert.equal(
    row.spawnDecisionLabel,
    "refused · speculative-spawn-refused · 2 concurrent · inventory 4 vs demand 3",
  );
  assert.equal(row.freshYieldLabel, "8 fresh · 2 duplicate · 10 recent roots · healthy");
  assert.equal(slotRowModel(slot({}), NOW).spawnDecisionLabel, null);
  assert.equal(slotRowModel(slot({}), NOW).freshYieldLabel, null);
});

test("the row names paced decisions and unhealthy yield distinctly", () => {
  const row = slotRowModel(
    slot({
      spawnDecision: {
        outcome: "paced",
        reason: "runner-minutes-backstop",
        concurrentRunners: 1,
        inventory: 0,
        demand: 3,
        freshYield: { recentRoots: 6, freshIps: 1, duplicateIps: 5, healthy: false, lastFreshAt: null },
      },
    }),
    NOW,
  );
  assert.equal(
    row.spawnDecisionLabel,
    "paced · runner-minutes-backstop · 1 concurrent · inventory 0 vs demand 3",
  );
  assert.equal(row.freshYieldLabel, "1 fresh · 5 duplicate · 6 recent roots · not healthy");

  const noYield = slotRowModel(
    slot({
      spawnDecision: {
        outcome: "approved",
        reason: "inventory-below-demand",
        concurrentRunners: 0,
        inventory: 0,
        demand: 3,
      },
    }),
    NOW,
  );
  assert.equal(noYield.freshYieldLabel, null, "a decision without a yield signal shows none");
});

test("the row names runner-minutes consumed, reserved, ceiling and headroom", () => {
  const row = slotRowModel(
    slot({
      runnerMinutes: {
        consumedMinutes: 120,
        reservedMinutes: 110,
        ceilingMinutes: 720,
        headroomMinutes: 490,
      },
    }),
    NOW,
  );
  assert.equal(
    row.runnerMinutesLabel,
    "120 consumed · 110 reserved · ceiling 720 · headroom 490 min",
  );
  assert.equal(slotRowModel(slot({}), NOW).runnerMinutesLabel, null);
  const fresh = slotRowModel(
    slot({
      runnerMinutes: {
        consumedMinutes: 0,
        reservedMinutes: 0,
        ceilingMinutes: 720,
        headroomMinutes: 720,
      },
    }),
    NOW,
  );
  assert.equal(
    fresh.runnerMinutesLabel,
    "0 consumed · 0 reserved · ceiling 720 · headroom 720 min",
    "a fresh day shows the zero view as numbers, not a blank",
  );
});

test("the row formats VPN Gate tunnel health and inventory, with safe defaults", () => {
  const row = slotRowModel(
    slot({
      tunnelHealth: {
        egressNode: "vpngate:egress.opengw.net",
        activeUsExitTunnels: 3,
        lastRefreshAt: NOW - 90_000,
        onlineUsNodes: 12,
        cap: 16,
        usExitCapacity: 15,
        status: {
          active: 4,
          usExits: 3,
          stopped: false,
          egress: {
            identity: "vpngate:egress.opengw.net",
            state: "ready",
            detail: null,
          },
          cleanup: { state: "done", at: NOW - 5_000, detail: "stopped 1 tunnel(s)" },
        },
        skip: null,
        lastFailure: {
          identity: "vpngate:dead.opengw.net",
          reason: "openvpn-exited",
          detail: "openvpn exited 1",
          at: NOW - 10_000,
        },
        stale: false,
      },
    }),
    NOW,
  );
  assert.equal(row.egressNodeLabel, "vpngate:egress.opengw.net");
  assert.equal(row.exitTunnelsLabel, "3");
  assert.equal(row.lastRefreshLabel, "1m ago");
  assert.equal(row.onlineUsLabel, "12");
  assert.equal(row.tunnelCapLabel, "16");
  assert.equal(row.tunnelStatusLabel, "running · 4 active · 3 US exits · egress ready");
  assert.equal(row.tunnelSkipLabel, "—");
  assert.equal(
    row.tunnelFailureLabel,
    "vpngate:dead.opengw.net openvpn-exited: openvpn exited 1",
  );
  assert.equal(row.tunnelCleanupLabel, "done: stopped 1 tunnel(s)");

  const fallback = slotRowModel(
    slot({
      tunnelHealth: {
        egressNode: "socks5:proxy.example.test:1080",
        activeUsExitTunnels: 0,
        lastRefreshAt: null,
        onlineUsNodes: 0,
        cap: 32,
        usExitCapacity: 31,
        status: null,
        skip: { reason: "sudo-unavailable", detail: "passwordless sudo is unavailable" },
        lastFailure: null,
        stale: true,
      },
    }),
    NOW,
  );
  assert.equal(fallback.egressNodeLabel, "socks5:proxy.example.test:1080");
  assert.equal(fallback.exitTunnelsLabel, "0");
  assert.equal(fallback.lastRefreshLabel, "—");
  assert.equal(fallback.onlineUsLabel, "0");
  assert.equal(fallback.tunnelCapLabel, "32");
  assert.equal(fallback.tunnelStatusLabel, "—");
  assert.equal(
    fallback.tunnelSkipLabel,
    "sudo-unavailable: passwordless sudo is unavailable",
  );
  assert.equal(fallback.tunnelFailureLabel, "—");
  assert.equal(fallback.tunnelCleanupLabel, "—");

  const legacy = slotRowModel(slot({}), NOW);
  assert.equal(legacy.egressNodeLabel, "—");
  assert.equal(legacy.exitTunnelsLabel, "—");
  assert.equal(legacy.lastRefreshLabel, "—");
  assert.equal(legacy.onlineUsLabel, "—");
  assert.equal(legacy.tunnelCapLabel, "—");
  assert.equal(legacy.tunnelStatusLabel, "—");
  assert.equal(legacy.tunnelSkipLabel, "—");
  assert.equal(legacy.tunnelFailureLabel, "—");
  assert.equal(legacy.tunnelCleanupLabel, "—");
});

test("the row marks an auto slot, names its kind and formats the auto-spawn decision", () => {
  const row = slotRowModel(
    slot({
      slot: "auto-0",
      auto: true,
      spawnDecision: {
        outcome: "approved",
        reason: "auto-spawn-capacity",
        concurrentRunners: 1,
        inventory: 0,
        demand: 0,
      },
      autoSpawnDecision: {
        reason: "auto-spawn-capacity",
        desiredAutoSlots: 2,
        liveAutoSlots: 1,
        declaredSlots: 2,
        onlineUsNodes: 63,
        maxTotalSlots: 8,
        tunnelCap: 32,
      },
    }),
    NOW,
  );
  assert.equal(row.auto, true);
  assert.equal(row.kindLabel, "Auto slot");
  assert.equal(
    row.spawnDecisionLabel,
    "approved · auto-spawn-capacity · 1 concurrent · inventory 0 vs demand 0",
  );
  assert.equal(
    row.autoSpawnDecisionLabel,
    "auto-spawn-capacity · desired 2 auto · 1 live · 2 declared · 63 US nodes · max 8 · cap 32",
  );
  const declared = slotRowModel(slot({ slot: "slot-0" }), NOW);
  assert.equal(declared.auto, false);
  assert.equal(declared.kindLabel, "Declared slot");
  assert.equal(declared.autoSpawnDecisionLabel, null);
});

test("formatAge is compact and never negative", () => {
  assert.equal(formatAge(0), "0s");
  assert.equal(formatAge(45_000), "45s");
  assert.equal(formatAge(90_000), "1m");
  assert.equal(formatAge(3 * 3_600_000), "3h");
  assert.equal(formatAge(50 * 3_600_000), "2d");
  assert.equal(formatAge(-1), "—");
});


test("the allowance label and help describe the Pool-wide home plus Root Bucket total", () => {
  assert.equal(ALLOWANCE_LABEL, "Allowance (home + roots)");
  assert.match(ALLOWANCE_HELP, /home Bucket/);
  assert.match(ALLOWANCE_HELP, /Root Bucket/);
  assert.match(ALLOWANCE_HELP, /10 Changes per Bucket/);
  assert.equal(
    slotRowModel(
      slot({ connected: true, runtime: "holding", allowance: 49 }),
      NOW,
    ).allowanceLabel,
    "49",
    "the clarified label does not change the value computation",
  );
});
