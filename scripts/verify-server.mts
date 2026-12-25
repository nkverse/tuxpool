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
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/* --- configuration ------------------------------------------------------- */

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const serverEntry = path.join(root, "src/node/main.ts");
const edgeCheckPath = path.join(root, "scripts/edge-check.mts");
const token = "dev-token";
const leaseSecret = "dev-lease-secret";
const ticketSecret = "dev-ticket-secret";
const consumerToken = "dev-consumer-token";
const healthTimeoutMs = 30_000;
const logLimit = 200_000;

/* --- run state ----------------------------------------------------------- */

let server: ChildProcess | null = null;
let edgeCheck: ChildProcess | null = null;
let dataDir: string | null = null;
let serverLog = "";
let shuttingDown = false;
let cleanedUp = false;

/* --- small utilities ----------------------------------------------------- */

const delay = (ms: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, ms));

function tail(value: string, max = 4_000): string {
  const text = value.trim();
  return text.length <= max ? text : `…${text.slice(-max)}`;
}

function appendLog(chunk: unknown): void {
  serverLog += String(chunk);
  if (serverLog.length > logLimit) serverLog = serverLog.slice(-logLimit);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        probe.close(() => reject(new Error("could not allocate a port")));
        return;
      }
      const port = address.port;
      probe.close(error => (error ? reject(error) : resolve(port)));
    });
  });
}

function waitForExit(child: ChildProcess, ms: number): Promise<boolean> {
  return new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }
    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.removeListener("exit", onExit);
      resolve(false);
    }, ms);
    child.once("exit", onExit);
  });
}

/* --- server -------------------------------------------------------------- */

async function startServer(): Promise<string> {
  if (!existsSync(path.join(root, "web/dist/index.html"))) {
    throw new Error("web/dist is missing; run `npm run web:build` first");
  }
  const port = await freePort();
  dataDir = await mkdtemp(path.join(os.tmpdir(), "tuxpool-verify-server-"));
  const base = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, ["--import", "tsx", serverEntry], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      TUXPOOL_BIND_HOST: "127.0.0.1",
      TUXPOOL_BIND_PORT: String(port),
      TUXPOOL_DATA_DIR: dataDir,
      POOL_TOKEN: token,
      LEASE_SECRET: leaseSecret,
      TICKET_SECRET: ticketSecret,
      CONSUMER_TOKEN: consumerToken,
      GITHUB_REPO: "nkverse/tuxpool",
      TUXPOOL_SLOT_LAUNCHER: "github",
      POOL_DEADLINE_SCALE: "0.02",
    },
  });
  server = child;
  child.stdout?.on("data", appendLog);
  child.stderr?.on("data", appendLog);
  const spawnErrors: Error[] = [];
  child.on("error", error => {
    spawnErrors.push(error);
    appendLog(`\n${error.message}`);
  });

  const deadline = Date.now() + healthTimeoutMs;
  while (Date.now() < deadline) {
    const spawnFailure = spawnErrors[0];
    if (spawnFailure !== undefined) {
      throw new Error(`could not start Node server: ${spawnFailure.message}`);
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Node server exited (${child.exitCode ?? child.signalCode}) before becoming healthy`,
      );
    }
    try {
      const response = await fetch(`${base}/health`, {
        signal: AbortSignal.timeout(1_500),
      });
      const health = (await response.json()) as { ok?: unknown };
      if (response.ok && health.ok === true) return base;
    } catch {
      // Not up yet.
    }
    await delay(200);
  }
  throw new Error(`Node server did not become healthy at ${base}`);
}

async function stopServer(): Promise<void> {
  const child = server;
  if (child === null || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  child.kill("SIGINT");
  if (await waitForExit(child, 20_000)) return;
  child.kill("SIGTERM");
  if (await waitForExit(child, 5_000)) return;
  child.kill("SIGKILL");
  await waitForExit(child, 5_000);
}

/* --- fresh pool check ---------------------------------------------------- */

async function assertFreshPool(base: string): Promise<void> {
  const response = await fetch(`${base}/v1/snapshot`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200, "fresh snapshot answered");
  const snapshot = (await response.json()) as {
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
  };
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
      { cwd: root, stdio: "inherit", env: process.env },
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
    if (serverLog.trim() !== "") {
      console.error(`\nserver log tail:\n${tail(serverLog)}`);
    }
    process.exitCode = 1;
  });
