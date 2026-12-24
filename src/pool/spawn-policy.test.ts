/**
 * The spawn-policy seam: whether one more runner may exist, and why.
 *
 * These tests pin the owner's hard rule as observable behaviour — a spawn is
 * approved only inside the baseline of two while usable inventory is at or
 * below demand, or beyond it under a healthy fresh-yield signal, and every
 * refusal carries its named reason. Runner-minutes appear only as the
 * backstop: an otherwise-approved spawn is paced when its reserve would
 * breach the ceiling, never approved or refused on minutes alone.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { FreshYieldView } from "./protocol.ts";
import {
  autoSlotName,
  decideSpawn,
  deriveFreshYield,
  desiredAutoSlots,
  evaluateAutoSeed,
  isAutoSlotName,
  derivedRunnerMinutesReserve,
  effectiveRunnerMinutesReserve,
  emptyRunnerMinutesLedger,
  isSupplyHealthy,
  reconcileRunnerMinutes,
  releaseRunnerMinutes,
  reserveRunnerMinutes,
  runnerMinutesView,
  spawnPolicyConfig,
  type RootYieldObservation,
  type SpawnPolicyConfig,
  type SpawnPolicyInput,
} from "./spawn-policy.ts";

const CONFIG: SpawnPolicyConfig = {
  baselineConcurrentRunners: 2,
  maxConcurrentRunners: 8,
  runnerMinutesCeilingMinutes: 720,
  runnerMinutesReserveMinutes: 55,
};

function input(over: Partial<SpawnPolicyInput> = {}): SpawnPolicyInput {
  return {
    concurrentRunners: 0,
    inventory: 0,
    demand: 3,
    consumedMinutes: 0,
    reservedMinutes: 0,
    config: CONFIG,
    ...over,
  };
}

function healthyYield(over: Partial<FreshYieldView> = {}): FreshYieldView {
  return {
    recentRoots: 10,
    freshIps: 8,
    duplicateIps: 2,
    healthy: true,
    lastFreshAt: 1_000,
    ...over,
  };
}

test("zero usable inventory inside the baseline of two is approved", () => {
  const decision = decideSpawn(input({ concurrentRunners: 0, inventory: 0, demand: 3 }));
  assert.equal(decision.outcome, "approved");
  assert.equal(decision.reason, "inventory-below-demand");
  assert.equal(decision.concurrentRunners, 0);
  assert.equal(decision.baselineConcurrentRunners, 2);
  assert.equal(decision.maxConcurrentRunners, 8);
  assert.equal(decision.inventory, 0);
  assert.equal(decision.demand, 3);
});

test("inventory exactly at demand still needs fetching, inside the baseline", () => {
  const decision = decideSpawn(input({ concurrentRunners: 1, inventory: 3, demand: 3 }));
  assert.equal(decision.outcome, "approved");
  assert.equal(decision.reason, "inventory-below-demand");
});

test("beyond the baseline, a healthy fresh-yield signal approves scaling", () => {
  const decision = decideSpawn(
    input({ concurrentRunners: 2, inventory: 0, demand: 5, freshYield: healthyYield() }),
  );
  assert.equal(decision.outcome, "approved");
  assert.equal(decision.reason, "fresh-yield-healthy");
  assert.equal(decision.freshYield?.healthy, true);
});

test("beyond the baseline, low fresh yield refuses by name", () => {
  const decision = decideSpawn(
    input({
      concurrentRunners: 2,
      inventory: 0,
      demand: 5,
      freshYield: healthyYield({ freshIps: 0, duplicateIps: 0, healthy: false }),
    }),
  );
  assert.equal(decision.outcome, "refused");
  assert.equal(decision.reason, "yield-too-low");
});

test("beyond the baseline, duplicate-prone yield refuses by its own name", () => {
  const decision = decideSpawn(
    input({
      concurrentRunners: 3,
      inventory: 1,
      demand: 5,
      freshYield: healthyYield({ recentRoots: 6, freshIps: 1, duplicateIps: 5, healthy: false }),
    }),
  );
  assert.equal(decision.outcome, "refused");
  assert.equal(decision.reason, "duplicate-prone-yield");
});

test("at the configured ceiling of eight concurrent runners every spawn is refused", () => {
  const decision = decideSpawn(
    input({ concurrentRunners: 8, inventory: 0, demand: 9, freshYield: healthyYield() }),
  );
  assert.equal(decision.outcome, "refused");
  assert.equal(decision.reason, "concurrency-cap-reached");
  assert.equal(decision.maxConcurrentRunners, 8);
});

test("a configured total slot ceiling below eight caps scaling there", () => {
  const decision = decideSpawn(
    input({
      concurrentRunners: 3,
      inventory: 0,
      demand: 9,
      freshYield: healthyYield(),
      config: { ...CONFIG, maxConcurrentRunners: 3 },
    }),
  );
  assert.equal(decision.outcome, "refused");
  assert.equal(decision.reason, "concurrency-cap-reached");
});

test("inventory above demand refuses scaling beyond the baseline too", () => {
  const decision = decideSpawn(
    input({ concurrentRunners: 2, inventory: 6, demand: 5, freshYield: healthyYield() }),
  );
  assert.equal(decision.outcome, "refused");
  assert.equal(decision.reason, "speculative-spawn-refused");
});

test("a reserve that would breach the daily ceiling paces an otherwise-approved spawn", () => {
  const decision = decideSpawn(
    input({ concurrentRunners: 0, inventory: 0, demand: 3, consumedMinutes: 650, reservedMinutes: 55 }),
  );
  assert.equal(decision.outcome, "paced");
  assert.equal(decision.reason, "runner-minutes-backstop");
});

test("the identical spawn under the ceiling is approved: minutes never gate alone", () => {
  const decision = decideSpawn(
    input({ concurrentRunners: 0, inventory: 0, demand: 3, consumedMinutes: 600, reservedMinutes: 55 }),
  );
  assert.equal(decision.outcome, "approved");
  assert.equal(decision.reason, "inventory-below-demand");
});

test("spent plus reserved plus the new reserve exactly at the ceiling still approves", () => {
  const decision = decideSpawn(
    input({ concurrentRunners: 0, inventory: 0, demand: 3, consumedMinutes: 610, reservedMinutes: 55 }),
  );
  assert.equal(decision.outcome, "approved", "610 + 55 + 55 reserve is the 720 ceiling, not above it");
});

test("the backstop paces scaling beyond the baseline as well", () => {
  const decision = decideSpawn(
    input({
      concurrentRunners: 2,
      inventory: 0,
      demand: 5,
      freshYield: healthyYield(),
      consumedMinutes: 700,
      reservedMinutes: 0,
    }),
  );
  assert.equal(decision.outcome, "paced");
  assert.equal(decision.reason, "runner-minutes-backstop");
});

test("the backstop never overrides a yield refusal: concurrency and yield stay primary", () => {
  const decision = decideSpawn(
    input({
      concurrentRunners: 2,
      inventory: 0,
      demand: 5,
      freshYield: healthyYield({ healthy: false, freshIps: 0, duplicateIps: 0 }),
      consumedMinutes: 720,
      reservedMinutes: 55,
    }),
  );
  assert.equal(decision.outcome, "refused");
  assert.equal(decision.reason, "yield-too-low");
});

test("the effective config fills provisional defaults and clamps to the total-slot range", () => {
  const base = { country: "US", roots: 10, branch: 10, holdMinutes: 30, maxCycles: 500 };
  assert.deepEqual(spawnPolicyConfig(base), {
    baselineConcurrentRunners: 2,
    maxConcurrentRunners: 8,
    runnerMinutesCeilingMinutes: 720,
    runnerMinutesReserveMinutes: 55,
  });
  assert.equal(spawnPolicyConfig({ ...base, maxTotalSlots: 9 }).maxConcurrentRunners, 9);
  assert.equal(spawnPolicyConfig({ ...base, maxTotalSlots: 99 }).maxConcurrentRunners, 50);
  assert.equal(spawnPolicyConfig(base, 12).maxConcurrentRunners, 12);
  assert.deepEqual(spawnPolicyConfig({ ...base, maxTotalSlots: 1 }), {
    baselineConcurrentRunners: 1,
    maxConcurrentRunners: 1,
    runnerMinutesCeilingMinutes: 720,
    runnerMinutesReserveMinutes: 55,
  });
  assert.equal(
    spawnPolicyConfig({ ...base, runnerMinutesCeilingMinutes: 120, runnerMinutesReserveMinutes: 10 })
      .runnerMinutesCeilingMinutes,
    120,
  );
});

const T0 = 1_800_000_000_000;

function observations(fresh: number, duplicate: number, at: number): RootYieldObservation[] {
  return [
    ...Array.from({ length: fresh }, () => ({ at, outcome: "fresh" as const })),
    ...Array.from({ length: duplicate }, () => ({ at, outcome: "duplicate" as const })),
  ];
}

test("recent roots mostly fresh with a healthy supply reads as healthy yield", () => {
  const view = deriveFreshYield(observations(8, 2, T0 - 60_000), true, T0);
  assert.deepEqual(view, {
    recentRoots: 10,
    freshIps: 8,
    duplicateIps: 2,
    healthy: true,
    lastFreshAt: T0 - 60_000,
  });
});

test("observations older than the thirty-minute window stop counting", () => {
  const view = deriveFreshYield(
    [...observations(8, 0, T0 - 60_000), ...observations(8, 0, T0 - 35 * 60_000)],
    true,
    T0,
  );
  assert.equal(view.recentRoots, 8);
  assert.equal(view.freshIps, 8);
  assert.equal(view.lastFreshAt, T0 - 60_000);
});

test("fewer than three recent roots is not enough evidence to scale", () => {
  const view = deriveFreshYield(observations(2, 0, T0), true, T0);
  assert.equal(view.healthy, false);
  assert.equal(view.recentRoots, 2);
});

test("a duplicate share above thirty percent is not healthy yield", () => {
  assert.equal(deriveFreshYield(observations(7, 3, T0), true, T0).healthy, true);
  assert.equal(deriveFreshYield(observations(6, 4, T0), true, T0).healthy, false);
});

test("fresh roots without a healthy supply signal are not healthy yield", () => {
  assert.equal(deriveFreshYield(observations(8, 0, T0), false, T0).healthy, false);
});

test("no fresh root in the window leaves lastFreshAt null", () => {
  const view = deriveFreshYield(observations(0, 4, T0), true, T0);
  assert.equal(view.lastFreshAt, null);
  assert.equal(view.healthy, false);
});

test("supply is healthy only when a connected slot can still buy fresh roots", () => {
  assert.equal(isSupplyHealthy([{ connected: true, allowance: 4, supplyReason: "filling" }]), true);
  assert.equal(isSupplyHealthy([{ connected: true, allowance: 0, supplyReason: "exhausted" }]), false);
  assert.equal(isSupplyHealthy([{ connected: true, allowance: 4, supplyReason: "cooling-down" }]), false);
  assert.equal(isSupplyHealthy([{ connected: true, allowance: 4, supplyReason: "saturated" }]), false);
  assert.equal(isSupplyHealthy([{ connected: false, allowance: 4, supplyReason: "filling" }]), false);
  assert.equal(isSupplyHealthy([]), false);
  assert.equal(
    isSupplyHealthy([
      { connected: true, allowance: 0, supplyReason: "exhausted" },
      { connected: true, allowance: 2, supplyReason: "filling" },
    ]),
    true,
    "one filling slot is enough evidence supply can still produce",
  );
  assert.equal(
    isSupplyHealthy([{ connected: true, allowance: 3, supplyReason: null }]),
    true,
    "a legacy report with allowance left and no reason still counts",
  );
  assert.equal(isSupplyHealthy([{ connected: true, allowance: 0, supplyReason: null }]), false);
});

const MINUTE = 60_000;

test("an empty ledger reads as the full ceiling of headroom", () => {
  const view = runnerMinutesView(emptyRunnerMinutesLedger(T0), 720, T0);
  assert.deepEqual(view, {
    consumedMinutes: 0,
    reservedMinutes: 0,
    ceilingMinutes: 720,
    headroomMinutes: 720,
  });
});

test("reserving before dispatch holds the reserve against headroom", () => {
  const ledger = reserveRunnerMinutes(emptyRunnerMinutesLedger(T0), "slot-a", 55, T0);
  const view = runnerMinutesView(ledger, 720, T0);
  assert.equal(view.reservedMinutes, 55);
  assert.equal(view.headroomMinutes, 665);
  const again = reserveRunnerMinutes(ledger, "slot-a", 55, T0 + MINUTE);
  assert.equal(
    runnerMinutesView(again, 720, T0 + MINUTE).reservedMinutes,
    55,
    "re-reserving one slot replaces its reservation instead of double-counting",
  );
});

test("an early finish reconciles to actual elapsed minutes and returns the unused reserve", () => {
  const ledger = reserveRunnerMinutes(emptyRunnerMinutesLedger(T0), "slot-a", 55, T0);
  const { ledger: settled, actualMinutes } = reconcileRunnerMinutes(ledger, "slot-a", T0 + 10 * MINUTE);
  assert.equal(actualMinutes, 10);
  const view = runnerMinutesView(settled, 720, T0 + 10 * MINUTE);
  assert.deepEqual(view, {
    consumedMinutes: 10,
    reservedMinutes: 0,
    ceilingMinutes: 720,
    headroomMinutes: 710,
  });
});

test("reconciliation rounds a part minute up and ignores unknown slots", () => {
  const ledger = reserveRunnerMinutes(emptyRunnerMinutesLedger(T0), "slot-a", 55, T0);
  assert.equal(reconcileRunnerMinutes(ledger, "slot-a", T0 + 10 * MINUTE + 1).actualMinutes, 11);
  const unknown = reconcileRunnerMinutes(ledger, "slot-z", T0 + 10 * MINUTE);
  assert.equal(unknown.actualMinutes, 0);
  assert.equal(runnerMinutesView(unknown.ledger, 720, T0).reservedMinutes, 55);
});

test("releasing a reservation whose dispatch never ran consumes nothing", () => {
  const ledger = reserveRunnerMinutes(emptyRunnerMinutesLedger(T0), "slot-a", 55, T0);
  const view = runnerMinutesView(releaseRunnerMinutes(ledger, "slot-a", T0), 720, T0);
  assert.equal(view.consumedMinutes, 0);
  assert.equal(view.reservedMinutes, 0);
  assert.equal(view.headroomMinutes, 720);
});

test("a zero-yield cycle reconciles identically: elapsed time is the actual", () => {
  // The ledger takes no yield input, so a cycle that produced no fresh IPs
  // burns its elapsed minutes exactly like a yielding one.
  const ledger = reserveRunnerMinutes(emptyRunnerMinutesLedger(T0), "slot-a", 55, T0);
  const { ledger: settled, actualMinutes } = reconcileRunnerMinutes(ledger, "slot-a", T0 + 55 * MINUTE);
  assert.equal(actualMinutes, 55);
  assert.equal(runnerMinutesView(settled, 720, T0).consumedMinutes, 55);
});

test("the ledger rolls over at the UTC day boundary and drops stale reservations", () => {
  const now = Date.UTC(2026, 11, 12, 0, 30);
  const yesterday = now - 40 * MINUTE;
  const longAgo = now - 3 * 60 * MINUTE;
  let ledger = reserveRunnerMinutes(emptyRunnerMinutesLedger(yesterday), "slot-a", 55, yesterday);
  ledger = reserveRunnerMinutes(ledger, "slot-b", 55, longAgo);
  ledger = { ...ledger, consumedMinutes: 600 };
  const view = runnerMinutesView(ledger, 720, now);
  assert.equal(view.consumedMinutes, 0, "yesterday's spend does not carry into today");
  assert.equal(view.reservedMinutes, 55, "only the cycle that crossed midnight still reserves");
  assert.equal(view.headroomMinutes, 665);
});

test("a long reservation (derived reserve plus buffer) survives the day roll", () => {
  const now = Date.UTC(2026, 11, 12, 0, 30);
  // A hold=180 cycle derives a 205-minute reserve; dispatched three hours
  // ago it is still legitimate (20 build + 180 hold + allowance), so the
  // roll must keep reserving it instead of overstating headroom.
  const longAgo = now - 180 * MINUTE;
  const tooAgo = now - 240 * MINUTE;
  let ledger = reserveRunnerMinutes(emptyRunnerMinutesLedger(longAgo), "slot-a", 205, longAgo);
  ledger = reserveRunnerMinutes(ledger, "slot-b", 205, tooAgo);
  ledger = { ...ledger, consumedMinutes: 600 };
  const view = runnerMinutesView(ledger, 720, now);
  assert.equal(view.consumedMinutes, 0, "yesterday's spend does not carry into today");
  assert.equal(view.reservedMinutes, 205, "only the still-legitimate long reservation carries over");
  assert.equal(view.headroomMinutes, 515);
});

test("headroom never reads negative when actuals pass the ceiling", () => {
  const ledger = reserveRunnerMinutes(emptyRunnerMinutesLedger(T0), "slot-a", 55, T0);
  const { ledger: settled } = reconcileRunnerMinutes(ledger, "slot-a", T0 + 800 * MINUTE);
  const view = runnerMinutesView(settled, 720, T0);
  assert.equal(view.consumedMinutes, 800);
  assert.equal(view.headroomMinutes, 0);
});

test("the reserve derives from the build window, the hold and a setup allowance", () => {
  assert.equal(derivedRunnerMinutesReserve(30), 55, "20 build + 30 hold + 5 setup is the raised-default reserve");
  assert.equal(derivedRunnerMinutesReserve(180), 205, "a 180-minute hold reserves 205, not the fixed 55");
  assert.equal(effectiveRunnerMinutesReserve(30), 55);
  assert.equal(
    effectiveRunnerMinutesReserve(180, 55),
    205,
    "the derived hold reserve wins over the configured floor",
  );
  assert.equal(
    effectiveRunnerMinutesReserve(30, 100),
    100,
    "an operator reserve above the derived floor still holds",
  );
});

test("the effective config reserve reflects a 180-minute configured hold", () => {
  const base = { country: "US", roots: 10, branch: 10, holdMinutes: 180, maxCycles: 500 };
  assert.equal(spawnPolicyConfig(base).runnerMinutesReserveMinutes, 205);
});

test("a dispatch whose derived reserve would breach the ceiling after projection is paced", () => {
  const decision = decideSpawn(
    input({ concurrentRunners: 0, inventory: 0, demand: 3, consumedMinutes: 600, holdMinutes: 180 }),
  );
  assert.equal(decision.outcome, "paced", "600 consumed plus the 205 derived reserve breaches 720");
  assert.equal(decision.reason, "runner-minutes-backstop");
});

test("inventory above demand refuses a spawn inside the baseline as speculative", () => {
  const decision = decideSpawn(input({ concurrentRunners: 1, inventory: 4, demand: 3 }));
  assert.equal(decision.outcome, "refused");
  assert.equal(decision.reason, "speculative-spawn-refused");
  assert.equal(decision.inventory, 4);
  assert.equal(decision.demand, 3);
});

test("auto slot names follow auto-<n> and do not match declared names or malformed values", () => {
  assert.equal(isAutoSlotName("auto-0"), true);
  assert.equal(isAutoSlotName("auto-12"), true);
  assert.equal(isAutoSlotName("auto-01"), false);
  assert.equal(isAutoSlotName("slot-0"), false);
  assert.equal(isAutoSlotName("auto-"), false);
  assert.equal(autoSlotName(0), "auto-0");
  assert.equal(autoSlotName(12), "auto-12");
});

test("desired auto slots use ceil(online US / (tunnel cap - 1)), reserve declared slots even when stopped, clamp and cap", () => {
  const base = {
    autoSpawnEnabled: true,
    seedFresh: true,
    declaredSlotCount: 2,
    vpnTunnelCap: 32,
    maxTotalSlots: 8,
  };
  // 62 US nodes fit exactly in two declared slots (31 exits each).
  assert.deepEqual(desiredAutoSlots({ ...base, onlineUsNodes: 62 }), {
    desiredTotalSlots: 2,
    desiredAutoSlots: 0,
    reason: "auto-spawn-declared-capacity",
  });
  // 63 needs a third slot, so one auto slot beyond the two declared.
  assert.deepEqual(desiredAutoSlots({ ...base, onlineUsNodes: 63 }), {
    desiredTotalSlots: 3,
    desiredAutoSlots: 1,
    reason: "auto-spawn-capacity",
  });
  // The ceiling counts declared and auto together: declared 2, max 2 allows none.
  assert.deepEqual(
    desiredAutoSlots({ ...base, onlineUsNodes: 200, maxTotalSlots: 2 }),
    {
      desiredTotalSlots: 7,
      desiredAutoSlots: 0,
      reason: "auto-spawn-ceiling-limited",
    },
  );
  // declared 1, max 3 allows at most two auto slots.
  assert.deepEqual(
    desiredAutoSlots({
      ...base,
      declaredSlotCount: 1,
      onlineUsNodes: 300,
      maxTotalSlots: 3,
    }),
    {
      desiredTotalSlots: 10,
      desiredAutoSlots: 2,
      reason: "auto-spawn-ceiling-limited",
    },
  );
  // More declared slots than the ceiling still clamps at zero.
  assert.equal(
    desiredAutoSlots({ ...base, onlineUsNodes: 300, maxTotalSlots: 1 }).desiredAutoSlots,
    0,
  );
  assert.equal(
    desiredAutoSlots({ ...base, onlineUsNodes: 0 }).desiredAutoSlots,
    0,
  );
  assert.equal(
    desiredAutoSlots({ ...base, seedFresh: false, onlineUsNodes: 300 }).desiredAutoSlots,
    0,
  );
  assert.equal(
    desiredAutoSlots({ ...base, autoSpawnEnabled: false, onlineUsNodes: 300 }).desiredAutoSlots,
    0,
  );
});

test("auto seed evaluation requires a running declared slot with a fresh VPN Gate report", () => {
  const freshHealth = {
    egressNode: "vpngate:egress.opengw.net",
    activeUsExitTunnels: 1,
    lastRefreshAt: T0,
    onlineUsNodes: 63,
    cap: 32,
    usExitCapacity: 31,
    status: null,
    skip: null,
    lastFailure: null,
    stale: false,
  };
  const fact = (over: Record<string, unknown> = {}) => ({
    declared: true,
    desiredRunning: true,
    connected: true,
    tunnelHealth: freshHealth,
    lastSeen: T0,
    ...over,
  });
  assert.deepEqual(evaluateAutoSeed([fact()]), {
    status: "fresh",
    onlineUsNodes: 63,
  });
  assert.equal(evaluateAutoSeed([fact({ tunnelHealth: null })]).status, "missing");
  assert.equal(
    evaluateAutoSeed([fact({ tunnelHealth: { ...freshHealth, stale: true } })]).status,
    "stale",
  );
  assert.equal(evaluateAutoSeed([fact({ connected: false })]).status, "missing");
  assert.equal(
    evaluateAutoSeed([fact({ desiredRunning: false })]).status,
    "stopped",
  );
  assert.equal(
    evaluateAutoSeed([fact({ declared: false })]).status,
    "stopped",
  );
  assert.equal(
    evaluateAutoSeed([fact(), fact({ tunnelHealth: { ...freshHealth, onlineUsNodes: 90 } })]).onlineUsNodes,
    90,
    "the largest fresh observed inventory wins when several seed slots report",
  );
});

test("auto-capacity dispatch bypasses demand and yield but still observes ceiling and minutes", () => {
  const approved = decideSpawn(
    input({
      concurrentRunners: 2,
      inventory: 10,
      demand: 0,
      freshYield: healthyYield({ healthy: false, freshIps: 0, duplicateIps: 5 }),
      autoCapacity: true,
    }),
  );
  assert.equal(approved.outcome, "approved");
  assert.equal(approved.reason, "auto-spawn-capacity");

  const ceiling = decideSpawn(
    input({ concurrentRunners: 8, inventory: 10, demand: 0, autoCapacity: true }),
  );
  assert.equal(ceiling.outcome, "refused");
  assert.equal(ceiling.reason, "concurrency-cap-reached");

  const paced = decideSpawn(
    input({
      concurrentRunners: 1,
      inventory: 10,
      demand: 0,
      consumedMinutes: 700,
      reservedMinutes: 0,
      autoCapacity: true,
    }),
  );
  assert.equal(paced.outcome, "paced");
  assert.equal(paced.reason, "runner-minutes-backstop");
});
