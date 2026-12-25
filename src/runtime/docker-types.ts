/**
 * The runtime-agnostic Docker client boundary used by the local Slot launcher.
 * The Node Unix-socket implementation lives in `docker-client.ts`; tests and
 * other hosts inject a fake client against these shapes, and the Pool core
 * never imports Node types.
 */

const RUNNER_LABEL_MANAGED = "tuxpool.managed";
const RUNNER_LABEL_POOL = "tuxpool.pool";
const RUNNER_LABEL_SERVER = "tuxpool.server";
export const RUNNER_LABEL_SLOT = "tuxpool.slot";
export const RUNNER_LABEL_RUN_ID = "tuxpool.run_id";
const RUNNER_LABEL_MANAGED_VALUE = "true";

/** Docker HostConfig fields the Runner container uses. */
export interface DockerHostConfig {
  CapAdd?: string[];
  CapDrop?: string[];
  Devices?: Array<{
    PathOnHost: string;
    PathInContainer: string;
    CgroupPermissions?: string;
  }>;
  RestartPolicy?: { Name: string; MaximumRetryCount?: number };
  Binds?: string[];
  NetworkMode?: string;
  ExtraHosts?: string[];
  [key: string]: unknown;
}

/** Everything needed to create one Docker container. */
export interface DockerContainerCreateSpec {
  /** Requested container name, without a leading slash. */
  name?: string;
  image: string;
  labels: Record<string, string>;
  env: string[];
  cmd?: string[];
  workingDir?: string;
  hostConfig?: DockerHostConfig;
}

/** The minimal created-container result. */
export interface DockerContainer {
  id: string;
}

/** The state of one container as inspect and list report it. */
export interface DockerContainerInspect {
  id: string;
  labels: Record<string, string>;
  /** Docker state such as `created`, `running`, `exited` or `dead`. */
  state: string;
  running: boolean;
  status?: string;
}

export interface DockerContainerSummary {
  id: string;
  labels: Record<string, string>;
  state?: string;
  status?: string;
  names?: string[];
}

export interface DockerContainerFilter {
  /** Docker label filters, each formatted `key=value`. */
  labels?: readonly string[];
  /** Include stopped containers as well as running ones. Default true here. */
  all?: boolean;
}

/** The Docker operations the local Slot launcher depends on. */
export interface DockerClient {
  createContainer(spec: DockerContainerCreateSpec): Promise<DockerContainer>;
  /** Inspect one container, or `null` when Docker reports it missing. */
  inspectContainer(id: string): Promise<DockerContainerInspect | null>;
  startContainer(id: string): Promise<void>;
  /** Remove one container; a missing container is not an error. */
  removeContainer(id: string, options?: { force?: boolean }): Promise<void>;
  listContainers(filter?: DockerContainerFilter): Promise<DockerContainerSummary[]>;
}

/** A named Docker transport failure with no credential-bearing detail. */
export class DockerClientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DockerClientError";
  }
}

/** Build the labels that identify one Runner container for one Slot/server. */
export function runnerContainerLabels(input: {
  poolId: string;
  serverId: string;
  slot: string;
  runId: string;
}): Record<string, string> {
  return {
    [RUNNER_LABEL_MANAGED]: RUNNER_LABEL_MANAGED_VALUE,
    [RUNNER_LABEL_POOL]: input.poolId,
    [RUNNER_LABEL_SERVER]: input.serverId,
    [RUNNER_LABEL_SLOT]: input.slot,
    [RUNNER_LABEL_RUN_ID]: input.runId,
  };
}

/** Label filters selecting every Runner container owned by one Pool server. */
export function runnerContainerFilter(input: {
  poolId: string;
  serverId: string;
  slot?: string;
  runId?: string;
}): string[] {
  const labels = [
    `${RUNNER_LABEL_MANAGED}=${RUNNER_LABEL_MANAGED_VALUE}`,
    `${RUNNER_LABEL_POOL}=${input.poolId}`,
    `${RUNNER_LABEL_SERVER}=${input.serverId}`,
  ];
  if (input.slot !== undefined) labels.push(`${RUNNER_LABEL_SLOT}=${input.slot}`);
  if (input.runId !== undefined) labels.push(`${RUNNER_LABEL_RUN_ID}=${input.runId}`);
  return labels;
}
