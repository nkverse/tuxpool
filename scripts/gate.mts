/**
 * Sequential full-gate runner.
 *
 *   npm run gate:all
 *   node --import tsx scripts/gate.mts --help
 *
 * Runs every repo gate in order, stopping at the first failure and exiting with
 * its status. A cross-worktree lock under `~/.cache/tuxpool/gates.lock` keeps
 * parallel worktrees from colliding on tests, temporary data folders, free
 * ports and the Vite build lock.
 */
import { spawnSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LOCK_FILE_NAME = "gates.lock";

export const DEFAULT_GATE_LOCK_DIR = path.join(os.homedir(), ".cache", "tuxpool");
export const DEFAULT_LOCK_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_POLL_MS = 250;

export const GATE_STEPS = [
  { label: "lint", command: "npm", args: ["run", "lint"] },
  { label: "test", command: "npm", args: ["test"] },
  { label: "check:issues", command: "npm", args: ["run", "check:issues"] },
  { label: "web:build", command: "npm", args: ["run", "web:build"] },
  { label: "verify:server", command: "npm", args: ["run", "verify:server"] },
  { label: "verify:restart", command: "npm", args: ["run", "verify:restart"] },
  { label: "e2e:browser", command: "npm", args: ["run", "e2e:browser"] },
  {
    label: "astryx doctor",
    command: "npm",
    args: ["--prefix", "web", "run", "astryx", "--", "doctor"],
  },
  {
    label: "astryx doctor --built dist",
    command: "npm",
    args: ["--prefix", "web", "run", "astryx", "--", "doctor", "--built", "dist"],
  },
] as const;

export interface LockHolder {
  readonly pid: number;
  readonly timestamp: string;
}

export interface GateLock {
  readonly lockPath: string;
  readonly holder: LockHolder;
  release(): boolean;
}

interface AcquireGateLockOptions {
  lockPath?: string;
  timeoutMs?: number;
  pollMs?: number;
  onWait?: (holder: LockHolder) => void;
}

export class GateLockTimeoutError extends Error {
  constructor(lockPath: string, holder: LockHolder | null, timeoutMs: number) {
    const who = holder === null ? "an unreadable lock file" : `pid ${holder.pid}`;
    super(`timed out after ${timeoutMs}ms waiting for gate lock ${lockPath} held by ${who}`);
    this.name = "GateLockTimeoutError";
  }
}

export function resolveGateLockDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.TUXPOOL_GATE_LOCK_DIR;
  return override !== undefined && override.trim() !== "" ? override : DEFAULT_GATE_LOCK_DIR;
}

export function gateLockPath(dir: string = resolveGateLockDir()): string {
  return path.join(dir, LOCK_FILE_NAME);
}

export function resolveLockTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.TUXPOOL_GATE_LOCK_TIMEOUT_MS?.trim();
  if (raw === undefined || raw === "") return DEFAULT_LOCK_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(
      `TUXPOOL_GATE_LOCK_TIMEOUT_MS must be a non-negative number of milliseconds, got "${raw}"`,
    );
  }
  return parsed;
}

function readLockHolder(lockPath: string): LockHolder | null {
  let text: string;
  try {
    text = readFileSync(lockPath, "utf8");
  } catch {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    const pid = record.pid;
    const timestamp = record.timestamp;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
    if (typeof timestamp !== "string" || timestamp === "") return null;
    return { pid, timestamp };
  } catch {
    return null;
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function isErrno(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException).code === code;
}

/**
 * Atomically create the lock file or wait for a live holder to release it.
 * A lock whose holder pid is no longer alive is stale and gets removed.
 */
export async function acquireGateLock(
  options: AcquireGateLockOptions = {},
): Promise<GateLock> {
  const lockPath = options.lockPath ?? gateLockPath();
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const pollMs = Math.max(1, options.pollMs ?? DEFAULT_POLL_MS);
  mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let waitedFor: number | null = null;

  for (;;) {
    const holder: LockHolder = { pid: process.pid, timestamp: new Date().toISOString() };
    let fd: number;
    try {
      fd = openSync(lockPath, "wx");
    } catch (error) {
      if (!isErrno(error, "EEXIST")) throw error;
      const existing = readLockHolder(lockPath);
      if (existing !== null && !isProcessAlive(existing.pid)) {
        try {
          unlinkSync(lockPath);
        } catch (unlinkError) {
          if (!isErrno(unlinkError, "ENOENT")) throw unlinkError;
        }
        continue;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new GateLockTimeoutError(lockPath, existing, timeoutMs);
      }
      if (existing !== null && existing.pid !== waitedFor) {
        waitedFor = existing.pid;
        options.onWait?.(existing);
      }
      await sleep(Math.min(pollMs, remaining));
      continue;
    }

    try {
      writeSync(fd, `${JSON.stringify(holder)}\n`);
    } catch (error) {
      try {
        unlinkSync(lockPath);
      } catch {
        // Best effort cleanup; the write error is the one worth reporting.
      }
      throw error;
    } finally {
      closeSync(fd);
    }

    return {
      lockPath,
      holder,
      release: () => releaseGateLock(lockPath, holder.pid),
    };
  }
}

/** Remove the lock only when it still belongs to `expectedPid`. */
export function releaseGateLock(lockPath: string, expectedPid: number = process.pid): boolean {
  const holder = readLockHolder(lockPath);
  if (holder !== null && holder.pid !== expectedPid) return false;
  try {
    unlinkSync(lockPath);
    return true;
  } catch (error) {
    if (isErrno(error, "ENOENT")) return false;
    throw error;
  }
}

function usage(): string {
  const steps = GATE_STEPS.map(
    (step, index) => `  ${index + 1}. ${step.label}  (${step.command} ${step.args.join(" ")})`,
  ).join("\n");
  return [
    "usage: npm run gate:all",
    "",
    "Runs the full gate suite sequentially and stops at the first failure.",
    "Holds a cross-worktree lock so parallel worktrees do not collide.",
    "",
    "Steps:",
    steps,
    "",
    "Environment:",
    "  TUXPOOL_GATE_LOCK_DIR         override the lock directory (default ~/.cache/tuxpool)",
    "  TUXPOOL_GATE_LOCK_TIMEOUT_MS  lock wait timeout in ms (default 1800000)",
    "",
    "Options:",
    "  -h, --help  print this message and exit 0",
  ].join("\n");
}

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
type PosixSignal = (typeof SIGNALS)[number];

function signalExitCode(signal: NodeJS.Signals): number {
  switch (signal) {
    case "SIGHUP":
      return 129;
    case "SIGINT":
      return 130;
    case "SIGTERM":
      return 143;
    default:
      return 1;
  }
}

function runGateSteps(): number {
  for (const step of GATE_STEPS) {
    console.log(`gate: ${step.label}`);
    const result = spawnSync(step.command, [...step.args], {
      cwd: ROOT,
      stdio: "inherit",
    });
    if (result.error !== undefined) {
      console.error(`gate: ${step.label} failed to start: ${result.error.message}`);
      return 1;
    }
    if (result.status !== 0) {
      if (result.status !== null) {
        console.error(`gate: ${step.label} failed with status ${result.status}`);
        return result.status;
      }
      const signal = result.signal ?? "unknown signal";
      console.error(`gate: ${step.label} terminated by ${signal}`);
      return signalExitCode(result.signal ?? "SIGINT");
    }
  }
  return 0;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage());
    return 0;
  }
  if (args.length > 0) {
    console.error(`gate: unknown argument: ${args[0]}`);
    console.error(usage());
    return 1;
  }

  let timeoutMs: number;
  try {
    timeoutMs = resolveLockTimeoutMs();
  } catch (error) {
    console.error(`gate: ${(error as Error).message}`);
    return 1;
  }
  const lockPath = gateLockPath();

  let lock: GateLock | undefined;
  const release = (): void => {
    if (lock === undefined) return;
    lock.release();
    lock = undefined;
  };
  const handlers = new Map<PosixSignal, () => void>();
  for (const signal of SIGNALS) {
    const handler = (): void => {
      release();
      process.exit(signalExitCode(signal));
    };
    handlers.set(signal, handler);
    process.on(signal, handler);
  }

  try {
    lock = await acquireGateLock({
      lockPath,
      timeoutMs,
      onWait: (holder) => {
        console.log(`gate: waiting for lock ${lockPath} held by pid ${holder.pid}`);
      },
    });
    return runGateSteps();
  } catch (error) {
    console.error(`gate: ${(error as Error).message}`);
    return 1;
  } finally {
    release();
    for (const [signal, handler] of handlers) {
      process.off(signal, handler);
    }
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
