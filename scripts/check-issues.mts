/**
 * Validate the local issue tracker.
 *
 *   npm run check:issues
 *
 * Every `.scratch/<feature>/issues/*.md` must:
 *   - have a filename matching `NN-slug.md` (`NN` is two digits, slug is
 *     lowercase words joined by hyphens);
 *   - contain exactly one plain `Status: <label>` line, using one of the
 *     canonical labels below;
 *   - contain no bold `**Status:**` line.
 *
 * A failure names the file and the reason and exits non-zero.
 *
 * By default only tracked issue files are checked, so uncommitted scratch work
 * does not fail CI. Pass `--all` to include untracked tickets as well.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRATCH = join(ROOT, ".scratch");
const FILENAME = /^\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const STATUS = /^Status: (.+)$/;
const LABELS = new Set([
  "needs-triage",
  "needs-info",
  "ready-for-agent",
  "ready-for-human",
  "wontfix",
  "resolved",
]);

interface Problem {
  file: string;
  reason: string;
}

const problems: Problem[] = [];
let checked = 0;

function report(file: string, reason: string): void {
  problems.push({ file, reason });
}

function checkFile(path: string, name: string): void {
  checked += 1;
  if (!FILENAME.test(name)) {
    report(path, `filename "${name}" does not match NN-slug.md`);
  }

  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    report(path, `could not be read: ${message}`);
    return;
  }

  const lines = contents.split(/\r?\n/);
  const statuses: string[] = [];
  for (const line of lines) {
    if (/\*\*Status:\*\*/.test(line)) {
      report(path, "uses bold **Status:**; write a plain `Status: <label>` line");
    }
    const match = STATUS.exec(line);
    if (match !== null && match[1] !== undefined) statuses.push(match[1]);
  }

  if (statuses.length === 0) {
    report(path, "no plain `Status: <label>` line");
    return;
  }
  if (statuses.length > 1) {
    report(path, `has ${statuses.length} Status lines; keep exactly one`);
  }
  for (const label of statuses) {
    if (!LABELS.has(label)) {
      report(path, `invalid status "${label}"; expected one of ${[...LABELS].join(", ")}`);
    }
  }
}

function checkFeature(directory: string): void {
  const issues = join(SCRATCH, directory, "issues");
  let entries: string[];
  try {
    if (!statSync(issues).isDirectory()) return;
    entries = readdirSync(issues);
  } catch {
    return;
  }
  for (const entry of entries.sort()) {
    if (!entry.endsWith(".md")) continue;
    checkFile(join(issues, entry), entry);
  }
}

/** Tracked issue paths, or null when this is not a git checkout. */
function trackedIssues(): string[] | null {
  try {
    const output = execFileSync("git", ["ls-files", "-z", "--", ".scratch"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    return output
      .split("\0")
      .filter((path) => /^\.scratch\/[^/]+\/issues\/[^/]+\.md$/.test(path));
  } catch {
    return null;
  }
}

function main(): void {
  const all = process.argv.includes("--all");
  const tracked = all ? null : trackedIssues();
  if (tracked !== null) {
    for (const path of tracked.sort()) {
      checkFile(join(ROOT, path), basename(path));
    }
    finish();
    return;
  }

  let features: string[];
  try {
    features = readdirSync(SCRATCH).sort();
  } catch {
    console.log("check:issues: no .scratch directory; nothing to check");
    return;
  }

  for (const feature of features) {
    if (feature.startsWith(".")) continue;
    try {
      if (!statSync(join(SCRATCH, feature)).isDirectory()) continue;
    } catch {
      continue;
    }
    checkFeature(feature);
  }

  finish();
}

function finish(): void {
  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(`${problem.file}: ${problem.reason}`);
    }
    console.error(`\ncheck:issues failed with ${problems.length} problem(s) in ${checked} file(s).`);
    process.exit(1);
  }

  console.log(`check:issues passed ${checked} issue file(s).`);
}

main();
