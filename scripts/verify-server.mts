/**
 * Verification run against the self-hosted Node server.
 *
 *   npm run verify:server
 *
 * Starts the Node server on a free loopback port with a fresh temporary SQLite
 * data folder, waits for `/health`, then runs the unchanged
 * `scripts/edge-check.mts` suite against it. The server process and its SQLite
 * files are removed on every exit path, including Ctrl-C.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  cleanInheritedEnv,
  requestJson,
  startNodeServerProcess,
  tail,
  waitForExit,
  type RunningServer,
} from "./lib/node-server-harness.mts";

/* --- configuration ------------------------------------------------------- */

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const serverEntry = path.join(root, "src/node/main.ts");
const edgeCheckPath = path.join(root, "scripts/edge-check.mts");
const token = "dev-token";
const leaseSecret = "dev-lease-secret";
const ticketSecret = "dev-ticket-secret";
const consumerToken = "dev-consumer-token";
const healthTimeoutMs = 30_000;

/* --- run state ----------------------------------------------------------- */

let server: RunningServer | null = null;
let edgeCheck: ChildProcess | null = null;
let dataDir: string | null = null;
let shuttingDown = false;
let cleanedUp = false;

/* --- server -------------------------------------------------------------- */

async function startServer(): Promise<string> {
  if (!existsSync(path.join(root, "web/dist/index.html"))) {
    throw new Error("web/dist is missing; run `npm run web:build` first");
  }
  dataDir = await mkdtemp(path.join(os.tmpdir(), "tuxpool-verify-server-"));
  const running = await startNodeServerProcess({
    root,
    serverEntry,
    dataDir,
    label: "Node server",
    healthTimeoutMs,
    healthIntervalMs: 200,
    env: {
      POOL_TOKEN: token,
      LEASE_SECRET: leaseSecret,
      TICKET_SECRET: ticketSecret,
      CONSUMER_TOKEN: consumerToken,
      GITHUB_REPO: "cipherlogs/tuxpool",
      TUXPOOL_SLOT_LAUNCHER: "github",
      POOL_DEADLINE_SCALE: "0.02",
    },
    onSpawn: (started) => {
      server = started;
    },
  });
  return running.base;
}

async function stopServer(): Promise<void> {
  await server?.stop();
}

/* --- fresh pool check ---------------------------------------------------- */

async function assertFreshPool(base: string): Promise<void> {
  const snapshot = await requestJson<{
    schema: number;
    config: {
      slots: string[];
      defaults: {
        autoSpawnEnabled: boolean;
        maxTotalSlots: number;
        vpnTunnelCap: number;
      };
    };
    effectiveDefaults?: Record<string, { value: unknown; source: string }>;
    slots: Array<{ slot: string; desired: string }>;
  }>(base, "/v1/snapshot", { token });
  assert.equal(snapshot.schema, 10, "snapshot schema stays 10");
  assert.deepEqual(snapshot.config.slots, ["slot-0"], "one declared Slot slot-0");
  assert.equal(snapshot.config.defaults.autoSpawnEnabled, false, "auto-spawn disabled");
  assert.equal(snapshot.config.defaults.maxTotalSlots, 1, "maximum total Slots one");
  assert.equal(snapshot.config.defaults.vpnTunnelCap, 32, "VPN tunnel cap 32");
  assert.deepEqual(
    snapshot.effectiveDefaults,
    {
      autoSpawnEnabled: { value: false, source: "config" },
      maxTotalSlots: { value: 1, source: "config" },
      vpnTunnelCap: { value: 32, source: "config" },
    },
    "fresh provenance names the seeded config",
  );
  const slot = snapshot.slots.find((entry) => entry.slot === "slot-0");
  assert.equal(slot?.desired, "running", "slot-0 is desired running");

  if (dataDir !== null) {
    const files = await readdir(dataDir);
    assert.ok(
      files.every(name => name.startsWith("tuxpool.sqlite")),
      `the data folder holds only SQLite files: ${files.join(", ")}`,
    );
  }
  console.log("  ok  fresh SQLite snapshot defaults, provenance and data folder");
}

/* --- edge check ---------------------------------------------------------- */

function runEdgeCheck(base: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        edgeCheckPath,
        "--url",
        base,
        "--token",
        token,
        "--lease-secret",
        leaseSecret,
        "--consumer-token",
        consumerToken,
      ],
      { cwd: root, stdio: "inherit", env: cleanInheritedEnv() },
    );
    edgeCheck = child;
    child.on("error", reject);
    child.on("close", code => {
      edgeCheck = null;
      resolve(code ?? 1);
    });
  });
}

/* --- cleanup ------------------------------------------------------------- */

async function cleanup(): Promise<void> {
  if (cleanedUp) return;
  cleanedUp = true;

  const checking = edgeCheck;
  if (
    checking !== null &&
    checking.exitCode === null &&
    checking.signalCode === null
  ) {
    checking.kill("SIGINT");
    await waitForExit(checking, 5_000);
  }

  await stopServer();

  if (dataDir !== null) {
    await rm(dataDir, { recursive: true, force: true });
    dataDir = null;
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    console.error(`\nserver verification interrupted (${signal}); cleaning up…`);
    void cleanup()
      .catch(error => console.error(`cleanup: ${(error as Error).message}`))
      .then(() => process.exit(1));
  });
}

/* --- main ---------------------------------------------------------------- */

async function main(): Promise<void> {
  try {
    const base = await startServer();
    console.log(`server verification: ${base}`);
    await assertFreshPool(base);

    const code = await runEdgeCheck(base);
    if (code !== 0) throw new Error(`edge check exited ${code}`);
    console.log("\nserver verification passed");
  } finally {
    await cleanup();
  }
}

main()
  .then(() => {
    process.exitCode = 0;
  })
  .catch(error => {
    console.error(`\nserver verification failed: ${(error as Error).message}`);
    if (server !== null && server.log().trim() !== "") {
      console.error(`\nserver log tail:\n${tail(server.log())}`);
    }
    process.exitCode = 1;
  });
