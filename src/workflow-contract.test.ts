/**
 * Every output the runner step reads must name a key the runner publishes.
 *
 * `recycle=true` versus `recycle == 'yes'` silently disabled every recycle until
 * a live run found it. The literal value is guarded in workflow-cadence.test.ts;
 * this check covers the class: the runner step reading `steps.run.outputs.<key>`
 * that scripts/runner.mts never writes with `output("<key>", ...)` would see an
 * empty string and quietly take the wrong branch.
 *
 * Only `steps.run.outputs` is checked against the runner. A workflow may read a
 * third-party action's output (`steps.checkout.outputs.commit`), which no script
 * in this repo emits; treating every `steps.<id>.outputs.<key>` as the runner's
 * would flag those as broken. Both slot.yml and live-slot.yml give the runner
 * `id: run`.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const workflows = join(repo, ".github", "workflows");
const runner = join(repo, "scripts", "runner.mts");

/** The keys a script publishes through `output("<key>", ...)` calls. */
function emittedKeys(script: string): Set<string> {
  const keys = new Set<string>();
  for (const match of script.matchAll(/\boutput\(\s*["']([^"']+)["']\s*,/g)) {
    keys.add(match[1]);
  }
  return keys;
}

/** The key of every `steps.<id>.outputs.<key>` reference in a workflow. */
function referencedKeys(workflow: string): string[] {
  const keys: string[] = [];
  for (const match of workflow.matchAll(
    /\bsteps\.[A-Za-z0-9_-]+\.outputs\.([A-Za-z0-9_-]+)/g,
  )) {
    keys.push(match[1]);
  }
  return keys;
}

/** The key of every `steps.run.outputs.<key>` reference: the runner step's. */
function runnerOutputKeys(workflow: string): string[] {
  const keys: string[] = [];
  for (const match of workflow.matchAll(
    /\bsteps\.run\.outputs\.([A-Za-z0-9_-]+)/g,
  )) {
    keys.push(match[1]);
  }
  return keys;
}

/**
 * The referenced keys the runner never publishes. Naming the key, rather than
 * returning a boolean, lets the real check report both the workflow and the
 * broken contract instead of just "something is wrong".
 */
function unreferencedKeys(
  references: readonly string[],
  emitted: ReadonlySet<string>,
): string[] {
  return references.filter((key) => !emitted.has(key));
}

test("emittedKeys reads the key from each output(...) call", () => {
  const keys = emittedKeys(
    [
      'output("recycle", result.recycle ? "yes" : "no");',
      "output('egress_ip', result.bucket.clientIp ?? '');",
      'console.log("output(\\"not_a_key\\", 1)");',
    ].join("\n"),
  );
  assert.deepEqual([...keys].sort(), ["egress_ip", "recycle"]);
});

test("referencedKeys reads every steps.<id>.outputs.<key> reference", () => {
  const workflow = [
    "if: steps.run.outputs.recycle == 'yes'",
    "run: echo ${{ steps.run.outputs.reason }}",
    "run: echo ${{ steps.fetch.outputs.egress_ip }}",
    "run: echo ${{ steps.checkout.outputs.commit }}",
  ].join("\n");
  assert.deepEqual(referencedKeys(workflow), [
    "recycle",
    "reason",
    "egress_ip",
    "commit",
  ]);
});

test("runnerOutputKeys ignores a third-party step's output", () => {
  const workflow =
    "run: echo ${{ steps.checkout.outputs.commit }} ${{ steps.run.outputs.recycle }}";
  assert.deepEqual(runnerOutputKeys(workflow), ["recycle"]);
});

test("a reference the runner emits is not reported", () => {
  const emitted = emittedKeys('output("recycle", "yes");');
  assert.deepEqual(
    unreferencedKeys(runnerOutputKeys("if: steps.run.outputs.recycle == 'yes'"), emitted),
    [],
  );
});

test("a reference the runner never emits is reported by key", () => {
  const emitted = emittedKeys('output("recycle", "yes");');
  assert.deepEqual(
    unreferencedKeys(runnerOutputKeys("if: steps.run.outputs.foo == 'yes'"), emitted),
    ["foo"],
  );
});

test("every runner-step output reference names a key scripts/runner.mts emits", () => {
  const emitted = emittedKeys(readFileSync(runner, "utf8"));
  assert.ok(emitted.size > 0, "scripts/runner.mts must publish at least one output");

  const offenders: string[] = [];
  for (const entry of readdirSync(workflows, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.ya?ml$/.test(entry.name)) continue;
    const text = readFileSync(join(workflows, entry.name), "utf8");
    for (const key of unreferencedKeys(runnerOutputKeys(text), emitted)) {
      offenders.push(`${entry.name}: steps.run.outputs.${key}`);
    }
  }

  assert.deepEqual(
    offenders,
    [],
    "the runner step may only read outputs scripts/runner.mts publishes with " +
      `output(...); it never emits: ${offenders.join(", ")}`,
  );
});
