/**
 * The local Docker Slot launcher: one labeled Runner container per Slot through
 * an injected Docker client. This module is runtime-agnostic; the Node
 * Unix-socket client and env wiring live in `docker-client.ts` and
 * `docker-node.ts`.
 */
import {
  SlotLauncherError,
  type SlotCancelRequest,
  type SlotLaunchRequest,
  type SlotLaunchResult,
  type SlotLauncher,
} from "../pool/launcher-contract.ts";
import {
  RUNNER_LABEL_RUN_ID,
  RUNNER_LABEL_SLOT,
  runnerContainerFilter,
  runnerContainerLabels,
  type DockerClient,
  type DockerContainerInspect,
  type DockerHostConfig,
} from "./docker-types.ts";

export const DEFAULT_RUNNER_IMAGE = "tuxpool-runner:latest";
export const DEFAULT_RUNNER_COMMAND: readonly string[] = [
  "node",
  "--import",
  "tsx",
  "scripts/runner.mts",
];

export interface LocalDockerLauncherOptions {
  /** Injected Docker client; null makes the launcher unconfigured visibly. */
  client: DockerClient | null;
  /** Runner image name; blank makes the launcher unconfigured. */
  image: string;
  /** Label value identifying this Pool deployment. */
  poolId: string;
  /** Label value identifying this Pool server instance/host. */
  serverId: string;
  /** Base container environment passed on every start. */
  env?: Record<string, string>;
  /** Runner command prefix; Slot CLI arguments are appended. */
  command?: readonly string[];
  /** HostConfig merged over the Runner capability and no-restart defaults. */
  hostConfig?: DockerHostConfig;
  /** Override the local run id generator in tests. */
  runIdFactory?: () => string;
}

const LIVE_CONTAINER_STATES = new Set(["created", "running", "restarting"]);

const INPUT_ENV: Readonly<Record<string, string>> = {
  country: "TUXPOOL_COUNTRY",
  roots: "TUXPOOL_ROOTS",
  branch: "TUXPOOL_BRANCH",
  holdMinutes: "TUXPOOL_HOLD_MINUTES",
  maxCycles: "TUXPOOL_MAX_CYCLES",
  refillBudget: "TUXPOOL_REFILL_BUDGET",
  allowPartiallySpentBucket: "TUXPOOL_ALLOW_PARTIALLY_SPENT_BUCKET",
  demandDrivenGrowth: "TUXPOOL_DEMAND_DRIVEN_GROWTH",
  branchFloor: "TUXPOOL_BRANCH_FLOOR",
  autoSpawnEnabled: "TUXPOOL_AUTO_SPAWN_ENABLED",
  maxTotalSlots: "TUXPOOL_AUTO_SPAWN_MAX_SLOTS",
  vpnTunnelCap: "TUXPOOL_VPN_TUNNEL_CAP",
  autoSpawnEnabledSource: "TUXPOOL_AUTO_SPAWN_ENABLED_SOURCE",
  maxTotalSlotsSource: "TUXPOOL_AUTO_SPAWN_MAX_SLOTS_SOURCE",
  vpnTunnelCapSource: "TUXPOOL_VPN_TUNNEL_CAP_SOURCE",
};

export class LocalDockerSlotLauncher implements SlotLauncher {
  readonly name = "local";
  private readonly client: DockerClient | null;
  private readonly image: string;
  private readonly poolId: string;
  private readonly serverId: string;
  private readonly baseEnv: Record<string, string>;
  private readonly command: readonly string[];
  private readonly hostConfig: DockerHostConfig;
  private readonly runIdFactory: () => string;

  constructor(options: LocalDockerLauncherOptions) {
    this.client = options.client;
    this.image = options.image.trim();
    this.poolId = options.poolId;
    this.serverId = options.serverId;
    this.baseEnv = { ...(options.env ?? {}) };
    this.command = options.command ?? DEFAULT_RUNNER_COMMAND;
    this.hostConfig = { ...(options.hostConfig ?? {}) };
    this.runIdFactory =
      options.runIdFactory ?? (() => `local-${crypto.randomUUID()}`);
  }

  isConfigured(): boolean {
    return this.client !== null && this.image !== "";
  }

  unconfiguredReason(): string {
    if (this.client === null) {
      return "local Docker launcher is not configured (Docker client unavailable)";
    }
    if (this.image === "") {
      return "local Docker launcher is not configured (runner image is empty)";
    }
    return "local Docker launcher is not configured";
  }

  async start(request: SlotLaunchRequest): Promise<SlotLaunchResult> {
    if (!this.isConfigured()) throw new SlotLauncherError(this.unconfiguredReason());
    const client = this.client as DockerClient;
    const runId = this.runIdFactory();
    const labels = runnerContainerLabels({
      poolId: this.poolId,
      serverId: this.serverId,
      slot: request.slot,
      runId,
    });
    const env = buildRunnerEnv(request, runId, this.baseEnv);
    const cmd = buildRunnerCommand(this.command, request);
    const name = containerName(this.poolId, request.slot, runId);
    const hostConfig: DockerHostConfig = {
      CapAdd: ["NET_ADMIN", "SYS_ADMIN"],
      Devices: [
        {
          PathOnHost: "/dev/net/tun",
          PathInContainer: "/dev/net/tun",
          CgroupPermissions: "rwm",
        },
      ],
      RestartPolicy: { Name: "no" },
      ...this.hostConfig,
    };

    let id: string;
    try {
      const created = await client.createContainer({
        name,
        image: this.image,
        labels,
        env,
        cmd,
        hostConfig,
      });
      id = created.id;
    } catch (error) {
      throw new SlotLauncherError(
        `local Docker launcher failed (container create: ${errorDetail(error)})`,
      );
    }
    if (id === "") {
      throw new SlotLauncherError(
        "local Docker launcher failed (container create returned no id)",
      );
    }

    let inspected: DockerContainerInspect | null;
    try {
      inspected = await client.inspectContainer(id);
    } catch (error) {
      await bestEffortRemove(client, id);
      throw new SlotLauncherError(
        `local Docker launcher failed (container inspect: ${errorDetail(error)})`,
      );
    }
    if (inspected === null) {
      throw new SlotLauncherError(
        `local Docker launcher failed (container ${id} missing after create)`,
      );
    }

    try {
      await client.startContainer(id);
    } catch (error) {
      await bestEffortRemove(client, id);
      throw new SlotLauncherError(
        `local Docker launcher failed (container start: ${errorDetail(error)})`,
      );
    }
    return { result: "container started", runId, ref: id };
  }

  async readRunEvidence(slots: readonly string[]): Promise<ReadonlySet<string> | null> {
    const client = this.client;
    if (client === null) return null;
    try {
      const containers = await client.listContainers({
        labels: runnerContainerFilter({
          poolId: this.poolId,
          serverId: this.serverId,
        }),
        all: true,
      });
      const wanted = new Set(slots);
      const live = new Set<string>();
      for (const container of containers) {
        const slot = container.labels[RUNNER_LABEL_SLOT];
        if (slot === undefined || !wanted.has(slot)) continue;
        let state = container.state;
        if (state === undefined) {
          const inspected = await client.inspectContainer(container.id);
          if (inspected === null) continue;
          state = inspected.state;
        }
        if (LIVE_CONTAINER_STATES.has(state)) live.add(slot);
      }
      return live;
    } catch {
      return null;
    }
  }

  async cancel(request: SlotCancelRequest): Promise<void> {
    const client = this.client;
    if (client === null) return;
    const ids = new Set<string>();
    const ref = request.ref === null ? "" : request.ref.trim();
    if (ref !== "") {
      let inspected: DockerContainerInspect | null;
      try {
        inspected = await client.inspectContainer(ref);
      } catch (error) {
        throw new SlotLauncherError(
          `local Docker launcher failed (container inspect: ${errorDetail(error)})`,
        );
      }
      if (inspected !== null) ids.add(inspected.id === "" ? ref : inspected.id);
    }
    const runId = request.runId === null ? "" : request.runId.trim();
    try {
      const containers = await client.listContainers({
        labels: runnerContainerFilter({
          poolId: this.poolId,
          serverId: this.serverId,
          slot: request.slot,
          ...(runId === "" ? {} : { runId }),
        }),
        all: true,
      });
      for (const container of containers) {
        if (runId !== "" && container.labels[RUNNER_LABEL_RUN_ID] !== runId) continue;
        ids.add(container.id);
      }
    } catch (error) {
      if (ids.size === 0) {
        throw new SlotLauncherError(
          `local Docker launcher failed (container list: ${errorDetail(error)})`,
        );
      }
    }
    for (const id of ids) {
      try {
        await client.removeContainer(id, { force: true });
      } catch (error) {
        throw new SlotLauncherError(
          `local Docker launcher failed (container remove: ${errorDetail(error)})`,
        );
      }
    }
  }

  async reapStale(): Promise<void> {
    const client = this.client;
    if (client === null) return;
    let containers;
    try {
      containers = await client.listContainers({
        labels: runnerContainerFilter({
          poolId: this.poolId,
          serverId: this.serverId,
        }),
        all: true,
      });
    } catch (error) {
      throw new SlotLauncherError(
        `local Docker launcher failed (container list: ${errorDetail(error)})`,
      );
    }
    for (const container of containers) {
      try {
        await client.removeContainer(container.id, { force: true });
      } catch (error) {
        throw new SlotLauncherError(
          `local Docker launcher failed (container remove: ${errorDetail(error)})`,
        );
      }
    }
  }
}

/** Build a local Docker launcher with explicit options. */
export function createLocalDockerLauncher(
  options: LocalDockerLauncherOptions,
): LocalDockerSlotLauncher {
  return new LocalDockerSlotLauncher(options);
}

function buildRunnerEnv(
  request: SlotLaunchRequest,
  runId: string,
  baseEnv: Record<string, string>,
): string[] {
  const values = new Map<string, string>(Object.entries(baseEnv));
  for (const [key, envName] of Object.entries(INPUT_ENV)) {
    const value = request.inputs[key];
    if (value !== undefined) values.set(envName, value);
  }
  values.set("TUXPOOL_SLOT", request.slot);
  values.set("TUXPOOL_RUN_ID", runId);
  values.set("GITHUB_RUN_ID", runId);
  return [...values.entries()].map(([key, value]) => `${key}=${value}`);
}

function buildRunnerCommand(
  prefix: readonly string[],
  request: SlotLaunchRequest,
): string[] {
  const inputs = request.inputs;
  const roots = inputs.roots ?? String(request.defaults.roots);
  const branch = inputs.branch ?? String(request.defaults.branch);
  const country = inputs.country ?? request.arg ?? request.defaults.country;
  const hold = inputs.holdMinutes ?? String(request.defaults.holdMinutes);
  return [...prefix, "--roots", roots, "--branch", branch, "--country", country, "--hold", hold];
}

function containerName(poolId: string, slot: string, runId: string): string {
  const safe = (value: string) =>
    value
      .replace(/[^A-Za-z0-9_.-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
  return `tuxpool-${safe(poolId)}-${safe(slot)}-${safe(runId)}`;
}

function errorDetail(error: unknown): string {
  if (error instanceof SlotLauncherError) return error.message;
  if (error instanceof Error && error.message.trim() !== "") {
    return error.message.trim().replace(/\s+/g, " ").slice(0, 200);
  }
  return "unknown error";
}

async function bestEffortRemove(client: DockerClient, id: string): Promise<void> {
  try {
    await client.removeContainer(id, { force: true });
  } catch {
    /* the failed start is already the named failure */
  }
}
