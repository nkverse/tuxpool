/**
 * Worktree creation, driven against a throwaway git repository under `tmp/`.
 *
 * What matters here: `--branch` selects the branch while the directory still
 * follows `--ticket`, the default branch stays `ticket/<name>`, inline
 * `--branch=...` works, invalid or conflicting branch names are rejected, and
 * an existing worktree only matches when its branch matches.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const scriptPath = path.join(repoRoot, "scripts", "worktree.mts");

function git(cwd: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

function makeTempRepo(): string {
  const tmpRoot = path.join(repoRoot, "tmp");
  mkdirSync(tmpRoot, { recursive: true });
  const repo = mkdtempSync(path.join(tmpRoot, "worktree-test-"));
  assert.equal(git(repo, ["init", "-q", "-b", "main"]).status, 0);
  assert.equal(
    git(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--allow-empty",
      "-q",
      "-m",
      "init",
    ]).status,
    0,
  );
  symlinkSync(path.join(repoRoot, "node_modules"), path.join(repo, "node_modules"), "dir");
  return repo;
}

function runWorktree(
  cwd: string,
  args: string[],
): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(process.execPath, ["--import", "tsx", scriptPath, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
  });
}

test("--help documents --branch and the directory stays tied to --ticket", () => {
  const result = runWorktree(repoRoot, ["--help"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--branch <name>/);
  assert.match(result.stdout, /--ticket <name>/);
});

test("--branch creates the requested branch and default keeps ticket/<name>", () => {
  const repo = makeTempRepo();
  try {
    const custom = runWorktree(repo, [
      "--ticket",
      "demo",
      "--branch",
      "spec/01-demo",
    ]);
    assert.equal(custom.status, 0, custom.stderr);
    assert.match(custom.stdout, /branch\s+spec\/01-demo/);
    const customDir = path.join(repo, ".worktrees", "demo");
    assert.equal(existsSync(customDir), true);
    assert.equal(git(customDir, ["branch", "--show-current"]).stdout.trim(), "spec/01-demo");

    const inline = runWorktree(repo, ["--ticket", "inline-demo", "--branch=spec/inline"]);
    assert.equal(inline.status, 0, inline.stderr);
    assert.match(inline.stdout, /branch\s+spec\/inline/);
    assert.equal(
      git(path.join(repo, ".worktrees", "inline-demo"), ["branch", "--show-current"]).stdout.trim(),
      "spec/inline",
    );

    const plain = runWorktree(repo, ["--ticket", "plain-demo"]);
    assert.equal(plain.status, 0, plain.stderr);
    assert.match(plain.stdout, /branch\s+ticket\/plain-demo/);
    assert.equal(
      git(path.join(repo, ".worktrees", "plain-demo"), ["branch", "--show-current"]).stdout.trim(),
      "ticket/plain-demo",
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("an existing worktree only matches when its branch matches", () => {
  const repo = makeTempRepo();
  try {
    const first = runWorktree(repo, ["--ticket", "demo", "--branch", "spec/01-demo"]);
    assert.equal(first.status, 0, first.stderr);

    const again = runWorktree(repo, ["--ticket", "demo", "--branch", "spec/01-demo"]);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /already exists/);
    assert.match(again.stdout, /branch\s+spec\/01-demo/);

    const mismatch = runWorktree(repo, ["--ticket", "demo", "--branch", "spec/02-demo"]);
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /already a worktree on spec\/01-demo, not spec\/02-demo/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

function serverPort(stdout: string): number {
  const match = /server port\s+(\d+)/.exec(stdout);
  assert.ok(match, `missing server port in output:\n${stdout}`);
  return Number(match[1]);
}

test("two worktrees get distinct server ports recorded in the registry", () => {
  const repo = makeTempRepo();
  try {
    const first = runWorktree(repo, ["--ticket", "alpha"]);
    assert.equal(first.status, 0, first.stderr);
    const second = runWorktree(repo, ["--ticket", "beta"]);
    assert.equal(second.status, 0, second.stderr);

    const firstPort = serverPort(first.stdout);
    const secondPort = serverPort(second.stdout);
    assert.notEqual(firstPort, secondPort);

    const registryPath = path.join(repo, ".worktrees", ".ports.json");
    assert.equal(existsSync(registryPath), true);
    const registry = JSON.parse(readFileSync(registryPath, "utf8")) as Record<string, number>;
    assert.equal(registry[path.join(repo, ".worktrees", "alpha")], firstPort);
    assert.equal(registry[path.join(repo, ".worktrees", "beta")], secondPort);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("re-running an existing worktree reuses its recorded server port", () => {
  const repo = makeTempRepo();
  try {
    const first = runWorktree(repo, ["--ticket", "demo"]);
    assert.equal(first.status, 0, first.stderr);
    const port = serverPort(first.stdout);

    const again = runWorktree(repo, ["--ticket", "demo"]);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /already exists/);
    assert.equal(serverPort(again.stdout), port);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("invalid and conflicting branch names are rejected before creation", () => {
  const repo = makeTempRepo();
  try {
    const invalid = runWorktree(repo, ["--ticket", "bad", "--branch", "bad..name"]);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /invalid branch "bad\.\.name"/);
    assert.equal(existsSync(path.join(repo, ".worktrees", "bad")), false);

    assert.equal(git(repo, ["branch", "spec/existing"]).status, 0);
    const existing = runWorktree(repo, [
      "--ticket",
      "conflict",
      "--branch",
      "spec/existing",
    ]);
    assert.equal(existing.status, 1);
    assert.match(existing.stderr, /branch spec\/existing already exists/);
    assert.equal(existsSync(path.join(repo, ".worktrees", "conflict")), false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
