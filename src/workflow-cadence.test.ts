/**
 * The slot workflow asks for a 30-second probe cadence.
 *
 * ADR-0001 §6 sets liveness probing at a 30-second interval, but the library
 * default stays at 60 seconds so callers and the test suite keep their cadence.
 * The workflow is therefore the only place that opts in, and this check is the
 * guard that stops a later edit from dropping the setting silently.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const workflow = join(here, "..", ".github", "workflows", "slot.yml");

/** The `run` step's env block, from its step id to the shell script it runs. */
function runStep(text: string): string {
  const start = text.indexOf("- id: run");
  assert.notEqual(start, -1, "the slot workflow must have a step with `id: run`");
  const end = text.indexOf("run: |", start);
  assert.notEqual(end, -1, "the slot workflow's run step must carry an env block");
  return text.slice(start, end);
}

/**
 * The recycle guard is a contract between two files: the workflow compares the
 * run step's `recycle` output to a literal, and the runner script writes it. A
 * `true`/`yes` mismatch silently disables every recycle, so the two are checked
 * against each other rather than each against its own memory.
 */
test("the runner's recycle output matches the workflow's guard", () => {
  const workflowText = readFileSync(workflow, "utf8");
  const guard = /steps\.run\.outputs\.recycle\s*==\s*'([^']+)'/.exec(workflowText);
  assert.ok(guard, "the recycle step must compare the run step's recycle output");
  const expected = guard[1];
  const script = readFileSync(join(here, "..", "scripts", "runner.mts"), "utf8");

  assert.ok(
    script.includes(`output("recycle", result.recycle ? "${expected}" : "no")`),
    `scripts/runner.mts must write recycle=${expected} when a Slot should recycle, ` +
      `because slot.yml only re-dispatches on recycle == '${expected}'`,
  );
});

test("the slot workflow probes held exits every 30 seconds", () => {
  const text = readFileSync(workflow, "utf8");
  const env = runStep(text);

  assert.match(
    env,
    /^\s*EXIT_PROBE_INTERVAL_MS:\s*"30000"\s*$/m,
    "the run step must set EXIT_PROBE_INTERVAL_MS: \"30000\" so a live Slot probes " +
      "at the ADR's 30-second cadence; the code default stays 60 s",
  );
});
