/**
 * Worktree cleanup, driven against throwaway git repositories under `tmp/`.
 *
 * What matters here: merged worktrees and their branches are removed, port
 * registry entries are pruned, `.worktrees` disappears when empty, unmerged
 * worktrees are skipped by default, `--force` removes them but keeps their
 * unmerged branch, and `--help` documents the options.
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
  writeFileSync,
} from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const scriptPath = path.join(repoRoot, "scripts", "worktree-clean.mts");

function git(cwd: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

function commit(cwd: string, message: string): void {
  const result = git(cwd, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--allow-empty",
    "-q",
    "-m",
    message,
  ]);
  assert.equal(result.status, 0, result.stderr);
}

function makeTempRepo(): string {
  const tmpRoot = path.join(repoRoot, "tmp");
  mkdirSync(tmpRoot, { recursive: true });
  const repo = mkdtempSync(path.join(tmpRoot, "worktree-clean-test-"));
  assert.equal(git(repo, ["init", "-q", "-b", "main"]).status, 0);
  commit(repo, "init");
  symlinkSync(path.join(repoRoot, "node_modules"), path.join(repo, "node_modules"), "dir");
  return repo;
}

function runClean(
  cwd: string,
  args: string[] = [],
): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(process.execPath, ["--import", "tsx", scriptPath, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
  });
}

function addWorktree(repo: string, name: string, branch: string): string {
  const dir = path.join(repo, ".worktrees", name);
  const result = git(repo, ["worktree", "add", "-b", branch, dir, "main"]);
  assert.equal(result.status, 0, result.stderr);
  return dir;
}

test("--help documents the safe default and --force", () => {
  const result = runClean(repoRoot, ["--help"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--force/);
  assert.match(result.stdout, /--help/);
});

test("merged worktrees are removed and unmerged ones stay until forced", () => {
  const repo = makeTempRepo();
  try {
    const mergedDir = addWorktree(repo, "merged", "ticket/merged");
    const unmergedDir = addWorktree(repo, "unmerged", "ticket/unmerged");
    commit(unmergedDir, "unmerged work");

    const registryPath = path.join(repo, ".worktrees", ".ports.json");
    writeFileSync(
      registryPath,
      `${JSON.stringify(
        {
          [mergedDir]: 9001,
          [unmergedDir]: 9002,
        },
        null,
        2,
      )}\n`,
    );

    const first = runClean(repo);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /removed: \.worktrees\/merged \(ticket\/merged, branch deleted\)/);
    assert.match(
      first.stdout,
      /skipped: \.worktrees\/unmerged \(ticket\/unmerged\) is not merged into HEAD or main/,
    );

    assert.equal(existsSync(mergedDir), false);
    assert.notEqual(git(repo, ["show-ref", "--verify", "--quiet", "refs/heads/ticket/merged"]).status, 0);
    assert.equal(existsSync(unmergedDir), true);
    assert.equal(git(repo, ["show-ref", "--verify", "--quiet", "refs/heads/ticket/unmerged"]).status, 0);

    const registry = JSON.parse(readFileSync(registryPath, "utf8")) as Record<string, number>;
    assert.equal(registry[mergedDir], undefined);
    assert.equal(registry[unmergedDir], 9002);

    const forced = runClean(repo, ["--force"]);
    assert.equal(forced.status, 0, forced.stderr);
    assert.match(forced.stdout, /removed: \.worktrees\/unmerged \(ticket\/unmerged, branch kept; not merged\)/);
    assert.equal(existsSync(unmergedDir), false);
    assert.equal(git(repo, ["show-ref", "--verify", "--quiet", "refs/heads/ticket/unmerged"]).status, 0);
    assert.equal(existsSync(registryPath), false);
    assert.equal(existsSync(path.join(repo, ".worktrees")), false);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a repository with no .worktrees directory exits cleanly", () => {
  const repo = makeTempRepo();
  try {
    const result = runClean(repo);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /no \.worktrees directory/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
