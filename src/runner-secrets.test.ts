import assert from "node:assert/strict";
import test from "node:test";

import {
  LEASE_SECRET_ENV,
  POOL_TOKEN_ENV,
  readRunnerSecrets,
} from "./runner-secrets.ts";

test("each runner secret comes from its own variable", () => {
  const secrets = readRunnerSecrets({
    [POOL_TOKEN_ENV]: "the-pool-token",
    [LEASE_SECRET_ENV]: "the-lease-secret",
  });
  assert.equal(secrets.poolToken, "the-pool-token");
  assert.equal(secrets.leaseSecret, "the-lease-secret");
});

test("the pool token is never used as the lease secret", () => {
  const secrets = readRunnerSecrets({ [POOL_TOKEN_ENV]: "the-pool-token" });
  assert.equal(secrets.poolToken, "the-pool-token");
  assert.equal(secrets.leaseSecret, "", "a pool-only deployment fails closed");
});

test("a lease secret alone does not unlock the Pool", () => {
  const secrets = readRunnerSecrets({ [LEASE_SECRET_ENV]: "the-lease-secret" });
  assert.equal(secrets.poolToken, "");
  assert.equal(secrets.leaseSecret, "the-lease-secret");
});

test("blank and whitespace values are absent, not a secret", () => {
  const secrets = readRunnerSecrets({
    [POOL_TOKEN_ENV]: "  ",
    [LEASE_SECRET_ENV]: "\t\n",
  });
  assert.equal(secrets.poolToken, "");
  assert.equal(secrets.leaseSecret, "");
});
