/**
 * Environment and fresh-Pool defaults for the self-hosted Node server.
 *
 * Bind address, data folder and Pool secrets come from the process
 * environment; a fresh Pool starts from the single local Slot defaults rather
 * than the multi-runner Cloudflare baseline. Operators can still override the
 * start defaults through `PUT /v1/config` or the existing `TUXPOOL_*`
 * environment variables, and the snapshot publishes the effective source.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { defaultPoolConfig, type PoolConfig } from "../pool/config.ts";
import type { EdgeBindings } from "../edge/handler.ts";
import type { PoolCoreEnv } from "../pool/core.ts";
import {
  readNodeSlotLauncherEnv,
  type NodeSlotLauncherEnv,
} from "../runtime/docker-node.ts";

export const DEFAULT_BIND_HOST = "127.0.0.1";
export const DEFAULT_BIND_PORT = 8787;
const DEFAULT_DATA_DIR = "data";
const DATABASE_FILE_NAME = "tuxpool.sqlite";

/** Built Cockpit output, resolved from this source file so cwd does not matter. */
export const DEFAULT_ASSETS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../web/dist",
);

export interface NodeServerConfig {
  host: string;
  port: number;
  dataDir: string;
  databasePath: string;
  assetsDir: string;
  poolEnv: PoolCoreEnv;
  edgeEnv: EdgeBindings;
  /** Node-only Slot launcher and Runner container env. */
  launcherEnv: NodeSlotLauncherEnv;
}

/** The environment override for one optional Pool setting, if any. */
function optionalEnv(env: Record<string, string | undefined>, name: string): string | undefined {
  return env[name];
}

/** Map the process environment onto the Pool core env contract. */
function readPoolCoreEnv(
  env: Record<string, string | undefined> = process.env,
): PoolCoreEnv {
  return {
    POOL_TOKEN: optionalEnv(env, "POOL_TOKEN") ?? "",
    LEASE_SECRET: optionalEnv(env, "LEASE_SECRET") ?? "",
    GITHUB_REPO: optionalEnv(env, "GITHUB_REPO") ?? "nkverse/tuxpool",
    GITHUB_DISPATCH_TOKEN: optionalEnv(env, "GITHUB_DISPATCH_TOKEN"),
    SLOT_WORKFLOW: optionalEnv(env, "SLOT_WORKFLOW"),
    GITHUB_REF: optionalEnv(env, "GITHUB_REF"),
    GITHUB_API_BASE: optionalEnv(env, "GITHUB_API_BASE"),
    TUXPOOL_SLOT_LAUNCHER: optionalEnv(env, "TUXPOOL_SLOT_LAUNCHER"),
    TUXPOOL_RUNNER_IMAGE: optionalEnv(env, "TUXPOOL_RUNNER_IMAGE"),
    TUXPOOL_SERVER_ID: optionalEnv(env, "TUXPOOL_SERVER_ID"),
    TUXPOOL_POOL_ID: optionalEnv(env, "TUXPOOL_POOL_ID"),
    POOL_DEADLINE_SCALE: optionalEnv(env, "POOL_DEADLINE_SCALE"),
    SLOT_AWAITING_TIMEOUT_MS: optionalEnv(env, "SLOT_AWAITING_TIMEOUT_MS"),
    MAX_CONSUMER_PARALLEL: optionalEnv(env, "MAX_CONSUMER_PARALLEL"),
    TUXPOOL_AUTO_SPAWN_ENABLED: optionalEnv(env, "TUXPOOL_AUTO_SPAWN_ENABLED"),
    TUXPOOL_AUTO_SPAWN_MAX_SLOTS: optionalEnv(env, "TUXPOOL_AUTO_SPAWN_MAX_SLOTS"),
    TUXPOOL_VPN_TUNNEL_CAP: optionalEnv(env, "TUXPOOL_VPN_TUNNEL_CAP"),
  };
}

/** Map the process environment onto the shared edge env contract. */
function readEdgeBindings(
  env: Record<string, string | undefined> = process.env,
): EdgeBindings {
  return {
    ...readPoolCoreEnv(env),
    TICKET_SECRET: optionalEnv(env, "TICKET_SECRET"),
    CONSUMER_TOKEN: optionalEnv(env, "CONSUMER_TOKEN"),
  };
}

function readPort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_BIND_PORT;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 65_535) {
    throw new Error(`TUXPOOL_BIND_PORT must be an integer between 0 and 65535, got "${raw}"`);
  }
  return value;
}

/** Read bind host/port, data folder, built assets and Pool secrets from env. */
export function readNodeServerConfig(
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): NodeServerConfig {
  const hostRaw = env.TUXPOOL_BIND_HOST?.trim();
  const host = hostRaw === undefined || hostRaw === "" ? DEFAULT_BIND_HOST : hostRaw;
  const port = readPort(env.TUXPOOL_BIND_PORT);
  const dataRaw = env.TUXPOOL_DATA_DIR?.trim();
  const dataDir = path.resolve(
    cwd,
    dataRaw === undefined || dataRaw === "" ? DEFAULT_DATA_DIR : dataRaw,
  );
  const assetsRaw = env.TUXPOOL_ASSETS_DIR?.trim();
  const assetsDir =
    assetsRaw === undefined || assetsRaw === ""
      ? DEFAULT_ASSETS_DIR
      : path.resolve(cwd, assetsRaw);
  return {
    host,
    port,
    dataDir,
    databasePath: path.join(dataDir, DATABASE_FILE_NAME),
    assetsDir,
    poolEnv: readPoolCoreEnv(env),
    edgeEnv: readEdgeBindings(env),
    launcherEnv: readNodeSlotLauncherEnv(env),
  };
}

/**
 * Fresh self-hosted Pool configuration: one declared Slot desired running,
 * one total Slot ceiling, auto-spawn off and VPN tunnel cap 32. Hold and refill
 * defaults stay exactly as the shared config module defines them.
 */
export function freshPoolConfig(updatedAt = 0): PoolConfig {
  const base = defaultPoolConfig(updatedAt);
  return {
    ...base,
    slots: ["slot-0"],
    defaults: {
      ...base.defaults,
      autoSpawnEnabled: false,
      maxTotalSlots: 1,
      vpnTunnelCap: 32,
    },
    proxies: { ...base.proxies! },
    updatedAt,
  };
}
