/**
 * The manual supervisor: fill the configured pool and nothing else.
 *
 *   node --import tsx scripts/supervisor.mts [--dry-run]
 *
 * This is the manual safety net, kept for a forced refill after a dispatch
 * outage; the pool object's own alarm is what replaces a dead slot now.
 * It reads the pool snapshot first and fails closed if that read or its shape is
 * wrong. Only then does it combine the config with per-slot intent, the live
 * workflow runs, and the pool's current spawn state, and plan the slots that
 * are configured, meant to be running, not already building, and approved
 * by the same spawn policy the pool dispatches under. Approved starts go to
 * the pool as start commands: the pool is the sole dispatcher, so it
 * re-decides and reserves runner-minutes before anything reaches GitHub,
 * and a refusal is reported with its named reason. This script never
 * dispatches a workflow itself. `DRY_RUN=1` (or `--dry-run`) prints the same
 * decisions without asking the pool to start anything.
 *
 * The pool URL and token are read from the environment and never logged.
 */
import { spawnSync } from "node:child_process";

import {
  parseSupervisorSnapshot,
  planManualSupervisor,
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

/**
 * Ask the pool to start one approved slot. The pool re-decides under the
 * spawn policy and reserves runner-minutes before dispatching, so this
 * path can never exceed the concurrency cap or breach the ceiling on its
 * own. Returns false with the pool's named refusal reason when it declines.
 */
async function requestStart(
  poolUrl: string,
  token: string,
  job: SupervisorDispatch,
): Promise<boolean> {
  const endpoint = new URL("/v1/command", poolUrl);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        action: "start",
        slot: job.slot,
        arg: job.country,
        params: {
          roots: job.roots,
          branch: job.branch,
          holdMinutes: job.holdMinutes,
          maxCycles: job.maxCycles,
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const cause =
      error !== null && typeof error === "object" && "cause" in error
        ? (error as { cause?: { code?: unknown } }).cause
        : undefined;
    const code = typeof cause?.code === "string" ? cause.code : "request failed";
    throw new Error(`cannot ask pool to start ${job.slot} (${code})`);
  }
  if (response.ok) return true;
  let reason = `HTTP ${response.status}`;
  try {
    const body = (await response.json()) as { result?: unknown; error?: unknown };
    if (typeof body.result === "string" && body.result !== "") reason = body.result;
    else if (typeof body.error === "string" && body.error !== "") reason = body.error;
  } catch {
    // Keep the HTTP status as the reason.
  }
  console.log(`${job.slot}: refused by pool (${reason})`);
  return false;
}

async function main(): Promise<void> {
  const dryRun = process.env.DRY_RUN === "1" || process.argv.includes("--dry-run");
  const poolUrl = required("TUXPOOL_POOL_URL");
  const token = required("TUXPOOL_POOL_TOKEN");
  const repo = required("GITHUB_REPOSITORY");

  const snapshot = parseSupervisorSnapshot(await readSnapshot(poolUrl, token));
  console.log(`configured slots: ${snapshot.config.slots.join(", ") || "(none)"}`);

  const runs = readLiveRuns(repo);
  const plan = planManualSupervisor(snapshot, runs);

  for (const skip of plan.skipped) {
    const text =
      skip.reason === "stopped"
        ? "desired stopped"
        : skip.reason === "alive"
          ? "already alive"
          : skip.reason;
    console.log(`${skip.slot}: skipped (${text})`);
  }
  for (const job of plan.dispatches) {
    console.log(`${job.slot}: start via pool as ${job.workflowSlot} (${job.country}, roots ${job.roots})`);
  }

  if (dryRun) {
    console.log(
      `dry run: ${plan.dispatches.length} would dispatch, ${plan.skipped.length} skipped; no workflow run started`,
    );
    return;
  }

  let started = 0;
  let refused = 0;
  for (const job of plan.dispatches) {
    if (await requestStart(poolUrl, token, job)) started += 1;
    else refused += 1;
  }
  console.log(
    `dispatched ${started} slot(s) via pool, refused ${refused}, skipped ${plan.skipped.length}`,
  );
}

try {
  await main();
} catch (error) {
  // Never print the URL or token; the message is already sanitized at its source.
  console.error(`supervisor: ${error instanceof Error ? error.message : "failed"}`);
  process.exitCode = 1;
}
