/**
 * Full-gate runner contract: required steps in order, plus lock acquisition,
 * conflict waiting, stale-lock recovery and release against a temp lock dir.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_GATE_LOCK_DIR,
  DEFAULT_LOCK_TIMEOUT_MS,
  GATE_STEPS,
  GateLockTimeoutError,
  acquireGateLock,
  gateLockPath,
  releaseGateLock,
  resolveGateLockDir,
  resolveLockTimeoutMs,
  type GateLock,
  type LockHolder,
} from "./gate.mts";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function makeTempLockDir(): string {
  const tmpRoot = path.join(repoRoot, "tmp");
  mkdirSync(tmpRoot, { recursive: true });
  return mkdtempSync(path.join(tmpRoot, "gate-lock-test-"));
}

test("the full gate sequence runs in the required order", () => {
  const commands = GATE_STEPS.map((step) => `${step.command} ${step.args.join(" ")}`);
  assert.deepEqual(commands, [
    "npm run lint",
    "npm test",
    "npm run check:issues",
    "npm run web:build",
    "npm run verify:server",
    "npm run verify:restart",
    "npm run e2e:browser",
    "npm --prefix web run astryx -- doctor",
    "npm --prefix web run astryx -- doctor --built dist",
  ]);
  assert.equal(new Set(GATE_STEPS.map((step) => step.label)).size, GATE_STEPS.length);
});

test("lock path and timeout defaults honour env overrides", () => {
  assert.equal(DEFAULT_GATE_LOCK_DIR, path.join(os.homedir(), ".cache", "tuxpool"));
  assert.equal(gateLockPath(DEFAULT_GATE_LOCK_DIR), path.join(DEFAULT_GATE_LOCK_DIR, "gates.lock"));
  assert.equal(resolveGateLockDir({}), DEFAULT_GATE_LOCK_DIR);
  assert.equal(resolveGateLockDir({ TUXPOOL_GATE_LOCK_DIR: "/tmp/custom" }), "/tmp/custom");
  assert.equal(resolveLockTimeoutMs({}), DEFAULT_LOCK_TIMEOUT_MS);
  assert.equal(DEFAULT_LOCK_TIMEOUT_MS, 30 * 60 * 1000);
  assert.equal(resolveLockTimeoutMs({ TUXPOOL_GATE_LOCK_TIMEOUT_MS: "250" }), 250);
  assert.throws(
    () => resolveLockTimeoutMs({ TUXPOOL_GATE_LOCK_TIMEOUT_MS: "soon" }),
    /TUXPOOL_GATE_LOCK_TIMEOUT_MS/,
  );
});

test("acquire writes pid and timestamp and release removes only its own lock", async () => {
  const dir = makeTempLockDir();
  try {
    const lockPath = gateLockPath(dir);
    const lock: GateLock = await acquireGateLock({ lockPath, timeoutMs: 100, pollMs: 5 });
    assert.equal(lock.lockPath, lockPath);
    assert.equal(lock.holder.pid, process.pid);
    assert.equal(existsSync(lockPath), true);

    const holder = JSON.parse(readFileSync(lockPath, "utf8")) as LockHolder;
    assert.equal(holder.pid, process.pid);
    assert.equal(Number.isNaN(Date.parse(holder.timestamp)), false);

    assert.equal(releaseGateLock(lockPath, process.pid + 1), false);
    assert.equal(existsSync(lockPath), true);
    assert.equal(lock.release(), true);
    assert.equal(existsSync(lockPath), false);
    assert.equal(releaseGateLock(lockPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a second acquire waits and times out while a live holder owns the lock", async () => {
  const dir = makeTempLockDir();
  try {
    const lockPath = gateLockPath(dir);
    const lock: GateLock = await acquireGateLock({ lockPath });
    try {
      await assert.rejects(
        acquireGateLock({ lockPath, timeoutMs: 30, pollMs: 5 }),
        (error: unknown): boolean => {
          assert.ok(error instanceof GateLockTimeoutError);
          assert.match(error.message, new RegExp(String(process.pid)));
          return true;
        },
      );
      const holder = JSON.parse(readFileSync(lockPath, "utf8")) as LockHolder;
      assert.equal(holder.pid, process.pid);
    } finally {
      lock.release();
    }
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stale lock from a dead pid is removed and replaced", async () => {
  const dir = makeTempLockDir();
  try {
    const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], {
      encoding: "utf8",
    });
    assert.equal(dead.status, 0, dead.stderr);
    const deadPid = Number(dead.stdout);
    assert.notEqual(deadPid, process.pid);

    const lockPath = gateLockPath(dir);
    writeFileSync(
      lockPath,
      `${JSON.stringify({ pid: deadPid, timestamp: new Date().toISOString() })}\n`,
    );
    assert.equal(existsSync(lockPath), true);

    const lock: GateLock = await acquireGateLock({ lockPath, timeoutMs: 100, pollMs: 5 });
    try {
      const holder = JSON.parse(readFileSync(lockPath, "utf8")) as LockHolder;
      assert.equal(holder.pid, process.pid);
      assert.notEqual(holder.pid, deadPid);
    } finally {
      lock.release();
    }
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--help lists the gate sequence without running gates", () => {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", path.join(repoRoot, "scripts", "gate.mts"), "--help"],
    { cwd: repoRoot, encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /npm run gate:all/);
  assert.match(result.stdout, /astryx doctor --built dist/);
});
