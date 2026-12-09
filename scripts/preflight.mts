/**
 * Local environment preflight.
 *
 *   npm run preflight
 *   node --import tsx scripts/preflight.mts --expected-major 25
 *
 * Fails before a test run or deploy when the machine cannot support the repo:
 * wrong Node major, too little free disk, or a missing/empty install. Every
 * failure prints the command that fixes it. The expected Node major comes from
 * `.nvmrc` unless `--expected-major` overrides it. When the running major is
 * wrong but nvm has the pinned one, the script re-runs itself under it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statfsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MIN_FREE_BYTES = 2 * 1024 ** 3;
const NVM_NODE_ROOT = path.join(os.homedir(), ".nvm", "versions", "node");
const REEXEC_MARKER = "TUXPOOL_PREFLIGHT_REEXEC";

const USAGE = `usage: npm run preflight [-- --expected-major <major>]

  --expected-major <major>  check against this Node major instead of .nvmrc
  --help, -h                show this message

The repo root is resolved from this script's location, so any cwd works.`;

// Install sentinels: a real `npm ci` leaves these non-empty. Zero-byte files
// mean a copy (or a full disk) interrupted the install.
const SENTINELS = [
  "node_modules/tsx/package.json",
  "node_modules/wrangler/package.json",
  "web/node_modules/vite/package.json",
];

function fail(message: string): never {
  const indented = message
    .split("\n")
    .map((line) => (line === "" ? "" : `  ${line}`))
    .join("\n");
  console.error(`preflight: FAIL\n${indented}`);
  process.exit(1);
}

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    fail(`could not read ${file}: ${(error as Error).message}`);
  }
}

/** `.nvmrc` may hold a major, a full version, or either with a leading `v`. */
function parseMajor(value: string): number | null {
  const match = /^v?(\d+)(?:\.\d+)*$/.exec(value.trim());
  return match === null ? null : Number(match[1]);
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/** Newest installed nvm version whose major matches, or null. */
function findNvmVersion(major: number): string | null {
  try {
    const versions = readdirSync(NVM_NODE_ROOT)
      .filter((name) => new RegExp(`^v${major}(?:\\.|$)`).test(name))
      .sort((left, right) => {
        const a = left.slice(1).split(".").map(Number);
        const b = right.slice(1).split(".").map(Number);
        for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
          const diff = (b[index] ?? 0) - (a[index] ?? 0);
          if (diff !== 0) return diff;
        }
        return 0;
      });
    return versions[0] ?? null;
  } catch {
    return null;
  }
}

function nvmBinLine(version: string): string {
  return `export PATH="$HOME/.nvm/versions/node/${version}/bin:$PATH"`;
}

let override: number | undefined;
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index += 1) {
  const argument = args[index] ?? "";
  if (argument === "--help" || argument === "-h") {
    console.log(USAGE);
    process.exit(0);
  }
  if (argument === "--expected-major" || argument.startsWith("--expected-major=")) {
    const inline = argument.startsWith("--expected-major=");
    const value = inline ? argument.slice(argument.indexOf("=") + 1) : args[index + 1];
    if (value === undefined || !/^\d+$/.test(value)) {
      fail(`--expected-major needs a major such as 22, got: ${value ?? "(nothing)"}\n\n${USAGE}`);
    }
    override = Number(value);
    if (!inline) index += 1;
    continue;
  }
  fail(`unknown argument: ${argument}\n\n${USAGE}`);
}

let expected: number;
let pin: string;
let pinnedVersion: string | null = null;
if (override !== undefined) {
  expected = override;
  pin = `--expected-major ${override}`;
} else {
  const nvmrcPath = path.join(ROOT, ".nvmrc");
  if (!existsSync(nvmrcPath)) {
    fail(
      `no .nvmrc in ${ROOT}\n\n` +
        "The pinned Node major is the contract; add one, e.g. `echo 22 > .nvmrc`.",
    );
  }
  const raw = readText(nvmrcPath);
  const parsed = parseMajor(raw);
  if (parsed === null) {
    fail(
      `.nvmrc does not name a Node major: ${JSON.stringify(raw.trim())}\n\n` +
        "Expected a major or version such as 22, 22.23.2 or v22.23.2.",
    );
  }
  expected = parsed;
  pin = `.nvmrc (${raw.trim()})`;
  const trimmed = raw.trim().replace(/^v/, "");
  if (trimmed.includes(".")) pinnedVersion = `v${trimmed}`;
}

const actual = process.versions.node;
const actualMajor = Number(actual.split(".")[0]);
if (actualMajor !== expected) {
  const installed = findNvmVersion(expected);
  const binDir = installed === null ? null : path.join(NVM_NODE_ROOT, installed, "bin");
  if (binDir !== null && existsSync(path.join(binDir, "node")) && !process.env[REEXEC_MARKER]) {
    // Re-run under the pinned Node, keeping the loader flags and arguments.
    const argv = [...process.execArgv, ...process.argv.slice(1)];
    const result = spawnSync(path.join(binDir, "node"), argv, {
      cwd: process.cwd(),
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ""}`, [REEXEC_MARKER]: "1" },
      stdio: "inherit",
    });
    if (result.error) {
      fail(`could not re-run under Node ${expected}: ${result.error.message}`);
    }
    process.exit(result.status ?? 1);
  }
  const suggestion =
    installed !== null
      ? nvmBinLine(installed)
      : nvmBinLine(pinnedVersion ?? `v${expected}.x`);
  const cause =
    installed === null
      ? `No Node v${expected} install was found under $HOME/.nvm/versions/node.\n` +
        `Install it with \`nvm install ${expected}\`, then use:\n${suggestion}`
      : `Use:\n${suggestion}`;
  fail(`expected Node ${expected} from ${pin}; found v${actual}.\n\n${cause}`);
}

const problems: string[] = [];

let freeBytes = 0;
let totalBytes = 0;
try {
  const fs = statfsSync(ROOT);
  freeBytes = Number(fs.bavail) * Number(fs.bsize);
  totalBytes = Number(fs.blocks) * Number(fs.bsize);
  if (freeBytes < MIN_FREE_BYTES) {
    problems.push(
      `Only ${formatBytes(freeBytes)} free of ${formatBytes(totalBytes)} on the filesystem holding ${ROOT}.\n` +
        `  At least ${formatBytes(MIN_FREE_BYTES)} is required for installs and worktree hardlinks. Free some disk and retry.`,
    );
  }
} catch (error) {
  problems.push(`Could not read free space for ${ROOT}: ${(error as Error).message}`);
}

const missing = SENTINELS.filter((relative) => {
  const absolute = path.join(ROOT, relative);
  if (!existsSync(absolute)) return true;
  try {
    return statSync(absolute).size === 0;
  } catch {
    return true;
  }
});
if (missing.length > 0) {
  problems.push(
    `Install is missing or empty: ${missing.join(", ")}.\n` +
      `  Reinstall with \`npm ci\` and \`npm --prefix web ci\` in ${ROOT}.`,
  );
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`preflight: FAIL\n  ${problem}\n`);
  process.exit(1);
}

console.log(
  `preflight: OK (Node v${actual} matches major ${expected}, ` +
    `${formatBytes(freeBytes)} free of ${formatBytes(totalBytes)}, ` +
    `${SENTINELS.length} install sentinels present)`,
);
