/**
 * One-command deploy.
 *
 *   npm run deploy
 *   npm run deploy -- --dry-run
 *
 * `package.json` runs this through `node --env-file-if-exists=.env`, and that
 * flag is what makes the documented command the working command: wrangler reads
 * `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from the environment, and
 * the repo's `.env` holds them. Without the flag the token had to be exported by
 * hand, so the documented `npm run deploy` failed at the last step.
 *
 * The gates keep their order: preflight, web build, Astryx doctor on the built
 * output, then the deploy itself. Each step runs as a child process with
 * inherited stdio, so its output is the command's output. The first failure
 * stops the run and this script exits with that step's code.
 *
 * Arguments after `--` are forwarded to `wrangler deploy`, so
 * `npm run deploy -- --dry-run` runs the gates and then a dry run.
 */
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

interface Step {
  label: string;
  command: string;
  args: string[];
}

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WINDOWS = process.platform === "win32";
const forwarded = process.argv.slice(2);

const steps: Step[] = [
  { label: "preflight", command: WINDOWS ? "npm.cmd" : "npm", args: ["run", "preflight"] },
  { label: "web build", command: WINDOWS ? "npm.cmd" : "npm", args: ["run", "web:build"] },
  {
    label: "astryx doctor",
    command: WINDOWS ? "npm.cmd" : "npm",
    args: ["--prefix", "web", "run", "astryx", "--", "doctor", "--built", "dist"],
  },
  {
    label: "wrangler deploy",
    command: WINDOWS ? "npx.cmd" : "npx",
    args: [
      "wrangler",
      "deploy",
      "--durable-objects-code-update-mode",
      "immediate",
      ...forwarded,
    ],
  },
];

for (const step of steps) {
  console.log(`deploy: ${step.label} (${step.command} ${step.args.join(" ")})`);
  const result = spawnSync(step.command, step.args, {
    cwd: ROOT,
    stdio: "inherit",
    shell: WINDOWS,
  });
  if (result.error !== undefined) {
    console.error(`deploy: FAIL ${step.label} could not start: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(
      `deploy: FAIL ${step.label} exited ${result.status ?? `on signal ${result.signal ?? "unknown"}`}; stopping.`,
    );
    process.exit(result.status ?? 1);
  }
}
