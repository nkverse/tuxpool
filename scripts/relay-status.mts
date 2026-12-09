/**
 * Read the Gateway relay's admin listener over ssh.
 *
 *   node --import tsx scripts/relay-status.mts
 *   node --import tsx scripts/relay-status.mts --routes
 *   node --import tsx scripts/relay-status.mts --routes --metrics
 *
 * The route list and the metrics need `RELAY_TOKEN` on the relay host. This
 * script reads the token on the host with sudo and curls `127.0.0.1` there, so
 * the token never crosses to this machine.
 *
 * Environment:
 *   TUXPOOL_RELAY_ADMIN_HOST      ssh host, required
 *   TUXPOOL_RELAY_ADMIN_USER      ssh user, default cipherlogs
 *   TUXPOOL_RELAY_ADMIN_KEY       ssh key, default $HOME/.ssh/tuxpool_gcp_admin_ed25519
 *   TUXPOOL_RELAY_ADMIN_SSH_PORT  ssh port, default 22
 *   TUXPOOL_RELAY_ADMIN_PORT      admin listener port on the host, default 8787
 *
 * With no flags it prints routes, metrics and version. A failed ssh or curl
 * exits non-zero and names the check that failed.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const RELAY_ENV_PATH = "/etc/tuxpool/relay.env";
const TIMEOUT_MS = 45_000;

type Check = "routes" | "metrics" | "version";

function fail(label: string, detail: string): never {
  console.error(`FAIL ${label}: ${detail}`);
  process.exit(1);
}

function usage(): never {
  console.error(
    "usage: node --import tsx scripts/relay-status.mts [--routes] [--metrics] [--version]",
  );
  process.exit(2);
}

function env(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value === "" ? fallback : value;
}

/** Single-quote a value for a POSIX shell. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Read the route token on the host, then curl the admin listener on the host
 * loopback. The token stays in a shell variable and is never echoed.
 */
function fetchScript(path: string, adminPort: number): string {
  return [
    "set -eu",
    `token=$(sudo grep '^RELAY_TOKEN=' ${RELAY_ENV_PATH} | head -n 1 | cut -d= -f2- | tr -d '\\r')`,
    'if [ -z "$token" ]; then',
    `  echo "RELAY_TOKEN is empty in ${RELAY_ENV_PATH}" >&2`,
    "  exit 1",
    "fi",
    `curl -fsS --max-time 15 -H "authorization: Bearer $token" ${shellQuote(`http://127.0.0.1:${adminPort}${path}`)}`,
  ].join("\n");
}

function unitScript(): string {
  return 'systemctl is-active tuxpool-router 2>/dev/null || true';
}

function sshRun(check: Check, host: string, script: string): string {
  const user = env("TUXPOOL_RELAY_ADMIN_USER", "cipherlogs");
  const key = env("TUXPOOL_RELAY_ADMIN_KEY", join(homedir(), ".ssh", "tuxpool_gcp_admin_ed25519"));
  const sshPort = env("TUXPOOL_RELAY_ADMIN_SSH_PORT", "22");

  if (!existsSync(key)) {
    return fail(check, `ssh key not found at ${key}; set TUXPOOL_RELAY_ADMIN_KEY`);
  }
  if (!/^[0-9]+$/.test(sshPort)) {
    return fail(check, `TUXPOOL_RELAY_ADMIN_SSH_PORT is not a port number: ${sshPort}`);
  }

  const args = [
    "-i",
    key,
    "-p",
    sshPort,
    "-o",
    "BatchMode=yes",
    "-o",
    "IdentitiesOnly=yes",
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "LogLevel=ERROR",
    "-T",
    `${user}@${host}`,
    script,
  ];
  const result = spawnSync("ssh", args, {
    encoding: "utf8",
    timeout: TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
  });

  if (result.error !== undefined) {
    return fail(check, `could not run ssh: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = (result.stderr ?? "").trim();
    const suffix = stderr === "" ? "" : `: ${stderr}`;
    if (result.status === 255) {
      return fail(check, `ssh to ${user}@${host} exited 255${suffix}`);
    }
    if (result.status === 22) {
      return fail(check, `curl exited 22${suffix}`);
    }
    if (result.status === null) {
      return fail(check, `ssh to ${user}@${host} was killed after ${TIMEOUT_MS} ms${suffix}`);
    }
    return fail(check, `remote command exited ${result.status}${suffix}`);
  }
  return result.stdout ?? "";
}

function heading(title: string): void {
  console.log(`\n${title}\n${"-".repeat(title.length)}`);
}

/** ISO time from epoch ms, to the second. */
function time(ms: unknown): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "-";
  return new Date(ms).toISOString().replace("T", " ").slice(0, 19) + "Z";
}

function printRoutes(raw: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.log(raw.trimEnd());
    return;
  }
  const routes =
    parsed !== null && typeof parsed === "object" && Array.isArray((parsed as { routes?: unknown }).routes)
      ? ((parsed as { routes: unknown[] }).routes)
      : null;
  if (routes === null) {
    console.log(raw.trimEnd());
    return;
  }
  if (routes.length === 0) {
    console.log("No live routes");
    return;
  }

  const rows = routes.map(entry => {
    const route = (entry ?? {}) as Record<string, unknown>;
    return {
      slot: typeof route.slot === "string" ? route.slot : "-",
      port: typeof route.port === "number" ? String(route.port) : "-",
      registeredAt: time(route.registeredAt),
      expiresAt: time(route.expiresAt),
    };
  });
  rows.sort((a, b) => a.slot.localeCompare(b.slot));

  const headers = ["slot", "port", "registeredAt", "expiresAt"];
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map(row => Object.values(row)[index]!.length)),
  );
  const line = (cells: string[]): string =>
    cells.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join("  ").trimEnd();
  console.log(line(headers));
  console.log(widths.map(width => "-".repeat(width)).join("  "));
  for (const row of rows) {
    console.log(line([row.slot, row.port, row.registeredAt, row.expiresAt]));
  }
}

/** Print the admin `/v1/version` fields, then the unit state. */
function printVersion(raw: string, unit: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    console.log(raw.trimEnd());
    if (unit !== "") console.log(`unit ${unit}`);
    return;
  }
  const fields = parsed as Record<string, unknown>;
  const text = (value: unknown): string =>
    typeof value === "string" && value !== "" ? value : "unknown";
  const startedAt =
    typeof fields.startedAt === "number"
      ? time(fields.startedAt)
      : text(fields.startedAt);

  console.log(`product    ${text(fields.product)}`);
  console.log(`version    ${text(fields.version)}`);
  console.log(`commit     ${text(fields.commit)}`);
  console.log(`startedAt  ${startedAt}`);
  if (unit !== "") console.log(`unit ${unit}`);
}

function main(): void {
  const host = env("TUXPOOL_RELAY_ADMIN_HOST", "");
  if (host === "") {
    fail("configuration", "TUXPOOL_RELAY_ADMIN_HOST is not set");
  }

  const selected = new Set<Check>();
  const args = process.argv.slice(2);
  for (const arg of args) {
    if (arg === "--routes") {
      selected.add("routes");
    } else if (arg === "--metrics") {
      selected.add("metrics");
    } else if (arg === "--version") {
      selected.add("version");
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "usage: node --import tsx scripts/relay-status.mts [--routes] [--metrics] [--version]",
      );
      return;
    } else {
      usage();
    }
  }
  if (selected.size === 0) {
    selected.add("routes");
    selected.add("metrics");
    selected.add("version");
  }

  const adminPortText = env("TUXPOOL_RELAY_ADMIN_PORT", "8787");
  if (!/^[0-9]+$/.test(adminPortText)) {
    fail("configuration", `TUXPOOL_RELAY_ADMIN_PORT is not a port number: ${adminPortText}`);
  }
  const adminPort = Number(adminPortText);

  if (selected.has("routes")) {
    heading("Routes");
    printRoutes(sshRun("routes", host, fetchScript("/v1/routes", adminPort)));
  }

  if (selected.has("metrics")) {
    heading("Metrics");
    const raw = sshRun("metrics", host, fetchScript("/metrics", adminPort));
    console.log(raw.trimEnd());
  }

  if (selected.has("version")) {
    heading("Version");
    const raw = sshRun("version", host, fetchScript("/v1/version", adminPort));
    const unit = sshRun("version", host, unitScript()).trim();
    printVersion(raw, unit);
  }
}

main();
