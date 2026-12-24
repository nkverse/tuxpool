/**
 * The shared cross-repo contract fixtures for the runner report.
 *
 * The fixture file is byte-identical in tuxpool and cpaa. Expected values
 * below are literals from the live-proxy-funnel spec (ticket 01), not values
 * read back out of the fixture, so a fixture edit that drifts from the spec
 * fails here. The typed assignments prove the new fields are part of the
 * protocol's `RunnerReport` shape in this package.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { ClientMessage, ServerMessage } from "./index.ts";

interface ContractFixtures {
  lease: ServerMessage;
  leaseLost: ServerMessage;
  snapshot: ServerMessage;
  demand: ClientMessage;
  runnerReport: ClientMessage;
  runnerReportChannelDown: ClientMessage;
  runnerReportLegacy: ClientMessage;
}

const fixtures = JSON.parse(
  readFileSync(new URL("./fixtures/contract.json", import.meta.url), "utf8"),
) as ContractFixtures;

test("the snapshot fixture describes schema 10 with vpngate, auto slots, config defaults and tunnel health", () => {
  const message: ServerMessage = fixtures.snapshot;
  assert.equal(message.type, "snapshot");
  if (message.type !== "snapshot") return;
  const snapshot = message.snapshot;
  assert.equal(snapshot.schema, 10);
  assert.equal(snapshot.proxyHealth.bySource?.vpngate?.live, 1);
  assert.equal(snapshot.proxyHealth.bySource?.vpngate?.lifetimeSamples, 1);
  assert.equal(snapshot.config.slots.includes("auto-0"), false);
  assert.equal(snapshot.config.defaults.autoSpawnEnabled, true);
  assert.equal(snapshot.config.defaults.maxTotalSlots, 8);
  assert.equal(snapshot.config.defaults.vpnTunnelCap, 32);
  assert.deepEqual(snapshot.effectiveDefaults, {
    autoSpawnEnabled: { value: true, source: "config" },
    maxTotalSlots: { value: 8, source: "config" },
    vpnTunnelCap: { value: 32, source: "config" },
  });
  assert.equal(snapshot.slots.find((slot) => slot.slot === "auto-0")?.auto, true);
  assert.deepEqual(snapshot.slots.find((slot) => slot.slot === "slot-1")?.tunnelHealth, {
    egressNode: "vpngate:egress.opengw.net",
    activeUsExitTunnels: 2,
    lastRefreshAt: 1_759_999_900_000,
    onlineUsNodes: 32,
    stale: false,
  });
});

test("the consumer demand fixture has no source field, so a consumer cannot filter by source", () => {
  const message: ClientMessage = fixtures.demand;
  assert.equal(message.type, "demand");
  assert.deepEqual(Object.keys(message).sort(), ["country", "parallel", "type"]);
  assert.equal("source" in message, false);
});

test("the rich runner-report fixture carries supply, spawn and quota fields", () => {
  const message: ClientMessage = fixtures.runnerReport;
  assert.equal(message.type, "report");
  if (message.type !== "report") return;
  const report = message.report;

  // Core fields the pool has always carried.
  assert.equal(report.slot, "slot-1");
  assert.equal(report.phase, "holding");
  assert.equal(report.leasable, 4);
  assert.equal(report.uniqueIps, 4);
  assert.equal(report.changesSpent, 11);
  assert.equal(report.allowance, 6);
  assert.deepEqual(report.gateway, { host: "gw.tuxpool.test", port: 1080 });
  assert.equal(report.holdUntil, 1_760_003_600_000);
  assert.equal(report.supply, "saturated");
  assert.equal(report.emptyPurchases, 3);
  assert.equal(report.emptyChanges, 3);
  assert.equal(report.lastProductiveAt, 1_759_999_000_000);

  // New named supply/cooldown fields (ticket 01).
  assert.equal(report.supplyReason, "cooling-down");
  assert.equal(report.cooldownEndsAt, 1_760_001_200_000);
  assert.equal(report.cooldownsUsed, 1);

  // Channel health: connected, no first-dial failure.
  assert.equal(report.channel?.status, "connected");
  assert.equal(report.channel?.firstDialFailed, false);
  assert.equal(report.channel?.attempts, 1);
  assert.equal(report.channel?.retrying, false);
  assert.equal(report.channel?.lastError, null);
  assert.equal(report.gatewayReason, null);

  // Spawn decision with the fresh-yield signal.
  assert.equal(report.spawnDecision?.outcome, "refused");
  assert.equal(report.spawnDecision?.reason, "speculative-spawn-refused");
  assert.equal(report.spawnDecision?.concurrentRunners, 2);
  assert.equal(report.spawnDecision?.baselineConcurrentRunners, 2);
  assert.equal(report.spawnDecision?.maxConcurrentRunners, 5);
  assert.equal(report.spawnDecision?.inventory, 4);
  assert.equal(report.spawnDecision?.demand, 3);
  assert.equal(report.spawnDecision?.freshYield?.recentRoots, 10);
  assert.equal(report.spawnDecision?.freshYield?.freshIps, 8);
  assert.equal(report.spawnDecision?.freshYield?.duplicateIps, 2);
  assert.equal(report.spawnDecision?.freshYield?.healthy, true);
  assert.equal(report.spawnDecision?.freshYield?.lastFreshAt, 1_759_999_000_000);

  // Runner-minutes quota backstop: headroom is the literal remainder.
  assert.equal(report.runnerMinutes?.consumedMinutes, 120);
  assert.equal(report.runnerMinutes?.reservedMinutes, 110);
  assert.equal(report.runnerMinutes?.ceilingMinutes, 720);
  assert.equal(report.runnerMinutes?.headroomMinutes, 490);
});

test("the channel-down runner-report fixture names its failure and gateway reason", () => {
  const message: ClientMessage = fixtures.runnerReportChannelDown;
  assert.equal(message.type, "report");
  if (message.type !== "report") return;
  const report = message.report;

  assert.equal(report.phase, "building");
  assert.equal(report.gateway ?? null, null);
  assert.equal(report.gatewayReason, "channel-disconnected");
  assert.equal(report.channel?.status, "retrying");
  assert.equal(report.channel?.firstDialFailed, true);
  assert.equal(report.channel?.attempts, 2);
  assert.equal(report.channel?.retrying, true);
  assert.equal(
    report.channel?.lastError,
    "first dial failed: connect ECONNREFUSED gw.tuxpool.test:1080",
  );
  assert.equal(report.channel?.nextRetryAt, 1_760_000_060_000);
  assert.equal(report.supplyReason, "filling");
  assert.equal(report.spawnDecision?.outcome, "paced");
  assert.equal(report.spawnDecision?.reason, "channel-down");
  assert.equal(report.spawnDecision?.concurrentRunners, 1);
  assert.equal(report.spawnDecision?.inventory, 0);
  assert.equal(report.spawnDecision?.demand, 3);
  assert.equal(report.spawnDecision?.freshYield?.healthy, false);
  assert.equal(report.runnerMinutes?.consumedMinutes, 230);
  assert.equal(report.runnerMinutes?.reservedMinutes, 55);
  assert.equal(report.runnerMinutes?.ceilingMinutes, 720);
  assert.equal(report.runnerMinutes?.headroomMinutes, 435);
});

test("the legacy runner-report fixture has none of the new fields", () => {
  const message: ClientMessage = fixtures.runnerReportLegacy;
  assert.equal(message.type, "report");
  if (message.type !== "report") return;
  const report = message.report;

  assert.equal(report.slot, "slot-1");
  assert.equal(report.phase, "holding");
  assert.equal(report.leasable, 2);
  assert.equal(report.supply, "filling");
  for (const field of [
    "supplyReason",
    "cooldownEndsAt",
    "cooldownsUsed",
    "channel",
    "gatewayReason",
    "spawnDecision",
    "freshYield",
    "runnerMinutes",
  ] as const) {
    assert.equal(field in report, false, `legacy report must not carry ${field}`);
  }
});
