/**
 * Local Slot end-to-end integration proof.
 *
 *   npm run verify:local-runner
 *
 * Builds the Runner image locally from `docker/runner.Dockerfile`, starts the
 * Node Pool server process against a temporary SQLite data folder and free
 * loopback port, then launches one local Runner container for `slot-0` through
 * the real local Docker launcher. The check asserts the container labels and
 * capability contract, the entrypoint relay key handling, HTTP and WebSocket
 * connectivity to the local Pool, the Runner report in the Snapshot, relay
 * configuration for the existing outbound Tunnel and route token flow, stop
 * and drain removal after acknowledgement, boot-time stale container reap on a
 * server restart, and a named failed start for a missing Runner image.
 *
 * It spends no Tuxler changes and never contacts Tuxler or the production
 * Gateway relay. Every container, server process, temporary SQLite folder and
 * image created by this check is removed on exit, including Ctrl-C.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { CommandRecord, PoolSnapshot } from "../src/pool/protocol.ts";

/* --- configuration ------------------------------------------------------- */

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const serverEntry = path.join(root, "src/node/main.ts");
const token = "verify-local-pool-token";
const leaseSecret = "verify-local-lease-secret";
const ticketSecret = "verify-local-ticket-secret";
const consumerToken = "verify-local-consumer-token";
const tuxlerPassword = "verify-local-tuxler-password";
const relayHost = "relay.verify-local.invalid";
const relayUser = "tunnel";
const relayPort = "2222";
const stableHost = "gateway.verify-local.invalid";
const stablePort = 1080;
const adminPort = "8787";
const relayToken = "verify-local-relay-token";
const relayKeyPath = "/run/tuxpool/relay_key";
const relayKeyMarker = "VERIFY-LOCAL-ONLY-NOT-A-REAL-KEY";
const relayKey = `-----BEGIN OPENSSH PRIVATE KEY-----\n${relayKeyMarker}\n-----END OPENSSH PRIVATE KEY-----`;
const relayRoutePort = "39000";
const relayRoutePortMin = "39000";
const relayRoutePortMax = "39001";
const relayRouteDeadlineSeconds = "90";
const probeBucket = "203.0.113.10";
const probeCommand = "node --import tsx scripts/runner-probe.mts";
const healthTimeoutMs = 30_000;
const logLimit = 200_000;

const imageTag = `tuxpool-runner:verify-local-${process.pid}`;
const poolId = `verify-local-pool-${process.pid}`;
const serverId = `verify-local-server-${process.pid}`;
const failedPoolId = `verify-local-failed-pool-${process.pid}`;
const failedServerId = `verify-local-failed-server-${process.pid}`;
const missingImage = `tuxpool-runner:verify-missing-${process.pid}`;

/* --- run state ----------------------------------------------------------- */

let server: RunningServer | null = null;
const dataDirs: string[] = [];
const labelSets: Array<{ poolId: string; serverId: string }> = [];
const trackedContainers = new Set<string>();
let imageBuilt = false;
let shuttingDown = false;
let cleanedUp = false;

interface RunningServer {
  child: ChildProcess;
  base: string;
  log(): string;
  stop(): Promise<void>;
}

/* --- small utilities ----------------------------------------------------- */

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function tail(value: string, max = 4_000): string {
  const text = value.trim();
  return text.length <= max ? text : `…${text.slice(-max)}`;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        probe.close(() => reject(new Error("could not allocate a port")));
        return;
      }
      const port = address.port;
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function waitForExit(child: ChildProcess, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }
    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.removeListener("exit", onExit);
      resolve(false);
    }, ms);
    child.once("exit", onExit);
  });
}

async function waitFor<T>(
  label: string,
  check: () => Promise<T | null | false | undefined> | T | null | false | undefined,
  timeoutMs = 20_000,
  intervalMs = 150,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown = null;
  while (Date.now() < deadline) {
    last = await check();
    if (last !== null && last !== undefined && last !== false) return last as T;
    await delay(intervalMs);
  }
  throw new Error(`${label} did not happen within ${timeoutMs}ms (last=${String(last)})`);
}

/* --- Docker CLI helpers -------------------------------------------------- */

interface DockerResult {
  status: number;
  stdout: string;
  stderr: string;
}

function runDocker(args: string[], timeoutMs = 180_000): Promise<DockerResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const append = (current: string, chunk: unknown): string => {
      const next = current + String(chunk);
      return next.length > logLimit ? next.slice(-logLimit) : next;
    };
    child.stdout?.on("data", (chunk) => {
      stdout = append(stdout, chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr = append(stderr, chunk);
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ status: code ?? 1, stdout, stderr });
    });
  });
}

async function dockerOk(args: string[], label: string, timeoutMs?: number): Promise<string> {
  const result = await runDocker(args, timeoutMs);
  if (result.status !== 0) {
    throw new Error(
      `${label} failed (exit ${result.status}): ${tail(result.stderr || result.stdout, 1_200)}`,
    );
  }
  return result.stdout;
}

interface DockerInspect {
  Id?: string;
  Config?: {
    Labels?: Record<string, string> | null;
    Env?: string[] | null;
    Cmd?: string[] | null;
    Entrypoint?: string[] | null;
  };
  State?: {
    Status?: string;
    Running?: boolean;
  };
  HostConfig?: {
    CapAdd?: string[] | null;
    CapDrop?: string[] | null;
    Devices?: Array<{
      PathOnHost?: string;
      PathInContainer?: string;
      CgroupPermissions?: string;
    }> | null;
    Privileged?: boolean;
    NetworkMode?: string;
    RestartPolicy?: { Name?: string };
  };
}

async function inspectContainer(id: string): Promise<DockerInspect | null> {
  const result = await runDocker(["inspect", id]);
  if (result.status !== 0) return null;
  const parsed = JSON.parse(result.stdout) as DockerInspect[];
  return parsed[0] ?? null;
}

async function listContainersByLabels(pool: string, server: string): Promise<string[]> {
  const text = await dockerOk(
    [
      "ps",
      "-aq",
      "--filter",
      `label=tuxpool.pool=${pool}`,
      "--filter",
      `label=tuxpool.server=${server}`,
    ],
    "docker ps",
  );
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

async function removeContainer(id: string): Promise<void> {
  await runDocker(["rm", "-f", id]);
}

function envMap(env: string[] | null | undefined): Map<string, string> {
  const values = new Map<string, string>();
  for (const entry of env ?? []) {
    const index = entry.indexOf("=");
    if (index <= 0) continue;
    values.set(entry.slice(0, index), entry.slice(index + 1));
  }
  return values;
}

/* --- server process ------------------------------------------------------ */

function cleanInheritedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (
      /^(TUXPOOL_|TUXLER_|DOCKER_|GITHUB_|POOL_|LEASE_SECRET$|TICKET_SECRET$|CONSUMER_TOKEN$|EXIT_PROBE_INTERVAL_MS$)/.test(
        key,
      )
    ) {
      continue;
    }
    env[key] = value;
  }
  return env;
}

interface StartServerOptions {
  dataDir: string;
  label: string;
  pool: string;
  server: string;
  image: string;
}

async function startServer(options: StartServerOptions): Promise<RunningServer> {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let log = "";
  const append = (chunk: unknown): void => {
    log += String(chunk);
    if (log.length > logLimit) log = log.slice(-logLimit);
  };
  labelSets.push({ poolId: options.pool, serverId: options.server });
  const child = spawn(process.execPath, ["--import", "tsx", serverEntry], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...cleanInheritedEnv(),
      TUXPOOL_BIND_HOST: "127.0.0.1",
      TUXPOOL_BIND_PORT: String(port),
      TUXPOOL_DATA_DIR: options.dataDir,
      POOL_TOKEN: token,
      LEASE_SECRET: leaseSecret,
      TICKET_SECRET: ticketSecret,
      CONSUMER_TOKEN: consumerToken,
      TUXPOOL_SLOT_LAUNCHER: "local",
      TUXPOOL_RUNNER_IMAGE: options.image,
      TUXPOOL_RUNNER_COMMAND: probeCommand,
      TUXPOOL_SERVER_ID: options.server,
      TUXPOOL_POOL_ID: options.pool,
      TUXPOOL_POOL_URL: base,
      TUXLER_USERNAME: "probe@verify-local.invalid",
      TUXLER_PASSWD: tuxlerPassword,
      TUXPOOL_RELAY_HOST: relayHost,
      TUXPOOL_RELAY_USER: relayUser,
      TUXPOOL_RELAY_PORT: relayPort,
      TUXPOOL_RELAY_STABLE_HOST: stableHost,
      TUXPOOL_RELAY_STABLE_PORT: String(stablePort),
      TUXPOOL_RELAY_ADMIN_PORT: adminPort,
      TUXPOOL_RELAY_TOKEN: relayToken,
      TUXPOOL_RELAY_SSH_KEY: relayKey,
      TUXPOOL_RELAY_KEY_PATH: relayKeyPath,
      TUXPOOL_RELAY_ROUTE_PORT: relayRoutePort,
      TUXPOOL_RELAY_ROUTE_PORT_MIN: relayRoutePortMin,
      TUXPOOL_RELAY_ROUTE_PORT_MAX: relayRoutePortMax,
      TUXPOOL_RELAY_ROUTE_DEADLINE_SECONDS: relayRouteDeadlineSeconds,
      TUXPOOL_TUNNEL_BIND_HOST: "127.0.0.1",
      TUXPOOL_TUNNEL_PUBLISHED_HOST: "127.0.0.1",
    },
  });
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  const spawnErrors: Error[] = [];
  child.on("error", (error) => {
    spawnErrors.push(error);
    append(`\n${error.message}`);
  });

  const stop = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGINT");
    if (await waitForExit(child, 20_000)) return;
    child.kill("SIGTERM");
    if (await waitForExit(child, 5_000)) return;
    child.kill("SIGKILL");
    await waitForExit(child, 5_000);
  };

  const running: RunningServer = {
    child,
    base,
    log: () => log,
    stop,
  };
  server = running;

  const deadline = Date.now() + healthTimeoutMs;
  while (Date.now() < deadline) {
    const spawnFailure = spawnErrors[0];
    if (spawnFailure !== undefined) {
      throw new Error(`${options.label} could not start Node server: ${spawnFailure.message}`);
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `${options.label} Node server exited (${child.exitCode ?? child.signalCode}) before becoming healthy\n${tail(log)}`,
      );
    }
    try {
      const response = await fetch(`${base}/health`, {
        signal: AbortSignal.timeout(1_500),
      });
      const health = (await response.json()) as { ok?: unknown };
      if (response.ok && health.ok === true) return running;
    } catch {
      // Not up yet.
    }
    await delay(150);
  }
  await stop();
  throw new Error(`${options.label} Node server did not become healthy at ${base}\n${tail(log)}`);
}

async function stopServer(running: RunningServer): Promise<void> {
  await running.stop();
  if (server === running) server = null;
}

/* --- HTTP helpers -------------------------------------------------------- */

async function request<T>(
  base: string,
  route: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
  expected: number | number[] = 200,
): Promise<T> {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const allowed = Array.isArray(expected) ? expected : [expected];
  assert.ok(
    allowed.includes(response.status),
    `${route} returned ${response.status}, expected ${allowed.join(" or ")}: ${tail(text, 300)}`,
  );
  return (text === "" ? null : JSON.parse(text)) as T;
}

async function snapshotOf(base: string): Promise<PoolSnapshot> {
  return request<PoolSnapshot>(base, "/v1/snapshot");
}

async function waitForSnapshot(
  base: string,
  label: string,
  check: (snapshot: PoolSnapshot) => boolean,
  timeoutMs = 30_000,
): Promise<PoolSnapshot> {
  const deadline = Date.now() + timeoutMs;
  let last: PoolSnapshot | null = null;
  while (Date.now() < deadline) {
    last = await snapshotOf(base);
    if (check(last)) return last;
    await delay(150);
  }
  throw new Error(
    `${label} did not appear; last snapshot: ${JSON.stringify(last).slice(0, 1_500)}`,
  );
}

/* --- image build --------------------------------------------------------- */

async function buildRunnerImage(): Promise<void> {
  console.log(`local runner verification: building ${imageTag} from docker/runner.Dockerfile`);
  const result = await runDocker(
    ["build", "-f", "docker/runner.Dockerfile", "-t", imageTag, "."],
    600_000,
  );
  if (result.status !== 0) {
    throw new Error(
      `docker build failed (exit ${result.status}): ${tail(result.stderr || result.stdout, 2_000)}`,
    );
  }
  imageBuilt = true;
  console.log(`  ok  built Runner image ${imageTag}`);
}

/* --- main integration scenario ------------------------------------------ */

async function verifyLocalRunner(): Promise<void> {
  console.log("local runner container:");
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "tuxpool-verify-local-runner-"));
  dataDirs.push(dataDir);
  const first = await startServer({
    dataDir,
    label: "local runner",
    pool: poolId,
    server: serverId,
    image: imageTag,
  });

  const started = await request<CommandRecord>(
    first.base,
    "/v1/command",
    { action: "start", slot: "slot-0" },
    "POST",
    [202],
  );
  assert.equal(started.status, "delivered", "start command reached the local launcher");
  assert.equal(started.result, "container started", "local Docker launcher started the container");
  const launched = await waitForSnapshot(
    first.base,
    "slot-0 launched by the local launcher",
    (snapshot) => {
      const slot = snapshot.slots.find((entry) => entry.slot === "slot-0");
      return slot?.runId !== null && slot?.runId?.startsWith("local-") === true;
    },
  );
  const launchedSlot = launched.slots.find((entry) => entry.slot === "slot-0");
  assert.ok(launchedSlot !== undefined);
  const runId = launchedSlot.runId ?? "";
  assert.notEqual(runId, "", "Slot carries the local launcher run id");

  const containerId = await waitFor("runner container listed", async () => {
    const ids = await listContainersByLabels(poolId, serverId);
    return ids.length === 1 ? (ids[0] ?? null) : null;
  });
  trackedContainers.add(containerId);

  const inspect = await inspectContainer(containerId);
  assert.ok(inspect !== null, "the Runner container exists in Docker inspect");
  assert.equal(inspect.State?.Running, true, "the Runner container is running");

  const labels = inspect.Config?.Labels ?? {};
  assert.deepEqual(labels, {
    "tuxpool.managed": "true",
    "tuxpool.pool": poolId,
    "tuxpool.server": serverId,
    "tuxpool.slot": "slot-0",
    "tuxpool.run_id": runId,
  });

  const hostConfig = inspect.HostConfig ?? {};
  const capAdd = [...(hostConfig.CapAdd ?? [])].sort();
  assert.deepEqual(capAdd, ["NET_ADMIN", "SYS_ADMIN"], "only the Runner capabilities are added");
  assert.notEqual(hostConfig.Privileged, true, "the Runner container is never privileged");
  assert.equal(hostConfig.CapDrop == null || hostConfig.CapDrop.length === 0, true);
  const devices = hostConfig.Devices ?? [];
  assert.equal(devices.length, 1, "the Runner container gets exactly one device");
  assert.equal(devices[0]?.PathOnHost, "/dev/net/tun");
  assert.equal(devices[0]?.PathInContainer, "/dev/net/tun");
  assert.equal(devices[0]?.CgroupPermissions, "rwm");
  assert.equal(hostConfig.NetworkMode, "host", "default Runner host networking is used");
  assert.equal(hostConfig.RestartPolicy?.Name, "no", "the Runner never restarts itself");

  assert.deepEqual(inspect.Config?.Entrypoint, ["/usr/local/bin/tuxpool-runner-entrypoint.sh"]);
  const defaults = launched.config.defaults;
  assert.deepEqual(inspect.Config?.Cmd, [
    "node",
    "--import",
    "tsx",
    "scripts/runner-probe.mts",
    "--roots",
    String(defaults.roots),
    "--branch",
    String(defaults.branch),
    "--country",
    defaults.country,
    "--hold",
    String(defaults.holdMinutes),
  ]);

  const env = envMap(inspect.Config?.Env);
  assert.equal(env.get("TUXPOOL_SLOT"), "slot-0");
  assert.equal(env.get("TUXPOOL_RUN_ID"), runId);
  assert.equal(env.get("GITHUB_RUN_ID"), runId);
  assert.equal(env.get("TUXPOOL_POOL_URL"), first.base);
  assert.equal(env.get("TUXPOOL_POOL_TOKEN"), token);
  assert.equal(env.get("TUXPOOL_LEASE_SECRET"), leaseSecret);
  assert.equal(env.get("TUXPOOL_COUNTRY"), defaults.country);
  assert.equal(env.get("TUXPOOL_ROOTS"), String(defaults.roots));
  assert.equal(env.get("TUXPOOL_BRANCH"), String(defaults.branch));
  assert.equal(env.get("TUXPOOL_HOLD_MINUTES"), String(defaults.holdMinutes));
  assert.equal(env.get("TUXLER_USERNAME"), "probe@verify-local.invalid");
  assert.equal(env.get("TUXLER_PASSWD"), tuxlerPassword);

  const expectedRelayEnv: Record<string, string> = {
    TUXPOOL_RELAY_HOST: relayHost,
    TUXPOOL_RELAY_USER: relayUser,
    TUXPOOL_RELAY_PORT: relayPort,
    TUXPOOL_RELAY_STABLE_HOST: stableHost,
    TUXPOOL_RELAY_STABLE_PORT: String(stablePort),
    TUXPOOL_RELAY_ADMIN_PORT: adminPort,
    TUXPOOL_RELAY_TOKEN: relayToken,
    TUXPOOL_RELAY_SSH_KEY: relayKey,
    TUXPOOL_RELAY_KEY_PATH: relayKeyPath,
    TUXPOOL_RELAY_ROUTE_PORT: relayRoutePort,
    TUXPOOL_RELAY_ROUTE_PORT_MIN: relayRoutePortMin,
    TUXPOOL_RELAY_ROUTE_PORT_MAX: relayRoutePortMax,
    TUXPOOL_RELAY_ROUTE_DEADLINE_SECONDS: relayRouteDeadlineSeconds,
    TUXPOOL_TUNNEL_BIND_HOST: "127.0.0.1",
    TUXPOOL_TUNNEL_PUBLISHED_HOST: "127.0.0.1",
  };
  for (const [name, value] of Object.entries(expectedRelayEnv)) {
    assert.equal(env.get(name), value, `Runner container env ${name} carries the configured value`);
  }

  const reported = await waitForSnapshot(
    first.base,
    "Runner report visible in the Snapshot",
    (snapshot) => {
      const slot = snapshot.slots.find((entry) => entry.slot === "slot-0");
      return (
        slot?.connected === true &&
        slot.runtime === "holding" &&
        slot.bucket === probeBucket &&
        slot.gateway?.host === stableHost &&
        slot.gateway?.port === stablePort
      );
    },
  );
  const reportedSlot = reported.slots.find((entry) => entry.slot === "slot-0");
  assert.ok(reportedSlot !== undefined);
  assert.equal(reportedSlot.country, defaults.country);
  assert.equal(reportedSlot.leasable, 1);
  assert.equal(reportedSlot.uniqueIps, 1);
  assert.equal(reportedSlot.changesSpent, 0);
  assert.equal(reportedSlot.allowance, 50);
  assert.equal(reportedSlot.runId, runId);
  assert.equal(reportedSlot.channel?.status, "connected");
  assert.equal(reportedSlot.gatewayReason ?? null, null);
  assert.ok(
    reportedSlot.holdUntil !== null && reportedSlot.holdUntil > Date.now(),
    "the reported hold deadline is in the future",
  );

  const containerLogs = await dockerOk(["logs", containerId], "docker logs");
  assert.match(containerLogs, /probe: http ok exits=0/);
  assert.match(containerLogs, /probe: http heartbeat ok/);
  assert.match(containerLogs, /probe: socket open/);
  assert.match(containerLogs, /probe: report sent gateway=gateway\.verify-local\.invalid:1080/);
  assert.match(containerLogs, /probe: relay configured host=relay\.verify-local\.invalid/);
  assert.match(containerLogs, /stable=gateway\.verify-local\.invalid:1080/);
  assert.match(containerLogs, /token=set/);
  assert.match(containerLogs, /keyMode=600/);
  assert.match(containerLogs, /rawKeyEnv=unset/);
  for (const secret of [token, leaseSecret, relayToken, tuxlerPassword]) {
    assert.equal(
      containerLogs.includes(secret),
      false,
      "the Runner container logs never print a credential",
    );
  }
  assert.equal(
    containerLogs.includes(relayKeyMarker),
    false,
    "the Runner container logs never print the relay key",
  );
  console.log(
    "  ok  labels, capabilities, host networking, relay env/key handling, HTTP+WS report and snapshot",
  );

  const stop = await request<CommandRecord>(
    first.base,
    "/v1/command",
    { action: "stop", slot: "slot-0" },
    "POST",
    [200, 202],
  );
  assert.notEqual(stop.status, "failed", "stop command was accepted for the connected Runner");
  const stopped = await waitForSnapshot(
    first.base,
    "stop acknowledged by the Runner and container removed",
    (snapshot) => {
      const command = snapshot.commands.find((entry) => entry.id === stop.id);
      const slot = snapshot.slots.find((entry) => entry.slot === "slot-0");
      return (
        command?.status === "acked" &&
        command.result === "probe stop acked" &&
        slot?.desired === "stopped"
      );
    },
  );
  assert.equal(
    stopped.commands.find((entry) => entry.id === stop.id)?.status,
    "acked",
    "stop command reached the container and was acknowledged",
  );
  await waitFor("container removed after stop ack", async () =>
    (await inspectContainer(containerId)) === null ? true : null,
  );
  assert.deepEqual(await listContainersByLabels(poolId, serverId), []);
  trackedContainers.delete(containerId);
  console.log("  ok  stop reached the Runner, was acked and removed its container");

  const restartedStart = await request<CommandRecord>(
    first.base,
    "/v1/command",
    { action: "start", slot: "slot-0" },
    "POST",
    [202],
  );
  assert.equal(restartedStart.status, "delivered");
  const relaunched = await waitForSnapshot(
    first.base,
    "slot-0 relaunched for drain",
    (snapshot) => {
      const slot = snapshot.slots.find((entry) => entry.slot === "slot-0");
      return slot !== undefined && slot.runId !== null && slot.runId !== runId;
    },
  );
  const drainRunId = relaunched.slots.find((entry) => entry.slot === "slot-0")?.runId ?? "";
  assert.notEqual(drainRunId, runId, "a new local run id was assigned");
  const drainContainerId = await waitFor("drain runner container listed", async () => {
    const ids = await listContainersByLabels(poolId, serverId);
    return ids.length === 1 ? (ids[0] ?? null) : null;
  });
  trackedContainers.add(drainContainerId);
  assert.notEqual(drainContainerId, containerId);
  await waitForSnapshot(
    first.base,
    "relaunched Runner report visible in the Snapshot",
    (snapshot) => {
      const slot = snapshot.slots.find((entry) => entry.slot === "slot-0");
      return (
        slot?.connected === true &&
        slot.runtime === "holding" &&
        slot.runId === drainRunId
      );
    },
  );

  const drain = await request<CommandRecord>(
    first.base,
    "/v1/command",
    { action: "drain", slot: "slot-0" },
    "POST",
    [202],
  );
  assert.equal(drain.status, "delivered", "drain command was delivered to the Runner");
  await waitForSnapshot(
    first.base,
    "drain acknowledged by the Runner",
    (snapshot) => {
      const command = snapshot.commands.find((entry) => entry.id === drain.id);
      return command?.status === "acked" && command.result === "probe drain acked";
    },
  );
  await waitFor("container removed after drain ack", async () =>
    (await inspectContainer(drainContainerId)) === null ? true : null,
  );
  assert.deepEqual(await listContainersByLabels(poolId, serverId), []);
  trackedContainers.delete(drainContainerId);
  console.log("  ok  drain reached the Runner, was acked and removed its container");

  // Settle the Slot's intent stopped so the alarm cannot launch a replacement
  // while the stale-container restart check runs.
  const stoppedAfterDrain = await request<CommandRecord>(
    first.base,
    "/v1/command",
    { action: "stop", slot: "slot-0" },
    "POST",
    [200, 202],
  );
  assert.equal(stoppedAfterDrain.status, "acked");
  assert.equal(stoppedAfterDrain.result, "stopped; no runner connected");
  await stopServer(first);

  console.log("server restart orphan reap:");
  const staleName = `tuxpool-verify-stale-${process.pid}-${Date.now()}`;
  const staleId = (
    await dockerOk(
      [
        "create",
        "--name",
        staleName,
        "--label",
        "tuxpool.managed=true",
        "--label",
        `tuxpool.pool=${poolId}`,
        "--label",
        `tuxpool.server=${serverId}`,
        "--label",
        "tuxpool.slot=stale-slot",
        "--label",
        "tuxpool.run_id=stale-run",
        imageTag,
        "sleep",
        "300",
      ],
      "docker create stale container",
    )
  ).trim();
  trackedContainers.add(staleId);
  await dockerOk(["start", staleId], "docker start stale container");
  const staleInspect = await inspectContainer(staleId);
  assert.equal(staleInspect?.State?.Running, true, "the stale labeled Runner container is running");

  const restartedServer = await startServer({
    dataDir,
    label: "restarted local runner",
    pool: poolId,
    server: serverId,
    image: imageTag,
  });
  await waitFor(
    "orphaned Runner container reaped on server restart",
    async () => ((await inspectContainer(staleId)) === null ? true : null),
  );
  trackedContainers.delete(staleId);
  assert.deepEqual(await listContainersByLabels(poolId, serverId), []);
  console.log("  ok  server restart removed the orphaned labeled Runner container");
  await stopServer(restartedServer);

  console.log("failed container start:");
  const failDataDir = await mkdtemp(path.join(os.tmpdir(), "tuxpool-verify-local-fail-"));
  dataDirs.push(failDataDir);
  const failedServer = await startServer({
    dataDir: failDataDir,
    label: "failed start",
    pool: failedPoolId,
    server: failedServerId,
    image: missingImage,
  });
  const failedResponse = await fetch(`${failedServer.base}/v1/command`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ action: "start", slot: "slot-0" }),
  });
  const failedText = await failedResponse.text();
  assert.equal(
    failedResponse.status,
    502,
    `a failed container start answers 502: ${tail(failedText, 300)}`,
  );
  const failedCommand = JSON.parse(failedText) as CommandRecord;
  assert.equal(failedCommand.status, "failed");
  assert.match(
    failedCommand.result ?? "",
    /^local Docker launcher failed \(container create:/,
    "the failed command names the local Docker launcher failure",
  );
  const failedSnapshot = await snapshotOf(failedServer.base);
  const loggedFailure = failedSnapshot.commands.find((entry) => entry.id === failedCommand.id);
  assert.equal(loggedFailure?.status, "failed", "the failed command is in the Snapshot command log");
  assert.equal(loggedFailure?.result, failedCommand.result);
  const failedSlot = failedSnapshot.slots.find((entry) => entry.slot === "slot-0");
  assert.equal(failedSlot?.runtime, "lost", "the Slot shows lost after the failed start");
  assert.deepEqual(await listContainersByLabels(failedPoolId, failedServerId), []);
  console.log("  ok  missing Runner image surfaced as a named failed Command and lost Slot");
  await stopServer(failedServer);
}

/* --- cleanup ------------------------------------------------------------- */

async function cleanup(): Promise<void> {
  if (cleanedUp) return;
  cleanedUp = true;

  const current = server;
  server = null;
  if (current !== null) {
    await current.stop().catch(() => {});
  }

  for (const id of [...trackedContainers]) {
    await removeContainer(id);
    trackedContainers.delete(id);
  }
  for (const labels of labelSets) {
    for (const id of await listContainersByLabels(labels.poolId, labels.serverId).catch(() => [])) {
      await removeContainer(id);
    }
  }
  if (imageBuilt) {
    const removed = await runDocker(["rmi", "-f", imageTag]);
    if (removed.status !== 0) {
      console.error(`image cleanup: ${tail(removed.stderr || removed.stdout, 300)}`);
    }
    imageBuilt = false;
  }
  for (const dir of dataDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    console.error(`\nlocal runner verification interrupted (${signal}); cleaning up…`);
    void cleanup()
      .catch((error) => console.error(`cleanup: ${(error as Error).message}`))
      .then(() => process.exit(1));
  });
}

/* --- main ---------------------------------------------------------------- */

async function main(): Promise<void> {
  try {
    const version = await runDocker(["version", "--format", "{{.Server.Version}}"]);
    if (version.status !== 0) {
      throw new Error(
        `Docker daemon is not reachable: ${tail(version.stderr || version.stdout, 500)}`,
      );
    }
    console.log(`local runner verification: Docker ${version.stdout.trim()}`);
    await buildRunnerImage();
    await verifyLocalRunner();
    console.log("\nlocal runner verification passed");
  } catch (error) {
    if (server !== null && server.log().trim() !== "") {
      console.error(`\nserver log tail:\n${tail(server.log())}`);
    }
    throw error;
  } finally {
    await cleanup();
  }
}

main()
  .then(() => {
    process.exitCode = 0;
  })
  .catch((error) => {
    console.error(String(error instanceof Error ? error.stack ?? error.message : error));
    process.exitCode = 1;
  });
