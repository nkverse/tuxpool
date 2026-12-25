import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { RECONCILE_MS } from "../pool/core.ts";
import type { PoolCoreEnv } from "../pool/core.ts";
import { defaultPoolConfig } from "../pool/config.ts";
import { SNAPSHOT_SCHEMA, type PoolSnapshot } from "../pool/protocol.ts";
import { freshPoolConfig } from "./config.ts";
import { nodeUpgradeSocket, PoolHost } from "./pool-host.ts";
import { SqlitePoolDocumentStore } from "./sqlite-store.ts";

function baseEnv(over: Partial<PoolCoreEnv> = {}): PoolCoreEnv {
  return {
    POOL_TOKEN: "test-token",
    LEASE_SECRET: "test-lease-secret",
    GITHUB_REPO: "owner/repo",
    ...over,
  };
}

async function readSnapshot(host: PoolHost): Promise<PoolSnapshot> {
  const response = await host.fetch(new Request("https://pool/snapshot"));
  assert.equal(response.status, 200);
  return (await response.json()) as PoolSnapshot;
}

async function waitFor(
  condition: () => boolean | Promise<boolean>,
  timeoutMs = 3_000,
  stepMs = 10,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  return condition();
}

async function withDb<T>(
  run: (dbPath: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tuxpool-node-host-"));
  try {
    return await run(path.join(dir, "tuxpool.sqlite"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function withHost<T>(
  dbPath: string,
  env: PoolCoreEnv,
  options: { leaseMaxMs?: number },
  run: (host: PoolHost, store: SqlitePoolDocumentStore) => Promise<T>,
): Promise<T> {
  const store = new SqlitePoolDocumentStore(dbPath);
  let host: PoolHost | null = null;
  try {
    host = await PoolHost.create({ store, env, ...options });
    return await run(host, store);
  } finally {
    if (host !== null) await host.close();
    else store.close();
  }
}

test("a fresh SQLite Pool seeds one running slot-0 with auto-spawn off, one total slot and cap 32", async () => {
  await withDb(async (dbPath) => {
    await withHost(dbPath, baseEnv(), {}, async (host, store) => {
      const snapshot = await readSnapshot(host);
      assert.equal(snapshot.schema, SNAPSHOT_SCHEMA);
      assert.deepEqual(snapshot.config.slots, ["slot-0"]);
      assert.equal(snapshot.config.defaults.autoSpawnEnabled, false);
      assert.equal(snapshot.config.defaults.maxTotalSlots, 1);
      assert.equal(snapshot.config.defaults.vpnTunnelCap, 32);
      assert.equal(snapshot.config.defaults.holdMinutes, 30);
      assert.equal(
        snapshot.config.defaults.refillBudget,
        defaultPoolConfig(0).defaults.refillBudget,
      );
      const slot = snapshot.slots.find((entry) => entry.slot === "slot-0");
      assert.ok(slot !== undefined, "slot-0 is published");
      assert.equal(slot.desired, "running");
      assert.equal(slot.runtime, "awaiting-supervisor");
      assert.deepEqual(snapshot.effectiveDefaults, {
        autoSpawnEnabled: { value: false, source: "config" },
        maxTotalSlots: { value: 1, source: "config" },
        vpnTunnelCap: { value: 32, source: "config" },
      });

      const stored = (await store.getPool()) as { config?: { slots?: unknown[] } };
      assert.deepEqual(stored.config?.slots, ["slot-0"]);
      const alarm = await store.getAlarm();
      assert.ok(alarm !== null && alarm > Date.now() && alarm <= Date.now() + RECONCILE_MS + 1_000);
      assert.equal(host.scheduledAlarmAt(), alarm, "timer follows the persisted alarm");

      // Config overrides are source `config` and persist plus re-arm the timer.
      const put = await host.fetch(
        new Request("https://pool/config", {
          method: "PUT",
          headers: { "content-type": "application/json", "x-pool-role": "ui" },
          body: JSON.stringify({
            ...snapshot.config,
            defaults: { ...snapshot.config.defaults, maxTotalSlots: 3 },
            updatedAt: 0,
          }),
        }),
      );
      assert.equal(put.status, 200);
      const updated = await readSnapshot(host);
      assert.equal(updated.config.defaults.maxTotalSlots, 3);
      assert.deepEqual(updated.effectiveDefaults?.maxTotalSlots, { value: 3, source: "config" });
      assert.equal(host.scheduledAlarmAt(), await store.getAlarm());
    });
  });
});

test("env overrides fresh Pool settings and the snapshot provenance says environment", async () => {
  await withDb(async (dbPath) => {
    await withHost(
      dbPath,
      baseEnv({
        TUXPOOL_AUTO_SPAWN_ENABLED: "true",
        TUXPOOL_AUTO_SPAWN_MAX_SLOTS: "4",
        TUXPOOL_VPN_TUNNEL_CAP: "16",
      }),
      {},
      async (host) => {
        const snapshot = await readSnapshot(host);
        assert.equal(snapshot.config.defaults.autoSpawnEnabled, false);
        assert.equal(snapshot.config.defaults.maxTotalSlots, 1);
        assert.equal(snapshot.config.defaults.vpnTunnelCap, 32);
        assert.deepEqual(snapshot.effectiveDefaults, {
          autoSpawnEnabled: { value: true, source: "environment" },
          maxTotalSlots: { value: 4, source: "environment" },
          vpnTunnelCap: { value: 16, source: "environment" },
        });
      },
    );
  });
});

test("config and slot intent survive a SQLite reopen and re-arm the alarm", async () => {
  await withDb(async (dbPath) => {
    await withHost(dbPath, baseEnv(), {}, async (host, store) => {
      const before = await readSnapshot(host);
      const put = await host.fetch(
        new Request("https://pool/config", {
          method: "PUT",
          headers: { "content-type": "application/json", "x-pool-role": "ui" },
          body: JSON.stringify({
            ...before.config,
            defaults: { ...before.config.defaults, maxTotalSlots: 2 },
            updatedAt: 0,
          }),
        }),
      );
      assert.equal(put.status, 200);
      const stop = await host.fetch(
        new Request("https://pool/command", {
          method: "POST",
          headers: { "content-type": "application/json", "x-pool-role": "ui" },
          body: JSON.stringify({ action: "stop", slot: "slot-0" }),
        }),
      );
      assert.equal(stop.status, 202);
      const storedAlarm = await store.getAlarm();
      assert.ok(storedAlarm !== null);
      assert.equal(host.scheduledAlarmAt(), storedAlarm);
    });

    await withHost(dbPath, baseEnv(), {}, async (host, store) => {
      const reopened = await readSnapshot(host);
      assert.equal(reopened.config.defaults.maxTotalSlots, 2);
      assert.equal(reopened.slots.find((slot) => slot.slot === "slot-0")?.desired, "stopped");
      const alarm = await store.getAlarm();
      assert.ok(alarm !== null && alarm > Date.now());
      assert.equal(host.scheduledAlarmAt(), alarm);
    });
  });
});

test("boot runs catch-up immediately when the stored alarm is due or past", async () => {
  await withDb(async (dbPath) => {
    const now = Date.now();
    const store = new SqlitePoolDocumentStore(dbPath);
    await store.putPool({
      version: 2,
      config: freshPoolConfig(1),
      slots: {
        "slot-0": {
          slot: "slot-0",
          runtime: "awaiting-supervisor",
          runtimeSince: now - 20_000,
          deadlineAt: now - 1_000,
          connected: false,
          lastSeen: now - 1_000,
        },
      },
      desired: { "slot-0": { state: "running", updatedAt: now - 20_000 } },
      commands: [],
    });
    await store.setAlarm(now - 1_000);
    let host: PoolHost | null = null;
    try {
      host = await PoolHost.create({ store, env: baseEnv() });
      const snapshot = await readSnapshot(host);
      assert.equal(
        snapshot.slots.find((slot) => slot.slot === "slot-0")?.runtime,
        "lost",
        "the past stored alarm caught up during boot",
      );
      const alarm = await store.getAlarm();
      assert.ok(alarm !== null && alarm > Date.now(), "the timer was re-armed after catch-up");
      assert.equal(host.scheduledAlarmAt(), alarm);
    } finally {
      if (host !== null) await host.close();
      else store.close();
    }
  });
});

test("a due Slot deadline wakes the timer before the reconcile interval and re-arms after the pass", async () => {
  await withDb(async (dbPath) => {
    const now = Date.now();
    const deadlineAt = now + 120;
    const store = new SqlitePoolDocumentStore(dbPath);
    await store.putPool({
      version: 2,
      config: freshPoolConfig(1),
      slots: {
        "slot-0": {
          slot: "slot-0",
          runtime: "awaiting-supervisor",
          runtimeSince: now,
          deadlineAt,
          connected: false,
          lastSeen: now,
        },
      },
      desired: { "slot-0": { state: "running", updatedAt: now } },
      commands: [],
    });
    let host: PoolHost | null = null;
    try {
      host = await PoolHost.create({ store, env: baseEnv() });
      const armed = await store.getAlarm();
      assert.equal(armed, deadlineAt, "the persisted alarm targets the Slot deadline");
      assert.equal(host.scheduledAlarmAt(), armed);

      const start = Date.now();
      const lost = await waitFor(async () => {
        const current = await readSnapshot(host as PoolHost);
        return current.slots.find((slot) => slot.slot === "slot-0")?.runtime === "lost";
      }, 2_000);
      assert.ok(lost, "the Slot deadline elapsed");
      assert.ok(Date.now() - start < RECONCILE_MS, "the deadline woke before reconcile");

      const rearmed = await store.getAlarm();
      assert.ok(rearmed !== null && rearmed > Date.now() + 5_000);
      assert.equal(host.scheduledAlarmAt(), rearmed, "the alarm pass re-armed the timer");
    } finally {
      if (host !== null) await host.close();
      else store.close();
    }
  });
});

test("a command ack deadline wakes the timer before reconcile and re-arms after the pass", async () => {
  await withDb(async (dbPath) => {
    await withHost(dbPath, baseEnv({ POOL_DEADLINE_SCALE: "0.001" }), {}, async (host, store) => {
      const runnerResponse = await host.fetch(
        new Request("https://pool/socket", {
          headers: {
            upgrade: "websocket",
            "x-pool-role": "runner",
            "x-pool-slot": "slot-0",
            "x-pool-run-id": "run-ack-timer",
          },
        }),
      );
      assert.equal(runnerResponse.status, 101);
      const runner = nodeUpgradeSocket(runnerResponse);
      assert.ok(runner !== null);
      await host.webSocketMessage(
        runner,
        JSON.stringify({
          type: "report",
          report: {
            slot: "slot-0",
            bucket: "198.51.100.9",
            country: "US",
            phase: "holding",
            leasable: 0,
            uniqueIps: 0,
            changesSpent: 0,
            allowance: 50,
            runId: "run-ack-timer",
            gateway: null,
          },
        }),
      );
      const holding = await readSnapshot(host);
      assert.equal(holding.slots.find((slot) => slot.slot === "slot-0")?.runtime, "holding");

      const before = Date.now();
      const commandResponse = await host.fetch(
        new Request("https://pool/command", {
          method: "POST",
          headers: { "content-type": "application/json", "x-pool-role": "ui" },
          body: JSON.stringify({ action: "drain", slot: "slot-0" }),
        }),
      );
      assert.equal(commandResponse.status, 202);
      const command = (await commandResponse.json()) as { id: string; status: string };
      assert.equal(command.status, "delivered");

      const ackAlarm = await store.getAlarm();
      assert.ok(ackAlarm !== null);
      assert.ok(ackAlarm - before < 1_000, `ack deadline armed early: ${ackAlarm - before}ms`);
      assert.ok(ackAlarm - before >= 20, "the test scale shortened the ack window");
      assert.equal(host.scheduledAlarmAt(), ackAlarm);

      const start = Date.now();
      const failed = await waitFor(async () => {
        const current = await readSnapshot(host);
        return current.commands.find((entry) => entry.id === command.id)?.status === "failed";
      }, 2_000);
      assert.ok(failed, "the delivered command aged to failed");
      assert.ok(Date.now() - start < RECONCILE_MS, "the ack deadline woke before reconcile");
      const after = await readSnapshot(host);
      assert.match(
        after.commands.find((entry) => entry.id === command.id)?.result ?? "",
        /stale/,
      );
      const rearmed = await store.getAlarm();
      assert.ok(rearmed !== null && rearmed > ackAlarm);
      assert.ok(rearmed > Date.now() + 5_000, "the alarm pass re-armed for the next reconcile");
      assert.equal(host.scheduledAlarmAt(), rearmed);
    });
  });
});

test("a Lease expiry wakes the timer before reconcile and re-arms after the pass", async () => {
  await withDb(async (dbPath) => {
    await withHost(dbPath, baseEnv(), { leaseMaxMs: 80 }, async (host, store) => {
      const runnerResponse = await host.fetch(
        new Request("https://pool/socket", {
          headers: {
            upgrade: "websocket",
            "x-pool-role": "runner",
            "x-pool-slot": "slot-0",
            "x-pool-run-id": "run-lease-timer",
          },
        }),
      );
      assert.equal(runnerResponse.status, 101);
      const runner = nodeUpgradeSocket(runnerResponse);
      assert.ok(runner !== null);
      await host.webSocketMessage(
        runner,
        JSON.stringify({
          type: "report",
          report: {
            slot: "slot-0",
            bucket: "198.51.100.9",
            country: "US",
            phase: "holding",
            leasable: 1,
            uniqueIps: 1,
            changesSpent: 0,
            allowance: 50,
            runId: "run-lease-timer",
            gateway: { host: "127.0.0.1", port: 41_001 },
          },
        }),
      );

      const now = Date.now();
      const register = await host.fetch(
        new Request("https://pool/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            record: {
              ip: "198.51.100.42",
              port: 30_042,
              slot: "slot-0",
              relayHost: "server1.ipsharkk.com",
              depth: 0,
              country: "United States",
              city: "Springfield",
              bucket: "203.0.113.9",
              live: true,
              source: "tuxler",
              firstSeen: now,
              lastSeen: now,
              requestedCountry: "US",
              relayCountryIso: "US",
              registryCountry: "US",
              probedCountry: "US",
              probeOk: true,
              lastProbeAt: now,
              probeExpiresAt: now + 60_000,
            },
          }),
        }),
      );
      assert.equal(register.status, 200);

      const consumerResponse = await host.fetch(
        new Request("https://pool/socket", {
          headers: { upgrade: "websocket", "x-pool-role": "consumer" },
        }),
      );
      assert.equal(consumerResponse.status, 101);
      const consumer = nodeUpgradeSocket(consumerResponse);
      assert.ok(consumer !== null);
      await host.webSocketMessage(consumer, JSON.stringify({ type: "demand", parallel: 1 }));

      const leased = await readSnapshot(host);
      assert.equal(leased.leases.length, 1);
      const lease = leased.leases[0];
      assert.ok(lease !== undefined);
      assert.equal(lease.expiresAt - lease.issuedAt, 80);
      assert.equal(await store.getAlarm(), lease.expiresAt);
      assert.equal(host.scheduledAlarmAt(), lease.expiresAt);

      const start = Date.now();
      const expired = await waitFor(async () => {
        const current = await readSnapshot(host);
        return (
          current.counts.leasesExpiredWhileHeld >= 1 &&
          !current.leases.some((entry) => entry.id === lease.id)
        );
      }, 2_000);
      assert.ok(expired, "the Lease expired through the timer");
      assert.ok(Date.now() - start < RECONCILE_MS, "the Lease expiry woke before reconcile");
      const rearmed = await store.getAlarm();
      assert.ok(rearmed !== null && rearmed > lease.expiresAt);
      assert.equal(host.scheduledAlarmAt(), rearmed, "the alarm pass re-armed the timer");
    });
  });
});
