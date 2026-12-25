/**
 * Remove merged agent worktrees and their branches.
 *
 *   npm run worktree:clean [--force]
 *
 * Scans `<repo>/.worktrees/*` registered worktrees. A worktree whose branch
 * is merged into the current HEAD or `main` is removed with
 * `git worktree remove --force`, then its branch is deleted with
 * `git branch -d`. Unmerged worktrees are skipped with a message; `--force`
 * removes them too while keeping their unmerged branch. Port registry entries
 * under `.worktrees/.ports.json` are pruned for removed worktrees, and an
 * empty `.worktrees` directory is removed.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = `usage: npm run worktree:clean [options]

Removes worktrees under <repo>/.worktrees/* whose branch is merged into the
current HEAD or main, using git worktree remove --force, and deletes each
removed worktree's branch with git branch -d. Unmerged worktrees are skipped
with a message and their branches are kept. Registry entries for removed
worktrees are dropped from .worktrees/.ports.json, and .worktrees is removed
when empty.

  --force      also remove unmerged worktrees (their branches are kept)
  --help, -h   show this message`;

interface GitResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface WorktreeRecord {
  path: string;
  branch: string | null;
}

function git(args: string[], cwd: string): GitResult {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function gitOrFail(args: string[], action: string, cwd: string): GitResult {
  const result = git(args, cwd);
  if (result.status !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `git exited ${result.status}`;
    throw new Error(`${action} failed: ${detail}`);
  }
  return result;
}

/** Main checkout root, even when invoked from a linked worktree. */
function primaryRoot(): string {
  const result = git(["rev-parse", "--git-common-dir"], process.cwd());
  if (result.status !== 0) {
    const detail = result.stderr.trim();
    throw new Error(
      `not inside a git work tree; run this from the tuxpool repository.${detail ? ` ${detail}` : ""}`,
    );
  }
  const commonDir = path.resolve(process.cwd(), result.stdout.trim());
  return path.dirname(commonDir);
}

function currentWorktreeRoot(cwd: string): string | null {
  const result = git(["rev-parse", "--show-toplevel"], cwd);
  return result.status === 0 && result.stdout.trim() !== "" ? path.resolve(result.stdout.trim()) : null;
}

function worktreeRecords(root: string): WorktreeRecord[] {
  const result = gitOrFail(["worktree", "list", "--porcelain"], "listing worktrees", root);
  const records: WorktreeRecord[] = [];
  let current: WorktreeRecord | null = null;
  for (const line of result.stdout.split("\n")) {
    if (line.startsWith("worktree ")) {
      if (current !== null) records.push(current);
      current = { path: path.resolve(line.slice("worktree ".length)), branch: null };
    } else if (line.startsWith("branch ") && current !== null) {
      current.branch = line.slice("branch ".length).trim();
    }
  }
  if (current !== null) records.push(current);
  return records;
}

function localBranchExists(root: string, branch: string): boolean {
  return git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], root).status === 0;
}

function isAncestor(root: string, ancestor: string, descendant: string): boolean {
  const result = git(["merge-base", "--is-ancestor", ancestor, descendant], root);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  const detail = result.stderr.trim() || `git exited ${result.status}`;
  throw new Error(`checking whether ${ancestor} is merged into ${descendant} failed: ${detail}`);
}

function isMerged(root: string, branch: string): boolean {
  if (isAncestor(root, `refs/heads/${branch}`, "HEAD")) return true;
  return localBranchExists(root, "main") && isAncestor(root, `refs/heads/${branch}`, "main");
}

function readRegistry(file: string): Record<string, number> | null {
  if (!existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch (error) {
    console.warn(`worktree:clean: warning: could not parse ${file}: ${(error as Error).message}`);
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const entries: Record<string, number> = {};
  for (const [directory, port] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof port === "number") entries[directory] = port;
  }
  return entries;
}

function updateRegistry(file: string, removedPaths: Set<string>): void {
  const entries = readRegistry(file);
  if (entries === null) return;
  let changed = false;
  for (const directory of Object.keys(entries)) {
    if (removedPaths.has(path.resolve(directory))) {
      delete entries[directory];
      changed = true;
    }
  }
  if (!changed) return;
  if (Object.keys(entries).length === 0) {
    rmSync(file, { force: true });
  } else {
    writeFileSync(file, `${JSON.stringify(entries, null, 2)}\n`);
  }
}

interface CleanOptions {
  force: boolean;
}

function clean(root: string, worktreesDir: string, options: CleanOptions): number {
  if (!existsSync(worktreesDir)) {
    console.log("worktree:clean: no .worktrees directory");
    return 0;
  }

  const current = currentWorktreeRoot(process.cwd());
  const candidates = worktreeRecords(root).filter(
    (record) => path.dirname(record.path) === worktreesDir,
  );
  const removedPaths = new Set<string>();
  const removedDirectories: string[] = [];
  let failed = false;

  for (const record of candidates) {
    const relative = path.relative(root, record.path);
    if (record.branch === null) {
      console.log(`skipped: ${relative} (detached HEAD)`);
      continue;
    }
    const branch = record.branch.replace(/^refs\/heads\//, "");
    if (record.path === current) {
      console.log(`skipped: ${relative} (${branch}) is the current worktree`);
      continue;
    }
    if (branch === "main") {
      console.log(`skipped: ${relative} (main is the landing branch)`);
      continue;
    }

    let merged: boolean;
    try {
      merged = isMerged(root, branch);
    } catch (error) {
      console.error(`worktree:clean: ${relative}: ${(error as Error).message}`);
      failed = true;
      continue;
    }
    if (!merged && !options.force) {
      console.log(`skipped: ${relative} (${branch}) is not merged into HEAD or main`);
      continue;
    }

    const removed = git(["worktree", "remove", "--force", record.path], root);
    if (removed.status !== 0) {
      const detail = removed.stderr.trim() || `git exited ${removed.status}`;
      console.error(`worktree:clean: removing ${relative} failed: ${detail}`);
      failed = true;
      continue;
    }
    removedPaths.add(record.path);
    removedDirectories.push(record.path);

    if (merged) {
      const deleted = git(["branch", "-d", branch], root);
      if (deleted.status !== 0) {
        const detail = deleted.stderr.trim() || `git exited ${deleted.status}`;
        console.error(`worktree:clean: deleting branch ${branch} failed: ${detail}`);
        failed = true;
        continue;
      }
      console.log(`removed: ${relative} (${branch}, branch deleted)`);
    } else {
      console.log(`removed: ${relative} (${branch}, branch kept; not merged)`);
    }
  }

  if (removedPaths.size > 0) {
    updateRegistry(path.join(worktreesDir, ".ports.json"), removedPaths);
    try {
      if (existsSync(worktreesDir) && readdirSync(worktreesDir).length === 0) {
        rmdirSync(worktreesDir);
      }
    } catch (error) {
      console.error(`worktree:clean: removing empty ${worktreesDir} failed: ${(error as Error).message}`);
      failed = true;
    }
  } else if (candidates.length === 0) {
    console.log("worktree:clean: no worktrees to clean");
  }

  if (removedDirectories.length === 0 && !failed) {
    if (candidates.length > 0) console.log("worktree:clean: nothing removed");
  }
  return failed ? 1 : 0;
}

function main(): number {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
    return 0;
  }
  const force = args.includes("--force");
  const unknown = args.filter((arg) => arg !== "--force");
  if (unknown.length > 0) {
    console.error(`worktree:clean: unknown option ${unknown[0] ?? ""}\n\n${USAGE}`);
    return 2;
  }

  try {
    const root = primaryRoot();
    const worktreesDir = path.resolve(root, ".worktrees");
    return clean(root, worktreesDir, { force });
  } catch (error) {
    console.error(`worktree:clean: ${(error as Error).message}`);
    return 1;
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
