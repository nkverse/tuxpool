/**
 * Guardrail: operational repository references must point at the canonical
 * repository declared in package.json `repository`.
 *
 *   node --import tsx scripts/check-repo-refs.mts
 *
 * Scans tracked files (`git ls-files`), skipping historical records
 * (`.scratch/**`, `docs/measurements.md`, `docs/slot-gateway-review.md`) and
 * the lockfile. It fails when any line references a non-canonical owner for
 * this repository through a GitHub URL, an SSH clone URL, or a `GITHUB_REPO`
 * default or value. Prints `path:line: message`. Exit 0 when clean, 1 when a
 * stale reference is found.
 */
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export interface Issue {
  file: string;
  line: number;
  message: string;
}

export interface SourceFile {
  path: string;
  text: string;
}

export interface CanonicalRepository {
  owner: string;
  repo: string;
}

/** Historical records and the lockfile are excluded from the scan. */
export const EXCLUDED_FILES = new Set([
  "docs/measurements.md",
  "docs/slot-gateway-review.md",
  "package-lock.json",
]);
export const EXCLUDED_PREFIXES = [".scratch/"];

function usage(): string {
  return [
    "usage: npm run check:repo-refs",
    "",
    "Checks tracked files for non-canonical owner references to the repository",
    "named in package.json `repository`: GitHub and SSH clone URLs plus",
    "`GITHUB_REPO` defaults and values for `<owner>/<repo>`.",
    "",
    "Skips historical records: .scratch/**, docs/measurements.md,",
    "docs/slot-gateway-review.md and package-lock.json.",
    "",
    "Options:",
    "  -h, --help   print this message and exit 0",
  ].join("\n");
}

function normalizePath(file: string): string {
  return file.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function isExcludedFile(file: string): boolean {
  const normalized = normalizePath(file);
  if (EXCLUDED_FILES.has(normalized)) return true;
  return EXCLUDED_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Read owner and repo from a package.json repository URL. */
export function canonicalRepositoryFromPackageJson(text: string): CanonicalRepository {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("package.json is not a JSON object");
  }
  const field = (parsed as Record<string, unknown>).repository;
  let url: unknown;
  if (typeof field === "string") {
    url = field;
  } else if (typeof field === "object" && field !== null && !Array.isArray(field)) {
    url = (field as Record<string, unknown>).url;
  }
  if (typeof url !== "string" || url.trim() === "") {
    throw new Error('package.json is missing `repository.url`');
  }
  const cleaned = url.trim().replace(/\.git$/, "");
  const match = /github\.com[:/]([^/]+)\/([^/]+)$/.exec(cleaned);
  if (match === null) {
    throw new Error(`package.json repository URL is not a GitHub repository: ${url}`);
  }
  return { owner: match[1] ?? "", repo: match[2] ?? "" };
}

/**
 * Locate the first non-canonical owner on one line: a GitHub/SSH URL to
 * `<owner>/<repo>`, or an owner pair on a line naming `GITHUB_REPO`.
 */
function violatingOwner(
  line: string,
  canonical: CanonicalRepository,
): { owner: string; excerpt: string } | null {
  const repoPattern = escapeRegExp(canonical.repo);
  const suffix = `(?![A-Za-z0-9_-])`;
  const urlPattern = new RegExp(
    `github\\.com[:/]([A-Za-z0-9_.-]+)/${repoPattern}${suffix}`,
    "gi",
  );
  const canonicalOwner = canonical.owner.toLowerCase();
  for (const match of line.matchAll(urlPattern)) {
    const owner = match[1] ?? "";
    if (owner.toLowerCase() !== canonicalOwner) {
      return { owner, excerpt: match[0] };
    }
  }
  if (/\bGITHUB_REPO\b/.test(line)) {
    const valuePattern = new RegExp(
      `([A-Za-z0-9_.-]+)/${repoPattern}${suffix}`,
      "gi",
    );
    for (const match of line.matchAll(valuePattern)) {
      const owner = match[1] ?? "";
      if (owner.toLowerCase() !== canonicalOwner) {
        return { owner, excerpt: match[0] };
      }
    }
  }
  return null;
}

/**
 * Audit in-memory sources for stale repository owner references. Pure: no
 * filesystem access, so tests can drive it with in-memory files.
 */
export function findRepoRefIssues(
  files: SourceFile[],
  canonical: CanonicalRepository,
): Issue[] {
  const issues: Issue[] = [];
  for (const file of files) {
    if (isExcludedFile(file.path)) continue;
    const lines = file.text.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      const bad = violatingOwner(line, canonical);
      if (bad === null) continue;
      issues.push({
        file: file.path,
        line: index + 1,
        message: `references non-canonical repository owner "${bad.owner}" in "${bad.excerpt}"; expected ${canonical.owner}/${canonical.repo}`,
      });
    }
  }
  return issues;
}

function git(args: string[], cwd: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

async function trackedSources(): Promise<SourceFile[]> {
  const listed = git(["ls-files", "-z"], root);
  if (listed.status !== 0) {
    throw new Error(
      `listing tracked files failed: ${listed.stderr.trim() || `git exited ${listed.status}`}`,
    );
  }
  const files: SourceFile[] = [];
  for (const relative of listed.stdout.split("\0")) {
    if (relative === "") continue;
    if (isExcludedFile(relative)) continue;
    const full = path.join(root, relative);
    let text: string;
    try {
      text = await readFile(full, "utf8");
    } catch (error) {
      throw new Error(`could not read ${relative}: ${(error as Error).message}`);
    }
    files.push({ path: relative, text });
  }
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

async function main(): Promise<number> {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(usage());
    return 0;
  }

  let canonical: CanonicalRepository;
  try {
    canonical = canonicalRepositoryFromPackageJson(
      await readFile(path.join(root, "package.json"), "utf8"),
    );
    const issues = findRepoRefIssues(await trackedSources(), canonical);
    for (const issue of issues) {
      console.error(`${issue.file}:${issue.line}: ${issue.message}`);
    }
    return issues.length === 0 ? 0 : 1;
  } catch (error) {
    console.error(`check-repo-refs: ${(error as Error).message}`);
    return 1;
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
