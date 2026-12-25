/**
 * The adapter boundary seam: the Pool core runs through a plain in-memory
 * runtime, with no host server context, no runtime globals and no upgrade shim.
 * The full state machine parity suite stays in src/pool/core-parity.test.ts.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { defaultPoolConfig, type PoolConfig } from "./config.ts";
import { PoolCore } from "./core.ts";
import { RECONCILE_MS } from "./core.ts";
import { fakeRuntime, type FakeSocket } from "../test/fake-pool-runtime.ts";

test("the core loads, persists and arms its alarm through the runtime adapter", async () => {
  const fake = fakeRuntime(undefined);
  const pool = new PoolCore(fake.runtime, {
    POOL_TOKEN: "test-token",
    LEASE_SECRET: "test-lease-secret",
    GITHUB_REPO: "owner/repo",
  });

  await pool.ready();

  assert.equal(fake.puts(), 1, "constructor load persists the state once");
  assert.equal((fake.state() as { version?: number }).version, 2);
  assert.equal(fake.alarms().length, 1);
  const armed = fake.alarms()[0] ?? 0;
  assert.ok(armed > Date.now() && armed <= Date.now() + RECONCILE_MS, "reconcile alarm armed");

  const config: PoolConfig = {
    slots: ["slot-0"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
  const response = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify(config),
    }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(pool.config().slots, ["slot-0"]);
  assert.ok(fake.puts() > 1, "the config mutation persists through the adapter");
});

test("the core upgrades, sends and receives WebSocket traffic through the adapter", async () => {
  const fake = fakeRuntime(undefined, [], {
    trackAcceptedSockets: true,
    testUpgradeResponse: true,
  });
  const pool = new PoolCore(fake.runtime, {
    POOL_TOKEN: "test-token",
    LEASE_SECRET: "test-lease-secret",
    GITHUB_REPO: "owner/repo",
  });
  await pool.ready();

  const upgrade = await pool.fetch(
    new Request("https://pool/socket", {
      headers: { upgrade: "websocket", "x-pool-role": "ui" },
    }),
  );
  assert.equal(upgrade.headers.get("x-test-upgrade"), "accepted");
  assert.equal(fake.sockets.length, 1, "the adapter accepted the server socket");

  const server = fake.sockets[0] as FakeSocket;
  const hello = JSON.parse(server.sent[0] ?? "{}") as { type?: string };
  assert.equal(hello.type, "hello");

  await pool.webSocketMessage(server, JSON.stringify({ type: "ping" }));
  const pong = JSON.parse(server.sent[1] ?? "{}") as { type?: string };
  assert.equal(pong.type, "pong");

  await pool.alarm();
  assert.ok(fake.alarms().length >= 2, "an alarm pass re-arms through the adapter");
  assert.ok(fake.alarms().some((at) => at > Date.now()), "the re-armed alarm is in the future");
});
