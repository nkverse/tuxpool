/**
 * The canonical-helper guardrail, driven against in-memory sources.
 *
 * What matters here: raw identity prefix parsing/construction is reported at
 * its line, duplicate local host validators are reported, and human log text,
 * comments, URLs, the canonical protocol implementation and clean calls to the
 * canonical helpers are all allowed.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  CANONICAL_PROTOCOL_FILE,
  findCanonicalViolations,
  type Issue,
  type SourceFile,
} from "./check-canonical.mts";

function check(text: string, path = "src/demo.ts"): Issue[] {
  const file: SourceFile = { path, text };
  return findCanonicalViolations([file]);
}

test("raw prefix checks and slices are reported at their lines", () => {
  const issues = check(
    [
      'const a = identity.startsWith("vpngate:");',
      "const b = identity.startsWith('p2p:');",
      'const c = identity.slice("vpngate:".length);',
      "const d = identity.slice('p2p:'.length);",
      "",
    ].join("\n"),
  );

  assert.deepEqual(
    issues.map((issue) => issue.line),
    [1, 2, 3, 4],
  );
  assert.equal(issues[0]?.file, "src/demo.ts");
  assert.match(issues[0]?.message ?? "", /vpngate:/);
  assert.match(issues[0]?.message ?? "", /canonical protocol helper/);
  assert.match(issues[1]?.message ?? "", /p2p:/);
});

test("raw identity literal and template construction is reported", () => {
  const issues = check(
    [
      "const a = `vpngate:${host}`;",
      'const b = "vpngate:" + host;',
      "const c = `p2p:socks5:${host}:${port}`;",
      "const d = 'p2p:' + key;",
      "",
    ].join("\n"),
  );

  assert.deepEqual(
    issues.map((issue) => issue.line),
    [1, 2, 3, 4],
  );
  assert.match(issues[2]?.message ?? "", /p2p:/);
});

test("human log text, comments, URLs and doc examples are allowed", () => {
  const issues = check(
    [
      "log(`vpngate: tunnel ${identity} ready on ${endpoint}`);",
      'log("vpngate: US exit list unavailable");',
      "log('p2p: probe completed');",
      '// const key = `vpngate:${host}`;',
      '/* const key = id.startsWith("p2p:"); */',
      "const doc = `vpngate:<HostName>`;",
      'const url = "https://vgate.example.test/vpngate:foo";',
      "",
    ].join("\n"),
  );

  assert.deepEqual(issues, []);
});

test("duplicate local host validators are reported outside the protocol file", () => {
  const issues = check(
    [
      "function demo(host: string) {",
      "  function isValidHostname(host: string) {",
      "    return host.length > 0;",
      "  }",
      "  return isValidHostname(host);",
      "}",
      "const isValidHostname = (host: string) => host.length > 0;",
      "",
    ].join("\n"),
  );

  assert.deepEqual(
    issues.map((issue) => issue.line),
    [2, 7],
  );
  assert.match(issues[0]?.message ?? "", /isValidHostname/);
});

test("the canonical protocol implementation is allowed to use raw prefixes", () => {
  const issues = check(
    [
      'if (identity.startsWith("vpngate:")) {',
      '  const host = identity.slice("vpngate:".length);',
      "  return `vpngate:${host}`;",
      "}",
      "export function isValidHostname() { return true; }",
      "",
    ].join("\n"),
    CANONICAL_PROTOCOL_FILE,
  );

  assert.deepEqual(issues, []);
});

test("clean code using canonical helpers reports nothing", () => {
  const issues = check(
    [
      'import { parseExitIdentity, exitIdentity } from "@tuxpool/protocol";',
      "const parsed = parseExitIdentity(identity);",
      "const key = exitIdentity(record);",
      "log(`vpngate: ready ${key}`);",
      "",
    ].join("\n"),
  );

  assert.deepEqual(issues, []);
});
