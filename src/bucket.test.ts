/**
 * Reading a bucket off a live session.
 *
 * The account figures trail `LOGIN_FINISHED`, so the reader must wait for them
 * rather than sleep a fixed window — the two live slots that printed `used ?/?`
 * are the regression this file pins. And an unread bucket must be a hard error,
 * never an all-null value a caller could mistake for fresh.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  BucketUnreadableError,
  emptyBucketState,
  isSpent,
  readBucketFromSession,
  type BucketSnapshotSource,
} from "./bucket.ts";
import { TuxlerSessionError, type SessionSnapshot } from "./tuxler/control.ts";

/** A reported, connected snapshot; override the field under test. */
function snapshot(
  over: Partial<SessionSnapshot> = {},
  account: Partial<SessionSnapshot["account"]> = {},
): SessionSnapshot {
  return {
    state: "connected",
    host: "server1.ipsharkk.com",
    handshakeMs: 1_748,
    heartbeatSeconds: 50,
    clientIp: "41.251.200.179",
    silentForMs: 0,
    frames: ["LOGIN_FINISHED", "RECEIVED_ACCOUNT_INFO", "ACCOUNT_INFO", "LIMITS_INFO", "YOUR_IP"],
    account: {
      tier: "free",
      premium: false,
      changesUsed: 0,
      changesLimit: 10,
      bandwidthLimit: -1,
      poolLimit: 50,
      resetAt: "2026-12-02T13:27:52.000Z",
      ...account,
    },
    failure: null,
    ...over,
  };
}

function source(read: () => SessionSnapshot): BucketSnapshotSource {
  return { snapshot: read };
}

test("waits past the first silent polls and returns the bucket once the frames land", async () => {
  let reads = 0;
  const session = source(() => {
    reads += 1;
    // The relay has not spoken yet: no address, no figures.
    return reads < 3 ? snapshot({ clientIp: null }, { changesUsed: null, changesLimit: null }) : snapshot();
  });

  const bucket = await readBucketFromSession(session, 1_000);

  assert.equal(bucket.clientIp, "41.251.200.179");
  assert.equal(bucket.changesUsed, 0);
  assert.equal(bucket.changesLimit, 10);
  assert.equal(bucket.tier, "free");
  assert.ok(reads >= 3, "the reader polled until the frames arrived");
});

test("fails closed when the relay never reports a bucket", async () => {
  const session = source(() => snapshot({ clientIp: null }, { changesUsed: null, changesLimit: null }));

  await assert.rejects(readBucketFromSession(session, 0), (error: unknown) => {
    assert.ok(error instanceof BucketUnreadableError);
    assert.match(error.message, /reported no bucket within 0 ms/);
    assert.match(error.message, /YOUR_IP/);
    return true;
  });
});

test("fails closed when the session dies before reporting", async () => {
  const session = source(() =>
    snapshot(
      { state: "failed", failure: { reason: "socket-closed", message: "the relay closed the control socket" } },
      { changesUsed: null, changesLimit: null },
    ),
  );

  await assert.rejects(readBucketFromSession(session, 1_000), (error: unknown) => {
    assert.ok(error instanceof BucketUnreadableError);
    assert.match(error.message, /ended \(failed\)/);
    assert.match(error.message, /the relay closed the control socket/);
    return true;
  });
});

test("a hosting ban is a named refusal, not an unreadable bucket", async () => {
  const session = source(() =>
    snapshot(
      {
        state: "failed",
        failure: {
          reason: "hosting-banned",
          message: "the relay marked this egress IP as hosting (BANNED_IP_HOSTING); exit traffic is blocked",
        },
      },
    ),
  );

  await assert.rejects(readBucketFromSession(session, 1_000), (error: unknown) => {
    assert.ok(error instanceof TuxlerSessionError);
    assert.equal(error.reason, "hosting-banned");
    assert.match(error.message, /BANNED_IP_HOSTING/);
    return true;
  });
});

test("isSpent fails closed: an unread bucket is spent, not fresh", () => {
  assert.equal(isSpent({ ...emptyBucketState(), changesUsed: null }), true);
  assert.equal(isSpent({ ...emptyBucketState(), changesUsed: 0 }), false);
  assert.equal(isSpent({ ...emptyBucketState(), changesUsed: 3 }), true);
});

test("isSpent covers the spent-bucket gate predicate with the relaxation flag off and on", () => {
  const cases: Array<{
    name: string;
    changesUsed: number | null;
    changesLimit: number | null;
    off: boolean;
    on: boolean;
  }> = [
    { name: "unreadable used and limit", changesUsed: null, changesLimit: null, off: true, on: true },
    { name: "unknown used with a metered limit", changesUsed: null, changesLimit: 10, off: true, on: true },
    { name: "unknown used with relay unmetered limit", changesUsed: null, changesLimit: -1, off: true, on: true },
    { name: "untouched metered bucket", changesUsed: 0, changesLimit: 10, off: false, on: false },
    { name: "partially spent with positive remaining", changesUsed: 3, changesLimit: 10, off: true, on: false },
    { name: "one change remaining", changesUsed: 9, changesLimit: 10, off: true, on: false },
    { name: "zero remaining", changesUsed: 10, changesLimit: 10, off: true, on: true },
    { name: "over-spent past the limit", changesUsed: 11, changesLimit: 10, off: true, on: true },
    { name: "untouched with zero limit", changesUsed: 0, changesLimit: 0, off: false, on: true },
    { name: "partially spent with zero limit", changesUsed: 3, changesLimit: 0, off: true, on: true },
    { name: "untouched unmetered with null limit", changesUsed: 0, changesLimit: null, off: false, on: false },
    { name: "spent unmetered with null limit", changesUsed: 3, changesLimit: null, off: true, on: true },
    { name: "untouched unmetered with relay -1 limit", changesUsed: 0, changesLimit: -1, off: false, on: false },
    { name: "spent unmetered with relay -1 limit", changesUsed: 3, changesLimit: -1, off: true, on: true },
  ];
  for (const entry of cases) {
    const bucket = {
      ...emptyBucketState(),
      clientIp: "203.0.113.9",
      changesUsed: entry.changesUsed,
      changesLimit: entry.changesLimit,
    };
    assert.equal(isSpent(bucket), entry.off, `${entry.name}: flag off by default`);
    assert.equal(isSpent(bucket, false), entry.off, `${entry.name}: explicit flag off`);
    assert.equal(isSpent(bucket, true), entry.on, `${entry.name}: flag on`);
  }
});

test("emptyBucketState reports nothing known rather than a free bucket", () => {
  const empty = emptyBucketState();
  assert.equal(empty.clientIp, null);
  assert.equal(empty.changesUsed, null);
  assert.equal(empty.changesLimit, null);
  assert.equal(empty.tier, "unknown");
});
