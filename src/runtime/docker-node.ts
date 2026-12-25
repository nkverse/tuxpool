/**
 * Node-only wiring helpers for the Slot launcher. The Node Pool server should
 * call `createNodeSlotLauncher(env)` at startup, which gives the default local
 * Docker launcher the Unix-socket Docker client and the Runner container env,
 * while `TUXPOOL_SLOT_LAUNCHER=github` still selects the workflow fallback.
 */
import {
  createDockerSocketClient,
  type DockerClient,
  type DockerHostConfig,
} from "./docker-client.ts";
import { selectSlotLauncher } from "../pool/launcher.ts";
import type { SlotLauncher } from "../pool/launcher-contract.ts";

/** Runner env names passed through to every locally launched container. */
const RUNNER_ENV_KEYS = [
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
  "TUXPOOL_RELAY_SSH_KEY",
  "TUXPOOL_RELAY_ROUTE_PORT",
  "TUXPOOL_RELAY_ROUTE_PORT_MIN",
  "TUXPOOL_RELAY_ROUTE_PORT_MAX",
  "TUXPOOL_RELAY_ROUTE_DEADLINE_SECONDS",
  "TUXPOOL_TUNNEL_BIND_HOST",
  "TUXPOOL_TUNNEL_PUBLISHED_HOST",
  "TUXLER_USERNAME",
  "TUXLER_PASSWD",
  "TUXLER_EMAIL",
  "TUXLER_PASSWORD",
  "TUXLER_PROXY",
  "EXIT_PROBE_INTERVAL_MS",
  "TUXPOOL_FORCED_DEMAND",
  "TUXPOOL_SATURATION_STRIKES",
  "TUXPOOL_SATURATION_COOLDOWN_MS",
  "TUXPOOL_GATEWAY_SWEEP_MS",
  "TUXPOOL_GATEWAY_LEASE_SOCKET_CAP",
  "TUXPOOL_EXIT_FILL_TIME_BOX_MS",
  "TUXPOOL_EXIT_FILL_CONCURRENCY",
  "TUXPOOL_EXIT_FILL_FEED_CAP",
  "TUXPOOL_EXIT_FILL_VERDICT_BATCH_SIZE",
] as const;

/** The single manifest of env names the Node launcher and Runner read. */
const NODE_LAUNCHER_ENV_KEYS = [
  "GITHUB_REPO",
  "GITHUB_DISPATCH_TOKEN",
  "SLOT_WORKFLOW",
  "GITHUB_REF",
  "GITHUB_API_BASE",
  "TUXPOOL_SLOT_LAUNCHER",
  "TUXPOOL_RUNNER_IMAGE",
  "TUXPOOL_SERVER_ID",
  "TUXPOOL_POOL_ID",
  "DOCKER_SOCKET",
  "DOCKER_HOST",
  "POOL_TOKEN",
  "LEASE_SECRET",
  "TUXPOOL_RUNNER_NETWORK_MODE",
  "TUXPOOL_RUNNER_EXTRA_HOSTS",
  "TUXPOOL_RUNNER_SECURITY_OPT",
  ...RUNNER_ENV_KEYS,
] as const;

type NodeLauncherEnvKey = (typeof NODE_LAUNCHER_ENV_KEYS)[number];

export type NodeSlotLauncherEnv = Partial<Record<NodeLauncherEnvKey, string>>;

/** Alias fallbacks for older server env names; the Runner name wins when set. */
const RUNNER_ENV_FALLBACKS: ReadonlyArray<
  readonly [NodeLauncherEnvKey, NodeLauncherEnvKey]
> = [
  ["TUXPOOL_POOL_TOKEN", "POOL_TOKEN"],
  ["TUXPOOL_LEASE_SECRET", "LEASE_SECRET"],
  ["TUXLER_USERNAME", "TUXLER_EMAIL"],
  ["TUXLER_PASSWD", "TUXLER_PASSWORD"],
];

/**
 * The local Runner shares the host network namespace by default so it reaches a
 * loopback-bound local Pool at `http://127.0.0.1:8787` and its Gateway binds
 * host loopback for the relay tunnel. Set `TUXPOOL_RUNNER_NETWORK_MODE` to
 * override this, for example `bridge` with `TUXPOOL_RUNNER_EXTRA_HOSTS`.
 */
const DEFAULT_RUNNER_NETWORK_MODE = "host";

/** Copy only the Node launcher and Runner env names from the process env. */
export function readNodeSlotLauncherEnv(
  env: Record<string, string | undefined> = process.env,
): NodeSlotLauncherEnv {
  const selected: NodeSlotLauncherEnv = {};
  for (const key of NODE_LAUNCHER_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined) selected[key] = value;
  }
  return selected;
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
  for (const key of RUNNER_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined && value !== "") values[key] = value;
  }
  for (const [target, fallback] of RUNNER_ENV_FALLBACKS) {
    const fallbackValue = env[fallback];
    if (
      values[target] === undefined &&
      fallbackValue !== undefined &&
      fallbackValue !== ""
    ) {
      values[target] = fallbackValue;
    }
  }
  return values;
}

/** Runner HostConfig from env over the launcher's capability and tun defaults. */
function runnerHostConfigFromEnv(env: NodeSlotLauncherEnv): DockerHostConfig {
  const networkRaw = env.TUXPOOL_RUNNER_NETWORK_MODE?.trim();
  const networkMode =
    networkRaw === undefined || networkRaw === "" ? DEFAULT_RUNNER_NETWORK_MODE : networkRaw;
  const extraHosts = (env.TUXPOOL_RUNNER_EXTRA_HOSTS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  const securityOpt = (env.TUXPOOL_RUNNER_SECURITY_OPT ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  return {
    NetworkMode: networkMode,
    ...(extraHosts.length === 0 ? {} : { ExtraHosts: extraHosts }),
    ...(securityOpt.length === 0 ? {} : { SecurityOpt: securityOpt }),
  };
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
  const hostConfig: DockerHostConfig = {
    ...runnerHostConfigFromEnv(env),
    ...(options.hostConfig ?? {}),
  };
  return selectSlotLauncher(env, {
    dockerClient,
    dockerEnv: runnerEnv,
    dockerHostConfig: hostConfig,
    ...(options.runIdFactory === undefined ? {} : { dockerRunIdFactory: options.runIdFactory }),
  });
}
