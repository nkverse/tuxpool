/**
 * Reject temporary debug/WIP commits before they land.
 *
 *   node --import tsx scripts/check-commits.mts --pre-push
 *   node --import tsx scripts/check-commits.mts origin/main..HEAD
 *
 * A commit subject is disallowed when it starts with `debug` or `wip`
 * (optionally scoped or followed by a colon/space), for example `debug: log`,
 * `wip`, `WIP: something` or `debug(parser): trace`. Squash or reword those
 * commits before pushing. Exit 0 when every checked commit is allowed, 1 when
 * an offending commit is found.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DISALLOWED_SUBJECT = /^(debug|wip)(\(|:|\s|$)/i;
const ZERO_SHA = /^0+$/;

const USAGE = `usage: node --import tsx scripts/check-commits.mts [--pre-push | <range>]

  --pre-push   read pre-push stdin ref updates and check only commits being pushed
  <range>      check commits in a git revision range, e.g. origin/main..HEAD
  --help, -h   show this message

Rejects subjects matching /^(debug|wip)(\\(|:|\\s|$)/i.`;

export interface CommitSubject {
  hash: string;
  subject: string;
}

/** Whether a commit subject is a disallowed debug/WIP subject. */
export function isDisallowedSubject(subject: string): boolean {
  return DISALLOWED_SUBJECT.test(subject.trim());
}

/** Keep only the disallowed subjects, preserving their order. */
export function findDisallowedSubjects(subjects: string[]): string[] {
  return subjects.filter((subject) => isDisallowedSubject(subject));
}

/** Render offending commits as `<hash> <subject>` lines, preserving their order. */
export function disallowedCommitLines(commits: CommitSubject[]): string[] {
  return commits
    .filter((commit) => isDisallowedSubject(commit.subject))
    .map((commit) => `${commit.hash} ${commit.subject}`);
}

function parseCommitLog(output: string): CommitSubject[] {
  const commits: CommitSubject[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (line === "") continue;
    const tab = line.indexOf("\t");
    if (tab === -1) continue;
    commits.push({ hash: line.slice(0, tab), subject: line.slice(tab + 1) });
  }
  return commits;
}

function logCommits(revisionArgs: string[]): CommitSubject[] {
  const result = spawnSync("git", ["log", "--format=%H%x09%s", ...revisionArgs], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    const detail =
      (result.stderr ?? "").trim() || (result.stdout ?? "").trim() || `git exited ${result.status}`;
    throw new Error(`git log ${revisionArgs.join(" ")} failed: ${detail}`);
  }
  return parseCommitLog(result.stdout ?? "");
}

function hasRef(ref: string): boolean {
  const result = spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], {
    encoding: "utf8",
  });
  return result.status === 0;
}

function prePushCommits(): CommitSubject[] {
  const stdin = readFileSync(0, "utf8");
  const commits: CommitSubject[] = [];
  for (const line of stdin.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const fields = trimmed.split(/\s+/);
    if (fields.length < 4) {
      throw new Error(`malformed pre-push input line: ${trimmed}`);
    }
    const localSha = fields[1] ?? "";
    const remoteSha = fields[3] ?? "";
    if (ZERO_SHA.test(localSha)) continue;
    if (ZERO_SHA.test(remoteSha)) {
      if (hasRef("refs/remotes/origin/main")) {
        commits.push(...logCommits([`refs/remotes/origin/main..${localSha}`]));
      } else {
        commits.push(...logCommits([localSha, "--not", "--remotes"]));
      }
    } else {
      commits.push(...logCommits([`${remoteSha}..${localSha}`]));
    }
  }
  return commits;
}

function main(): number {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
    return 0;
  }

  const prePush = args.includes("--pre-push");
  const positional = args.filter((arg) => arg !== "--pre-push");
  if (prePush && positional.length > 0) {
    console.error(USAGE);
    return 2;
  }
  if (!prePush && positional.length !== 1) {
    console.error(USAGE);
    return 2;
  }

  try {
    const commits = prePush ? prePushCommits() : logCommits([positional[0] ?? "HEAD"]);
    const offending = disallowedCommitLines(commits);
    if (offending.length > 0) {
      for (const line of offending) console.error(line);
      return 1;
    }
    return 0;
  } catch (error) {
    console.error(`check-commits: ${(error as Error).message}`);
    return 1;
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
