/**
 * The manual supervisor: fill the configured pool and nothing else.
 *
 *   node --import tsx scripts/supervisor.mts [--dry-run]
 *
 * This is the manual safety net, kept for a forced refill after a dispatch
 * outage; the pool object's own alarm is what replaces a dead slot now.
 * It reads the pool snapshot first and fails closed if that read or its shape is
 * wrong. Only then does it combine the config with per-slot intent and the live
 * workflow runs, and dispatch the slots that are both configured, meant to be
 * running, and not already building. `DRY_RUN=1` (or `--dry-run`) prints the same
 * decisions without starting a workflow.
 *
 * The pool URL and token are read from the environment and never logged.
 */
import { spawnSync } from "node:child_process";

import {
  parseSupervisorSnapshot,
  planSupervisor,
  type LiveRun,
  type SupervisorDispatch,
} from "../src/pool/supervisor.ts";

const WORKFLOW = "slot.yml";
const RUNS_LIMIT = "200";

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}

async function readSnapshot(poolUrl: string, token: string): Promise<unknown> {
  const endpoint = new URL("/v1/snapshot", poolUrl);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    // The error can carry the URL; only the transport code is safe to print.
    const cause =
      error !== null && typeof error === "object" && "cause" in error
        ? (error as { cause?: { code?: unknown } }).cause
        : undefined;
    const code = typeof cause?.code === "string" ? cause.code : "request failed";
    throw new Error(`cannot read pool snapshot (${code})`);
  }
  if (!response.ok) {
    throw new Error(`cannot read pool snapshot (HTTP ${response.status})`);
  }
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new Error("cannot read pool snapshot (invalid JSON)");
  }
}

function gh(args: string[], label: string): string {
  const result = spawnSync("gh", args, { encoding: "utf8" });
  if (result.error !== undefined) throw new Error(`${label}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${label}: gh exited ${result.status ?? "without a status"}`);
  }
  return result.stdout;
}

/** The current live runs, so a building slot is not dispatched twice. */
function readLiveRuns(repo: string): LiveRun[] {
  const stdout = gh(
    [
      "run",
      "list",
      "--workflow",
      WORKFLOW,
      "--limit",
      RUNS_LIMIT,
      "--json",
      "displayTitle,status",
      "-R",
      repo,
    ],
    "cannot read slot liveness",
  );
  let rows: unknown;
  try {
    rows = JSON.parse(stdout) as unknown;
  } catch {
    throw new Error("cannot read slot liveness (invalid JSON)");
  }
  if (!Array.isArray(rows)) throw new Error("cannot read slot liveness (not a list)");
  return rows.flatMap((row): LiveRun[] => {
    if (row === null || typeof row !== "object") return [];
    const entry = row as Record<string, unknown>;
    if (typeof entry.displayTitle !== "string" || typeof entry.status !== "string") return [];
    return [{ displayTitle: entry.displayTitle, status: entry.status }];
  });
}

function dispatch(repo: string, job: SupervisorDispatch): void {
  gh(
    [
      "workflow",
      "run",
      WORKFLOW,
      "-R",
      repo,
      "-f",
      `slot=${job.workflowSlot}`,
      "-f",
      "os=ubuntu-latest",
      "-f",
      `roots=${job.roots}`,
      "-f",
      `branch=${job.branch}`,
      "-f",
      `country=${job.country}`,
      "-f",
      `holdMinutes=${job.holdMinutes}`,
      "-f",
      `cycle=${job.cycle}`,
      "-f",
      `maxCycles=${job.maxCycles}`,
      "-f",
      `refillBudget=${job.refillBudget}`,
    ],
    `dispatch ${job.slot} failed`,
  );
}

async function main(): Promise<void> {
  const dryRun = process.env.DRY_RUN === "1" || process.argv.includes("--dry-run");
  const poolUrl = required("TUXPOOL_POOL_URL");
  const token = required("TUXPOOL_POOL_TOKEN");
  const repo = required("GITHUB_REPOSITORY");

  const snapshot = parseSupervisorSnapshot(await readSnapshot(poolUrl, token));
  console.log(`configured slots: ${snapshot.config.slots.join(", ") || "(none)"}`);

  const runs = readLiveRuns(repo);
  const plan = planSupervisor(snapshot, runs);

  for (const skip of plan.skipped) {
    console.log(`${skip.slot}: skipped (${skip.reason === "stopped" ? "desired stopped" : "already alive"})`);
  }
  for (const job of plan.dispatches) {
    console.log(`${job.slot}: dispatch as ${job.workflowSlot} (${job.country}, roots ${job.roots})`);
  }

  if (dryRun) {
    console.log(
      `dry run: ${plan.dispatches.length} would dispatch, ${plan.skipped.length} skipped; no workflow run started`,
    );
    return;
  }

  for (const job of plan.dispatches) dispatch(repo, job);
  console.log(`dispatched ${plan.dispatches.length} slot(s), skipped ${plan.skipped.length}`);
}

try {
  await main();
} catch (error) {
  // Never print the URL or token; the message is already sanitized at its source.
  console.error(`supervisor: ${error instanceof Error ? error.message : "failed"}`);
  process.exitCode = 1;
}
