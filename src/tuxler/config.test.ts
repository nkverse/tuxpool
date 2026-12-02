/**
 * The client's configured sizes, and the pool they actually build.
 *
 * The defaults matter as much as the values: a dispatch that carries no target
 * must still validate to five, a depth of three is the ticket's default, and the
 * session switch defaults to one so the click path is untouched until it is
 * raised. The last two tests drive `createExitPool` with the parsed values, so
 * "the setting reaches the client" is proved on the pool's own snapshot — one
 * session caps the requested size to one and reports it, five sessions hold five.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createExitPool, type PoolSession } from "./pool";
import {
  POOL_DEPTH_ENV,
  POOL_SESSIONS_ENV,
  POOL_TARGET_ENV,
  PoolConfigError,
  poolConfigFromEnv,
} from "./config";

const DEFAULT = { target: 5, depth: 3, sessions: 1 };

/** The pool reads only the account frame before it starts, so this is enough. */
function inertSession(): PoolSession {
  return {
    requestChange: async () => ({ kind: "not-available", tag: "inert" }),
    snapshot: () =>
      ({
        account: { resetAt: null, changesUsed: null, changesLimit: null },
        clientIp: null,
        state: "connected",
      }) as unknown as ReturnType<PoolSession["snapshot"]>,
  } as unknown as PoolSession;
}

test("an unset or blank environment is the documented default", () => {
  for (const env of [{}, { [POOL_TARGET_ENV]: "", [POOL_DEPTH_ENV]: "  " }]) {
    assert.deepEqual(poolConfigFromEnv(env), DEFAULT);
  }
});

test("the configured target and depth are what the client is told", () => {
  assert.deepEqual(
    poolConfigFromEnv({ [POOL_TARGET_ENV]: "8", [POOL_DEPTH_ENV]: "0" }),
    { target: 8, depth: 0, sessions: 1 },
  );
  assert.deepEqual(
    poolConfigFromEnv({ [POOL_TARGET_ENV]: "3", [POOL_DEPTH_ENV]: "1" }),
    { target: 3, depth: 1, sessions: 1 },
  );
});

test("the session switch is one by default, and a value is what the client is told", () => {
  assert.equal(poolConfigFromEnv({}).sessions, 1, "one session is the measured default");
  assert.equal(poolConfigFromEnv({ [POOL_SESSIONS_ENV]: "5" }).sessions, 5);
  assert.equal(poolConfigFromEnv({ [POOL_SESSIONS_ENV]: "8" }).sessions, 8);
});

test("a session count outside one to eight is refused, not clamped", () => {
  for (const value of ["0", "9", "1.5", "five", "-1", "75"]) {
    assert.throws(
      () => poolConfigFromEnv({ [POOL_SESSIONS_ENV]: value }),
      (error: unknown) =>
        error instanceof PoolConfigError && error.message.includes(POOL_SESSIONS_ENV),
      `${value} was accepted`,
    );
  }
});

test("a target outside three to eight is refused, not clamped", () => {
  for (const value of ["2", "9", "0", "3.5", "five", "-1", "75"]) {
    assert.throws(
      () => poolConfigFromEnv({ [POOL_TARGET_ENV]: value }),
      (error: unknown) =>
        error instanceof PoolConfigError && error.message.includes(POOL_TARGET_ENV),
      `${value} was accepted`,
    );
  }
});

test("a depth outside zero to three is refused, and zero is allowed", () => {
  assert.equal(poolConfigFromEnv({ [POOL_DEPTH_ENV]: "0" }).depth, 0);
  for (const value of ["-1", "4", "1.5", "deep"]) {
    assert.throws(
      () => poolConfigFromEnv({ [POOL_DEPTH_ENV]: value }),
      (error: unknown) =>
        error instanceof PoolConfigError && error.message.includes(POOL_DEPTH_ENV),
      `${value} was accepted`,
    );
  }
});

test("a configured pool is capped to one live exit, and the cap is reported", () => {
  // The same target the five-session case below uses, with the switch at its
  // default: one session, so five asked is one held. Flipping only
  // `TUXLER_POOL_SESSIONS` changes exactly these numbers.
  const config = poolConfigFromEnv({ [POOL_TARGET_ENV]: "5", [POOL_DEPTH_ENV]: "0" });
  const pool = createExitPool({
    session: inertSession(),
    relayHost: "server1.ipsharkk.com",
    ...config,
  });

  const snapshot = pool.snapshot();
  assert.equal(snapshot.target, 1, "the configured five is capped to the one live exit");
  assert.equal(snapshot.liveExitLimit, 1, "the cap is reported, not silently obeyed");
  assert.equal(snapshot.depth, 0, "depth zero means no child buckets");
});

test("five sessions are what the client is told, and the pool reports five", () => {
  const config = poolConfigFromEnv({
    [POOL_TARGET_ENV]: "5",
    [POOL_DEPTH_ENV]: "3",
    [POOL_SESSIONS_ENV]: "5",
  });
  const pool = createExitPool({
    session: inertSession(),
    relayHost: "server1.ipsharkk.com",
    ...config,
  });

  const snapshot = pool.snapshot();
  assert.equal(snapshot.liveExitLimit, 5, "the session count is the live-exit limit");
  assert.equal(snapshot.target, 5, "the requested five is held, not capped to one");
  assert.equal(snapshot.max, 5, "the maximum follows the session count");
  assert.equal(snapshot.refillBelow, 3, "the refill threshold follows the target");
  assert.equal(pool.health().liveExitLimit, 5, "and `/health` carries the same number");
});
