/**
 * Runner-slot entry point.
 *
 *   node --import tsx scripts/runner.mts --roots 10 --branch 5 --hold 60
 *
 * Exits 0 and writes `recycle=yes` plus a reason to $GITHUB_OUTPUT. The workflow
 * decides whether to re-dispatch; the process never tries to resurrect itself.
 */
import { appendFileSync } from "node:fs";

import { GitHubRegistry } from "../src/pool/github-registry.ts";
import type { PoolRegistry } from "../src/pool/registry.ts";
import { runSlot } from "../src/runner.ts";

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

const email = process.env.TUXLER_USERNAME ?? process.env.TUXLER_EMAIL;
const password = process.env.TUXLER_PASSWD ?? process.env.TUXLER_PASSWORD;
if (!email || !password) {
  console.error("missing TUXLER_USERNAME / TUXLER_PASSWD");
  process.exit(1);
}

function output(key: string, value: string) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

// Shared state: a branch of this repo, readable by every runner, settles the same
// address reported by two of them. Built only when the workflow supplies a token
// and a repo slug; a local run stays in-process.
const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
const [owner, repo] = (process.env.GITHUB_REPOSITORY ?? "").split("/");
let registry: PoolRegistry | undefined;
if (token !== undefined && token !== "" && owner !== "" && repo !== "") {
  registry = new GitHubRegistry({ token, owner, repo });
}
const slot = process.env.TUXPOOL_SLOT ?? process.env.GITHUB_RUN_ID ?? "local";

const result = await runSlot({
  email,
  password,
  roots: Number(arg("--roots", "10")),
  branch: Number(arg("--branch", "5")),
  country: arg("--country", "US"),
  holdMinutes: Number(arg("--hold", "60")),
  pacingMs: Number(arg("--pacing", "5000")),
  ...(registry === undefined ? {} : { registry }),
  slot,
});

output("recycle", String(result.recycle));
output("reason", result.reason);
output("egress_ip", result.bucket.clientIp ?? "");
output("unique_ips", String(result.uniqueIps));
output("leasable", String(result.leasable));
output("changes_spent", String(result.changesSpent));

console.log(
  JSON.stringify(
    {
      reason: result.reason,
      egressIp: result.bucket.clientIp,
      tier: result.bucket.tier,
      uniqueIps: result.uniqueIps,
      leasable: result.leasable,
      changesSpent: result.changesSpent,
    },
    null,
    2,
  ),
);

process.exit(0);
