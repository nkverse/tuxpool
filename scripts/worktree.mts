/**
 * Create an agent worktree safely.
 *
 *   npm run worktree:new -- --ticket <name> [--base main] [--dir <path>] [--branch <name>]
 *
 * Keeps worktrees on the same filesystem as the primary checkout (never the
 * small /tmp tmpfs), reuses node_modules with hardlinks instead of installing,
 * and reserves a free worker port. It never starts a server.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statfsSync, statSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";

const PORT_MIN = 8800;
const PORT_MAX = 8899;
const MIN_FREE_BYTES = 3 * 1024 ** 3;

const SENTINELS = [
  "node_modules/tsx/package.json",
  "node_modules/wrangler/package.json",
  "web/node_modules/vite/package.json",
];

const USAGE = `usage: npm run worktree:new -- --ticket <name> [options]

  --ticket <name>   worktree name (required; letters, digits, . _ -)
  --base <ref>      commit/branch to start from (default: main)
  --dir <path>      worktree directory (default: <primary>/.worktrees/<ticket>)
  --branch <name>   new branch name (default: ticket/<ticket>)`;

function fail(message: string): never {
  console.error(`worktree: FAIL\n  ${message.replace(/\n/g, "\n  ")}`);
  process.exit(1);
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function missingSentinels(root: string): string[] {
  return SENTINELS.filter((relative) => {
    const absolute = path.join(root, relative);
    if (!existsSync(absolute)) return true;
    try {
      return statSync(absolute).size === 0;
    } catch {
      return true;
    }
  });
}

function primaryRoot(): string {
  const result = spawnSync("git", ["rev-parse", "--git-common-dir"], { encoding: "utf8" });
  if (result.status !== 0 || !result.stdout.trim()) {
    fail("not inside a git checkout; run this from the tuxpool repository.");
  }
  return path.dirname(path.resolve(process.cwd(), result.stdout.trim()));
}

function nearestExisting(pathname: string): string {
  let current = pathname;
  while (!existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

function removeWorktree(directory: string): void {
  spawnSync("git", ["worktree", "remove", "--force", directory], { stdio: "ignore" });
}

async function portIsFree(port: number): Promise<boolean> {
  return await new Promise((resolve) => {
    const server = createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.once("listening", () => server.close(() => resolve(true)));
    server.listen({ host: "127.0.0.1", port, exclusive: true });
  });
}

async function findFreePort(): Promise<number | null> {
  for (let port = PORT_MIN; port <= PORT_MAX; port += 1) {
    if (await portIsFree(port)) return port;
  }
  return null;
}

const argv = process.argv.slice(2);
const options: { ticket?: string; base?: string; dir?: string; branch?: string } = {};

for (let index = 0; index < argv.length; index += 1) {
  const raw = argv[index];
  const equals = raw.indexOf("=");
  const flag = equals === -1 ? raw : raw.slice(0, equals);
  const inline = equals === -1 ? undefined : raw.slice(equals + 1);

  const takeValue = (): string => {
    if (inline !== undefined) return inline;
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) fail(`missing value for ${flag}.\n\n${USAGE}`);
    index += 1;
    return next;
  };

  switch (flag) {
    case "--ticket":
      options.ticket = takeValue();
      break;
    case "--base":
      options.base = takeValue();
      break;
    case "--dir":
      options.dir = takeValue();
      break;
    case "--branch":
      options.branch = takeValue();
      break;
    case "--help":
    case "-h":
      console.log(USAGE);
      process.exit(0);
    default:
      fail(`unknown option ${raw}.\n\n${USAGE}`);
  }
}

const ticket = options.ticket;
if (!ticket) fail(`--ticket is required.\n\n${USAGE}`);
if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(ticket) || ticket.includes("..")) {
  fail(`invalid ticket "${ticket}": use letters, digits, dot, underscore or dash.`);
}

const base = options.base ?? "main";
const primary = primaryRoot();
const directory = path.resolve(process.cwd(), options.dir ?? path.join(primary, ".worktrees", ticket));
const branch = options.branch ?? `ticket/${ticket}`;

if (existsSync(directory)) {
  fail(`worktree path already exists: ${directory}\n  Choose another --ticket/--dir, or remove it with \`git worktree remove --force ${directory}\`.`);
}

const listed = spawnSync("git", ["worktree", "list", "--porcelain"], { encoding: "utf8" });
if (listed.status === 0) {
  const registered = listed.stdout
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => path.resolve(line.slice("worktree ".length)));
  if (registered.includes(directory)) {
    fail(`${directory} is already registered as a worktree. Run \`git worktree list\` and prune stale entries.`);
  }
}

if (spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).status === 0) {
  fail(`branch already exists: ${branch}\n  Choose another --branch, or delete it with \`git branch -D ${branch}\`.`);
}

if (spawnSync("git", ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]).status !== 0) {
  fail(`base ref not found: ${base}\n  Check \`git branch -a\` and pass an existing --base.`);
}

const missing = missingSentinels(primary);
if (missing.length > 0) {
  fail(
    `primary checkout is missing a complete install: ${missing.join(", ")}\n` +
      `  Run \`npm ci\` and \`npm --prefix web ci\` in ${primary} first, then re-run this script.`,
  );
}

const spaceAnchor = nearestExisting(directory);
try {
  const fs = statfsSync(spaceAnchor);
  const free = Number(fs.bavail) * Number(fs.bsize);
  const total = Number(fs.blocks) * Number(fs.bsize);
  if (free <= MIN_FREE_BYTES) {
    fail(
      `only ${formatBytes(free)} free of ${formatBytes(total)} near ${spaceAnchor}.\n` +
        `  A worktree needs more than ${formatBytes(MIN_FREE_BYTES)} (hardlinked deps plus state).\n` +
        `  Pick a --dir on the large disk (default: ${path.join(primary, ".worktrees")}).`,
    );
  }
} catch (error) {
  fail(`could not read free space near ${spaceAnchor}: ${(error as Error).message}`);
}

const port = await findFreePort();
if (port === null) {
  fail(`no free worker port in ${PORT_MIN}-${PORT_MAX}. Stop an old dev server or widen the range.`);
}

mkdirSync(path.dirname(directory), { recursive: true });
const add = spawnSync("git", ["worktree", "add", "-b", branch, directory, base], { stdio: "inherit" });
if (add.status !== 0) {
  fail(`\`git worktree add\` failed (exit ${add.status ?? "signal"}).`);
}

const copies = [
  [path.join(primary, "node_modules"), path.join(directory, "node_modules")],
  [path.join(primary, "web", "node_modules"), path.join(directory, "web", "node_modules")],
] as const;

for (const [source, destination] of copies) {
  if (existsSync(destination)) {
    removeWorktree(directory);
    fail(`refusing to copy over existing ${destination}.`);
  }
  const copy = spawnSync("cp", ["-al", source, destination], { encoding: "utf8" });
  if (copy.status !== 0) {
    removeWorktree(directory);
    fail(
      `hardlink copy failed: ${source} -> ${destination}\n` +
        `  ${(copy.stderr ?? "").trim() || `cp exited ${copy.status}`}\n` +
        `  The worktree can only hardlink deps on the same filesystem as ${primary}.`,
    );
  }
}

const broken = missingSentinels(directory);
if (broken.length > 0) {
  removeWorktree(directory);
  fail(`worktree install is incomplete after copy: ${broken.join(", ")}\n  Run \`npm ci\` and \`npm --prefix web ci\` in ${primary} first.`);
}

const persistDir = path.join(directory, ".wrangler", "state");
console.log(`
worktree: OK
  directory    ${directory}
  branch       ${branch} (from ${base})
  worker port  PORT=${port}
  persist dir  ${persistDir}

Next steps:
  cd ${directory}
  npm test
  PORT=${port} npx wrangler dev --persist-to ${persistDir}

WARNING: do not run \`npm install\` inside the worktree - node_modules is hardlinked
         to ${primary} and npm will break the links.
         After a package-lock.json change, remove this worktree and re-run this script.
`);
