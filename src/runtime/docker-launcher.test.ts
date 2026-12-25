/**
 * The local Docker Slot launcher seam: FakeDockerClient proves container
 * create, labels, inspect, remove, run id, Slot settings env, stop, drain,
 * removal, boot reap and named failures through Slot state, Commands and the
 * Snapshot.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { defaultPoolConfig, type PoolConfig } from "../pool/config.ts";
import { PoolCore, type PoolCoreEnv } from "../pool/core.ts";
import { selectSlotLauncher } from "../pool/launcher.ts";
import type {
  CommandRecord,
  PoolSnapshot,
} from "../pool/protocol.ts";
import type { PoolRuntimeAdapter, PoolSocket } from "../pool/runtime.ts";
import {
  createLocalDockerLauncher,
  type LocalDockerLauncherOptions,
} from "./docker-launcher.ts";
import {
  runnerContainerLabels,
  type DockerClient,
  type DockerContainer,
  type DockerContainerCreateSpec,
  type DockerContainerFilter,
  type DockerContainerInspect,
  type DockerContainerSummary,
} from "./docker-types.ts";
import { createNodeSlotLauncher } from "./docker-node.ts";

const MINUTE = 60_000;
const NOW = Date.now();

interface FakeSocket extends PoolSocket {
  attachment: unknown;
  sent: string[];
  closed?: boolean;
  send(data: string): void;
  deserializeAttachment(): unknown;
  serializeAttachment(value: unknown): void;
}

function fakeSocket(): FakeSocket {
  return {
    attachment: null,
    sent: [],
    send(data: string) {
      this.sent.push(data);
    },
    deserializeAttachment() {
      return this.attachment;
    },
    serializeAttachment(value: unknown) {
      this.attachment = value;
    },
  };
}

function fakeRuntime(initial: unknown) {
  let stored: unknown = initial;
  let alarm: number | null = null;
  const puts: unknown[] = [];
  const sockets: FakeSocket[] = [];
  const runtime: PoolRuntimeAdapter = {
    storage: {
      getPool: async () => stored,
      putPool: async (value) => {
        stored = value;
        puts.push(value);
      },
      getAlarm: async () => alarm,
      setAlarm: async (at) => {
        alarm = at;
      },
    },
    runExclusive: async (fn) => await fn(),
    acceptWebSocket: (socket) => {
      sockets.push(socket as FakeSocket);
    },
    getWebSockets: () => sockets.filter((socket) => socket.closed !== true),
    createWebSocketPair: () => {
      const client = fakeSocket();
      const server = fakeSocket();
      return { client, server };
    },
    webSocketResponse: () =>
      new Response(null, {
        status: 200,
        headers: { "x-test-upgrade": "accepted" },
      }),
  };
  return { runtime, puts, state: () => stored, sockets };
}

interface FakeContainer {
  id: string;
  spec: DockerContainerCreateSpec;
  state: string;
}

class FakeDockerClient implements DockerClient {
  readonly containers = new Map<string, FakeContainer>();
  readonly createSpecs: DockerContainerCreateSpec[] = [];
  readonly inspectCalls: string[] = [];
  readonly started: string[] = [];
  readonly removed: Array<{ id: string; force: boolean }> = [];
  readonly listFilters: DockerContainerFilter[] = [];
  createError: Error | null = null;
  inspectError: Error | null = null;
  startError: Error | null = null;
  removeError: Error | null = null;
  listError: Error | null = null;
  private nextId = 1;

  addContainer(
    id: string,
    labels: Record<string, string>,
    state = "running",
  ): void {
    this.containers.set(id, {
      id,
      state,
      spec: { image: "seed", labels, env: [] },
    });
  }

  async createContainer(spec: DockerContainerCreateSpec): Promise<DockerContainer> {
    this.createSpecs.push(spec);
    if (this.createError !== null) throw this.createError;
    const id = `container-${this.nextId++}`;
    this.containers.set(id, { id, spec, state: "created" });
    return { id };
  }

  async inspectContainer(id: string): Promise<DockerContainerInspect | null> {
    this.inspectCalls.push(id);
    if (this.inspectError !== null) throw this.inspectError;
    const container = this.containers.get(id);
    if (container === undefined) return null;
    return {
      id,
      labels: container.spec.labels,
      state: container.state,
      running: container.state === "running",
      status: container.state,
    };
  }

  async startContainer(id: string): Promise<void> {
    if (this.startError !== null) throw this.startError;
    const container = this.containers.get(id);
    if (container === undefined) throw new Error(`No such container: ${id}`);
    this.started.push(id);
    container.state = "running";
  }

  async removeContainer(id: string, options: { force?: boolean } = {}): Promise<void> {
    if (this.removeError !== null) throw this.removeError;
    this.removed.push({ id, force: options.force === true });
    this.containers.delete(id);
  }

  async listContainers(
    filter: DockerContainerFilter = {},
  ): Promise<DockerContainerSummary[]> {
    this.listFilters.push(filter);
    if (this.listError !== null) throw this.listError;
    const wanted = filter.labels ?? [];
    return [...this.containers.values()]
      .filter((container) =>
        wanted.every((label) => {
          const separator = label.indexOf("=");
          const key = separator === -1 ? label : label.slice(0, separator);
          const expected = separator === -1 ? undefined : label.slice(separator + 1);
          const actual = container.spec.labels[key];
          return expected === undefined ? actual !== undefined : actual === expected;
        }),
      )
      .map((container) => ({
        id: container.id,
        labels: container.spec.labels,
        state: container.state,
        status: container.state,
      }));
  }
}

const baseEnv: PoolCoreEnv = {
  POOL_TOKEN: "test-token",
  LEASE_SECRET: "test-lease-secret",
  GITHUB_REPO: "owner/repo",
};

const localEnv: Partial<PoolCoreEnv> = {
  TUXPOOL_RUNNER_IMAGE: "tuxpool-runner:test",
  TUXPOOL_SERVER_ID: "server-a",
  TUXPOOL_POOL_ID: "pool-a",
};

const containerEnv = {
  TUXPOOL_POOL_URL: "http://127.0.0.1:8787",
  TUXPOOL_POOL_TOKEN: "runner-pool-token",
};

function config(slots = ["slot-a"]): PoolConfig {
  return {
    slots,
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 1,
  };
}

function storedState(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 2,
    exits: {},
    slots: {},
    desired: {},
    config: null,
    commands: [],
    duplicatesRemoved: 0,
    ...over,
  };
}

function localLauncher(
  client: FakeDockerClient,
  over: Partial<LocalDockerLauncherOptions> = {},
) {
  let next = 1;
  return createLocalDockerLauncher({
    client,
    image: "tuxpool-runner:test",
    serverId: "server-a",
    poolId: "pool-a",
    env: containerEnv,
    runIdFactory: () => `local-run-${next++}`,
    ...over,
  });
}

async function configuredPool(
  client: FakeDockerClient,
  slots = ["slot-a"],
  env: Partial<PoolCoreEnv> = {},
  launcher = localLauncher(client),
) {
  const fake = fakeRuntime(undefined);
  const pool = new PoolCore(
    fake.runtime,
    { ...baseEnv, ...localEnv, ...env },
    undefined,
    { launcher },
  );
  await pool.ready();
  const response = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify(config(slots)),
    }),
  );
  assert.equal(response.status, 200);
  return { fake, pool, launcher };
}

async function connectRunner(
  pool: PoolCore,
  fake: ReturnType<typeof fakeRuntime>,
  slot: string,
  runId: string,
): Promise<FakeSocket> {
  const response = await pool.fetch(
    new Request("https://pool/socket", {
      headers: {
        upgrade: "websocket",
        "x-pool-role": "runner",
        "x-pool-slot": slot,
        "x-pool-run-id": runId,
        "x-pool-bucket": "203.0.113.9",
        "x-pool-country": "US",
      },
    }),
  );
  assert.equal(response.status, 200);
  const socket = fake.sockets[fake.sockets.length - 1];
  assert.ok(socket !== undefined, "the runner socket was accepted");
  return socket;
}

async function reportHolding(
  pool: PoolCore,
  socket: FakeSocket,
  slot: string,
  runId: string,
): Promise<void> {
  await pool.webSocketMessage(
    socket,
    JSON.stringify({
      type: "report",
      report: {
        slot,
        bucket: "203.0.113.9",
        country: "US",
        phase: "holding",
        leasable: 1,
        uniqueIps: 1,
        changesSpent: 0,
        allowance: 10,
        runId,
        gateway: { host: "127.0.0.1", port: 41_000 },
        holdUntil: Date.now() + 30 * MINUTE,
        supplyReason: "filling",
      },
    }),
  );
}

function deliveredCommand(socket: FakeSocket, action: string): CommandRecord {
  const message = socket.sent
    .map((raw) => JSON.parse(raw) as { type?: string; command?: CommandRecord })
    .find((entry) => entry.type === "command" && entry.command?.action === action);
  assert.ok(message?.command !== undefined, `runner received the ${action} command`);
  return message.command;
}

async function ack(
  pool: PoolCore,
  socket: FakeSocket,
  command: CommandRecord,
  result: string,
): Promise<void> {
  await pool.webSocketMessage(
    socket,
    JSON.stringify({ type: "ack", id: command.id, ok: true, result }),
  );
}

function envMap(spec: DockerContainerCreateSpec): Map<string, string> {
  return new Map(
    spec.env.map((entry) => {
      const index = entry.indexOf("=");
      return [entry.slice(0, index), entry.slice(index + 1)];
    }),
  );
}

function storedSlot(
  poolState: unknown,
  slot: string,
): Record<string, unknown> {
  const slots = (poolState as { slots?: Record<string, Record<string, unknown>> }).slots;
  return slots?.[slot] ?? {};
}

function snapshotSlot(snapshot: PoolSnapshot, slot: string) {
  return snapshot.slots.find((entry) => entry.slot === slot);
}

function snapshotCommand(snapshot: PoolSnapshot, id: string): CommandRecord | undefined {
  return snapshot.commands.find((entry) => entry.id === id);
}

test("local Docker is the default launcher and selects github only when asked", () => {
  assert.equal(selectSlotLauncher({}).name, "local");
  assert.equal(selectSlotLauncher({ TUXPOOL_SLOT_LAUNCHER: "docker" }).name, "local");
  assert.equal(selectSlotLauncher({ TUXPOOL_SLOT_LAUNCHER: "local" }).name, "local");
  assert.equal(
    selectSlotLauncher({ TUXPOOL_SLOT_LAUNCHER: "github" }).name,
    "github",
  );
  const nodeGithub = createNodeSlotLauncher({
    TUXPOOL_SLOT_LAUNCHER: "github",
    GITHUB_DISPATCH_TOKEN: "dispatch-token",
    GITHUB_REPO: "owner/repo",
  });
  assert.equal(nodeGithub.name, "github");
  const nodeLocal = createNodeSlotLauncher({ ...localEnv });
  assert.equal(nodeLocal.name, "local");
  assert.equal(nodeLocal.isConfigured(), true);
});

test("node launcher passes relay SSH key, Pool secrets and host networking into the Runner container", async () => {
  const client = new FakeDockerClient();
  const relayKey = "-----BEGIN OPENSSH PRIVATE KEY-----\nTESTKEY\n-----END OPENSSH PRIVATE KEY-----";
  const launcher = createNodeSlotLauncher(
    {
      ...localEnv,
      POOL_TOKEN: "pool-token",
      LEASE_SECRET: "lease-secret",
      TUXPOOL_POOL_URL: "http://127.0.0.1:8787",
      TUXPOOL_RELAY_HOST: "relay.example",
      TUXPOOL_RELAY_USER: "tunnel",
      TUXPOOL_RELAY_PORT: "2222",
      TUXPOOL_RELAY_TOKEN: "relay-token",
      TUXPOOL_RELAY_KEY_PATH: "/run/tuxpool/relay_key",
      TUXPOOL_RELAY_SSH_KEY: relayKey,
      TUXLER_EMAIL: "email@example.com",
      TUXLER_PASSWORD: "secret-password",
      EXIT_PROBE_INTERVAL_MS: "30000",
    },
    { client, runIdFactory: () => "local-run-1" },
  );
  const defaults = defaultPoolConfig(0).defaults;
  const started = await launcher.start({
    slot: "slot-a",
    arg: "DE",
    params: { roots: 4, branch: 3, holdMinutes: 5 },
    defaults,
    effective: {
      autoSpawnEnabled: { value: true, source: "config" },
      maxTotalSlots: { value: 1, source: "config" },
      vpnTunnelCap: { value: 32, source: "config" },
    },
    inputs: {
      country: "DE",
      roots: "4",
      branch: "3",
      holdMinutes: "5",
      maxCycles: "7",
    },
  });
  assert.equal(started.runId, "local-run-1");
  const spec = client.createSpecs[0];
  assert.ok(spec !== undefined);
  const env = envMap(spec);
  assert.equal(env.get("TUXPOOL_POOL_URL"), "http://127.0.0.1:8787");
  assert.equal(env.get("TUXPOOL_POOL_TOKEN"), "pool-token");
  assert.equal(env.get("TUXPOOL_LEASE_SECRET"), "lease-secret");
  assert.equal(env.get("TUXPOOL_RELAY_SSH_KEY"), relayKey);
  assert.equal(env.get("TUXPOOL_RELAY_HOST"), "relay.example");
  assert.equal(env.get("TUXPOOL_RELAY_USER"), "tunnel");
  assert.equal(env.get("TUXPOOL_RELAY_PORT"), "2222");
  assert.equal(env.get("TUXPOOL_RELAY_TOKEN"), "relay-token");
  assert.equal(env.get("TUXPOOL_RELAY_KEY_PATH"), "/run/tuxpool/relay_key");
  assert.equal(env.get("TUXLER_USERNAME"), "email@example.com");
  assert.equal(env.get("TUXLER_PASSWD"), "secret-password");
  assert.equal(env.get("EXIT_PROBE_INTERVAL_MS"), "30000");
  assert.deepEqual(spec.hostConfig?.CapAdd, ["NET_ADMIN", "SYS_ADMIN"]);
  assert.equal(spec.hostConfig?.NetworkMode, "host");
  assert.deepEqual(
    spec.hostConfig?.Devices?.map((device) => device.PathInContainer),
    ["/dev/net/tun"],
  );
  assert.deepEqual(spec.hostConfig?.RestartPolicy, { Name: "no" });
});

test("node launcher lets env override the Runner command prefix and keeps the production default", async () => {
  const defaults = defaultPoolConfig(0).defaults;
  const effective = {
    autoSpawnEnabled: { value: true, source: "default" as const },
    maxTotalSlots: { value: 1, source: "default" as const },
    vpnTunnelCap: { value: 32, source: "default" as const },
  };
  const request = {
    slot: "slot-a",
    arg: "US",
    params: null,
    defaults,
    effective,
    inputs: {},
  };
  const defaultClient = new FakeDockerClient();
  const defaultLauncher = createNodeSlotLauncher({ ...localEnv }, { client: defaultClient });
  await defaultLauncher.start(request);
  assert.deepEqual(defaultClient.createSpecs[0]?.cmd, [
    "node",
    "--import",
    "tsx",
    "scripts/runner.mts",
    "--roots",
    String(defaults.roots),
    "--branch",
    String(defaults.branch),
    "--country",
    "US",
    "--hold",
    String(defaults.holdMinutes),
  ]);

  const overrideClient = new FakeDockerClient();
  const overrideLauncher = createNodeSlotLauncher(
    {
      ...localEnv,
      TUXPOOL_RUNNER_COMMAND: "node --import tsx scripts/runner-probe.mts",
    },
    { client: overrideClient },
  );
  await overrideLauncher.start(request);
  assert.deepEqual(overrideClient.createSpecs[0]?.cmd, [
    "node",
    "--import",
    "tsx",
    "scripts/runner-probe.mts",
    "--roots",
    String(defaults.roots),
    "--branch",
    String(defaults.branch),
    "--country",
    "US",
    "--hold",
    String(defaults.holdMinutes),
  ]);
});

test("node launcher lets env override Runner network mode and extra hosts", async () => {
  const client = new FakeDockerClient();
  const launcher = createNodeSlotLauncher(
    {
      ...localEnv,
      TUXPOOL_RUNNER_NETWORK_MODE: "bridge",
      TUXPOOL_RUNNER_EXTRA_HOSTS: "host.docker.internal:host-gateway,relay.local:10.0.0.2",
      TUXPOOL_RUNNER_SECURITY_OPT: "apparmor=unconfined,seccomp=unconfined",
    },
    { client },
  );
  await launcher.start({
    slot: "slot-a",
    arg: null,
    params: null,
    defaults: defaultPoolConfig(0).defaults,
    effective: {
      autoSpawnEnabled: { value: true, source: "default" },
      maxTotalSlots: { value: 1, source: "default" },
      vpnTunnelCap: { value: 32, source: "default" },
    },
    inputs: {},
  });
  const spec = client.createSpecs[0];
  assert.ok(spec !== undefined);
  assert.equal(spec.hostConfig?.NetworkMode, "bridge");
  assert.deepEqual(spec.hostConfig?.ExtraHosts, [
    "host.docker.internal:host-gateway",
    "relay.local:10.0.0.2",
  ]);
  assert.deepEqual(spec.hostConfig?.SecurityOpt, [
    "apparmor=unconfined",
    "seccomp=unconfined",
  ]);
  assert.deepEqual(spec.hostConfig?.CapAdd, ["NET_ADMIN", "SYS_ADMIN"]);
});

test("local Docker launcher creates, inspects and labels one Runner container with run id and Slot settings", async () => {
  const client = new FakeDockerClient();
  const fake = fakeRuntime(undefined);
  const pool = new PoolCore(
    fake.runtime,
    { ...baseEnv, ...localEnv },
    undefined,
    { dockerClient: client, dockerEnv: containerEnv },
  );
  await pool.ready();
  const response = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify(config(["slot-a"])),
    }),
  );
  assert.equal(response.status, 200);

  const started = await pool.command(
    {
      action: "start",
      slot: "slot-a",
      arg: "DE",
      params: { roots: 4, branch: 3, holdMinutes: 5, maxCycles: 7 },
    },
    "ui",
  );

  assert.equal(started.status, "delivered");
  assert.equal(started.result, "container started");
  assert.equal(client.createSpecs.length, 1);
  const spec = client.createSpecs[0];
  assert.ok(spec !== undefined);
  assert.equal(spec.image, "tuxpool-runner:test");
  const snapshot = pool.snapshot();
  const slot = snapshotSlot(snapshot, "slot-a");
  assert.equal(slot?.runtime, "awaiting-supervisor");
  assert.match(slot?.runId ?? "", /^local-/);
  const runId = slot?.runId ?? "";
  const containerId = "container-1";

  assert.deepEqual(spec.labels, {
    "tuxpool.managed": "true",
    "tuxpool.pool": "pool-a",
    "tuxpool.server": "server-a",
    "tuxpool.slot": "slot-a",
    "tuxpool.run_id": runId,
  });
  const env = envMap(spec);
  assert.equal(env.get("TUXPOOL_POOL_URL"), "http://127.0.0.1:8787");
  assert.equal(env.get("TUXPOOL_POOL_TOKEN"), "runner-pool-token");
  assert.equal(env.get("TUXPOOL_SLOT"), "slot-a");
  assert.equal(env.get("TUXPOOL_RUN_ID"), runId);
  assert.equal(env.get("GITHUB_RUN_ID"), runId);
  assert.equal(env.get("TUXPOOL_COUNTRY"), "DE");
  assert.equal(env.get("TUXPOOL_ROOTS"), "4");
  assert.equal(env.get("TUXPOOL_BRANCH"), "3");
  assert.equal(env.get("TUXPOOL_HOLD_MINUTES"), "5");
  assert.equal(env.get("TUXPOOL_MAX_CYCLES"), "7");
  assert.equal(env.get("TUXPOOL_AUTO_SPAWN_ENABLED"), "true");
  assert.equal(env.get("TUXPOOL_VPN_TUNNEL_CAP"), "32");
  assert.deepEqual(spec.cmd, [
    "node",
    "--import",
    "tsx",
    "scripts/runner.mts",
    "--roots",
    "4",
    "--branch",
    "3",
    "--country",
    "DE",
    "--hold",
    "5",
  ]);
  assert.deepEqual(spec.hostConfig?.RestartPolicy, { Name: "no" });
  assert.deepEqual(spec.hostConfig?.CapAdd, ["NET_ADMIN", "SYS_ADMIN"]);
  assert.deepEqual(client.inspectCalls, [containerId]);
  assert.deepEqual(client.started, [containerId]);
  assert.equal(client.containers.get(containerId)?.state, "running");
  assert.equal(storedSlot(fake.state(), "slot-a").launcherRef, containerId);
  const command = snapshot.commands.find((entry) => entry.id === started.id);
  assert.equal(command?.status, "delivered");
  assert.equal(command?.result, "container started");
});

test("local Docker launcher reads live run evidence and tolerates missing containers", async () => {
  const client = new FakeDockerClient();
  const launcher = localLauncher(client);
  const { pool } = await configuredPool(client, ["slot-a"], {}, launcher);
  const started = await pool.command({ action: "start", slot: "slot-a" }, "ui");
  assert.equal(started.status, "delivered");

  assert.deepEqual(
    [...((await launcher.readRunEvidence(["slot-a", "slot-b"])) ?? [])],
    ["slot-a"],
  );

  // The container disappears externally: evidence is absent and cancel is safe.
  client.containers.delete("container-1");
  assert.deepEqual([...((await launcher.readRunEvidence(["slot-a"])) ?? [])], []);
  await launcher.cancel({
    slot: "slot-a",
    runId: "local-run-1",
    ref: "container-1",
    reason: "stop",
  });
  await launcher.cancel({
    slot: "slot-a",
    runId: null,
    ref: null,
    reason: "removed",
  });
  assert.equal(client.removed.length, 0, "a missing container is not removed again");

  client.listError = new Error("socket closed");
  assert.equal(await launcher.readRunEvidence(["slot-a"]), null);
});

test("failed container create and failed start are named failed Commands and lost Slots", async () => {
  const client = new FakeDockerClient();
  const { fake, pool } = await configuredPool(client);
  client.createError = new Error("connect ENOENT /var/run/docker.sock");
  const failed = await pool.command({ action: "start", slot: "slot-a" }, "ui");

  assert.equal(failed.status, "failed");
  assert.equal(
    failed.result,
    "local Docker launcher failed (container create: connect ENOENT /var/run/docker.sock)",
  );
  const afterCreate = pool.snapshot();
  const lost = snapshotSlot(afterCreate, "slot-a");
  assert.equal(lost?.runtime, "lost");
  assert.equal(lost?.runtimeDeadlineAt, null);
  assert.equal(snapshotCommand(afterCreate, failed.id)?.status, "failed");
  assert.equal(
    snapshotCommand(afterCreate, failed.id)?.result,
    "local Docker launcher failed (container create: connect ENOENT /var/run/docker.sock)",
  );
  assert.equal(client.containers.size, 0, "failed create leaves no container");

  client.createError = null;
  client.startError = new Error("port is already allocated");
  const failedStart = await pool.command({ action: "start", slot: "slot-a" }, "ui");

  assert.equal(failedStart.status, "failed");
  assert.equal(
    failedStart.result,
    "local Docker launcher failed (container start: port is already allocated)",
  );
  assert.equal(snapshotSlot(pool.snapshot(), "slot-a")?.runtime, "lost");
  assert.equal(client.containers.size, 0, "failed start removes the created container");
  assert.equal(client.removed.some((entry) => entry.force), true);
  assert.equal(storedSlot(fake.state(), "slot-a").runId, null);
});

test("an unconfigured local Docker launcher fails start visibly", async () => {
  const fake = fakeRuntime(undefined);
  const pool = new PoolCore(fake.runtime, { ...baseEnv, ...localEnv });
  await pool.ready();
  await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify(config()),
    }),
  );
  const started = await pool.command({ action: "start", slot: "slot-a" }, "ui");
  assert.equal(started.status, "failed");
  assert.equal(
    started.result,
    "local Docker launcher is not configured (Docker client unavailable)",
  );
  assert.equal(snapshotSlot(pool.snapshot(), "slot-a")?.runtime, "lost");
});

test("stop delivers to the connected Runner and removes the container after ack", async () => {
  const client = new FakeDockerClient();
  const { fake, pool } = await configuredPool(client);
  const started = await pool.command({ action: "start", slot: "slot-a" }, "ui");
  assert.equal(started.status, "delivered");
  assert.equal(client.containers.size, 1);

  const runner = await connectRunner(pool, fake, "slot-a", "local-run-1");
  await reportHolding(pool, runner, "slot-a", "local-run-1");
  assert.equal(snapshotSlot(pool.snapshot(), "slot-a")?.runtime, "holding");

  const stop = await pool.command({ action: "stop", slot: "slot-a" }, "ui");
  assert.equal(stop.status, "delivered");
  assert.equal(snapshotSlot(pool.snapshot(), "slot-a")?.runtime, "stopping");
  assert.equal(client.containers.size, 1, "the container stays until the Runner acks");
  assert.deepEqual(client.removed, [], "stop does not remove before acknowledgement");
  const delivered = deliveredCommand(runner, "stop");
  await ack(pool, runner, delivered, "stopped");

  assert.equal(client.containers.size, 0, "ack removes the Runner container");
  assert.deepEqual(client.removed, [{ id: "container-1", force: true }]);
  const snapshot = pool.snapshot();
  const slot = snapshotSlot(snapshot, "slot-a");
  assert.equal(slot?.desired, "stopped");
  assert.equal(slot?.runtime, "stopped");
  assert.equal(snapshotCommand(snapshot, stop.id)?.status, "acked");
});

test("drain delivers to the connected Runner and removes the container after ack", async () => {
  const client = new FakeDockerClient();
  const { fake, pool } = await configuredPool(client);
  await pool.command({ action: "start", slot: "slot-a" }, "ui");
  const runner = await connectRunner(pool, fake, "slot-a", "local-run-1");
  await reportHolding(pool, runner, "slot-a", "local-run-1");

  const drain = await pool.command({ action: "drain", slot: "slot-a" }, "ui");
  assert.equal(drain.status, "delivered");
  assert.equal(client.containers.size, 1, "the container stays until the Runner acks");
  assert.deepEqual(client.removed, [], "drain does not remove before acknowledgement");
  const delivered = deliveredCommand(runner, "drain");
  await ack(pool, runner, delivered, "draining");
  assert.equal(client.containers.size, 0, "ack removes the Runner container");
  assert.deepEqual(client.removed, [{ id: "container-1", force: true }]);
  assert.equal(snapshotSlot(pool.snapshot(), "slot-a")?.runtime, "draining");

  runner.closed = true;
  await pool.webSocketClose(runner);
  assert.equal(snapshotSlot(pool.snapshot(), "slot-a")?.runtime, "awaiting-supervisor");

  await pool.alarm();
  assert.equal(client.createSpecs.length, 2, "the alarm started one replacement container");
  const snapshot = pool.snapshot();
  const slot = snapshotSlot(snapshot, "slot-a");
  assert.equal(slot?.runtime, "awaiting-supervisor");
  assert.equal(slot?.runId, "local-run-2");
  assert.equal(client.containers.size, 1);
  assert.equal(client.containers.get("container-2")?.spec.labels["tuxpool.run_id"], "local-run-2");
  const replacement = snapshot.commands.find(
    (entry) => entry.action === "start" && entry.issuedBy === "alarm",
  );
  assert.equal(replacement?.status, "delivered");
  assert.equal(replacement?.result, "container started");
});

test("stop with no connected Runner acks and removes the container immediately", async () => {
  const client = new FakeDockerClient();
  const { pool } = await configuredPool(client);
  await pool.command({ action: "start", slot: "slot-a" }, "ui");
  assert.equal(client.containers.size, 1);

  const stop = await pool.command({ action: "stop", slot: "slot-a" }, "ui");
  assert.equal(stop.status, "acked");
  assert.equal(stop.result, "stopped; no runner connected");
  assert.equal(client.containers.size, 0, "stop with no Runner removes immediately");
  assert.deepEqual(client.removed, [{ id: "container-1", force: true }]);
  const slot = snapshotSlot(pool.snapshot(), "slot-a");
  assert.equal(slot?.desired, "stopped");
  assert.equal(slot?.runtime, "stopped");
});

test("a Runner disconnect before stop ack still removes the container", async () => {
  const client = new FakeDockerClient();
  const { fake, pool } = await configuredPool(client);
  await pool.command({ action: "start", slot: "slot-a" }, "ui");
  const runner = await connectRunner(pool, fake, "slot-a", "local-run-1");
  await reportHolding(pool, runner, "slot-a", "local-run-1");

  const stop = await pool.command({ action: "stop", slot: "slot-a" }, "ui");
  assert.equal(stop.status, "delivered");
  assert.equal(client.containers.size, 1);
  runner.closed = true;
  await pool.webSocketClose(runner);

  assert.equal(client.containers.size, 0, "disconnect removes the Runner container");
  assert.deepEqual(client.removed, [{ id: "container-1", force: true }]);
  const slot = snapshotSlot(pool.snapshot(), "slot-a");
  assert.equal(slot?.desired, "stopped");
  assert.equal(slot?.runtime, "stopped");
});

test("Slot removal removes its Runner container", async () => {
  const client = new FakeDockerClient();
  const { fake, pool } = await configuredPool(client);
  await pool.command({ action: "start", slot: "slot-a" }, "ui");
  assert.equal(client.containers.size, 1);

  const removed = await pool.fetch(
    new Request("https://pool/config", {
      method: "PUT",
      headers: { "content-type": "application/json", "x-pool-role": "ui" },
      body: JSON.stringify(config([])),
    }),
  );
  assert.equal(removed.status, 200);
  assert.equal(client.containers.size, 0);
  assert.deepEqual(client.removed, [{ id: "container-1", force: true }]);
  assert.equal(pool.snapshot().slots.some((entry) => entry.slot === "slot-a"), false);
  assert.equal(storedSlot(fake.state(), "slot-a").slot, undefined);
});

test("Pool boot reaps stale Runner containers and the next Command starts fresh", async () => {
  const client = new FakeDockerClient();
  const staleLabels = runnerContainerLabels({
    poolId: "pool-a",
    serverId: "server-a",
    slot: "slot-a",
    runId: "old-run",
  });
  client.addContainer("stale-1", staleLabels, "running");
  client.addContainer(
    "other-server",
    runnerContainerLabels({
      poolId: "pool-a",
      serverId: "server-z",
      slot: "slot-a",
      runId: "old-run",
    }),
    "running",
  );
  client.addContainer(
    "other-pool",
    runnerContainerLabels({
      poolId: "pool-b",
      serverId: "server-a",
      slot: "slot-a",
      runId: "old-run",
    }),
    "running",
  );
  const fake = fakeRuntime(
    storedState({
      config: config(["slot-a"]),
      slots: {
        "slot-a": {
          slot: "slot-a",
          runtime: "lost",
          runtimeSince: NOW - MINUTE,
          deadlineAt: null,
          connected: false,
          lastSeen: NOW - MINUTE,
          ownerSocketId: null,
          runId: "old-run",
          launcherRef: "stale-1",
        },
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const launcher = localLauncher(client, {
    runIdFactory: () => "local-run-new",
  });
  const pool = new PoolCore(fake.runtime, { ...baseEnv, ...localEnv }, undefined, {
    launcher,
  });
  await pool.ready();

  assert.equal(client.containers.has("stale-1"), false, "boot removed the stale container");
  assert.equal(client.containers.has("other-server"), true, "other server containers stay");
  assert.equal(client.containers.has("other-pool"), true, "other Pool containers stay");
  assert.deepEqual(client.removed, [{ id: "stale-1", force: true }]);
  assert.equal(
    client.listFilters.some((filter) =>
      (filter.labels ?? []).includes("tuxpool.server=server-a"),
    ),
    true,
    "boot listed containers by server and slot labels",
  );
  assert.equal(snapshotSlot(pool.snapshot(), "slot-a")?.runtime, "lost");

  const started = await pool.command({ action: "start", slot: "slot-a" }, "ui");
  assert.equal(started.status, "delivered");
  assert.equal(started.result, "container started");
  const snapshot = pool.snapshot();
  const slot = snapshotSlot(snapshot, "slot-a");
  assert.equal(slot?.runtime, "awaiting-supervisor");
  assert.equal(slot?.runId, "local-run-new");
  assert.equal(storedSlot(fake.state(), "slot-a").launcherRef, "container-1");
  assert.equal(client.containers.get("container-1")?.spec.labels["tuxpool.run_id"], "local-run-new");
});

test("boot reap failure marks a waiting Slot lost instead of stalling", async () => {
  const client = new FakeDockerClient();
  client.listError = new Error("Docker socket unavailable (/var/run/docker.sock)");
  const fake = fakeRuntime(
    storedState({
      config: config(["slot-a"]),
      slots: {
        "slot-a": {
          slot: "slot-a",
          runtime: "awaiting-supervisor",
          runtimeSince: NOW - MINUTE,
          deadlineAt: NOW + 5 * MINUTE,
          connected: false,
          lastSeen: NOW - MINUTE,
          ownerSocketId: null,
        },
      },
      desired: { "slot-a": { state: "running", updatedAt: NOW } },
    }),
  );
  const logs: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    const pool = new PoolCore(
      fake.runtime,
      { ...baseEnv, ...localEnv },
      undefined,
      { launcher: localLauncher(client) },
    );
    await pool.ready();
    const slot = snapshotSlot(pool.snapshot(), "slot-a");
    assert.equal(slot?.runtime, "lost");
    assert.equal(slot?.runtimeDeadlineAt, null);
    assert.equal(
      logs.some((line) => line.includes("slot-reap-failed")),
      true,
    );
  } finally {
    console.error = originalError;
  }
});

test("drain cleanup failure after ack is a named failed Command", async () => {
  const client = new FakeDockerClient();
  const { fake, pool } = await configuredPool(client);
  await pool.command({ action: "start", slot: "slot-a" }, "ui");
  const runner = await connectRunner(pool, fake, "slot-a", "local-run-1");
  await reportHolding(pool, runner, "slot-a", "local-run-1");
  client.inspectError = new Error("connect ENOENT /var/run/docker.sock");
  const drain = await pool.command({ action: "drain", slot: "slot-a" }, "ui");
  assert.equal(drain.status, "delivered");
  assert.equal(client.containers.size, 1);
  const delivered = deliveredCommand(runner, "drain");
  await ack(pool, runner, delivered, "draining");
  const snapshot = pool.snapshot();
  assert.equal(snapshotCommand(snapshot, drain.id)?.status, "failed");
  assert.equal(
    snapshotCommand(snapshot, drain.id)?.result,
    "local Docker launcher failed (container inspect: connect ENOENT /var/run/docker.sock)",
  );
  assert.equal(snapshotSlot(snapshot, "slot-a")?.runtime, "draining");
  assert.equal(client.containers.size, 1);
});

test("stop cleanup failure is a named failed Command instead of a silent ack", async () => {
  const client = new FakeDockerClient();
  const { pool } = await configuredPool(client);
  await pool.command({ action: "start", slot: "slot-a" }, "ui");
  client.inspectError = new Error("connect ENOENT /var/run/docker.sock");
  const stop = await pool.command({ action: "stop", slot: "slot-a" }, "ui");
  assert.equal(stop.status, "failed");
  assert.equal(
    stop.result,
    "local Docker launcher failed (container inspect: connect ENOENT /var/run/docker.sock)",
  );
  const snapshot = pool.snapshot();
  assert.equal(snapshotCommand(snapshot, stop.id)?.status, "failed");
  assert.equal(snapshotSlot(snapshot, "slot-a")?.desired, "stopped");
});
