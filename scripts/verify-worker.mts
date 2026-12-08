/**
 * Verification run against a throwaway local worker.
 *
 *   npm run verify:worker
 *
 * Starts `wrangler dev` on free ports with a fresh persist directory, waits for
 * `/health`, then runs `scripts/edge-check.mts` against it. The worker and its
 * persist directory are removed on every exit path, including Ctrl-C. This is
 * the whole sequence CI runs, so nobody has to rebuild it by hand.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/* --- configuration ------------------------------------------------------- */

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const wranglerPath = path.join(root, "node_modules/.bin/wrangler");
const edgeCheckPath = path.join(root, "scripts/edge-check.mts");
const token = "dev-token";
const leaseSecret = "dev-lease-secret";
const ticketSecret = "dev-ticket-secret";
const consumerToken = "dev-consumer-token";
const healthTimeoutMs = 90_000;
const logLimit = 200_000;

/* --- run state ----------------------------------------------------------- */

let wrangler: ChildProcess | null = null;
let edgeCheck: ChildProcess | null = null;
let persistDir: string | null = null;
let wranglerLog = "";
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
  wranglerLog += String(chunk);
  // A chatty worker must not grow the log without bound while it is polled.
  if (wranglerLog.length > logLimit) wranglerLog = wranglerLog.slice(-logLimit);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close(() => reject(new Error("could not allocate a port")));
        return;
      }
      const port = address.port;
      server.close(error => (error ? reject(error) : resolve(port)));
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

/* --- worker -------------------------------------------------------------- */

async function startWorker(): Promise<string> {
  if (!existsSync(path.join(root, "web/dist/index.html"))) {
    throw new Error("web/dist is missing; run `npm run web:build` first");
  }
  const port = await freePort();
  const inspectorPort = await freePort();
  persistDir = await mkdtemp(path.join(os.tmpdir(), "tuxpool-verify-worker-"));
  const base = `http://127.0.0.1:${port}`;

  const child = spawn(
    wranglerPath,
    [
      "dev",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--local",
      "--persist-to",
      persistDir,
      "--inspector-port",
      String(inspectorPort),
      "--var",
      `POOL_TOKEN:${token}`,
      "--var",
      `LEASE_SECRET:${leaseSecret}`,
      "--var",
      `TICKET_SECRET:${ticketSecret}`,
      "--var",
      `CONSUMER_TOKEN:${consumerToken}`,
      "--var",
      "GITHUB_REPO:nkverse/tuxpool",
      "--var",
      "POOL_DEADLINE_SCALE:0.02",
      // One-shot pause after a Lease is persisted, so `edge-check` can read the
      // stored Lease before it reaches the consumer. Never set in production.
      "--var",
      "POOL_TEST_LEASE_PAUSE_MS:2500",
      "--show-interactive-dev-session=false",
      "--log-level",
      "error",
    ],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: process.env },
  );
  wrangler = child;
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
      throw new Error(`could not start wrangler: ${spawnFailure.message}`);
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `wrangler dev exited (${child.exitCode ?? child.signalCode}) before becoming healthy`,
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
    await delay(250);
  }
  throw new Error(`wrangler dev did not become healthy at ${base}`);
}

async function stopWorker(): Promise<void> {
  const child = wrangler;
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

  await stopWorker();

  if (persistDir !== null) {
    await rm(persistDir, { recursive: true, force: true });
    persistDir = null;
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    console.error(`\nworker verification interrupted (${signal}); cleaning up…`);
    void cleanup()
      .catch(error => console.error(`cleanup: ${(error as Error).message}`))
      .then(() => process.exit(1));
  });
}

/* --- main ---------------------------------------------------------------- */

async function main(): Promise<void> {
  try {
    const base = await startWorker();
    console.log(`worker verification: ${base}`);

    const code = await runEdgeCheck(base);
    if (code !== 0) throw new Error(`edge check exited ${code}`);
    console.log("\nworker verification passed");
  } finally {
    await cleanup();
  }
}

main()
  .then(() => {
    process.exitCode = 0;
  })
  .catch(error => {
    console.error(`\nworker verification failed: ${(error as Error).message}`);
    if (wranglerLog.trim() !== "") {
      console.error(`\nwrangler log tail:\n${tail(wranglerLog)}`);
    }
    process.exitCode = 1;
  });
