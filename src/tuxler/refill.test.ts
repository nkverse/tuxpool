/**
 * The refill budget and pacing, with the one live exit Tuxler allows.
 *
 * Everything runs against the fake relay, so every number asserted is the relay's
 * own count on the wire. The promises this file keeps:
 *
 * - a bucket's changes are metered separately, but with one live exit there is
 *   never a spare parent to carry a child bucket, so a spent root parks as quota
 *   instead of growing a tree that cannot be reached;
 * - depth stays a configured budget and is reported, never silently spent;
 * - silence is a reconnect, never "no US exit", and changes are paced so a
 *   session that has sent five in a row waits before the sixth.
 */
import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import { once } from "node:events";
import { FakeRelay, type FakeChange } from "./fake-relay";
import { startSession, type TuxlerSession } from "./control";
import {
  POOL_DEPTH,
  POOL_NO_PROGRESS_REFILLS,
  POOL_PACE_BURST,
  POOL_SILENCE_MS,
  PoolUnavailableError,
  createExitPool,
  type BucketLink,
  type ExitPool,
  type PoolSession,
  type PoolSnapshot,
} from "./pool";
import { buildHealth, bucketId } from "./health";
import { poolConfigFromEnv } from "./config";
import type { AsnRecord } from "./validate";

const EMAIL = "operator@example.test";
const PASSWORD = "correct-horse-battery";

/** The relay's own addresses, distinct so "two buckets" cannot pass on ports alone. */
const EXIT_A = "198.51.100.10";
const EXIT_B = "198.51.100.11";

const CONSUMER: AsnRecord = {
  asn: 7018,
  prefix: "198.51.100.0/24",
  country: "US",
  name: "ATT-INTERNET4 - AT&T Services, Inc.",
};

/** A child session has to reach the relay *through* the parent exit. */
const TUNNELS = {
  "echo.example.test": "address-echo" as const,
  "server1.ipsharkk.com": "forward" as const,
  // A nested hop's header names the address the client resolved, not the name.
  "127.0.0.1": "forward" as const,
};

function distinctChanges(count = 14): FakeChange[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: "changed" as const,
    ip: `198.51.100.${10 + index}`,
  }));
}

async function withRelay(
  options: Parameters<typeof FakeRelay.start>[0],
  run: (relay: FakeRelay) => Promise<void>,
): Promise<void> {
  const relay = await FakeRelay.start(options);
  try {
    await run(relay);
  } finally {
    await relay.close();
  }
}

function sessionOptions(
  relay: FakeRelay,
  overrides: Partial<Parameters<typeof startSession>[0]> = {},
): Parameters<typeof startSession>[0] {
  return {
    host: "server1.ipsharkk.com",
    port: 29990,
    email: EMAIL,
    password: PASSWORD,
    resolveEndpoint: relay.resolve,
    stageTimeoutMs: 2_000,
    ...overrides,
  };
}

async function connect(relay: FakeRelay): Promise<TuxlerSession> {
  return startSession(sessionOptions(relay));
}

/**
 * The production factory in miniature: a root replacement dials the relay
 * directly, and a child dials it through the exit it was opened over. Every link
 * is recorded, so a test can name the exit a child session is tunnelled through.
 */
function childSessions(relay: FakeRelay, links: BucketLink[] = []) {
  return async (link: BucketLink | null): Promise<PoolSession> => {
    if (link === null) return startSession(sessionOptions(relay));
    links.push(link);
    return startSession(
      sessionOptions(relay, {
        transport: (host) => ({
          label: `via ${link.exitIp}`,
          openControl: () => link.dial({ host, port: 29990 }),
          openSecond: (port) => link.dial({ host, port }),
        }),
      }),
    );
  };
}

function makePool(
  relay: FakeRelay,
  session: TuxlerSession,
  overrides: Partial<Parameters<typeof createExitPool>[0]> = {},
): ExitPool {
  return createExitPool({
    session,
    relayHost: "server1.ipsharkk.com",
    resolveEndpoint: relay.resolve,
    lookup: async () => CONSUMER,
    bucketId: (clientIp) => (clientIp === null ? null : bucketId(EMAIL, clientIp)),
    retryDelayMs: 50,
    paceCooldownMs: 50,
    changeTimeoutMs: 2_000,
    resetPollMs: 25,
    ...overrides,
  });
}

async function waitFor(
  pool: ExitPool,
  predicate: (snapshot: PoolSnapshot) => boolean,
  timeoutMs = 8_000,
): Promise<PoolSnapshot> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const snapshot = pool.snapshot();
    if (predicate(snapshot)) return snapshot;
    if (Date.now() > deadline) {
      throw new Error(`pool never matched: ${JSON.stringify(snapshot)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** One SOCKS5 CONNECT to a hostname; returns the reply code and everything read. */
async function socksRequest(
  port: number,
  host: string,
  targetPort: number,
  timeoutMs = 2_000,
): Promise<{ rep: number; body: string }> {
  const socket = net.connect({ host: "127.0.0.1", port });
  socket.setNoDelay(true);
  await once(socket, "connect");
  let buffer = Buffer.alloc(0);
  let closed = false;
  socket.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
  });
  socket.on("close", () => {
    closed = true;
  });
  socket.on("error", () => {
    closed = true;
  });

  const take = async (size: number): Promise<Buffer> => {
    const deadline = Date.now() + timeoutMs;
    while (buffer.length < size) {
      if (closed) throw new Error("the socket closed before enough bytes arrived");
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${size} bytes`);
      await pause(5);
    }
    const taken = buffer.subarray(0, size);
    buffer = buffer.subarray(size);
    return taken;
  };

  socket.write(Buffer.from([0x05, 0x01, 0x00]));
  assert.deepEqual([...(await take(2))], [0x05, 0x00]);
  const name = Buffer.from(host, "latin1");
  socket.write(
    Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x03, name.length]),
      name,
      Buffer.from([targetPort >> 8, targetPort & 0xff]),
    ]),
  );
  const reply = await take(10);
  const deadline = Date.now() + timeoutMs;
  while (!closed && Date.now() < deadline) await pause(5);
  const body = buffer.toString("latin1");
  socket.destroy();
  return { rep: reply[1], body };
}

/** Ask the address-echo service who it sees through this exit's SOCKS port. */
async function addressSeenBy(localPort: number, timeoutMs = 2_000): Promise<string> {
  const { rep, body } = await socksRequest(localPort, "echo.example.test", 80, timeoutMs);
  assert.equal(rep, 0x00, "the echo service must be reachable through the exit");
  const match = /ip=([0-9.]+)/.exec(body);
  assert.ok(match, `the echo body must name an address: ${JSON.stringify(body)}`);
  return match[1];
}

test("an exhausted root parks as quota: one live exit leaves no parent for a child", async () => {
  const changes: FakeChange[] = [
    { kind: "changed", ip: EXIT_A },
    { kind: "limit" },
  ];
  await withRelay({ changes, tunnelHosts: TUNNELS }, async (relay) => {
    const session = await connect(relay);
    const pool = makePool(relay, session, {
      target: 3,
      refillBelow: 3,
      max: 4,
      depth: POOL_DEPTH,
      openSession: childSessions(relay),
    });
    try {
      pool.start();
      const filled = await waitFor(pool, (seen) => seen.ready === 1);

      assert.equal(relay.stats().changeRequests, 1, "one live exit, one change");
      assert.equal(filled.buckets.length, 1, "only the root bucket exists");
      assert.equal(filled.buckets[0].depth, 0);
      assert.equal(
        filled.buckets[0].clientIpHash,
        bucketId(EMAIL, "203.0.113.9"),
        "the root is the runner's address",
      );
      assert.equal(filled.buckets[0].used, 3, "the root keeps the account's own usage");
      assert.ok(filled.total <= 1 && filled.ready <= 1, "depth is a budget, not concurrency");

      // The exit dies on its second strike, so the session must re-change. The
      // root's last change is refused, and with no ready exit there is no parent
      // to open a child through: the pool must say "quota spent", not invent a bucket.
      const lease = await pool.acquire();
      await pool.release(lease.exitId, "failed");
      await pool.release(lease.exitId, "failed");
      const parked = await waitFor(pool, (seen) => seen.parked);
      assert.equal(parked.parkedFor, "quota");
      assert.equal(parked.buckets.length, 1, "no child bucket was opened through a dead port");
      assert.equal(relay.stats().changeRequests, 2);
    } finally {
      await pool.close();
      session.stop();
    }
  });
});

test("a configured depth is reported but one live exit cannot spend it", async () => {
  const changes: FakeChange[] = [{ kind: "limit" }];
  await withRelay({ changes, tunnelHosts: TUNNELS }, async (relay) => {
    const session = await connect(relay);
    const pool = makePool(relay, session, {
      target: 3,
      refillBelow: 3,
      max: 4,
      depth: 2,
      openSession: childSessions(relay),
    });
    try {
      pool.start();
      const parked = await waitFor(pool, (seen) => seen.parked);
      assert.equal(parked.depth, 2, "the depth budget is still reported");
      assert.equal(parked.parkedFor, "quota", "a spent root with no child reachable is quota, not silence");
      assert.deepEqual(parked.buckets.map((bucket) => bucket.depth), [0], "the root alone");
      assert.equal(relay.stats().changeRequests, 1, "a refusal at the root spends nothing more");

      await assert.rejects(pool.acquire({ waitMs: 300 }), (error: unknown) => {
        assert.ok(error instanceof PoolUnavailableError);
        assert.equal(error.reason, "quota-spent", "depth exhaustion is not a supply failure");
        return true;
      });
      assert.ok(pool.snapshot().total <= 1, "and nothing was opened behind the depth");
    } finally {
      await pool.close();
      session.stop();
    }
  });
});

test("a silent session is reconnected, and health says reconnect rather than no US exit", async () => {
  const silenceReason = "relay-silent";
  const changes: FakeChange[] = [{ kind: "changed", ip: EXIT_A }, { kind: "silent" }, { kind: "changed", ip: EXIT_B }];
  await withRelay({ changes, tunnelHosts: TUNNELS }, async (relay) => {
    const session = await connect(relay);
    const pool = makePool(relay, session, {
      target: 2,
      refillBelow: 2,
      max: 4,
      depth: POOL_DEPTH,
      openSession: childSessions(relay),
      changeTimeoutMs: 150,
    });
    try {
      pool.start();
      await waitFor(pool, (seen) => seen.ready === 1);
      assert.equal(relay.stats().changeRequests, 1, "one live exit from the first change");

      // Force the second change: the exit dies on its second strike, so the session
      // must re-change, and that change is the one the relay answers with silence.
      const lease = await pool.acquire();
      await pool.release(lease.exitId, "failed");
      await pool.release(lease.exitId, "failed");
      const healed = await waitFor(pool, (seen) => seen.ready === 1 && seen.reconnects === 1);
      const stats = relay.stats();
      assert.equal(stats.controlConnections, 2, "the silent session was closed and replaced");
      assert.equal(stats.loginAttempts, 2);
      assert.equal(healed.reconnects, 1);
      assert.equal(healed.lastReconnect?.reason, silenceReason);
      assert.equal(healed.lastReconnect?.depth, 0);
      assert.equal(healed.lastError, null, "a reconnect that worked is not an error");
      assert.equal(relay.stats().changeRequests, 3, "the retry after the reconnect succeeded");
      assert.equal(healed.exits[0].ip, EXIT_B, "the replacement change named a fresh exit");

      const health = buildHealth({
        state: "connected",
        snapshot: session.snapshot(),
        bucketId: healed.buckets[0].clientIpHash,
        lastError: healed.lastError,
        pool: pool.health(),
      });
      assert.equal(health.reconnects, 1, "health reports the reconnect");
      assert.notEqual(health.lastError?.reason, "no-us-exit", "silence is never a supply failure");
    } finally {
      await pool.close();
      session.stop();
    }
  });

  // The other side of the assertion: thin supply really does say `no-us-exit`,
  // so the two reasons are distinct on the wire, not just in wording.
  await withRelay({ changes: [{ kind: "not-available" }] }, async (relay) => {
    const session = await connect(relay);
    const pool = makePool(relay, session, { target: 2, refillBelow: 2, depth: 0 });
    try {
      pool.start();
      await assert.rejects(pool.acquire({ waitMs: 400 }), (error: unknown) => {
        assert.ok(error instanceof PoolUnavailableError);
        assert.equal(error.reason, "no-us-exit");
        assert.notEqual(error.reason, silenceReason);
        return true;
      });
      assert.equal(pool.snapshot().reconnects, 0);
    } finally {
      await pool.close();
      session.stop();
    }
  });
});

test("a session sends at most five changes in a row, then waits out the cooldown", async () => {
  assert.equal(POOL_PACE_BURST, 5);
  assert.equal(POOL_SILENCE_MS, 20_000);

  await withRelay({ changes: distinctChanges(12) }, async (relay) => {
    const session = await connect(relay);
    const cooldown = 400;
    const pool = makePool(relay, session, {
      target: 5,
      refillBelow: 5,
      max: 8,
      depth: 0,
      paceCooldownMs: cooldown,
    });
    try {
      pool.start();
      await waitFor(pool, (seen) => seen.ready === 1);
      assert.equal(relay.stats().changeRequests, 1, "the fill spends the first change");

      // Each death (a second failed strike) retires the exit and spends one change
      // on its replacement, so four deaths reach the burst's fifth change.
      for (let index = 0; index < 4; index += 1) {
        const lease = await pool.acquire();
        await pool.release(lease.exitId, "failed");
        await pool.release(lease.exitId, "failed");
        await waitFor(pool, (seen) => seen.ready === 1);
      }
      assert.equal(relay.stats().changeRequests, POOL_PACE_BURST, "five changes in a row");

      const lease = await pool.acquire();
      const startedWaiting = Date.now();
      await pool.release(lease.exitId, "failed");
      await pool.release(lease.exitId, "failed");
      await pause(150);
      assert.equal(
        relay.stats().changeRequests,
        5,
        "the sixth change waits instead of bursting",
      );

      const refilled = await waitFor(pool, (seen) => seen.ready === 1, 6_000);
      const waited = Date.now() - startedWaiting;
      assert.equal(relay.stats().changeRequests, 6, "one replacement after the cooldown");
      assert.ok(waited >= cooldown * 0.75, `the sixth change came after the cooldown (${waited} ms)`);
      assert.equal(refilled.total, 1);
    } finally {
      await pool.close();
      session.stop();
    }
  });
});

test("the one live exit carries its payload and the relay reports its own address", async () => {
  const changes: FakeChange[] = [{ kind: "changed", ip: EXIT_A }];
  await withRelay({ changes, tunnelHosts: TUNNELS }, async (relay) => {
    const session = await connect(relay);
    const pool = makePool(relay, session, {
      target: 3,
      refillBelow: 3,
      max: 4,
      depth: POOL_DEPTH,
      openSession: childSessions(relay),
    });
    try {
      pool.start();
      const filled = await waitFor(pool, (seen) => seen.ready === 1);
      assert.equal(relay.stats().changeRequests, 1);

      const exit = filled.exits[0];
      assert.ok(exit, "the one live exit is served");
      assert.equal(await addressSeenBy(exit.localPort), EXIT_A, "the request left from the exit");

      const stats = relay.stats();
      assert.equal(stats.addressEchoRequests, 1);
      assert.ok(
        stats.tunnelTargets.some(
          (target) => target.host === "echo.example.test" && target.port === 80,
        ),
        "the request carried its own destination through the exit",
      );
      assert.equal(filled.buckets.length, 1, "one live exit means one bucket, no nested hop");
    } finally {
      await pool.close();
      session.stop();
    }
  });
});

test("a reset restores the exhausted root bucket without a restart", async () => {
  const changes: FakeChange[] = [
    { kind: "changed", ip: EXIT_A },
    { kind: "limit" },
    { kind: "changed", ip: EXIT_B },
  ];
  await withRelay({ changes }, async (relay) => {
    const session = await connect(relay);
    const pool = makePool(relay, session, {
      target: 1,
      refillBelow: 1,
      max: 2,
      depth: 0,
    });
    try {
      pool.start();
      await waitFor(pool, (seen) => seen.ready === 1);

      const lease = await pool.acquire();
      await pool.release(lease.exitId, "failed");
      await pool.release(lease.exitId, "failed");
      await waitFor(pool, (seen) => seen.lastError !== null && seen.ready === 0);
      assert.equal(relay.stats().changeRequests, 2, "the root's last change was refused");

      await assert.rejects(pool.acquire({ waitMs: 300 }), (error: unknown) => {
        assert.ok(error instanceof PoolUnavailableError);
        assert.equal(error.reason, "quota-spent");
        return true;
      });

      relay.pushReset("2026-11-27T08:26:00-05:00", 0);
      const restored = await waitFor(pool, (seen) => seen.ready === 1 && seen.lastError === null);
      assert.equal(restored.buckets[0].used, 0, "the reset's own usage is reported");
      assert.equal(restored.buckets[0].resetAt, "2026-11-27T13:26:00.000Z");

      const again = await pool.acquire();
      assert.equal(again.ip, EXIT_B, "refills resumed on the restored root bucket");
      assert.equal(relay.stats().changeRequests, 3);
      await pool.release(again.exitId, "good");
    } finally {
      await pool.close();
      session.stop();
    }
  });
});

test("five sessions hold five ready exits, and each answers through its own port", async () => {
  // Driven by the variables the runner dispatches, not by literal options: the
  // workflow maps the saved target to `TUXLER_POOL_TARGET` *and* to
  // `TUXLER_POOL_SESSIONS` (ticket 23), so this is the pool-only run's own
  // configuration. Five exits are five sessions of one live exit each.
  const runner = poolConfigFromEnv({
    TUXLER_POOL_TARGET: "5",
    TUXLER_POOL_SESSIONS: "5",
    TUXLER_POOL_DEPTH: "3",
  });
  await withRelay({ changes: distinctChanges(14), tunnelHosts: TUNNELS }, async (relay) => {
    const session = await connect(relay);
    const links: BucketLink[] = [];
    const pool = makePool(relay, session, {
      target: runner.target,
      sessions: runner.sessions,
      depth: runner.depth,
      openSession: childSessions(relay, links),
    });
    try {
      pool.start();
      const filled = await waitFor(pool, (seen) => seen.ready === 5, 15_000);

      assert.equal(filled.liveExitLimit, 5, "the session count is the live-exit limit");
      assert.equal(filled.target, 5, "the requested five is held as five");
      assert.equal(filled.max, 5, "the maximum is bounded by the session count, not by one");
      assert.equal(filled.refillBelow, 3, "the refill threshold follows the same bound");
      assert.equal(filled.total, 5, "five sessions, five exits, no sixth port on any session");
      assert.equal(filled.buckets.length, 5, "the root plus one bucket per further exit");
      assert.equal(links.length, 4, "each further exit came from a session of its own");
      assert.equal(
        relay.stats().changeRequests,
        5,
        "one change per session — the five-for-five the probe measured",
      );

      for (const exit of filled.exits) {
        assert.equal(
          await addressSeenBy(exit.localPort, 500),
          exit.ip,
          `${exit.exitId} answered a real request as itself`,
        );
      }

      const health = buildHealth({
        state: "connected",
        snapshot: session.snapshot(),
        bucketId: null,
        lastError: null,
        pool: pool.health(),
      });
      assert.equal(health.liveExitLimit, 5, "health carries the session count as well");
      assert.equal(health.pool.length, 5);
      assert.equal(health.ready, true);
    } finally {
      await pool.close();
      session.stop();
    }
  });
});

test("a child session opens while the pool is short, not only when every bucket is spent", async () => {
  await withRelay({ changes: distinctChanges(6), tunnelHosts: TUNNELS }, async (relay) => {
    const session = await connect(relay);
    const links: BucketLink[] = [];
    const pool = makePool(relay, session, {
      target: 2,
      sessions: 2,
      depth: POOL_DEPTH,
      openSession: childSessions(relay, links),
    });
    try {
      pool.start();
      const filled = await waitFor(pool, (seen) => seen.ready === 2);
      assert.equal(links.length, 1, "the short pool dialled a second session");
      assert.equal(relay.stats().changeRequests, 2, "one change in each session");
      assert.equal(filled.buckets.length, 2);
      for (const bucket of filled.buckets) {
        assert.ok(
          (bucket.remaining ?? 0) > 0,
          "the child opened while the tree still had budget, not after exhaustion",
        );
      }
    } finally {
      await pool.close();
      session.stop();
    }
  });
});

test("a parent exit is never leased, even when every child exit is taken", async () => {
  await withRelay({ changes: distinctChanges(14), tunnelHosts: TUNNELS }, async (relay) => {
    const session = await connect(relay);
    const links: BucketLink[] = [];
    const pool = makePool(relay, session, {
      target: 5,
      sessions: 5,
      depth: POOL_DEPTH,
      acquireWaitMs: 250,
      openSession: childSessions(relay, links),
    });
    try {
      pool.start();
      const filled = await waitFor(pool, (seen) => seen.ready === 5, 15_000);
      const parent = filled.exits.find((exit) => exit.ip === links[0]!.exitIp);
      assert.ok(parent, "the exit the child sessions dial through is named in the pool");

      const leased = new Set<string>();
      for (let click = 0; click < 4; click += 1) {
        const lease = await pool.acquire();
        assert.notEqual(lease.exitId, parent.exitId, "a Click is never handed the parent exit");
        leased.add(lease.exitId);
      }
      assert.equal(leased.size, 4, "four Clicks, four different child exits");
      assert.equal(pool.snapshot().ready, 1, "only the parent is left, and it is not supply");

      await assert.rejects(pool.acquire({ waitMs: 200 }), (error: unknown) => {
        assert.ok(error instanceof PoolUnavailableError);
        assert.equal(error.reason, "not-ready", "a parent exit is never leased, so the wait fails");
        return true;
      });
      assert.equal(relay.stats().changeRequests, 5, "no lease spent a change");
    } finally {
      await pool.close();
      session.stop();
    }
  });
});

test("releasing a child exit leaves its parent alive and ready", async () => {
  await withRelay({ changes: distinctChanges(6), tunnelHosts: TUNNELS }, async (relay) => {
    const session = await connect(relay);
    const links: BucketLink[] = [];
    const pool = makePool(relay, session, {
      target: 2,
      sessions: 2,
      depth: POOL_DEPTH,
      openSession: childSessions(relay, links),
    });
    try {
      pool.start();
      const filled = await waitFor(pool, (seen) => seen.ready === 2);
      const parent = filled.exits.find((exit) => exit.ip === links[0]!.exitIp);
      assert.ok(parent);

      const lease = await pool.acquire();
      assert.notEqual(lease.exitId, parent.exitId, "the Click took the child, not the link");
      await pool.release(lease.exitId, "good");

      const after = pool.snapshot();
      const alive = after.exits.find((exit) => exit.exitId === parent.exitId);
      assert.ok(alive, "the parent survives the child's release");
      assert.equal(alive.status, "ready");
      assert.equal(after.buckets.length, 2, "the child session behind it is still up");
      assert.equal(
        await addressSeenBy(parent.localPort, 500),
        parent.ip,
        "the parent still answers a real request through its own port",
      );

      const again = await pool.acquire();
      assert.equal(again.exitId, lease.exitId, "the released child came back, warm");
      await pool.release(again.exitId, "good");
      assert.equal(relay.stats().changeRequests, 2, "neither release spent a change");
    } finally {
      await pool.close();
      session.stop();
    }
  });
});

test("the no-progress park still fires with five sessions", async () => {
  await withRelay({ changes: [{ kind: "not-available" }], tunnelHosts: TUNNELS }, async (relay) => {
    const session = await connect(relay);
    const pool = makePool(relay, session, {
      target: 5,
      sessions: 5,
      depth: POOL_DEPTH,
      noProgressRefills: POOL_NO_PROGRESS_REFILLS,
      retryDelayMs: 10,
      paceCooldownMs: 10,
      openSession: childSessions(relay),
    });
    try {
      pool.start();
      const parked = await waitFor(pool, (seen) => seen.parked, 10_000);
      assert.equal(parked.ready, 0);
      assert.equal(parked.parked, true, "five sessions must still park rather than spin");
      assert.equal(parked.parkedFor, "hard");
      assert.equal(
        parked.refills,
        POOL_NO_PROGRESS_REFILLS,
        "the valve stops at its own threshold",
      );
      assert.equal(
        relay.stats().changeRequests,
        POOL_NO_PROGRESS_REFILLS,
        "five sessions do not multiply the spend",
      );
      assert.equal(parked.lastError?.reason, "not-available", "the park names the refusal");
      assert.match(parked.lastError?.message ?? "", /no exit was accepted in 8 refill\(s\) in a row/);
    } finally {
      await pool.close();
      session.stop();
    }
  });
});

test("trimming keeps the last link of a live bucket", async () => {
  await withRelay({ changes: distinctChanges(8), tunnelHosts: TUNNELS }, async (relay) => {
    const session = await connect(relay);
    const links: BucketLink[] = [];
    const pool = makePool(relay, session, {
      target: 2,
      sessions: 3,
      depth: POOL_DEPTH,
      openSession: childSessions(relay, links),
    });
    try {
      pool.start();
      await waitFor(pool, (seen) => seen.ready === 2);

      // A lease drops the pool below its refill threshold, so the next refill grows
      // past the target and trimming has something to close.
      const lease = await pool.acquire();
      const grown = await waitFor(pool, (seen) => seen.total === 3);
      assert.equal(relay.stats().changeRequests, 3, "the third session paid for the third exit");
      const parent = grown.exits.find((exit) => exit.ip === links[0]!.exitIp);
      assert.ok(parent, "the root's exit carries the child sessions");

      await pool.release(lease.exitId, "good");
      const trimmed = await waitFor(pool, (seen) => seen.total === 2, 2_000);
      assert.ok(
        trimmed.exits.some((exit) => exit.exitId === parent.exitId),
        "trimming never drops the last link of a live bucket",
      );
      assert.equal(
        await addressSeenBy(parent.localPort, 500),
        parent.ip,
        "the parent's port still answers after the trim",
      );
      assert.equal(trimmed.buckets.length, 3, "every child session behind it is still up");
    } finally {
      await pool.close();
      session.stop();
    }
  });
});
