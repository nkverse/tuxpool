import assert from "node:assert/strict";
import test from "node:test";

import { cleanInheritedEnv, freePort, tail } from "./node-server-harness.mts";

test("cleanInheritedEnv strips protected names and applies explicit overrides", () => {
  const env = cleanInheritedEnv(
    {
      TUXPOOL_SLOT_LAUNCHER: "github",
      TUXPOOL_BIND_PORT: "1234",
    },
    {
      PATH: "/usr/bin:/bin",
      SAFE_VALUE: "kept",
      TUXPOOL_SLOT_LAUNCHER: "local",
      TUXPOOL_RUNNER_IMAGE: "live-runner:latest",
      TUXLER_USERNAME: "live@example.com",
      DOCKER_HOST: "unix:///var/run/docker.sock",
      GITHUB_REPO: "owner/repo",
      GITHUB_DISPATCH_TOKEN: "token",
      POOL_TOKEN: "pool-token",
      LEASE_SECRET: "lease-secret",
      TICKET_SECRET: "ticket-secret",
      CONSUMER_TOKEN: "consumer-token",
      EXIT_PROBE_INTERVAL_MS: "123",
    },
  );
  assert.equal(env.PATH, "/usr/bin:/bin");
  assert.equal(env.SAFE_VALUE, "kept");
  assert.equal(env.TUXPOOL_SLOT_LAUNCHER, "github");
  assert.equal(env.TUXPOOL_BIND_PORT, "1234");
  for (const key of [
    "TUXPOOL_RUNNER_IMAGE",
    "TUXLER_USERNAME",
    "DOCKER_HOST",
    "GITHUB_REPO",
    "GITHUB_DISPATCH_TOKEN",
    "POOL_TOKEN",
    "LEASE_SECRET",
    "TICKET_SECRET",
    "CONSUMER_TOKEN",
    "EXIT_PROBE_INTERVAL_MS",
  ]) {
    assert.equal(key in env, false, `${key} was not stripped from the child env`);
  }
});

test("freePort returns an allocatable loopback port and tail bounds text", async () => {
  const port = await freePort();
  assert.ok(Number.isInteger(port) && port > 0 && port < 65_536);
  assert.equal(tail("short"), "short");
  assert.equal(tail("0123456789", 4), "…6789");
});
