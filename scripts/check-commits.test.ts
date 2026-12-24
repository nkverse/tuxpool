/**
 * The commit-subject check, driven against in-memory commit lists.
 *
 * What matters here: temporary debug/WIP subjects are rejected, ordinary
 * subjects are allowed, and offending commits are reported as `<hash> <subject>`
 * lines in their original order.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  disallowedCommitLines,
  findDisallowedSubjects,
  isDisallowedSubject,
  type CommitSubject,
} from "./check-commits.mts";

test("debug and wip subjects are rejected", () => {
  for (const subject of [
    "debug",
    "debug: temporary logging",
    "debug(parser): trace tokens",
    "debug output",
    "wip",
    "wip: half done",
    "WIP(api): checkpoint",
    "Wip cleanup",
    "DEBUG",
  ]) {
    assert.equal(isDisallowedSubject(subject), true, subject);
  }
});

test("ordinary and merely similar subjects are allowed", () => {
  for (const subject of [
    "fix: remove debug logging",
    "debugging guide",
    "wipnote support",
    "feat: add worktree port registry",
    "chore: tidy",
  ]) {
    assert.equal(isDisallowedSubject(subject), false, subject);
  }
});

test("findDisallowedSubjects keeps only blocked subjects in order", () => {
  const subjects = [
    "feat: base",
    "wip: step one",
    "fix: allowed",
    "debug: trace",
    "wip(parser): more",
  ];

  assert.deepEqual(findDisallowedSubjects(subjects), [
    "wip: step one",
    "debug: trace",
    "wip(parser): more",
  ]);
});

test("offending commits are reported as hash and subject lines", () => {
  const commits: CommitSubject[] = [
    { hash: "1111111", subject: "feat: base" },
    { hash: "2222222", subject: "wip: step one" },
    { hash: "3333333", subject: "debug: trace" },
    { hash: "4444444", subject: "fix: cleanup" },
  ];

  assert.deepEqual(disallowedCommitLines(commits), [
    "2222222 wip: step one",
    "3333333 debug: trace",
  ]);
});

test("no offending commits reports no lines", () => {
  assert.deepEqual(
    disallowedCommitLines([
      { hash: "aaaaaaa", subject: "feat: one" },
      { hash: "bbbbbbb", subject: "fix: two" },
    ]),
    [],
  );
});
