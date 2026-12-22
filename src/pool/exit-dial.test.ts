/**
 * Reading one live exit out of the pool and judging what its tunnel echoed.
 *
 * The live spike is run by hand (`npm run probe:exit-dial`); what a test can
 * prove without the internet is the two decisions the spike rests on: which exit
 * is dialable and in what lineage, and whether an echoed address is evidence that
 * the tunnel egressed from that exit rather than from this machine. The no-live
 * path is also driven end to end against a local snapshot, so "exits non-zero
 * with a named reason" is executable instead of a reading of the source.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { judgeEcho, selectDialableExit } from "./exit-dial.ts";
import { SNAPSHOT_SCHEMA } from "./protocol.ts";

const SCRIPT = fileURLToPath(new URL("../../scripts/probe-exit-dial.mts", import.meta.url));
const TOKEN = "test-pool-token";

/** A snapshot as the pool returns it, trimmed to the fields the probe reads. */
function snapshot(exits: unknown[]): unknown {
  return {
    version: 1,
    schema: SNAPSHOT_SCHEMA,
    now: 1_000,
    exits,
    slots: [],
    counts: { exits: exits.length, uniqueIps: 0, leasable: 0, demand: 0, slots: 0, connectedSlots: 0, leased: 0, leaseErrors: 0, duplicatesRemoved: 0, leasesIssued: 0, leasesExpiredWhileHeld: 0, leasesEndedByDemandReduction: 0, leasesEndedByLoss: 0, leasesReleased: 0 },
    commands: [],
    config: { slots: [], defaults: { country: "any", roots: 1, branch: 1, holdMinutes: 1, maxCycles: 1 }, updatedAt: 0 },
    proxyHealth: { counts: { knownGood: 0, cooling: 0, untested: 0 }, total: 0, records: [] },
    repo: "",
  };
}

function liveChild(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ip: "203.0.113.10",
    relayHost: "server7.ipsharkk.com",
    port: 41_000,
    depth: 1,
    live: true,
    via: [{ relayHost: "server1.ipsharkk.com", port: 40_000, ip: "198.51.100.1" }],
    country: "United States",
    city: "Dallas",
    slot: "slot-0",
    bucket: "192.0.2.9",
    firstSeen: 1,
    lastSeen: 2,
    ...over,
  };
}

test("a live exit with relay host, port and via is selected with a root-first lineage", () => {
  const selection = selectDialableExit(snapshot([liveChild()]));
  assert.equal(selection.kind, "selected");
  if (selection.kind !== "selected") return;
  assert.equal(selection.exit.ip, "203.0.113.10");
  assert.equal(selection.exit.relayHost, "server7.ipsharkk.com");
  assert.deepEqual(selection.exit.hops, [
    { host: "server1.ipsharkk.com", port: 40_000 },
    { host: "server7.ipsharkk.com", port: 41_000 },
  ]);
});

test("a deeper via chain stays root first and ends at the exit's own port", () => {
  const selection = selectDialableExit(
    snapshot([
      liveChild({
        via: [
          { relayHost: "server1.ipsharkk.com", port: 40_000, ip: "198.51.100.1" },
          { relayHost: "server4.ipsharkk.com", port: 40_500, ip: "198.51.100.2" },
        ],
      }),
    ]),
  );
  assert.equal(selection.kind, "selected");
  if (selection.kind !== "selected") return;
  assert.deepEqual(selection.exit.hops, [
    { host: "server1.ipsharkk.com", port: 40_000 },
    { host: "server4.ipsharkk.com", port: 40_500 },
    { host: "server7.ipsharkk.com", port: 41_000 },
  ]);
});

test("the shortest via chain wins so the probe does not depend on a long lineage", () => {
  const selection = selectDialableExit(
    snapshot([
      liveChild({ ip: "203.0.113.20", port: 42_000, via: [
        { relayHost: "server1.ipsharkk.com", port: 40_000, ip: "198.51.100.1" },
        { relayHost: "server4.ipsharkk.com", port: 40_500, ip: "198.51.100.2" },
      ] }),
      liveChild({ ip: "203.0.113.30", port: 43_000 }),
    ]),
  );
  assert.equal(selection.kind, "selected");
  if (selection.kind !== "selected") return;
  assert.equal(selection.exit.ip, "203.0.113.30");
});

test("an empty pool is a named no-live-exit, not a selection", () => {
  const selection = selectDialableExit(snapshot([]));
  assert.deepEqual(selection, { kind: "none", reason: "no-live-exit: the snapshot holds no exits" });
});

test("exits that are all stale are a named no-live-exit", () => {
  const selection = selectDialableExit(snapshot([liveChild({ live: false })]));
  assert.deepEqual(selection, { kind: "none", reason: "no-live-exit: 1 exit(s), none live" });
});

test("a live root without a via chain is not dialable as a child path", () => {
  const selection = selectDialableExit(snapshot([liveChild({ via: [], depth: 0 })]));
  assert.deepEqual(selection, {
    kind: "none",
    reason: "no-live-exit: 1 live exit(s), none carries a relay host, port and via chain",
  });
});

test("a live exit with no relay host is not dialable", () => {
  const selection = selectDialableExit(snapshot([liveChild({ relayHost: null })]));
  assert.equal(selection.kind, "none");
});

test("a malformed snapshot is refused by name", () => {
  assert.deepEqual(selectDialableExit(null), {
    kind: "none",
    reason: "snapshot-invalid: the pool did not return a snapshot object",
  });
  assert.deepEqual(selectDialableExit({}), {
    kind: "none",
    reason: "snapshot-invalid: snapshot.exits is not an array",
  });
});

test("an echo equal to the exit is a pass only when it is not this machine", () => {
  assert.deepEqual(
    judgeEcho({ echoedIp: "203.0.113.10", exitIp: "203.0.113.10", laptopIp: "160.179.231.254" }),
    { passed: true, reason: null },
  );
  assert.deepEqual(
    judgeEcho({ echoedIp: "160.179.231.254", exitIp: "160.179.231.254", laptopIp: "160.179.231.254" }),
    { passed: false, reason: "own-address: the endpoint saw this machine's address 160.179.231.254" },
  );
  assert.deepEqual(
    judgeEcho({ echoedIp: "198.51.100.9", exitIp: "203.0.113.10", laptopIp: "160.179.231.254" }),
    {
      passed: false,
      reason: "wrong-exit: the endpoint saw 198.51.100.9, expected the exit 203.0.113.10",
    },
  );
  assert.deepEqual(
    judgeEcho({ echoedIp: null, exitIp: "203.0.113.10", laptopIp: "160.179.231.254" }),
    { passed: false, reason: "no-address: the endpoint did not echo an address" },
  );
});

interface FakePool {
  url: string;
  requests: Array<string | undefined>;
  close(): Promise<void>;
}

async function fakePool(snapshotBody: unknown): Promise<FakePool> {
  const requests: Array<string | undefined> = [];
  const server = createServer((request, response) => {
    requests.push(request.headers.authorization);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(snapshotBody));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

interface ProbeRun {
  status: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
}

/**
 * Spawn asynchronously: the fake pool is an in-process server, and a blocking
 * spawn would starve the event loop that has to answer it.
 */
function runProbe(env: Record<string, string>): Promise<ProbeRun> {
  const child = spawn(process.execPath, ["--import", "tsx", SCRIPT], {
    env: { ...process.env, ...env },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
  return new Promise((resolve) => {
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr });
    });
  });
}

test("the script exits non-zero with a named reason when no exit is live", async () => {
  const pool = await fakePool(snapshot([]));
  try {
    const result = await runProbe({
      TUXPOOL_POOL_URL: pool.url,
      TUXPOOL_POOL_TOKEN: TOKEN,
    });
    assert.equal(result.signal, null, "the probe must finish instead of being killed");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /no-live-exit: the snapshot holds no exits/);
    assert.deepEqual(pool.requests, [`Bearer ${TOKEN}`]);
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, new RegExp(TOKEN));
  } finally {
    await pool.close();
  }
});

test("the script refuses a malformed snapshot instead of dialling nothing", async () => {
  const pool = await fakePool({ exits: "not-an-array" });
  try {
    const result = await runProbe({
      TUXPOOL_POOL_URL: pool.url,
      TUXPOOL_POOL_TOKEN: TOKEN,
    });
    assert.equal(result.signal, null);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /snapshot-invalid: snapshot\.exits is not an array/);
  } finally {
    await pool.close();
  }
});
