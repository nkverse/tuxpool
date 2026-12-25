/**
 * The prose check, driven against strings instead of the real `.scratch` tree.
 *
 * What matters here: an em dash, a tab and a lower-case heading are each
 * reported at the line they sit on, the same characters inside a fence are
 * skipped, and clean prose reports nothing.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { checkProse, checkSpecImplementation, type Issue, type SourceFile } from "./check-issues.mts";

function check(text: string): Issue[] {
  const file: SourceFile = { path: `.scratch/demo/spec.md`, text };
  return checkProse([file]);
}

test("an em dash is reported on its line and names the character", () => {
  const issues = check("# Clean title\n\nA sentence with an em dash \u2014 here.\n");

  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.file, ".scratch/demo/spec.md");
  assert.equal(issues[0]?.line, 3);
  assert.match(issues[0]?.message ?? "", /em dash \(U\+2014\)/);
});

test("a tab is reported on its line", () => {
  const issues = check("# Clean title\n\nA line\twith a tab.\n");

  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.line, 3);
  assert.match(issues[0]?.message ?? "", /tab character/);
});

test("a heading that starts lower case is reported on its line", () => {
  const issues = check("# Clean title\n\n## problem statement\n");

  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.line, 3);
  assert.match(issues[0]?.message ?? "", /lowercase "problem"/);
});

test("an em dash and a tab inside a fence are allowed, the same outside is reported", () => {
  const issues = check(
    [
      "# Clean title",
      "",
      "```text",
      "# a lower-case heading inside a fence is fine",
      "a \u2014 b",
      "a\tb",
      "```",
      "",
      "a \u2014 b",
      "a\tb",
      "",
    ].join("\n"),
  );

  assert.deepEqual(
    issues.map((issue) => issue.line),
    [9, 10],
  );
  assert.match(issues[0]?.message ?? "", /em dash \(U\+2014\)/);
  assert.match(issues[1]?.message ?? "", /tab character/);
});

test("clean prose reports nothing", () => {
  const issues = check(
    [
      "# Clean title",
      "",
      "Plain prose, no dash and no tab.",
      "",
      "## Another clean heading",
      "",
      "### cpaa keeps its own lower-case name",
      "",
      "```text",
      "# not a heading, so lower case is fine",
      "```",
      "",
    ].join("\n"),
  );

  assert.deepEqual(issues, []);
});

test("each file is reported with its own path", () => {
  const files: SourceFile[] = [
    { path: ".scratch/a/spec.md", text: "## bad heading\n" },
    { path: ".scratch/b/spec.md", text: "## Good heading\n" },
  ];

  const issues = checkProse(files);

  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.file, ".scratch/a/spec.md");
});

test("a spec whose tickets are all resolved must be implemented", () => {
  const issues = checkSpecImplementation(
    ".scratch/demo/spec.md",
    { value: "ready-for-agent", line: 3 },
    ["resolved", "resolved"],
  );

  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.file, ".scratch/demo/spec.md");
  assert.equal(issues[0]?.line, 3);
  assert.match(issues[0]?.message ?? "", /must be "implemented"/);
  assert.match(issues[0]?.message ?? "", /all 2 tickets are resolved/);
});

test("an implemented spec or an open ticket leaves the spec status alone", () => {
  const implemented = checkSpecImplementation(
    ".scratch/demo/spec.md",
    { value: "implemented", line: 3 },
    ["resolved", "resolved"],
  );
  const open = checkSpecImplementation(
    ".scratch/demo/spec.md",
    { value: "claimed", line: 3 },
    ["resolved", "claimed"],
  );
  const noTickets = checkSpecImplementation(
    ".scratch/demo/spec.md",
    { value: "needs-triage", line: 3 },
    [],
  );

  assert.deepEqual(implemented, []);
  assert.deepEqual(open, []);
  assert.deepEqual(noTickets, []);
});
