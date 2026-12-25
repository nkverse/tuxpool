import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { defaultPoolConfig } from "../pool/config.ts";
import { readNodeSlotLauncherEnv } from "../runtime/docker-node.ts";
import { createStaticAssetServer } from "./assets.ts";
import {
  DEFAULT_ASSETS_DIR,
  DEFAULT_BIND_HOST,
  DEFAULT_BIND_PORT,
  freshPoolConfig,
  readNodeServerConfig,
} from "./config.ts";

test("the Node server binds 127.0.0.1:8787 and a local data folder by default", () => {
  const config = readNodeServerConfig({}, "/srv/tuxpool");
  assert.equal(config.host, DEFAULT_BIND_HOST);
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, DEFAULT_BIND_PORT);
  assert.equal(config.port, 8787);
  assert.equal(config.dataDir, path.resolve("/srv/tuxpool", "data"));
  assert.equal(config.databasePath, path.join(config.dataDir, "tuxpool.sqlite"));
  assert.equal(config.assetsDir, DEFAULT_ASSETS_DIR);
  assert.match(config.assetsDir, /web[\\/]dist$/);
  assert.equal(config.poolEnv.POOL_TOKEN, "");
  assert.equal(config.poolEnv.GITHUB_REPO, "cipherlogs/tuxpool");
});

test("env overrides the bind host, port, data folder and Pool settings", () => {
  const config = readNodeServerConfig(
    {
      TUXPOOL_BIND_HOST: "0.0.0.0",
      TUXPOOL_BIND_PORT: "9999",
      TUXPOOL_DATA_DIR: "state",
      TUXPOOL_ASSETS_DIR: "public",
      POOL_TOKEN: "pool-token",
      LEASE_SECRET: "lease-secret",
      GITHUB_REPO: "owner/repo",
      TICKET_SECRET: "ticket-secret",
      CONSUMER_TOKEN: "consumer-token",
      TUXPOOL_AUTO_SPAWN_ENABLED: "true",
      TUXPOOL_AUTO_SPAWN_MAX_SLOTS: "4",
      TUXPOOL_VPN_TUNNEL_CAP: "16",
      TUXPOOL_SLOT_LAUNCHER: "local",
      TUXPOOL_RUNNER_IMAGE: "tuxpool-runner:test",
      TUXPOOL_RUNNER_COMMAND: "node --import tsx scripts/runner-probe.mts",
      TUXPOOL_SERVER_ID: "server-a",
      TUXPOOL_POOL_ID: "pool-a",
      DOCKER_SOCKET: "/run/docker.sock",
      TUXPOOL_POOL_URL: "http://127.0.0.1:8787",
      TUXPOOL_POOL_TOKEN: "runner-pool-token",
      TUXPOOL_RELAY_SSH_KEY: "relay-key",
      TUXPOOL_RELAY_HOST: "relay.example",
    },
    "/srv/tuxpool",
  );
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.port, 9999);
  assert.equal(config.dataDir, path.resolve("/srv/tuxpool", "state"));
  assert.equal(config.databasePath, path.join(config.dataDir, "tuxpool.sqlite"));
  assert.equal(config.assetsDir, path.resolve("/srv/tuxpool", "public"));
  assert.equal(config.poolEnv.POOL_TOKEN, "pool-token");
  assert.equal(config.poolEnv.LEASE_SECRET, "lease-secret");
  assert.equal(config.poolEnv.GITHUB_REPO, "owner/repo");
  assert.equal(config.poolEnv.TUXPOOL_AUTO_SPAWN_ENABLED, "true");
  assert.equal(config.poolEnv.TUXPOOL_AUTO_SPAWN_MAX_SLOTS, "4");
  assert.equal(config.poolEnv.TUXPOOL_VPN_TUNNEL_CAP, "16");
  assert.equal(config.poolEnv.TUXPOOL_SLOT_LAUNCHER, "local");
  assert.equal(config.poolEnv.TUXPOOL_RUNNER_IMAGE, "tuxpool-runner:test");
  assert.equal(config.poolEnv.TUXPOOL_SERVER_ID, "server-a");
  assert.equal(config.poolEnv.TUXPOOL_POOL_ID, "pool-a");
  assert.equal(config.edgeEnv.TICKET_SECRET, "ticket-secret");
  assert.equal(config.edgeEnv.CONSUMER_TOKEN, "consumer-token");
  assert.equal(config.launcherEnv.DOCKER_SOCKET, "/run/docker.sock");
  assert.equal(config.launcherEnv.TUXPOOL_POOL_URL, "http://127.0.0.1:8787");
  assert.equal(config.launcherEnv.TUXPOOL_POOL_TOKEN, "runner-pool-token");
  assert.equal(config.launcherEnv.TUXPOOL_RELAY_SSH_KEY, "relay-key");
  assert.equal(config.launcherEnv.TUXPOOL_RELAY_HOST, "relay.example");
  assert.equal(config.launcherEnv.TUXPOOL_RUNNER_IMAGE, "tuxpool-runner:test");
  assert.equal(
    "TUXPOOL_RUNNER_COMMAND" in config.launcherEnv,
    false,
    "the runner command override env seam is gone",
  );
});

test("the Node launcher env manifest drops the removed runner command override", () => {
  const launcherEnv = readNodeSlotLauncherEnv({
    TUXPOOL_RUNNER_COMMAND: "node --import tsx scripts/runner-probe.mts",
    TUXPOOL_RUNNER_IMAGE: "tuxpool-runner:test",
  });
  assert.equal("TUXPOOL_RUNNER_COMMAND" in launcherEnv, false);
  assert.equal(launcherEnv.TUXPOOL_RUNNER_IMAGE, "tuxpool-runner:test");
});

test("an invalid bind port is refused by name", () => {
  assert.throws(
    () => readNodeServerConfig({ TUXPOOL_BIND_PORT: "not-a-port" }),
    /TUXPOOL_BIND_PORT must be an integer/,
  );
  assert.throws(
    () => readNodeServerConfig({ TUXPOOL_BIND_PORT: "70000" }),
    /TUXPOOL_BIND_PORT must be an integer/,
  );
});

test("the fresh Pool config defaults one running slot, one total slot, auto-spawn off and VPN cap 32", () => {
  const config = freshPoolConfig(5);
  const shared = defaultPoolConfig(5);
  assert.deepEqual(config.slots, ["slot-0"]);
  assert.equal(config.defaults.autoSpawnEnabled, false);
  assert.equal(config.defaults.maxTotalSlots, 1);
  assert.equal(config.defaults.vpnTunnelCap, 32);
  assert.equal(config.defaults.country, shared.defaults.country);
  assert.equal(config.defaults.roots, shared.defaults.roots);
  assert.equal(config.defaults.branch, shared.defaults.branch);
  assert.equal(config.defaults.holdMinutes, shared.defaults.holdMinutes);
  assert.equal(config.defaults.maxCycles, shared.defaults.maxCycles);
  assert.equal(config.defaults.refillBudget, shared.defaults.refillBudget);
  assert.equal(config.defaults.runnerMinutesCeilingMinutes, shared.defaults.runnerMinutesCeilingMinutes);
  assert.equal(config.defaults.runnerMinutesReserveMinutes, shared.defaults.runnerMinutesReserveMinutes);
  assert.deepEqual(config.proxies, shared.proxies);
});

test("the static asset server serves files, SPA deep links and refuses missing hashed assets", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tuxpool-assets-"));
  try {
    await mkdir(path.join(dir, "assets"), { recursive: true });
    await writeFile(path.join(dir, "index.html"), "<!doctype html><div id=\"root\"></div>");
    await writeFile(path.join(dir, "assets", "app.js"), "console.log(1)");
    const assets = createStaticAssetServer(dir);

    const shell = await assets.fetch(new Request("http://127.0.0.1:8787/"));
    assert.equal(shell.status, 200);
    assert.match(shell.headers.get("content-type") ?? "", /text\/html/);
    assert.match(await shell.text(), /id="root"/);

    const deep = await assets.fetch(new Request("http://127.0.0.1:8787/slots/deep-link"));
    assert.equal(deep.status, 200);
    assert.match(deep.headers.get("content-type") ?? "", /text\/html/);

    const script = await assets.fetch(new Request("http://127.0.0.1:8787/assets/app.js"));
    assert.equal(script.status, 200);
    assert.match(script.headers.get("content-type") ?? "", /javascript/);
    assert.equal(await script.text(), "console.log(1)");

    const missing = await assets.fetch(new Request("http://127.0.0.1:8787/assets/missing.js"));
    assert.equal(missing.status, 404);

    const traversal = await assets.fetch(
      new Request("http://127.0.0.1:8787/..%2f..%2fetc%2fpasswd"),
    );
    assert.notEqual(traversal.status, 200);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
