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
 * dedupe and no cockpit commands. `TUXPOOL_LEASE_SECRET` is separate: without it
 * the Slot starts no Gateway and publishes no address.
 */
import { appendFileSync } from "node:fs";

import { CommandInbox } from "../src/pool/command-inbox.ts";
import type { PoolRegistry } from "../src/pool/registry.ts";
import { RemoteRegistry } from "../src/pool/remote-registry.ts";
import { SlotChannel } from "../src/pool/slot-channel.ts";
import { runSlot } from "../src/runner.ts";
import { readRunnerSecrets } from "../src/runner-secrets.ts";
import {
  DEFAULT_AUTO_SPAWN_ENABLED,
  DEFAULT_MAX_TOTAL_SLOTS,
  DEFAULT_VPN_TUNNEL_CAP,
  MAX_TOTAL_SLOTS_MAX,
  MAX_TOTAL_SLOTS_MIN,
  VPN_TUNNEL_CAP_MAX,
  VPN_TUNNEL_CAP_MIN,
  type SettingSource,
} from "../packages/protocol/src/index.ts";
import { formatProxyLabel, readProxyEnv, type ProxyConfig } from "../src/tuxler/proxy.ts";
import {
  EXIT_FILL_CONCURRENCY_ENV,
  EXIT_FILL_TIME_BOX_MS_ENV,
} from "../src/tuxler/exit-fill.ts";
import {
  fetchOwnEgressIp,
  fetchPoolSnapshotExclusions,
  httpPoolProxyClient,
  resolveSweepFeeds,
} from "../src/tuxler/sweep.ts";
import {
  createSweepEgressSelector,
  type RunnerEgressOptions,
} from "../src/vpngate/egress-selection.ts";
import { VpnGateProviderClient } from "../src/vpngate/provider.ts";
import { createVpnTunnelSupervisor } from "../src/vpngate/tunnel-supervisor.ts";
import type { VpnGateExitSource } from "../src/vpngate/us-exits.ts";
import {
  GATEWAY_LEASE_SOCKET_CAP_ENV,
  GATEWAY_SWEEP_MS_ENV,
} from "../src/tuxler/gateway.ts";
import {
  RUNNER_RELAY_ADMIN_PORT_ENV,
  RUNNER_RELAY_ROUTE_DEADLINE_ENV,
  RUNNER_RELAY_ROUTE_PORT_ENV,
  RUNNER_RELAY_ROUTE_PORT_MAX_ENV,
  RUNNER_RELAY_ROUTE_PORT_MIN_ENV,
  RUNNER_RELAY_STABLE_HOST_ENV,
  RUNNER_RELAY_STABLE_PORT_ENV,
  RUNNER_RELAY_TOKEN_ENV,
  RUNNER_TUNNEL_BIND_HOST_ENV,
  RUNNER_TUNNEL_PUBLISHED_HOST_ENV,
  type RelayPublishOptions,
} from "../src/tunnel-publish.ts";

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

let proxy: ProxyConfig | undefined;
try {
  proxy = readProxyEnv(process.env.TUXLER_PROXY);
} catch (error) {
  console.error(
    `invalid TUXLER_PROXY: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}

const poolUrl = process.env.TUXPOOL_POOL_URL ?? "";
const { poolToken, leaseSecret } = readRunnerSecrets();
const poolReady = poolUrl !== "" && poolToken !== "";
const exitFillPool = poolReady
  ? httpPoolProxyClient({ url: poolUrl, token: poolToken })
  : undefined;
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
// The reverse forward binds loopback on the relay and dials the Gateway's
// loopback here. The requested port is normally set with the stable endpoint;
// without one ssh allocates a port and the published address is local.
const tunnelBindHost = (process.env[RUNNER_TUNNEL_BIND_HOST_ENV] ?? "").trim();
const tunnelPublishedHost = (process.env[RUNNER_TUNNEL_PUBLISHED_HOST_ENV] ?? "").trim();
const envRoutePort = envNumber(RUNNER_RELAY_ROUTE_PORT_ENV);
const tunnel =
  relayHost.trim() === "" || relayUser.trim() === ""
    ? undefined
    : {
        host: relayHost,
        user: relayUser,
        ...(relayKeyPath === "" ? {} : { keyPath: relayKeyPath }),
        ...(relayPort > 0 && relayPort <= 65535 ? { port: relayPort } : {}),
        ...(tunnelBindHost === "" ? {} : { bindHost: tunnelBindHost }),
        ...(tunnelPublishedHost === "" ? {} : { publishedHost: tunnelPublishedHost }),
        ...(Number.isInteger(envRoutePort) && envRoutePort > 0 && envRoutePort <= 65535
          ? { requestedPort: envRoutePort }
          : {}),
      };

// The Gateway relay's stable endpoint and route token. A blank host means local
// mode: the slot publishes the tunnel's own loopback port and registers nothing.
const stableHost = (process.env[RUNNER_RELAY_STABLE_HOST_ENV] ?? "").trim();
const stablePort = envNumber(RUNNER_RELAY_STABLE_PORT_ENV);
const envAdminPort = envNumber(RUNNER_RELAY_ADMIN_PORT_ENV);
const envPortMin = envNumber(RUNNER_RELAY_ROUTE_PORT_MIN_ENV);
const envPortMax = envNumber(RUNNER_RELAY_ROUTE_PORT_MAX_ENV);
const envDeadlineSeconds = envNumber(RUNNER_RELAY_ROUTE_DEADLINE_ENV);
const relayOptions: RelayPublishOptions | undefined =
  stableHost === ""
    ? undefined
    : {
        stable: {
          host: stableHost,
          port: Number.isFinite(stablePort) && stablePort > 0 ? stablePort : 1080,
        },
        token: (process.env[RUNNER_RELAY_TOKEN_ENV] ?? "").trim(),
        ...(Number.isFinite(envAdminPort) && envAdminPort > 0 ? { adminPort: envAdminPort } : {}),
        ...(Number.isFinite(envPortMin) ? { portMin: envPortMin } : {}),
        ...(Number.isFinite(envPortMax) ? { portMax: envPortMax } : {}),
        ...(Number.isFinite(envDeadlineSeconds) && envDeadlineSeconds > 0
          ? { routeDeadlineMs: envDeadlineSeconds * 1_000 }
          : {}),
      };

// Shared state is the Durable Object now. The GitHub-state branch is retired.
let registry: PoolRegistry | undefined;
if (poolReady) registry = new RemoteRegistry({ url: poolUrl, token: poolToken });

// Demand-driven pool ticket 08 runs the same slot runner without a Pool
// connection, so this test-only floor lets the live experiment force demand
// above the minimal floor. Zero in production, and a real Pool snapshot can
// only raise it.
const forcedDemandRaw = envNumber("TUXPOOL_FORCED_DEMAND");
const forcedDemand =
  Number.isFinite(forcedDemandRaw) && forcedDemandRaw > 0 ? Math.floor(forcedDemandRaw) : 0;

// The command channel: the cockpit's stop/rotate/drain reach the runner here and
// are applied by the slot loop, which is the only thing that may touch the tree.
const inbox = new CommandInbox();
const poolState = { demand: forcedDemand, leasable: 0, leased: 0 };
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
    onSnapshot: (snapshot) => {
      poolState.demand = Math.max(snapshot.counts.demand, forcedDemand);
      poolState.leasable = snapshot.counts.leasable;
      poolState.leased = snapshot.counts.leased;
    },
    log,
  });
  try {
    await channel.start();
    log(`pool channel: connected as ${slot}`);
  } catch (error) {
    // A control-plane outage must not stop the pool from building. The
    // channel keeps retrying in the background and delivers the latest
    // report when it connects, so this line is a delay, never a death.
    log(
      `pool channel unavailable (${(error as Error).message}); retrying in the background`,
    );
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

/** A boolean environment flag: only `1` or `true` (case-insensitive) turns it on. */
function envFlag(name: string): boolean {
  const raw = (process.env[name] ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true";
}

/** A tri-state boolean override; unset, blank and malformed values are undefined. */
function envOptionalBoolean(name: string): boolean | undefined {
  const raw = (process.env[name] ?? "").trim().toLowerCase();
  if (raw === "1" || raw === "true") return true;
  if (raw === "0" || raw === "false") return false;
  return undefined;
}

/** An integer override inside its inclusive range; anything else is undefined. */
function envBoundedInteger(name: string, min: number, max: number): number | undefined {
  const raw = (process.env[name] ?? "").trim();
  if (raw === "") return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

/** Provenance metadata passed by the dispatcher, or the local env/default fallback. */
function settingSource(name: string, fallback: SettingSource): SettingSource {
  const raw = (process.env[name] ?? "").trim();
  return raw === "config" || raw === "environment" || raw === "default" ? raw : fallback;
}

const probeIntervalMs = envNumber("EXIT_PROBE_INTERVAL_MS");
// Exit-fill budget: script-level constants with env overrides like the sweep,
// never PoolConfig fields. The defaults live in `src/tuxler/exit-fill.ts`.
const exitFillTimeBoxMs = envNumber(EXIT_FILL_TIME_BOX_MS_ENV);
const exitFillConcurrency = envNumber(EXIT_FILL_CONCURRENCY_ENV);
// The Gateway's credential guards: how often an open socket is re-checked, and
// how many sockets one Lease may hold. Both have library defaults.
const gatewaySweepMs = envNumber(GATEWAY_SWEEP_MS_ENV);
const gatewayLeaseSocketCap = envNumber(GATEWAY_LEASE_SOCKET_CAP_ENV);
// Saturation tuning: K metered-empty purchases and the cooldown. The defaults
// live in `src/supply.ts`; these two overrides let a measured duplicate rate tune
// them without a protocol change.
const saturationStrikes = envNumber("TUXPOOL_SATURATION_STRIKES");
const saturationCooldownMs = envNumber("TUXPOOL_SATURATION_COOLDOWN_MS");
// Early rotation: the leasable pool size below which a dry own Bucket ends the
// Cycle.
const rotateBelow = envNumber("TUXPOOL_ROTATE_BELOW");
// Refill pass budget: trees one refill pass may buy, from the pool config.
const refillBudget = envNumber("TUXPOOL_REFILL_BUDGET");
// Spent-bucket gate relaxation: off by default, enabled by configuration only.
const allowPartiallySpentBucket = envFlag("TUXPOOL_ALLOW_PARTIALLY_SPENT_BUCKET");
// Demand-driven acquisition: minimal floor and demand-gated growth, off by
// default. The floor branch is clamped to 0..1 by the runner.
const demandDrivenGrowth = envFlag("TUXPOOL_DEMAND_DRIVEN_GROWTH");
const branchFloor = envNumber("TUXPOOL_BRANCH_FLOOR");
// Effective pool settings: valid env overrides win; the dispatcher also passes
// the resolved provenance so a workflow-driven run reports config/default, not
// the transport env it arrived over.
const autoSpawnEnabledOverride = envOptionalBoolean("TUXPOOL_AUTO_SPAWN_ENABLED");
const autoSpawnEnabled = autoSpawnEnabledOverride ?? DEFAULT_AUTO_SPAWN_ENABLED;
const autoSpawnEnabledSource = settingSource(
  "TUXPOOL_AUTO_SPAWN_ENABLED_SOURCE",
  autoSpawnEnabledOverride === undefined ? "default" : "environment",
);
const maxTotalSlotsOverride = envBoundedInteger(
  "TUXPOOL_AUTO_SPAWN_MAX_SLOTS",
  MAX_TOTAL_SLOTS_MIN,
  MAX_TOTAL_SLOTS_MAX,
);
const maxTotalSlots = maxTotalSlotsOverride ?? DEFAULT_MAX_TOTAL_SLOTS;
const maxTotalSlotsSource = settingSource(
  "TUXPOOL_AUTO_SPAWN_MAX_SLOTS_SOURCE",
  maxTotalSlotsOverride === undefined ? "default" : "environment",
);
const vpnTunnelCapOverride = envBoundedInteger(
  "TUXPOOL_VPN_TUNNEL_CAP",
  VPN_TUNNEL_CAP_MIN,
  VPN_TUNNEL_CAP_MAX,
);
const vpnTunnelCap = vpnTunnelCapOverride ?? DEFAULT_VPN_TUNNEL_CAP;
const vpnTunnelCapSource = settingSource(
  "TUXPOOL_VPN_TUNNEL_CAP_SOURCE",
  vpnTunnelCapOverride === undefined ? "default" : "environment",
);

// Runner-owned egress selection: when no explicit TUXLER_PROXY pin was given,
// the runner tries VPN Gate (non-US, then US) and falls back to the sweep feeds
// before Tuxler login, and cleans up the tunnel supervisor at cycle end.
let egress: RunnerEgressOptions | undefined;
let vpnGateExits: VpnGateExitSource | undefined;
if (proxy === undefined) {
  const vpnSupervisor = createVpnTunnelSupervisor({
    cap: vpnTunnelCap,
    log,
  });
  const vpnProvider = new VpnGateProviderClient({ log });
  const sweepEgress = createSweepEgressSelector({
    feeds: resolveSweepFeeds({ env: process.env }),
    ...(exitFillPool === undefined ? {} : { pool: exitFillPool }),
  });
  vpnGateExits = {
    provider: vpnProvider,
    supervisor: vpnSupervisor,
  };
  egress = {
    vpnGate: {
      provider: vpnProvider,
      supervisor: vpnSupervisor,
    },
    sweep: sweepEgress,
    directEgressIp: () => fetchOwnEgressIp(),
    loadExclusions: () =>
      fetchPoolSnapshotExclusions({
        poolUrl,
        poolToken,
        log,
      }),
  };
}

const roots = Number(arg("--roots", "10"));
const branch = Number(arg("--branch", "10"));
const holdMinutes = Number(arg("--hold", "30"));

// Echo the resolved startup config once, so verifying a live run is a log
// grep. `unset` means the env override was absent or malformed and the
// library default applies downstream (rotateBelow's seven lives in
// `src/rotation.ts`); branch/roots/holdMinutes carry this script's arg
// defaults above. No credentials are echoed: the proxy is shown only as a
// credential-free protocol/host/port label.
log(
  `runner config: branch=${branch} roots=${roots} holdMinutes=${holdMinutes} ` +
    `refillBudget=${Number.isFinite(refillBudget) && refillBudget > 0 ? refillBudget : "unset"} ` +
    `rotateBelow=${Number.isFinite(rotateBelow) ? rotateBelow : "unset"} ` +
    `probeIntervalMs=${Number.isFinite(probeIntervalMs) && probeIntervalMs > 0 ? probeIntervalMs : "unset"} ` +
    `proxy=${proxy === undefined ? "direct" : formatProxyLabel(proxy)} ` +
    `allowPartiallySpentBucket=${allowPartiallySpentBucket ? "on" : "off"} ` +
    `branchFloor=${Number.isFinite(branchFloor) ? branchFloor : "unset"} ` +
    `demandDrivenGrowth=${demandDrivenGrowth ? "on" : "off"} ` +
    `autoSpawnEnabled=${autoSpawnEnabled} autoSpawnEnabledSource=${autoSpawnEnabledSource} ` +
    `maxTotalSlots=${maxTotalSlots} maxTotalSlotsSource=${maxTotalSlotsSource} ` +
    `vpnTunnelCap=${vpnTunnelCap} vpnTunnelCapSource=${vpnTunnelCapSource} ` +
    `forcedDemand=${forcedDemand} ` +
    `exitFillTimeBoxMs=${Number.isFinite(exitFillTimeBoxMs) && exitFillTimeBoxMs > 0 ? exitFillTimeBoxMs : "unset"} ` +
    `exitFillConcurrency=${Number.isFinite(exitFillConcurrency) && exitFillConcurrency > 0 ? exitFillConcurrency : "unset"}`,
);

const result = await runSlot({
  email,
  password,
  roots,
  branch,
  country,
  holdMinutes,
  pacingMs: Number(arg("--pacing", "5000")),
  ...(Number.isFinite(probeIntervalMs) && probeIntervalMs > 0 ? { probeIntervalMs } : {}),
  ...(exitFillPool === undefined ? {} : { exitFillPool }),
  ...(Number.isFinite(exitFillTimeBoxMs) && exitFillTimeBoxMs > 0
    ? { exitFillTimeBoxMs }
    : {}),
  ...(Number.isFinite(exitFillConcurrency) && exitFillConcurrency > 0
    ? { exitFillConcurrency }
    : {}),
  ...(Number.isFinite(gatewaySweepMs) && gatewaySweepMs > 0 ? { gatewaySweepMs } : {}),
  ...(Number.isFinite(gatewayLeaseSocketCap) ? { gatewayLeaseSocketCap } : {}),
  ...(Number.isFinite(saturationStrikes) && saturationStrikes > 0 ? { saturationStrikes } : {}),
  ...(Number.isFinite(saturationCooldownMs) && saturationCooldownMs > 0
    ? { saturationCooldownMs }
    : {}),
  ...(Number.isFinite(rotateBelow) ? { rotateBelow } : {}),
  ...(Number.isFinite(refillBudget) && refillBudget > 0 ? { refillBudget } : {}),
  ...(allowPartiallySpentBucket ? { allowPartiallySpentBucket } : {}),
  ...(demandDrivenGrowth ? { demandDrivenGrowth } : {}),
  ...(Number.isFinite(branchFloor) ? { branchFloor } : {}),
  vpnTunnelCap,
  ...(egress === undefined ? {} : { egress }),
  ...(vpnGateExits === undefined ? {} : { vpnGateExits }),
  ...(registry === undefined ? {} : { registry }),
  ...(proxy === undefined ? {} : { proxy }),
  ...(channel === undefined ? {} : { report: (report) => channel.report(report) }),
  poolState,
  ...(tunnel === undefined ? {} : { tunnel }),
  ...(relayOptions === undefined ? {} : { relay: relayOptions }),
  inbox,
  runId,
  slot,
  leaseSecret,
  log,
});

channel?.stop();

output("recycle", result.recycle ? "yes" : "no");
output("reason", result.reason);
output("egress_ip", result.bucket.clientIp ?? "");
output("unique_ips", String(result.uniqueIps));
output("leasable", String(result.leasable));
output("changes_spent", String(result.changesSpent));
output("reset_at", result.bucket.resetAt ?? "");

console.log(
  JSON.stringify(
    {
      reason: result.reason,
      egressIp: result.bucket.clientIp,
      tier: result.bucket.tier,
      used: result.bucket.changesUsed,
      limit: result.bucket.changesLimit,
      resetAt: result.bucket.resetAt,
      uniqueIps: result.uniqueIps,
      leasable: result.leasable,
      changesSpent: result.changesSpent,
    },
    null,
    2,
  ),
);

process.exit(0);
