/**
 * The Router's configuration is the operator's contract with the relay host.
 *
 * It fails closed: a missing route token, a port outside its range, a cap of
 * zero or an admin listener that is not loopback is a refusal to start, never a
 * quiet default. The systemd unit and its environment example are checked too,
 * because "the Router runs as a service" is a deployment claim, not only a code
 * claim.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  RELAY_ADMIN_HOST_ENV,
  RELAY_ADMIN_PORT_ENV,
  RELAY_BIND_MODE_ENV,
  RELAY_DIAL_TIMEOUT_ENV,
  RELAY_MAX_CONNECTIONS_ENV,
  RELAY_MAX_PER_SOURCE_ENV,
  RELAY_PUBLIC_BIND_ENV,
  RELAY_ROUTE_DEADLINE_ENV,
  RELAY_ROUTE_PORT_MAX_ENV,
  RELAY_ROUTE_PORT_MIN_ENV,
  RELAY_SOCKS_HOST_ENV,
  RELAY_SOCKS_PORT_ENV,
  RELAY_TOKEN_ENV,
  RouterConfigError,
  routerConfigFromEnv,
} from "./router-config";

const TOKEN = "route-token";
const BASE: Record<string, string> = { [RELAY_TOKEN_ENV]: TOKEN };

test("the documented defaults are private, loopback-admin and fail closed on the token", () => {
  const config = routerConfigFromEnv(BASE);
  assert.equal(config.bindHost, "127.0.0.1", "the SOCKS bind is private by default");
  assert.equal(config.bindPort, 1080);
  assert.equal(config.publicBind, false, "a public bind is not the default");
  assert.equal(config.adminHost, "127.0.0.1", "the admin listener is loopback only");
  assert.equal(config.adminPort, 8787);
  assert.equal(config.routePortMin, 39000);
  assert.equal(config.routePortMax, 39999);
  assert.equal(config.routeDeadlineMs, 90_000);
  assert.equal(config.maxConnections, 1024);
  assert.equal(config.maxConnectionsPerSource, 64);
  assert.equal(config.dialTimeoutMs, 3000);
  assert.equal(config.token, TOKEN);
});

test("a missing or blank route token is refused with the variable named", () => {
  for (const env of [
    {},
    { [RELAY_TOKEN_ENV]: "" },
    { [RELAY_TOKEN_ENV]: "   " },
    // Another secret is not a substitute for the route token.
    { POOL_TOKEN: "the-pool-token", LEASE_SECRET: "the-lease-secret" },
  ]) {
    assert.throws(
      () => routerConfigFromEnv(env),
      (error: unknown) =>
        error instanceof RouterConfigError && error.message.includes(RELAY_TOKEN_ENV),
    );
  }
});

test("the admin listener refuses a non-loopback host", () => {
  for (const host of ["0.0.0.0", "192.0.2.10", "relay.example.test", "::"]) {
    assert.throws(
      () => routerConfigFromEnv({ ...BASE, [RELAY_ADMIN_HOST_ENV]: host }),
      (error: unknown) =>
        error instanceof RouterConfigError && error.message.includes(RELAY_ADMIN_HOST_ENV),
      `${host} was accepted as an admin bind`,
    );
  }
});

test("an invalid port, range, deadline or cap is refused, not clamped", () => {
  const cases: Array<[string, string]> = [
    [RELAY_SOCKS_HOST_ENV, ""],
    [RELAY_SOCKS_PORT_ENV, "0"],
    [RELAY_SOCKS_PORT_ENV, "65536"],
    [RELAY_ADMIN_PORT_ENV, "no"],
    [RELAY_ROUTE_PORT_MIN_ENV, "40000"],
    [RELAY_ROUTE_PORT_MAX_ENV, "38999"],
    [RELAY_ROUTE_DEADLINE_ENV, "0"],
    [RELAY_MAX_CONNECTIONS_ENV, "0"],
    [RELAY_MAX_PER_SOURCE_ENV, "-1"],
    [RELAY_DIAL_TIMEOUT_ENV, "0"],
    [RELAY_BIND_MODE_ENV, "sometimes"],
    [RELAY_PUBLIC_BIND_ENV, "sometimes"],
  ];
  for (const [name, value] of cases) {
    const env: Record<string, string> = { ...BASE };
    if (name === RELAY_ROUTE_PORT_MIN_ENV) {
      env[RELAY_ROUTE_PORT_MIN_ENV] = value;
      env[RELAY_ROUTE_PORT_MAX_ENV] = "38000";
    } else if (name === RELAY_ROUTE_PORT_MAX_ENV) {
      env[RELAY_ROUTE_PORT_MIN_ENV] = "40001";
      env[RELAY_ROUTE_PORT_MAX_ENV] = value;
    } else {
      env[name] = value;
    }
    assert.throws(
      () => routerConfigFromEnv(env),
      (error: unknown) => error instanceof RouterConfigError && error.message.includes(name),
      `${name}=${value} was accepted`,
    );
  }
});

test("the public bind is an explicit, consistent opt-in", () => {
  assert.equal(routerConfigFromEnv(BASE).publicBind, false);
  for (const value of ["1", "true", "yes", "on"]) {
    assert.equal(
      routerConfigFromEnv({
        ...BASE,
        [RELAY_BIND_MODE_ENV]: "public",
        [RELAY_PUBLIC_BIND_ENV]: value,
      }).publicBind,
      true,
      `${value} should enable the public bind`,
    );
  }
  assert.throws(
    () => routerConfigFromEnv({ ...BASE, [RELAY_BIND_MODE_ENV]: "public" }),
    (error: unknown) =>
      error instanceof RouterConfigError && error.message.includes(RELAY_PUBLIC_BIND_ENV),
    "public mode without the bind flag is refused",
  );
  assert.throws(
    () => routerConfigFromEnv({ ...BASE, [RELAY_PUBLIC_BIND_ENV]: "1" }),
    (error: unknown) =>
      error instanceof RouterConfigError && error.message.includes(RELAY_BIND_MODE_ENV),
    "the bind flag without public mode is refused",
  );
});

test("the systemd unit starts the Router from a mode-600 environment file", async () => {
  const unit = await readFile(
    fileURLToPath(new URL("../../deploy/gateway-relay/tuxpool-router.service", import.meta.url)),
    "utf8",
  );
  assert.match(unit, /EnvironmentFile=\/etc\/tuxpool\/relay\.env/);
  assert.match(unit, /ExecStart=.*router\.mts/);
  assert.match(unit, /Restart=on-failure/);
  assert.doesNotMatch(unit, /LEASE_SECRET/, "the Router unit carries no signing secret");

  const env = await readFile(
    fileURLToPath(new URL("../../deploy/gateway-relay/relay.env.example", import.meta.url)),
    "utf8",
  );
  assert.match(env, new RegExp(`^${RELAY_TOKEN_ENV}=`, "m"));
  // Comments may name the secrets that are deliberately absent; assignments may not.
  const assignments = env
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
  assert.doesNotMatch(
    assignments,
    /LEASE_SECRET|TICKET_SECRET|POOL_TOKEN/,
    "the Router environment carries no signing or Pool secret",
  );
  assert.match(env, /mode 600/i, "the example tells the operator the file mode");
});

test("the entry point exits non-zero and names the missing variable", () => {
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/router.mts"], {
    cwd: root,
    env: { ...process.env, [RELAY_TOKEN_ENV]: "" },
    encoding: "utf8",
    timeout: 20_000,
  });
  assert.equal(result.status, 1, `the Router exited ${result.status}: ${result.stderr}`);
  assert.match(result.stderr, new RegExp(RELAY_TOKEN_ENV));
});
