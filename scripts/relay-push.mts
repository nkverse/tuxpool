/**
 * Push this checkout to the Gateway relay host.
 *
 *   TUXPOOL_RELAY_ADMIN_HOST=<host> node --import tsx scripts/relay-push.mts
 *   TUXPOOL_RELAY_ADMIN_HOST=<host> node --import tsx scripts/relay-push.mts --dry-run
 *
 * Packs the tree without dependency, build and secret directories, copies the
 * archive to the host and extracts it over /srv/tuxpool/relay. The checkout's
 * HEAD is written to .relay-commit, dependencies are reinstalled only when
 * package-lock.json changed, tuxpool-router restarts, and the running Router is
 * asked for its version over ssh loopback. The run fails unless the reported
 * commit is this checkout's HEAD, so a restart that kept old code cannot pass as
 * a release.
 *
 * The relay token is read from the environment or the repo .env, written to the
 * host on stdin and never printed. A dry run prints each step and makes no
 * remote call.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const HOST_ENV = "TUXPOOL_RELAY_ADMIN_HOST";
const USER_ENV = "TUXPOOL_RELAY_ADMIN_USER";
const KEY_ENV = "TUXPOOL_RELAY_ADMIN_KEY";
const SSH_PORT_ENV = "TUXPOOL_RELAY_ADMIN_SSH_PORT";
const ADMIN_PORT_ENV = "TUXPOOL_RELAY_ADMIN_PORT";
const TOKEN_ENV = "TUXPOOL_RELAY_TOKEN";

const DEFAULT_USER = "cipherlogs";
const DEFAULT_SSH_PORT = 22;
const DEFAULT_ADMIN_PORT = 8787;
const REMOTE_REPO = "/srv/tuxpool/relay";
const SERVICE = "tuxpool-router";
const PRODUCT = "tuxpool-relay";
const ACTIVE_TRIES = 30;

const USAGE = [
  "usage: TUXPOOL_RELAY_ADMIN_HOST=<host> node --import tsx scripts/relay-push.mts [--dry-run]",
  "",
  "environment:",
  `  ${HOST_ENV}      required, the relay host`,
  `  ${USER_ENV}      ssh user, default ${DEFAULT_USER}`,
  `  ${KEY_ENV}       ssh key, default ~/.ssh/tuxpool_gcp_admin_ed25519`,
  `  ${SSH_PORT_ENV}  ssh port, default ${DEFAULT_SSH_PORT}`,
  `  ${ADMIN_PORT_ENV}  relay admin port, default ${DEFAULT_ADMIN_PORT}`,
  `  ${TOKEN_ENV}           route token, read from the environment or the repo .env`,
].join("\n");

interface RunResult {
  stdout: string;
  stderr: string;
}

interface RunOptions {
  input?: string;
  stream?: boolean;
}

function fail(message: string): never {
  throw new Error(message);
}

/** A non-blank environment value, or undefined. */
function envText(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const value = raw.trim();
  return value === "" ? undefined : value;
}

function envPort(name: string, fallback: number): number {
  const value = envText(name);
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65_535) {
    fail(`${name} must be a whole port from 1 to 65535, got ${JSON.stringify(value)}`);
  }
  return Number(value);
}

/** The repo .env, parsed only far enough to find one value. */
function readEnvFile(path: string): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return {};
  }
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const assignment = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const index = assignment.indexOf("=");
    if (index <= 0) continue;
    const name = assignment.slice(0, index).trim();
    let value = assignment.slice(index + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[name] = value;
  }
  return values;
}

/** A single-quoted POSIX word, safe inside a script sent on stdin. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function run(command: string, args: string[], options: RunOptions = {}): RunResult {
  const { input = "", stream = false } = options;
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    input,
    stdio: stream ? ["pipe", "inherit", "inherit"] : "pipe",
  });
  if (result.error !== undefined) {
    fail(`${command} could not start: ${result.error.message}`);
  }
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  if (result.status !== 0) {
    const detail = stderr.trim() === "" ? stdout.trim() : stderr.trim();
    fail(`${command} exited ${result.status ?? "on a signal"}${detail === "" ? "" : `: ${detail}`}`);
  }
  return { stdout, stderr };
}

async function push(dryRun: boolean): Promise<void> {
  const host = envText(HOST_ENV) ?? fail(`${HOST_ENV} is required`);
  const user = envText(USER_ENV) ?? DEFAULT_USER;
  const key = envText(KEY_ENV) ?? join(homedir(), ".ssh", "tuxpool_gcp_admin_ed25519");
  const sshPort = envPort(SSH_PORT_ENV, DEFAULT_SSH_PORT);
  const adminPort = envPort(ADMIN_PORT_ENV, DEFAULT_ADMIN_PORT);
  const token = envText(TOKEN_ENV) ?? readEnvFile(join(ROOT, ".env"))[TOKEN_ENV] ?? "";

  const head = run("git", ["rev-parse", "HEAD"]).stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(head)) {
    fail(`git rev-parse HEAD returned ${JSON.stringify(head)}`);
  }
  const lockHash = createHash("sha256")
    .update(readFileSync(join(ROOT, "package-lock.json")))
    .digest("hex");
  const keyPresent = existsSync(key);

  if (!dryRun && token === "") {
    fail(`${TOKEN_ENV} is required for the version check; set it in the environment or the repo .env`);
  }
  if (!dryRun && !keyPresent) {
    fail(`the ssh key ${key} does not exist; set ${KEY_ENV}`);
  }

  const short = head.slice(0, 12);
  console.log(
    `relay-push: ${dryRun ? "dry run" : "pushing"} ${short} to ${user}@${host}:${sshPort}`,
  );
  console.log(`relay-push: commit ${head}`);
  console.log(`relay-push: package-lock.json sha256 ${lockHash}`);

  const steps = [
    `pack the tree to ${short}.tgz, excluding node_modules, .git, .worktrees, web/node_modules, web/dist, .env, .env.local, .wrangler`,
    `copy the archive to ${user}@${host}:/tmp`,
    "read the host package-lock.json sha256",
    `extract over ${REMOTE_REPO}, write .relay-commit, chown root:relay, chmod -R g+rX`,
    "run npm ci only when the host package-lock.json hash differs",
    `restart ${SERVICE} and wait for active`,
    `curl http://127.0.0.1:${adminPort}/v1/version over ssh and require commit ${short}`,
  ];

  if (dryRun) {
    console.log(
      `relay-push: token ${token === "" ? "missing, required for the version check" : "present, value never printed"}`,
    );
    console.log(`relay-push: ssh key ${key} ${keyPresent ? "present" : "missing"}`);
    steps.forEach((step, index) => {
      console.log(`relay-push: ${index + 1}/${steps.length} ${step}`);
    });
    console.log("relay-push: dry run complete, nothing was changed");
    return;
  }

  const archiveName = `tuxpool-relay-${short}.tgz`;
  const remoteArchive = `/tmp/${archiveName}`;
  const sshOptions = [
    "-p",
    String(sshPort),
    "-i",
    key,
    "-o",
    "BatchMode=yes",
    "-o",
    "IdentitiesOnly=yes",
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    "ConnectTimeout=15",
  ];
  const sshTarget = [...sshOptions, `${user}@${host}`, "bash -s"];

  const work = mkdtempSync(join(tmpdir(), "tuxpool-relay-push-"));
  try {
    const archivePath = join(work, archiveName);

    console.log(`relay-push: 1/${steps.length} ${steps[0]}`);
    run("tar", [
      "-czf",
      archivePath,
      "--exclude=./node_modules",
      "--exclude=./.git",
      "--exclude=./.worktrees",
      "--exclude=./web/node_modules",
      "--exclude=./web/dist",
      "--exclude=./.env",
      "--exclude=./.env.local",
      "--exclude=./.wrangler",
      "-C",
      ROOT,
      ".",
    ]);

    console.log(`relay-push: 2/${steps.length} ${steps[1]}`);
    run(
      "scp",
      [
        "-P",
        String(sshPort),
        "-i",
        key,
        "-o",
        "BatchMode=yes",
        "-o",
        "IdentitiesOnly=yes",
        "-o",
        "StrictHostKeyChecking=accept-new",
        "-o",
        "ConnectTimeout=15",
        archivePath,
        `${user}@${host}:${remoteArchive}`,
      ],
      { stream: true },
    );

    console.log(`relay-push: 3/${steps.length} ${steps[2]}`);
    const previous = run("ssh", sshTarget, {
      input: `set -eu\nsudo -n sha256sum ${REMOTE_REPO}/package-lock.json 2>/dev/null | cut -d" " -f1 || true\n`,
    }).stdout.trim();
    console.log(
      `relay-push: host package-lock.json sha256 ${previous === "" ? "missing" : previous}`,
    );

    console.log(`relay-push: 4/${steps.length} ${steps[3]}`);
    run(
      "ssh",
      sshTarget,
      {
        input: [
          "set -eu",
          `sudo -n mkdir -p ${REMOTE_REPO}`,
          // Remove files deleted from the checkout, but keep installed
          // dependencies and a cloned .git so the update stays cheap.
          `sudo -n find ${REMOTE_REPO} -mindepth 1 -maxdepth 1 ! -name node_modules ! -name .git -exec rm -rf {} +`,
          `sudo -n tar -xzf ${remoteArchive} -C ${REMOTE_REPO}`,
          `printf '%s\\n' '${head}' | sudo -n tee ${REMOTE_REPO}/.relay-commit >/dev/null`,
          `rm -f ${remoteArchive}`,
          `sudo -n chown -R root:relay ${REMOTE_REPO}`,
          `sudo -n chmod -R g+rX ${REMOTE_REPO}`,
          "echo relay-push: extracted and recorded the commit",
          "",
        ].join("\n"),
        stream: true,
      },
    );

    console.log(`relay-push: 5/${steps.length} ${steps[4]}`);
    if (previous === lockHash) {
      console.log("relay-push: package-lock.json unchanged, skipping npm ci");
    } else {
      console.log("relay-push: package-lock.json changed, running npm ci");
      run(
        "ssh",
        sshTarget,
        {
          input: [
            "set -eu",
            `cd ${REMOTE_REPO}`,
            "sudo -n npm ci",
            `sudo -n chown -R root:relay ${REMOTE_REPO}`,
            `sudo -n chmod -R g+rX ${REMOTE_REPO}`,
            "echo relay-push: dependencies installed",
            "",
          ].join("\n"),
          stream: true,
        },
      );
    }

    console.log(`relay-push: 6/${steps.length} ${steps[5]}`);
    run(
      "ssh",
      sshTarget,
      {
        input: [
          "set -eu",
          `sudo -n systemctl restart ${SERVICE}`,
          `for attempt in $(seq 1 ${ACTIVE_TRIES}); do`,
          `  state=$(systemctl is-active ${SERVICE} 2>/dev/null || true)`,
          '  if [ "$state" = active ]; then',
          `    echo "relay-push: ${SERVICE} active"`,
          "    exit 0",
          "  fi",
          "  sleep 1",
          "done",
          `echo "relay-push: ${SERVICE} did not become active in ${ACTIVE_TRIES}s" >&2`,
          `sudo -n systemctl status ${SERVICE} --no-pager >&2 || true`,
          "exit 1",
          "",
        ].join("\n"),
        stream: true,
      },
    );

    console.log(`relay-push: 7/${steps.length} ${steps[6]}`);
    // The token rides inside the script on stdin, not ahead of it: bash -s
    // reads the first line as a command, so a separate token line would be
    // executed and the read would see nothing.
    const versionScript = [
      "set -eu",
      `RELAY_TOKEN=${shellQuote(token)}`,
      `curl -fsS -H "Authorization: Bearer $RELAY_TOKEN" "http://127.0.0.1:${adminPort}/v1/version"`,
      "",
    ].join("\n");
    const report = run("ssh", sshTarget, { input: versionScript }).stdout.trim();

    let body: { product?: unknown; version?: unknown; commit?: unknown };
    try {
      body = JSON.parse(report) as typeof body;
    } catch {
      fail(`the relay version report was not JSON: ${report.slice(0, 200)}`);
    }
    if (body.product !== PRODUCT) {
      fail(`the relay answered as ${JSON.stringify(body.product)} instead of ${PRODUCT}`);
    }
    if (body.commit !== head) {
      fail(`the relay reports commit ${JSON.stringify(body.commit)} but this checkout is ${head}`);
    }
    console.log(`relay-push: done, the relay runs version ${String(body.version)} commit ${head}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

let dryRun = false;
for (const arg of process.argv.slice(2)) {
  if (arg === "--dry-run") {
    dryRun = true;
    continue;
  }
  if (arg === "--help" || arg === "-h") {
    console.log(USAGE);
    process.exit(0);
  }
  console.error(`relay-push: unknown argument ${JSON.stringify(arg)}`);
  console.log(USAGE);
  process.exit(2);
}

try {
  await push(dryRun);
} catch (error) {
  console.error(`relay-push: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
