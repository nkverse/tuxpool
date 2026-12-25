/**
 * Node-only wiring helpers for the Slot launcher. The Node Pool server should
 * call `createNodeSlotLauncher(env)` at startup, which gives the default local
 * Docker launcher the Unix-socket Docker client and the Runner container env,
 * while `TUXPOOL_SLOT_LAUNCHER=github` still selects the workflow fallback.
 */
import {
  DEFAULT_RUNNER_COMMAND,
  type LocalDockerLauncherOptions,
} from "./docker-launcher.ts";
import {
  createDockerSocketClient,
  type DockerClient,
  type DockerHostConfig,
} from "./docker-client.ts";
import {
  selectSlotLauncher,
  type SlotLauncherEnv,
} from "../pool/launcher.ts";
import type { SlotLauncher } from "../pool/launcher-contract.ts";

export interface NodeSlotLauncherEnv extends SlotLauncherEnv {
  DOCKER_SOCKET?: string;
  DOCKER_HOST?: string;
  TUXPOOL_POOL_URL?: string;
  TUXPOOL_POOL_TOKEN?: string;
  TUXPOOL_LEASE_SECRET?: string;
  POOL_TOKEN?: string;
  LEASE_SECRET?: string;
  TUXPOOL_RELAY_HOST?: string;
  TUXPOOL_RELAY_USER?: string;
  TUXPOOL_RELAY_PORT?: string;
  TUXPOOL_RELAY_STABLE_HOST?: string;
  TUXPOOL_RELAY_STABLE_PORT?: string;
  TUXPOOL_RELAY_ADMIN_PORT?: string;
  TUXPOOL_RELAY_TOKEN?: string;
  TUXPOOL_RELAY_KEY_PATH?: string;
  TUXLER_USERNAME?: string;
  TUXLER_PASSWD?: string;
  EXIT_PROBE_INTERVAL_MS?: string;
}

/** Resolve the Docker Unix socket path from DOCKER_SOCKET or unix:// DOCKER_HOST. */
function dockerSocketPathFromEnv(env: NodeSlotLauncherEnv): string | undefined {
  if (env.DOCKER_SOCKET !== undefined && env.DOCKER_SOCKET.trim() !== "") {
    return env.DOCKER_SOCKET.trim();
  }
  const host = env.DOCKER_HOST?.trim() ?? "";
  if (host.startsWith("unix://")) {
    const path = host.slice("unix://".length);
    if (path !== "") return path;
  }
  return undefined;
}

/**
 * Build the Runner container environment from the Node server env. Pool tokens
 * and Lease secrets map to the TUXPOOL_* names the Runner process reads; the
 * GitHub dispatch token is never passed into a Runner container.
 */
function runnerContainerEnvFromEnv(env: NodeSlotLauncherEnv): Record<string, string> {
  const values: Record<string, string> = {};
  for (const key of [
    "TUXPOOL_POOL_URL",
    "TUXPOOL_POOL_TOKEN",
    "TUXPOOL_LEASE_SECRET",
    "TUXPOOL_RELAY_HOST",
    "TUXPOOL_RELAY_USER",
    "TUXPOOL_RELAY_PORT",
    "TUXPOOL_RELAY_STABLE_HOST",
    "TUXPOOL_RELAY_STABLE_PORT",
    "TUXPOOL_RELAY_ADMIN_PORT",
    "TUXPOOL_RELAY_TOKEN",
    "TUXPOOL_RELAY_KEY_PATH",
    "TUXLER_USERNAME",
    "TUXLER_PASSWD",
    "EXIT_PROBE_INTERVAL_MS",
  ] as const) {
    const value = env[key];
    if (value !== undefined && value !== "") values[key] = value;
  }
  if (values.TUXPOOL_POOL_TOKEN === undefined && env.POOL_TOKEN !== undefined && env.POOL_TOKEN !== "") {
    values.TUXPOOL_POOL_TOKEN = env.POOL_TOKEN;
  }
  if (
    values.TUXPOOL_LEASE_SECRET === undefined &&
    env.LEASE_SECRET !== undefined &&
    env.LEASE_SECRET !== ""
  ) {
    values.TUXPOOL_LEASE_SECRET = env.LEASE_SECRET;
  }
  return values;
}

/** Create the Node Docker socket client for the Node server env. */
function createNodeDockerClient(env: NodeSlotLauncherEnv): DockerClient {
  const socketPath = dockerSocketPathFromEnv(env);
  return createDockerSocketClient(socketPath === undefined ? {} : { socketPath });
}

export interface CreateNodeSlotLauncherOptions {
  /** Inject a Docker client instead of the Unix-socket client, for tests. */
  client?: DockerClient | null;
  /** Override the Runner container base env. */
  env?: Record<string, string>;
  /** Override the Runner command prefix. */
  command?: readonly string[];
  /** Override HostConfig merged over the Runner defaults. */
  hostConfig?: DockerHostConfig;
  /** Override the local run id generator in tests. */
  runIdFactory?: () => string;
}

/**
 * Select the Slot launcher for the Node server: local Docker by default through
 * the Unix socket, or GitHub when TUXPOOL_SLOT_LAUNCHER=github.
 */
export function createNodeSlotLauncher(
  env: NodeSlotLauncherEnv,
  options: CreateNodeSlotLauncherOptions = {},
): SlotLauncher {
  const dockerClient =
    options.client === undefined ? createNodeDockerClient(env) : options.client;
  const runnerEnv =
    options.env === undefined ? runnerContainerEnvFromEnv(env) : options.env;
  const localOptions: Partial<
    Pick<
      LocalDockerLauncherOptions,
      "env" | "command" | "hostConfig" | "runIdFactory"
    >
  > = {
    env: runnerEnv,
    command: options.command ?? DEFAULT_RUNNER_COMMAND,
    ...(options.hostConfig === undefined ? {} : { hostConfig: options.hostConfig }),
    ...(options.runIdFactory === undefined ? {} : { runIdFactory: options.runIdFactory }),
  };
  return selectSlotLauncher(env, {
    dockerClient,
    ...(localOptions.env === undefined ? {} : { dockerEnv: localOptions.env }),
    ...(localOptions.command === undefined ? {} : { dockerCommand: localOptions.command }),
    ...(localOptions.hostConfig === undefined
      ? {}
      : { dockerHostConfig: localOptions.hostConfig }),
    ...(localOptions.runIdFactory === undefined
      ? {}
      : { dockerRunIdFactory: localOptions.runIdFactory }),
  });
}
