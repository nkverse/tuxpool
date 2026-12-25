/**
 * Deterministic in-container probe for the local Runner integration check.
 *
 *   node --import tsx scripts/runner-probe.mts --roots ... --country ...
 *
 * The production Runner command stays `scripts/runner.mts`. `npm run
 * verify:local-runner` overrides the Runner command prefix with this probe so
 * the real Runner image, entrypoint and Pool protocol can be exercised without
 * Tuxler credentials or real Tuxler changes. The probe verifies the relay key
 * file the entrypoint wrote, calls the Pool registry over HTTP, connects the
 * real SlotChannel over HTTP ticket plus WebSocket, sends one holding report,
 * and then stays alive so stop and drain Commands reach the Runner and are
 * acknowledged before the launcher removes the container.
 */
import { statSync } from "node:fs";

import { RemoteRegistry } from "../src/pool/remote-registry.ts";
import { SlotChannel } from "../src/pool/slot-channel.ts";

const log = (line: string): void => {
  console.log(`probe: ${line}`);
};

function fail(message: string): never {
  console.error(`probe failed: ${message}`);
  process.exit(1);
}

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

function envValue(name: string): string {
  return (process.env[name] ?? "").trim();
}

function positiveInteger(raw: string, fallback: number): number {
  if (!/^\d+$/.test(raw)) return fallback;
  const value = Number.parseInt(raw, 10);
  return value > 0 && value <= 65_535 ? value : fallback;
}

const poolUrl = envValue("TUXPOOL_POOL_URL");
const poolToken = envValue("TUXPOOL_POOL_TOKEN");
const leaseSecret = envValue("TUXPOOL_LEASE_SECRET");
const slot = envValue("TUXPOOL_SLOT");
const runId = envValue("GITHUB_RUN_ID") || envValue("TUXPOOL_RUN_ID");
const country = arg("--country", "US");
const roots = arg("--roots", "10");
const branch = arg("--branch", "2");
const holdMinutes = arg("--hold", "30");

if (poolUrl === "") fail("TUXPOOL_POOL_URL is required");
if (poolToken === "") fail("TUXPOOL_POOL_TOKEN is required");
if (leaseSecret === "") fail("TUXPOOL_LEASE_SECRET is required");
if (slot === "") fail("TUXPOOL_SLOT is required");
if (runId === "") fail("TUXPOOL_RUN_ID or GITHUB_RUN_ID is required");

const relayHost = envValue("TUXPOOL_RELAY_HOST");
const relayUser = envValue("TUXPOOL_RELAY_USER");
const relayPort = envValue("TUXPOOL_RELAY_PORT");
const stableHost = envValue("TUXPOOL_RELAY_STABLE_HOST");
const stablePortRaw = envValue("TUXPOOL_RELAY_STABLE_PORT");
const stablePort = positiveInteger(stablePortRaw, 1080);
const adminPort = envValue("TUXPOOL_RELAY_ADMIN_PORT");
const relayToken = envValue("TUXPOOL_RELAY_TOKEN");
const relayKeyPath = envValue("TUXPOOL_RELAY_KEY_PATH");
const rawRelayKeySet = (process.env.TUXPOOL_RELAY_SSH_KEY ?? "") !== "";

if (rawRelayKeySet) fail("the entrypoint must unset TUXPOOL_RELAY_SSH_KEY before the Runner starts");

if (relayHost !== "" || relayUser !== "") {
  if (relayHost === "" || relayUser === "") {
    fail("both TUXPOOL_RELAY_HOST and TUXPOOL_RELAY_USER must be set for relay mode");
  }
  if (relayKeyPath === "") fail("TUXPOOL_RELAY_KEY_PATH is required for relay mode");
  if (stableHost !== "" && relayToken === "") {
    fail("TUXPOOL_RELAY_TOKEN is required when TUXPOOL_RELAY_STABLE_HOST is set");
  }
  let mode = 0;
  try {
    const info = statSync(relayKeyPath);
    if (!info.isFile()) fail("the relay key path is not a file");
    mode = info.mode & 0o777;
  } catch {
    fail("the relay key file is missing");
  }
  if (mode !== 0o600) fail(`the relay key file mode is ${mode.toString(8)}, expected 600`);
  log(
    `relay configured host=${relayHost} user=${relayUser} port=${relayPort || "22"} ` +
      `stable=${stableHost === "" ? "local" : `${stableHost}:${stablePort}`} ` +
      `admin=${adminPort || "8787"} token=${relayToken === "" ? "unset" : "set"} ` +
      `key=${relayKeyPath} keyMode=600 rawKeyEnv=unset`,
  );
} else {
  log("relay not configured (local gateway mode)");
}

log(
  `config slot=${slot} runId=${runId} country=${country} roots=${roots} branch=${branch} ` +
    `hold=${holdMinutes} poolUrl=${poolUrl}`,
);

const registry = new RemoteRegistry({ url: poolUrl, token: poolToken });
const exits = await registry.list();
log(`http ok exits=${exits.length}`);
await registry.heartbeat(slot);
log("http heartbeat ok");

const gateway =
  stableHost === ""
    ? { host: "127.0.0.1", port: 41_000 }
    : { host: stableHost, port: stablePort };
const channel = new SlotChannel({
  url: poolUrl,
  token: poolToken,
  slot,
  runId,
  bucket: "203.0.113.10",
  country,
  onCommand: (command) => {
    log(`command received action=${command.action} id=${command.id}`);
    const result = `probe ${command.action} acked`;
    log(`command ack action=${command.action} id=${command.id}`);
    return result;
  },
  log,
});

try {
  await channel.start();
  log(`socket open slot=${slot}`);
} catch (error) {
  fail(`pool channel did not open: ${(error as Error).message}`);
}

channel.report({
  slot,
  bucket: "203.0.113.10",
  country,
  phase: "holding",
  leasable: 1,
  uniqueIps: 1,
  changesSpent: 0,
  allowance: 50,
  runId,
  gateway,
  holdUntil: Date.now() + 10 * 60_000,
});
log(`report sent gateway=${gateway.host}:${gateway.port}`);
log("running");

const stop = (): void => {
  channel.stop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
setTimeout(() => {
  console.error("probe failed: timed out waiting for a stop or drain command");
  channel.stop();
  process.exit(1);
}, 180_000);
