/**
 * The repo-ref guardrail, driven against in-memory sources.
 *
 * What matters here: non-canonical GitHub and SSH URLs to this repository are
 * reported at their line, non-canonical GITHUB_REPO values are reported,
 * canonical references and other repositories are allowed, and historical
 * records stay skipped.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  canonicalRepositoryFromPackageJson,
  findRepoRefIssues,
  isExcludedFile,
  type CanonicalRepository,
  type Issue,
  type SourceFile,
} from "./check-repo-refs.mts";

const canonical: CanonicalRepository = { owner: "cipherlogs", repo: "tuxpool" };
const githubHost = "github.com";

function check(text: string, path = "src/demo.ts"): Issue[] {
  const file: SourceFile = { path, text };
  return findRepoRefIssues([file], canonical);
}

/** Build a non-canonical fixture without spelling it as a repo reference here. */
function staleUrl(owner: string, suffix = ""): string {
  return `${githubHost}/${owner}/tuxpool${suffix}`;
}

function staleSsh(owner: string): string {
  return `git@${githubHost}:${owner}/tuxpool.git`;
}

test("canonical repository comes from package.json repository URL", () => {
  assert.deepEqual(
    canonicalRepositoryFromPackageJson(
      JSON.stringify({
        repository: { type: "git", url: "https://github.com/cipherlogs/tuxpool.git" },
      }),
    ),
    canonical,
  );
  assert.deepEqual(
    canonicalRepositoryFromPackageJson(
      JSON.stringify({ repository: "git@github.com:cipherlogs/tuxpool.git" }),
    ),
    canonical,
  );
});

test("non-canonical GitHub and SSH references are reported at their lines", () => {
  const issues = check(
    [
      `const a = "https://${staleUrl("nkverse", "/actions")}";`,
      `const b = "${staleSsh("some-owner")}";`,
      `const c = "${staleUrl("merged-owner")}";`,
      "",
    ].join("\n"),
  );

  assert.deepEqual(
    issues.map((issue) => issue.line),
    [1, 2, 3],
  );
  assert.equal(issues[0]?.file, "src/demo.ts");
  assert.match(issues[0]?.message ?? "", /non-canonical repository owner "nkverse"/);
  assert.match(issues[1]?.message ?? "", /non-canonical repository owner "some-owner"/);
  assert.match(issues[2]?.message ?? "", /non-canonical repository owner "merged-owner"/);
  assert.match(issues[0]?.message ?? "", /expected cipherlogs\/tuxpool/);
});

test("canonical references and other repositories are allowed", () => {
  const issues = check(
    [
      'const a = "https://github.com/cipherlogs/tuxpool/actions";',
      'const b = "git@github.com:cipherlogs/tuxpool.git";',
      'const c = "https://github.com/cipherlogs/infra";',
      'GITHUB_REPO: "owner/repo",',
      "",
    ].join("\n"),
  );

  assert.deepEqual(issues, []);
});

test("non-canonical GITHUB_REPO defaults and values are reported", () => {
  const oldValue = "other-owner/tuxpool";
  const issues = check(
    [
      'GITHUB_REPO: env.GITHUB_REPO ?? "cipherlogs/tuxpool",',
      `GITHUB_REPO: env.GITHUB_REPO ?? "${oldValue}",`,
      `"GITHUB_REPO": "${oldValue}",`,
      "",
    ].join("\n"),
  );

  assert.deepEqual(
    issues.map((issue) => issue.line),
    [2, 3],
  );
  assert.match(issues[0]?.message ?? "", /non-canonical repository owner "other-owner"/);
});

test("historical records and the lockfile are excluded", () => {
  const oldUrl = staleUrl("nkverse", "/actions");
  const excluded = [
    ".scratch/self-hosted-pool/issues/09-note.md",
    "docs/measurements.md",
    "docs/slot-gateway-review.md",
    "package-lock.json",
  ];
  for (const file of excluded) assert.equal(isExcludedFile(file), true, file);

  const issues = findRepoRefIssues(
    excluded.map((path) => ({ path, text: `https://${oldUrl}/actions` })),
    canonical,
  );
  assert.deepEqual(issues, []);
});
