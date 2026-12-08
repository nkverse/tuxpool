/**
 * Runner-slot entry point.
 *
 *   node --import tsx scripts/runner.mts --roots 10 --branch 10 --hold 30
 *
 * Exits 0 and writes `recycle=yes` plus a reason to $GITHUB_OUTPUT. The workflow
 * decides whether to re-dispatch; the process never tries to resurrect itself.
 *
 * The pool Durable Object is optional, not required: without `TUXPOOL_POOL_URL`
 * and `TUXPOOL_POOL_TOKEN` the runner still builds and holds, just with no shared
 * dedupe and no cockpit commands.
 */
import { appendFileSync } from "node:fs";

import { CommandInbox } from "../src/pool/command-inbox.ts";
import type { PoolRegistry } from "../src/pool/registry.ts";
import { RemoteRegistry } from "../src/pool/remote-registry.ts";
import { SlotChannel } from "../src/pool/slot-channel.ts";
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

const log = (line: string) => console.log(line);

const poolUrl = process.env.TUXPOOL_POOL_URL ?? "";
const poolToken = process.env.TUXPOOL_POOL_TOKEN ?? "";
const poolReady = poolUrl !== "" && poolToken !== "";
const runId = process.env.GITHUB_RUN_ID ?? null;
const slot = process.env.TUXPOOL_SLOT ?? "local";
const country = arg("--country", "US");

// The relay-side tunnel. A blank host or user is no tunnel, not an error: the
// slot keeps holding its exits and simply publishes no Gateway address.
const relayHost = process.env.TUXPOOL_RELAY_HOST ?? "";
const relayUser = process.env.TUXPOOL_RELAY_USER ?? "";
const relayKeyPath = process.env.TUXPOOL_RELAY_KEY_PATH ?? "";
// A publish host behind a router often cannot use port 22, so the port is a
// setting too. A blank or out-of-range value means the ssh default.
const relayPortRaw = (process.env.TUXPOOL_RELAY_PORT ?? "").trim();
const relayPort = /^\d+$/.test(relayPortRaw) ? Number.parseInt(relayPortRaw, 10) : NaN;
const tunnel =
  relayHost.trim() === "" || relayUser.trim() === ""
    ? undefined
    : {
        host: relayHost,
        user: relayUser,
        ...(relayKeyPath === "" ? {} : { keyPath: relayKeyPath }),
        ...(relayPort > 0 && relayPort <= 65535 ? { port: relayPort } : {}),
      };

// Shared state is the Durable Object now. The GitHub-state branch is retired.
let registry: PoolRegistry | undefined;
if (poolReady) registry = new RemoteRegistry({ url: poolUrl, token: poolToken });

// The command channel: the cockpit's stop/rotate/drain reach the runner here and
// are applied by the slot loop, which is the only thing that may touch the tree.
const inbox = new CommandInbox();
let channel: SlotChannel | undefined;
if (poolReady) {
  channel = new SlotChannel({
    url: poolUrl,
    token: poolToken,
    slot,
    runId,
    bucket: null,
    country,
    onCommand: inbox.push,
    log,
  });
  try {
    await channel.start();
    log(`pool channel: connected as ${slot}`);
  } catch (error) {
    // A control-plane outage must not stop the pool from building.
    log(`pool channel unavailable (${(error as Error).message})`);
  }
}

/**
 * An environment override, parsed once. Unset, blank and malformed values are
 * `NaN`, so the caller's finite check skips them and the library default applies.
 * A real `0` stays `0`, because `TUXPOOL_ROTATE_BELOW=0` disables rotation.
 */
function envNumber(name: string): number {
  const raw = process.env[name];
  return raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
}

const probeIntervalMs = envNumber("EXIT_PROBE_INTERVAL_MS");
// Saturation tuning: K metered-empty purchases and the cooldown. The defaults
// live in `src/supply.ts`; these two overrides let a measured duplicate rate tune
// them without a protocol change.
const saturationStrikes = envNumber("TUXPOOL_SATURATION_STRIKES");
const saturationCooldownMs = envNumber("TUXPOOL_SATURATION_COOLDOWN_MS");
// Early rotation: the leasable pool size below which a dry own Bucket ends the
// Cycle.
const rotateBelow = envNumber("TUXPOOL_ROTATE_BELOW");

const result = await runSlot({
  email,
  password,
  roots: Number(arg("--roots", "10")),
  branch: Number(arg("--branch", "10")),
  country,
  holdMinutes: Number(arg("--hold", "30")),
  pacingMs: Number(arg("--pacing", "5000")),
  ...(Number.isFinite(probeIntervalMs) && probeIntervalMs > 0 ? { probeIntervalMs } : {}),
  ...(Number.isFinite(saturationStrikes) && saturationStrikes > 0 ? { saturationStrikes } : {}),
  ...(Number.isFinite(saturationCooldownMs) && saturationCooldownMs > 0
    ? { saturationCooldownMs }
    : {}),
  ...(Number.isFinite(rotateBelow) ? { rotateBelow } : {}),
  ...(registry === undefined ? {} : { registry }),
  ...(channel === undefined ? {} : { report: (report) => channel.report(report) }),
  ...(tunnel === undefined ? {} : { tunnel }),
  inbox,
  runId,
  slot,
  leaseSecret: poolToken,
  log,
});

channel?.stop();

output("recycle", result.recycle ? "yes" : "no");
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
