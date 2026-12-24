/**
 * Create an isolated agent worktree.
 *
 *   npm run worktree:new -- --ticket <name> [--branch <name>] [--base <ref>]
 *
 * Worktrees always live under `<repo>/.worktrees/<ticket>` (never `/tmp`).
 * The branch defaults to `ticket/<ticket>`; `--branch` lets spec work use the
 * `<slug>/NN-<ticket>` branch convention. Dependencies are symlinked from the
 * primary checkout, so no install runs. The script picks a free loopback port,
 * derives a persist directory, prints the next commands and starts nothing.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import path from "node:path";

const PORT_START = 8787;
const PORT_MAX = 65_535;

const USAGE = `usage: npm run worktree:new -- --ticket <name> [options]

  --ticket <name>  lowercase letters, digits and dashes; worktree directory name
  --branch <name>  branch to create (default: ticket/<name>); spec tickets use
                   <slug>/NN-<ticket>
  --base <ref>     commit or branch to start from (default: HEAD)
  --help, -h       show this message

Worktrees are created under <repo>/.worktrees/<name>. The primary checkout's
node_modules and web/node_modules are symlinked into it; nothing is installed.`;

interface GitResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface WorktreeRecord {
  path: string;
  branch: string | null;
}

interface LinkReport {
  label: string;
  target: string;
  detail: string;
  created: boolean;
}

function fail(message: string): never {
  const indented = message
    .split("\n")
    .map((line) => (line === "" ? "" : `  ${line}`))
    .join("\n");
  console.error(`worktree: FAIL\n${indented}`);
  process.exit(1);
}

function git(args: string[], cwd?: string): GitResult {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

/** Run git, and on failure print git's own stderr before exiting 1. */
function gitOrFail(args: string[], action: string, cwd?: string): GitResult {
  const result = git(args, cwd);
  if (result.status !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `git exited ${result.status}`;
    fail(`${action} failed.\n${detail}`);
  }
  return result;
}

function repoRoot(): string {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (result.status !== 0) {
    const detail = (result.stderr ?? "").trim();
    fail(
      `not inside a git work tree; run this from the tuxpool repository.${detail ? `\n${detail}` : ""}`,
    );
  }
  const root = result.stdout.trim();
  if (root === "") fail("git did not report a work tree root.");
  return path.resolve(root);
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

function branchExists(root: string, branch: string): boolean {
  const result = git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], root);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  const detail = result.stderr.trim() || `git exited ${result.status}`;
  fail(`checking branch ${branch} failed.\n${detail}`);
}

/** Explain why a new branch would collide with an existing ref, or null. */
function branchConflict(root: string, branch: string): string | null {
  if (branchExists(root, branch)) {
    return (
      `branch ${branch} already exists.\n` +
      `Delete it with \`git branch -D ${branch}\`, or choose another --branch or --ticket.`
    );
  }
  const tag = git(["show-ref", "--verify", "--quiet", `refs/tags/${branch}`], root);
  if (tag.status === 0) {
    return `tag ${branch} already exists; choose another --branch or --ticket.`;
  }
  if (tag.status !== 1) {
    const detail = tag.stderr.trim() || `git exited ${tag.status}`;
    fail(`checking tag ${branch} failed.\n${detail}`);
  }
  const refs = gitOrFail(
    ["for-each-ref", "--format=%(refname)", "refs/heads/"],
    "listing branches",
    root,
  );
  const prefix = `refs/heads/${branch}`;
  for (const ref of refs.stdout.split("\n")) {
    if (ref === "") continue;
    if (ref.startsWith(`${prefix}/`) || prefix.startsWith(`${ref}/`)) {
      const existing = ref.slice("refs/heads/".length);
      return `branch ${existing} already exists, which conflicts with ${branch}; choose another --branch.`;
    }
  }
  return null;
}

/** Validate a branch name before it reaches git. Returns a message on failure. */
function validateBranchName(branch: string): string | null {
  if (branch === "") return "branch name is empty";
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch)) {
    return `invalid branch "${branch}": use letters, digits, dots, underscores, slashes and dashes, starting with a letter or digit.`;
  }
  const result = spawnSync("git", ["check-ref-format", "--branch", branch], { encoding: "utf8" });
  if (result.status !== 0) {
    return `invalid branch "${branch}": git rejected it as a branch name.`;
  }
  return null;
}

/** Strip JSONC comments and trailing commas so the wrangler config can be read. */
function stripJsonc(text: string): string {
  let withoutComments = "";
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    const next = text[index + 1] ?? "";

    if (inLineComment) {
      if (char === "\n") {
        inLineComment = false;
        withoutComments += char;
      }
      continue;
    }
    if (inBlockComment) {
      if (char === "*" && next === "/") {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      withoutComments += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      withoutComments += char;
      continue;
    }
    if (char === "/" && next === "/") {
      inLineComment = true;
      index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      inBlockComment = true;
      index += 1;
      continue;
    }
    withoutComments += char;
  }

  let cleaned = "";
  inString = false;
  escaped = false;
  for (let index = 0; index < withoutComments.length; index += 1) {
    const char = withoutComments[index] ?? "";
    if (inString) {
      cleaned += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      cleaned += char;
      continue;
    }
    if (char === ",") {
      let lookahead = index + 1;
      while (lookahead < withoutComments.length && /\s/.test(withoutComments[lookahead] ?? "")) {
        lookahead += 1;
      }
      const after = withoutComments[lookahead];
      if (after === "}" || after === "]") continue;
    }
    cleaned += char;
  }
  return cleaned;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A persist dir configured in wrangler.jsonc, resolved against the repo root. */
function configuredPersistDir(root: string): string | null {
  const file = path.join(root, "wrangler.jsonc");
  if (!existsSync(file)) return null;

  let document: unknown;
  try {
    document = JSON.parse(stripJsonc(readFileSync(file, "utf8"))) as unknown;
  } catch (error) {
    console.warn(
      `worktree: warning: could not parse ${file}: ${(error as Error).message}; using a worktree-local persist dir.`,
    );
    return null;
  }
  if (!isRecord(document)) return null;

  const candidates: unknown[] = [];
  if (isRecord(document.dev)) {
    candidates.push(document.dev.persist_to, document.dev.persistTo, document.dev.persist);
  }
  candidates.push(document.persist_to, document.persistTo);

  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim() !== "") {
      return path.resolve(root, candidate);
    }
  }
  return null;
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

/** Read the worktree -> worker port registry, dropping invalid entries. */
function readPortRegistry(file: string): Record<string, number> {
  if (!existsSync(file)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch (error) {
    console.warn(
      `worktree: warning: could not parse ${file}: ${(error as Error).message}; starting a fresh port registry.`,
    );
    return {};
  }
  if (!isRecord(parsed)) return {};
  const entries: Record<string, number> = {};
  for (const [directory, port] of Object.entries(parsed)) {
    if (typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= PORT_MAX) {
      entries[path.resolve(directory)] = port;
    }
  }
  return entries;
}

function writePortRegistry(file: string, entries: Record<string, number>): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(entries, null, 2)}\n`);
}

/**
 * Pick a stable worker port for one worktree. The registry under
 * `.worktrees/.ports.json` keeps ports distinct across live worktrees even when
 * none of them is listening, while stale entries for removed directories are
 * dropped. An existing worktree keeps its recorded port on re-runs, even if its
 * own worker is already listening on it.
 */
async function allocateWorktreePort(
  worktreesDir: string,
  directory: string,
): Promise<number> {
  const registryPath = path.join(worktreesDir, ".ports.json");
  const registry = readPortRegistry(registryPath);
  const live: Record<string, number> = {};
  for (const [recordedDirectory, port] of Object.entries(registry)) {
    if (existsSync(recordedDirectory)) live[recordedDirectory] = port;
  }

  const own = live[directory];
  if (own !== undefined) {
    writePortRegistry(registryPath, live);
    return own;
  }

  const reserved = new Set<number>();
  for (const [recordedDirectory, port] of Object.entries(live)) {
    if (recordedDirectory !== directory) reserved.add(port);
  }

  for (let port = PORT_START; port <= PORT_MAX; port += 1) {
    if (reserved.has(port)) continue;
    if (await portIsFree(port)) {
      live[directory] = port;
      writePortRegistry(registryPath, live);
      return port;
    }
  }
  fail(`no free TCP port on 127.0.0.1 between ${PORT_START} and ${PORT_MAX}.`);
}

/**
 * Symlink one dependency tree. Existing targets are left alone, including a real
 * directory, so an operator's manual install is never replaced.
 */
function linkDependencies(source: string, target: string, label: string): LinkReport {
  try {
    lstatSync(target);
    return { label, target, detail: `skipped (already exists: ${target})`, created: false };
  } catch {
    // Missing target, so a link can be created.
  }
  if (!existsSync(source)) {
    return {
      label,
      target,
      detail: `skipped (missing ${source}; run \`npm ci\` in ${path.dirname(source)} first)`,
      created: false,
    };
  }
  try {
    symlinkSync(source, target, "dir");
  } catch (error) {
    return {
      label,
      target,
      detail: `failed (${(error as Error).message})`,
      created: false,
    };
  }
  return { label, target, detail: `linked ${target} -> ${source}`, created: true };
}

function shortCommit(root: string, ref: string): string | null {
  const result = git(["rev-parse", "--short", ref], root);
  return result.status === 0 ? result.stdout.trim() : null;
}

function printReport(options: {
  directory: string;
  branch: string;
  base: string;
  baseShort: string | null;
  port: number;
  persistDir: string;
  persistNote: string;
  links: LinkReport[];
  existing: boolean;
}): void {
  const base = options.baseShort === null ? options.base : `${options.base} (${options.baseShort})`;
  const linkLines = options.links.map((link) => `  ${link.label.padEnd(16)} ${link.detail}`);

  console.log(
    [
      options.existing ? "worktree: already exists" : "worktree: ready",
      `  worktree         ${options.directory}`,
      `  branch           ${options.branch}`,
      `  base             ${base}`,
      `  worker port      ${options.port}`,
      `  persist dir      ${options.persistDir}`,
      `                   ${options.persistNote}`,
      ...linkLines,
      "",
      "Next steps:",
      `  cd ${options.directory}`,
      `  npx wrangler dev --port ${options.port} --persist-to ${options.persistDir}`,
      "  # to render the cockpit, follow the README rendering recipe (built app via",
      "  # wrangler dev --var POOL_TOKEN:...); npm run web:dev alone cannot render it",
      "  # (no /v1 or socket proxy in web/vite.config.ts)",
    ].join("\n"),
  );
}

/** Remove a worktree this run created, so a partial setup does not linger. */
function rollback(directory: string, branch: string, links: LinkReport[], message: string): never {
  for (const link of links) {
    if (!link.created) continue;
    try {
      unlinkSync(link.target);
    } catch {
      // Best effort: `git worktree remove --force` below also drops the link.
    }
  }
  spawnSync("git", ["worktree", "remove", "--force", directory], { stdio: "ignore" });
  spawnSync("git", ["branch", "-D", branch], { stdio: "ignore" });
  fail(message);
}

// --- arguments -------------------------------------------------------------

const argv = process.argv.slice(2);
const options: { ticket?: string; branch?: string; base?: string } = {};

for (let index = 0; index < argv.length; index += 1) {
  const raw = argv[index] ?? "";
  const equals = raw.indexOf("=");
  const flag = equals === -1 ? raw : raw.slice(0, equals);
  const inline = equals === -1 ? undefined : raw.slice(equals + 1);

  const takeValue = (): string => {
    if (inline !== undefined) {
      if (inline === "") fail(`missing value for ${flag}.\n\n${USAGE}`);
      return inline;
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      fail(`missing value for ${flag}.\n\n${USAGE}`);
    }
    index += 1;
    return next;
  };

  switch (flag) {
    case "--ticket":
      options.ticket = takeValue();
      break;
    case "--branch":
      options.branch = takeValue();
      break;
    case "--base":
      options.base = takeValue();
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
if (ticket === undefined) {
  fail(`--ticket is required.\n\n${USAGE}`);
}
if (!/^[a-z0-9][a-z0-9-]*$/.test(ticket)) {
  fail(
    `invalid ticket "${ticket}": use lowercase letters, digits and dashes, starting with a letter or digit.`,
  );
}

const branch = options.branch ?? `ticket/${ticket}`;
const branchError = validateBranchName(branch);
if (branchError !== null) {
  fail(branchError);
}

const base = options.base ?? "HEAD";
const root = repoRoot();
const worktreesDir = path.resolve(root, ".worktrees");
const directory = path.resolve(worktreesDir, ticket);

// --- path confinement ------------------------------------------------------

const relative = path.relative(worktreesDir, directory);
if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
  fail(`refusing to place a worktree outside ${worktreesDir}: ${directory}`);
}
for (const forbidden of ["/tmp", "/private/tmp"]) {
  const prefix = path.resolve(forbidden);
  if (directory === prefix || directory.startsWith(prefix + path.sep)) {
    fail(`refusing to place a worktree on ${forbidden}: ${directory}`);
  }
}

// --- existing worktree, branch and path conflicts --------------------------

const records = worktreeRecords(root);
const registered = records.find((record) => record.path === directory);
const pathExists = existsSync(directory);

function persistInfo(): { persistDir: string; persistNote: string } {
  const configured = configuredPersistDir(root);
  if (configured !== null) {
    return { persistDir: configured, persistNote: "configured in wrangler.jsonc" };
  }
  return {
    persistDir: path.join(directory, ".wrangler", "state"),
    persistNote: "private to this worktree; parallel runs do not share state",
  };
}

function dependencies(): LinkReport[] {
  return [
    linkDependencies(
      path.join(root, "node_modules"),
      path.join(directory, "node_modules"),
      "node_modules",
    ),
    linkDependencies(
      path.join(root, "web", "node_modules"),
      path.join(directory, "web", "node_modules"),
      "web/node_modules",
    ),
  ];
}

if (pathExists && registered !== undefined) {
  if (registered.branch !== `refs/heads/${branch}`) {
    const actual = registered.branch?.replace(/^refs\/heads\//, "") ?? "a detached HEAD";
    fail(
      `${directory} is already a worktree on ${actual}, not ${branch}.\n` +
        `Choose another --ticket or --branch, or remove it with \`git worktree remove --force ${directory}\`.`,
    );
  }
  const port = await allocateWorktreePort(worktreesDir, directory);
  const persist = persistInfo();
  printReport({
    directory,
    branch,
    base: "existing worktree",
    baseShort: shortCommit(directory, "HEAD"),
    port,
    persistDir: persist.persistDir,
    persistNote: persist.persistNote,
    links: dependencies(),
    existing: true,
  });
  process.exit(0);
}

if (pathExists) {
  if (registered !== undefined) {
    fail(
      `${directory} is registered as a worktree but the directory is missing.\n` +
        `Run \`git worktree prune\` and retry, or choose another --ticket.`,
    );
  }
  fail(
    `${directory} already exists but is not a registered worktree.\n` +
      `Remove it or choose another --ticket.`,
  );
}

if (registered !== undefined) {
  fail(
    `${directory} is already registered as a worktree, but the directory does not exist.\n` +
      `Run \`git worktree prune\` and retry, or choose another --ticket.`,
  );
}

const conflict = branchConflict(root, branch);
if (conflict !== null) {
  fail(conflict);
}

// --- base ref --------------------------------------------------------------

const baseCommit = gitOrFail(
  ["rev-parse", "--verify", `${base}^{commit}`],
  `resolving base ${base}`,
  root,
);
const baseShort = shortCommit(root, baseCommit.stdout.trim());

// --- create ----------------------------------------------------------------

mkdirSync(worktreesDir, { recursive: true });
const port = await allocateWorktreePort(worktreesDir, directory);

const add = git(["worktree", "add", "-b", branch, directory, base], root);
if (add.status !== 0) {
  const detail = add.stderr.trim() || add.stdout.trim() || `git exited ${add.status}`;
  fail(`creating the worktree failed.\n${detail}`);
}

const links = dependencies();
if (links.some((link) => link.detail.startsWith("failed"))) {
  rollback(
    directory,
    branch,
    links,
    `could not link dependencies.\n${links
      .filter((link) => link.detail.startsWith("failed"))
      .map((link) => `${link.label}: ${link.detail}`)
      .join("\n")}`,
  );
}

const persist = persistInfo();
printReport({
  directory,
  branch,
  base,
  baseShort,
  port,
  persistDir: persist.persistDir,
  persistNote: persist.persistNote,
  links,
  existing: false,
});
