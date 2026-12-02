/**
 * Build a tree and report what actually happened.
 *
 *   npm run probe:depth -- --depth 3 --branch 3
 *
 * Costs ONE home-bucket change (the root exit). Every child and grandchild is
 * metered on its own egress IP, which is the whole point of depth.
 */
import { writeFile } from "node:fs/promises";

import { buildTree, type TreeEvent } from "../src/tree.ts";

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

const email = process.env.TUXLER_USERNAME ?? process.env.TUXLER_EMAIL;
const password = process.env.TUXLER_PASSWD ?? process.env.TUXLER_PASSWORD;
if (!email || !password) {
  console.error("missing TUXLER_USERNAME / TUXLER_PASSWD (put them in .env.local)");
  process.exit(1);
}

const options = {
  email,
  password,
  depth: Number(arg("--depth", "3")),
  branch: Number(arg("--branch", "3")),
  country: arg("--country", "US"),
  pacingMs: Number(arg("--pacing", "5000")),
  concurrency: Number(arg("--concurrency", "4")),
  onEvent: (event: TreeEvent) => {
    const mark =
      event.kind === "ready" ? "ok " : event.kind === "dead" ? "DEAD" : event.kind === "duplicate" ? "dup" : "   ";
    console.log(`${mark} [${event.node}] ${event.detail}`);
  },
};

console.log(
  `building depth=${options.depth} branch=${options.branch} country=${options.country} ` +
    `pacing=${options.pacingMs}ms concurrency=${options.concurrency}`,
);

const report = await buildTree(options);

console.log("\n--- tree ---");
for (const level of report.byDepth) {
  console.log(`depth ${level.depth}: ${level.ready}/${level.nodes} ready`);
}

console.log("\n--- summary ---");
console.log(`reached depth   ${report.depthReached} (asked ${report.depthRequested})`);
console.log(`nodes           ${report.nodes}`);
console.log(`ready           ${report.ready}`);
console.log(`leasable leaves ${report.leasable}`);
console.log(`unique IPs      ${report.uniqueIps}`);
console.log(`changes spent   ${report.changesSpent}`);
console.log(`failures        ${JSON.stringify(report.failures)}`);
console.log(`duration        ${(report.durationMs / 1000).toFixed(1)}s`);

const out = arg("--json", "/tmp/opencode/tuxpool-tree.json");
await writeFile(out, JSON.stringify(report, null, 2));
console.log(`\nreport written to ${out}`);
process.exit(0);
