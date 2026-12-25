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
 * against each other rather than each against its own memory. The manual
 * live-evidence workflow keeps the guard; the pool slot workflow does not
 * re-dispatch itself any more (see the single-dispatcher checks below).
 */
test("the runner's recycle output matches the live-evidence workflow's guard", () => {
  const workflowText = readFileSync(
    join(here, "..", ".github", "workflows", "live-slot.yml"),
    "utf8",
  );
  const guard = /steps\.run\.outputs\.recycle\s*==\s*'([^']+)'/.exec(workflowText);
  assert.ok(guard, "the recycle step must compare the run step's recycle output");
  const expected = guard[1];
  const script = readFileSync(join(here, "..", "scripts", "runner.mts"), "utf8");

  assert.ok(
    script.includes(`output("recycle", result.recycle ? "${expected}" : "no")`),
    `scripts/runner.mts must write recycle=${expected} when a Slot should recycle, ` +
      `because live-slot.yml only re-dispatches on recycle == '${expected}'`,
  );
});

test("the production slot workflow lets the runner select egress without a pre-run sweep", () => {
  const text = readFileSync(workflow, "utf8");
  const runner = text.indexOf("- id: run");
  assert.ok(runner !== -1, "slot.yml must have a runner step");
  const sweep = text.indexOf("- name: Select egress proxy");
  assert.equal(
    sweep,
    -1,
    "slot.yml must not rely on a separate Select egress proxy step; the runner selects egress",
  );
  assert.doesNotMatch(
    text.slice(0, runner),
    /npm run probe:sweep/,
    "slot.yml must not pre-run the manual probe:sweep selector",
  );
  const slotRunStep = runStep(text);
  assert.doesNotMatch(
    slotRunStep,
    /^\s*TUXLER_PROXY:/m,
    "slot.yml's runner env must not pin TUXLER_PROXY and bypass runner selection",
  );
  const script = readFileSync(join(here, "..", "scripts", "runner.mts"), "utf8");
  for (const needle of [
    "VpnGateProviderClient",
    "createVpnTunnelSupervisor",
    "createSweepEgressSelector",
    "fetchPoolSnapshotExclusions",
    "{ egress }",
  ]) {
    assert.ok(
      script.includes(needle),
      `scripts/runner.mts must wire runner-owned egress selection (${needle})`,
    );
  }
});

test("the manual live-slot workflow keeps its Select egress proxy step and does not shadow it", () => {
  const text = readFileSync(join(here, "..", ".github", "workflows", "live-slot.yml"), "utf8");
  const sweep = text.indexOf("- name: Select egress proxy");
  const runner = text.indexOf("- id: run");
  assert.ok(sweep !== -1, "live-slot.yml must keep its Select egress proxy step");
  assert.ok(runner !== -1, "live-slot.yml must have a runner step");
  assert.ok(sweep < runner, "live-slot.yml must sweep the egress proxy before the runner");
  const step = text.slice(sweep, runner);
  assert.match(step, /TUXLER_USERNAME:\s*\$\{\{\s*secrets\.TUXLER_USERNAME\s*\}\}/);
  assert.match(step, /TUXLER_PASSWD:\s*\$\{\{\s*secrets\.TUXLER_PASSWD\s*\}\}/);
  assert.match(step, /npm run probe:sweep -- --write-env/);
});

test("the manual live-slot workflow can switch to runner-selected VPN Gate egress for the live proof", () => {
  const text = readFileSync(join(here, "..", ".github", "workflows", "live-slot.yml"), "utf8");
  assert.match(
    text,
    /egressMode:[\s\S]*?default:\s*"sweep"/,
    "live-slot.yml must define egressMode with the manual sweep default",
  );
  const sweep = text.indexOf("- name: Select egress proxy");
  const runner = text.indexOf("- id: run");
  assert.ok(sweep !== -1 && runner !== -1 && sweep < runner);
  const sweepStep = text.slice(sweep, runner);
  assert.match(
    sweepStep,
    /if:\s*(?:\$\{\{\s*)?inputs\.egressMode\s*!=\s*'vpngate'\s*(?:\}\})?/,
    "the manual sweep step must be skipped in vpngate mode so no TUXLER_PROXY pin shadows runner selection",
  );
  const runStepText = text.slice(runner);
  assert.doesNotMatch(
    runStepText.slice(0, runStepText.indexOf("run: |")),
    /^\s*TUXLER_PROXY:/m,
    "the runner step must not pin TUXLER_PROXY in vpngate mode",
  );
  assert.match(
    text,
    /-f egressMode="\$\{\{\s*inputs\.egressMode\s*\}\}"/,
    "live-slot.yml must carry egressMode through its recycle dispatch",
  );
  const cleanup = text.indexOf("- name: Verify VPN Gate cleanup");
  assert.ok(cleanup > runner, "live-slot.yml must verify cleanup after the runner");
  const cleanupStep = text.slice(cleanup);
  assert.match(
    cleanupStep,
    /if:\s*always\(\)\s*&&\s*inputs\.egressMode\s*==\s*'vpngate'/,
    "cleanup evidence must run even when the runner failed",
  );
  for (const needle of ["pgrep -a -x openvpn", "pgrep -a -x microsocks", "ip netns list", "tpx-*"]) {
    assert.ok(cleanupStep.includes(needle), `cleanup evidence must check ${needle}`);
  }
});

test("the slot workflow never re-dispatches itself", () => {
  const text = readFileSync(workflow, "utf8");

  assert.doesNotMatch(
    text,
    /gh workflow run/,
    "slot.yml must not dispatch a replacement run: the pool's alarm is the sole " +
      "dispatcher and replaces a finishing slot when its runner leaves",
  );
  assert.doesNotMatch(
    text,
    /Recycle this slot/,
    "the self-recycle step must stay gone; a finishing slot is replaced by the pool",
  );
  assert.doesNotMatch(
    text,
    /actions:\s*write/,
    "slot.yml needs no actions: write permission once it dispatches nothing",
  );
});

test("the supervisor workflow carries no schedule", () => {
  const text = readFileSync(join(here, "..", ".github", "workflows", "supervisor.yml"), "utf8");

  assert.doesNotMatch(
    text,
    /^\s*schedule:/m,
    "the supervisor must not fire on a cron: the pool alarm is the sole scheduled " +
      "dispatcher, and this workflow remains a manual-only safety net",
  );
  assert.doesNotMatch(text, /cron:/, "no cron trigger may remain in the supervisor workflow");
});

test("the slot workflow passes the configured refill budget to the runner", () => {
  const text = readFileSync(workflow, "utf8");
  const env = runStep(text);

  assert.match(
    env,
    /^\s*TUXPOOL_REFILL_BUDGET:\s*\$\{\{\s*inputs\.refillBudget\s*\}\}\s*$/m,
    "the run step must hand inputs.refillBudget to the runner as TUXPOOL_REFILL_BUDGET",
  );
  const script = readFileSync(join(here, "..", "scripts", "runner.mts"), "utf8");
  assert.ok(
    script.includes("TUXPOOL_REFILL_BUDGET"),
    "scripts/runner.mts must read the refill budget the workflow passes",
  );
});

test("the slot workflow passes a branch-2 rotate-below floor of 2 to the runner", () => {
  const text = readFileSync(workflow, "utf8");
  const env = runStep(text);

  assert.match(
    text,
    /rotateBelow:[\s\S]*?default:\s*"2"/,
    "the rotateBelow input must default to 2: a branch-2 forest holds ~6-15 " +
      "leasable exits, so the library floor of 7 would rotate on the first death wave",
  );
  assert.match(
    env,
    /^\s*TUXPOOL_ROTATE_BELOW:\s*\$\{\{\s*inputs\.rotateBelow\s*\}\}\s*$/m,
    "the run step must hand inputs.rotateBelow to the runner as TUXPOOL_ROTATE_BELOW",
  );
  const script = readFileSync(join(here, "..", "scripts", "runner.mts"), "utf8");
  assert.ok(
    script.includes("TUXPOOL_ROTATE_BELOW"),
    "scripts/runner.mts must read the rotate-below floor the workflow passes",
  );
});

test("the runner echoes its resolved config once at startup", () => {
  const script = readFileSync(join(here, "..", "scripts", "runner.mts"), "utf8");

  assert.ok(
    script.includes(
      "runner config: branch=${branch} roots=${roots} holdMinutes=${holdMinutes}",
    ),
    "scripts/runner.mts must echo the resolved branch/roots/holdMinutes so a " +
      "live run's shape is a log grep, not a workflow-inputs guess",
  );
  assert.ok(
    script.includes(
      `rotateBelow=\${Number.isFinite(rotateBelow) ? rotateBelow : "unset"}`,
    ),
    "scripts/runner.mts must echo rotateBelow as `unset` when TUXPOOL_ROTATE_BELOW " +
      "is absent, never as the library default from src/rotation.ts",
  );
  assert.ok(
    script.includes(
      `refillBudget=\${Number.isFinite(refillBudget) && refillBudget > 0 ? refillBudget : "unset"}`,
    ),
    "scripts/runner.mts must echo the refill budget it passes, or `unset`",
  );
  assert.ok(
    script.includes(
      `probeIntervalMs=\${Number.isFinite(probeIntervalMs) && probeIntervalMs > 0 ? probeIntervalMs : "unset"}`,
    ),
    "scripts/runner.mts must echo EXIT_PROBE_INTERVAL_MS as probeIntervalMs, or `unset`",
  );
  assert.ok(
    script.indexOf("runner config:") < script.indexOf("await runSlot("),
    "the config echo must be emitted before the slot starts",
  );
});

test("both slot workflows default rollout flags off and forward configured values to the runner", () => {
  for (const name of ["slot.yml", "live-slot.yml"]) {
    const text = readFileSync(join(here, "..", ".github", "workflows", name), "utf8");
    const env = runStep(text);
    for (const [input, envName, fallback] of [
      ["allowPartiallySpentBucket", "TUXPOOL_ALLOW_PARTIALLY_SPENT_BUCKET", "false"],
      ["demandDrivenGrowth", "TUXPOOL_DEMAND_DRIVEN_GROWTH", "false"],
      ["branchFloor", "TUXPOOL_BRANCH_FLOOR", "0"],
    ] as const) {
      assert.match(
        text,
        new RegExp(`${input}:[\\s\\S]*?default:\\s*"${fallback}"`),
        `${name} must define ${input} with the old-behaviour default ${fallback}`,
      );
      assert.match(
        env,
        new RegExp(`^\\s*${envName}:\\s*\\$\\{\\{\\s*inputs\\.${input}\\s*\\}\\}\\s*$`, "m"),
        `${name} must hand inputs.${input} to the runner as ${envName}`,
      );
    }
  }
  const live = readFileSync(join(here, "..", ".github", "workflows", "live-slot.yml"), "utf8");
  for (const input of ["allowPartiallySpentBucket", "demandDrivenGrowth", "branchFloor"]) {
    assert.match(
      live,
      new RegExp(`-f ${input}="\\$\\{\\{\\s*inputs\\.${input}\\s*\\}\\}"`),
      `live-slot.yml must carry ${input} through its recycle dispatch`,
    );
  }
});

test("the runner config echo reports the demand-driven rollout flags", () => {
  const script = readFileSync(join(here, "..", "scripts", "runner.mts"), "utf8");
  assert.ok(
    script.includes("readEnvBoolean(process.env.TUXPOOL_DEMAND_DRIVEN_GROWTH)"),
  );
  assert.ok(
    script.includes("readEnvBoolean(process.env.TUXPOOL_ALLOW_PARTIALLY_SPENT_BUCKET)"),
  );
  assert.ok(script.includes('envNumber("TUXPOOL_BRANCH_FLOOR")'));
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

test("the runner reads and echoes exit-fill budget env overrides and injects the Pool candidate client", () => {
  const script = readFileSync(join(here, "..", "scripts", "runner.mts"), "utf8");
  assert.ok(script.includes("EXIT_FILL_TIME_BOX_MS_ENV"));
  assert.ok(script.includes("EXIT_FILL_CONCURRENCY_ENV"));
  assert.ok(script.includes("EXIT_FILL_FEED_CAP_ENV"));
  assert.ok(script.includes("EXIT_FILL_VERDICT_BATCH_SIZE_ENV"));
  assert.ok(script.includes("httpPoolProxyClient"));
  assert.ok(script.includes("exitFillPool"));
  assert.ok(script.includes("exitFillTimeBoxMs=${"));
  assert.ok(script.includes("exitFillConcurrency=${"));
  assert.ok(script.includes("exitFillFeedCap=${"));
  assert.ok(script.includes("exitFillVerdictBatchSize=${"));
  assert.ok(
    script.indexOf("runner config:") < script.indexOf("await runSlot("),
    "the exit-fill budget echo is emitted before the slot starts",
  );
});

test("the slot workflow passes the effective settings and tunnel cap to the runner", () => {
  const text = readFileSync(workflow, "utf8");
  const env = runStep(text);
  for (const [input, envName, fallback] of [
    ["autoSpawnEnabled", "TUXPOOL_AUTO_SPAWN_ENABLED", "true"],
    ["maxTotalSlots", "TUXPOOL_AUTO_SPAWN_MAX_SLOTS", "8"],
    ["vpnTunnelCap", "TUXPOOL_VPN_TUNNEL_CAP", "32"],
  ] as const) {
    assert.match(
      text,
      new RegExp(`${input}:[\\s\\S]*?default:\\s*"${fallback}"`),
      `slot.yml must define ${input} with the default ${fallback}`,
    );
    assert.match(
      env,
      new RegExp(`^\\s*${envName}:\\s*\\$\\{\\{\\s*inputs\\.${input}\\s*\\}\\}\\s*$`, "m"),
      `slot.yml must hand inputs.${input} to the runner as ${envName}`,
    );
  }
  for (const [input, envName] of [
    ["autoSpawnEnabledSource", "TUXPOOL_AUTO_SPAWN_ENABLED_SOURCE"],
    ["maxTotalSlotsSource", "TUXPOOL_AUTO_SPAWN_MAX_SLOTS_SOURCE"],
    ["vpnTunnelCapSource", "TUXPOOL_VPN_TUNNEL_CAP_SOURCE"],
  ] as const) {
    assert.match(
      text,
      new RegExp(`${input}:`),
      `slot.yml must accept the ${input} dispatch input`,
    );
    assert.match(
      env,
      new RegExp(`^\\s*${envName}:\\s*\\$\\{\\{\\s*inputs\\.${input}\\s*\\}\\}\\s*$`, "m"),
      `slot.yml must hand inputs.${input} to the runner as ${envName}`,
    );
  }
});

test("the slot workflow accepts auto-<n> slot names without changing declared slot inputs", () => {
  const text = readFileSync(workflow, "utf8");
  const env = runStep(text);
  assert.match(
    env,
    /TUXPOOL_SLOT:\s*\$\{\{\s*startsWith\(inputs\.slot,\s*'auto-'\)\s*&&\s*inputs\.slot\s*\|\|\s*format\('slot-\{0\}',\s*inputs\.slot\)\s*\}\}/,
    "slot.yml must keep auto-0 as auto-0 while still prefixing declared slot indexes",
  );
});

test("the runner reads, echoes and passes the effective settings from the environment", () => {
  const script = readFileSync(join(here, "..", "scripts", "runner.mts"), "utf8");
  for (const envName of [
    "TUXPOOL_AUTO_SPAWN_ENABLED",
    "TUXPOOL_AUTO_SPAWN_MAX_SLOTS",
    "TUXPOOL_VPN_TUNNEL_CAP",
  ]) {
    assert.ok(script.includes(envName), `scripts/runner.mts must read ${envName}`);
  }
  assert.ok(script.includes("autoSpawnEnabled=${"), "the runner config echo must report autoSpawnEnabled");
  assert.ok(script.includes("maxTotalSlots=${"), "the runner config echo must report maxTotalSlots");
  assert.ok(script.includes("vpnTunnelCap=${"), "the runner config echo must report vpnTunnelCap");
  assert.ok(
    script.includes("vpnTunnelCapSource="),
    "the runner config echo must report the effective source",
  );
  assert.ok(
    script.indexOf("runner config:") < script.indexOf("await runSlot("),
    "the effective settings echo is emitted before the slot starts",
  );
});
