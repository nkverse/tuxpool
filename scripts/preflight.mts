/**
 * Local environment preflight.
 *
 *   npm run preflight
 *
 * Fails before a test run or deploy when the machine cannot support the repo:
 * wrong Node major, too little free disk, or a missing/empty install. Every
 * failure prints the command that fixes it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statfsSync, statSync } from "node:fs";
import path from "node:path";

const EXPECTED_NODE_MAJOR = 22;
const MIN_FREE_BYTES = 2 * 1024 ** 3;

// Install sentinels: a real `npm ci` leaves these non-empty. Zero-byte files
// mean a copy (or a full disk) interrupted the install.
const SENTINELS = [
  "node_modules/tsx/package.json",
  "node_modules/wrangler/package.json",
  "web/node_modules/vite/package.json",
];

function repoRoot(): string {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (result.status === 0 && result.stdout.trim()) return result.stdout.trim();
  return process.cwd();
}

function formatBytes(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

const root = repoRoot();
const problems: string[] = [];

const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor !== EXPECTED_NODE_MAJOR) {
  let pinned = String(EXPECTED_NODE_MAJOR);
  try {
    const nvmrc = readFileSync(path.join(root, ".nvmrc"), "utf8").trim();
    if (nvmrc) pinned = nvmrc;
  } catch {
    // .nvmrc is optional; the major check above is the real gate.
  }
  problems.push(
    `Node ${EXPECTED_NODE_MAJOR} is required (repo pins ${pinned}); found ${process.version}.\n` +
      `  Node 25 breaks wrangler. Run \`nvm use\` (or \`nvm install ${pinned} && nvm use ${pinned}\`) and retry.`,
  );
}

let freeBytes = 0;
let totalBytes = 0;
try {
  const fs = statfsSync(root);
  freeBytes = Number(fs.bavail) * Number(fs.bsize);
  totalBytes = Number(fs.blocks) * Number(fs.bsize);
  if (freeBytes < MIN_FREE_BYTES) {
    problems.push(
      `Only ${formatBytes(freeBytes)} free of ${formatBytes(totalBytes)} on the filesystem holding ${root}.\n` +
        `  At least ${formatBytes(MIN_FREE_BYTES)} is required for installs and worktree hardlinks. Free some disk and retry.`,
    );
  }
} catch (error) {
  problems.push(`Could not read free space for ${root}: ${(error as Error).message}`);
}

const missing = SENTINELS.filter((relative) => {
  const absolute = path.join(root, relative);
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
      `  Reinstall with \`npm ci\` and \`npm --prefix web ci\` in ${root}.`,
  );
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`preflight: FAIL\n  ${problem}\n`);
  process.exit(1);
}

console.log(
  `preflight: OK (Node ${process.version}, ${formatBytes(freeBytes)} free of ${formatBytes(totalBytes)}, ` +
    `${SENTINELS.length} install sentinels present)`,
);
