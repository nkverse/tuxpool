/**
 * Node server startup wiring for the Slot launcher: the server selects the
 * local Docker launcher by default, creates the labeled Runner container with
 * the Runner capability and device contract, passes Slot/run/settings/secrets
 * through env, keeps the GitHub fallback selectable and surfaces launcher
 * failures as named failed Commands.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { PoolSnapshot } from "../pool/protocol.ts";
import { readNodeServerConfig } from "./config.ts";
import { startNodeServer } from "./server.ts";
import type {
  DockerClient,
  DockerContainer,
  DockerContainerCreateSpec,
  DockerContainerFilter,
  DockerContainerInspect,
  DockerContainerSummary,
} from "../runtime/docker-types.ts";

class FakeDockerClient implements DockerClient {
  readonly createSpecs: DockerContainerCreateSpec[] = [];
  createError: Error | null = null;
  private containers = new Map<string, string>();
  private nextId = 1;

  async createContainer(spec: DockerContainerCreateSpec): Promise<DockerContainer> {
    this.createSpecs.push(spec);
    if (this.createError !== null) throw this.createError;
    const id = `container-${this.nextId++}`;
    this.containers.set(id, "created");
    return { id };
  }

  async inspectContainer(id: string): Promise<DockerContainerInspect | null> {
    const state = this.containers.get(id);
    if (state === undefined) return null;
    return { id, labels: {}, state, running: state === "running" };
  }

  async startContainer(id: string): Promise<void> {
    if (!this.containers.has(id)) throw new Error(`No such container: ${id}`);
    this.containers.set(id, "running");
  }

  async removeContainer(id: string): Promise<void> {
    this.containers.delete(id);
  }

  async listContainers(_filter?: DockerContainerFilter): Promise<DockerContainerSummary[]> {
    return [...this.containers.entries()].map(([id, state]) => ({
      id,
      labels: {},
      state,
    }));
  }
}

const BASE_ENV = {
  TUXPOOL_BIND_HOST: "127.0.0.1",
  TUXPOOL_BIND_PORT: "0",
  POOL_TOKEN: "pool-token",
  LEASE_SECRET: "lease-secret",
  TICKET_SECRET: "ticket-secret",
  GITHUB_REPO: "owner/repo",
} as const;

async function withServer<T>(
  env: Record<string, string>,
  dockerClient: FakeDockerClient | null,
  run: (server: Awaited<ReturnType<typeof startNodeServer>>, dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tuxpool-node-server-"));
  try {
    const config = readNodeServerConfig(
      {
        ...BASE_ENV,
        ...env,
        TUXPOOL_DATA_DIR: dir,
        TUXPOOL_ASSETS_DIR: dir,
      },
      dir,
    );
    const server = await startNodeServer({
      config,
      ...(dockerClient === null ? {} : { dockerClient }),
    });
    try {
      return await run(server, dir);
    } finally {
      await server.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function authHeaders(): Record<string, string> {
  return {
    authorization: "Bearer pool-token",
    "content-type": "application/json",
  };
}

async function readSnapshot(url: string): Promise<PoolSnapshot> {
  const response = await fetch(`${url}/v1/snapshot`, {
    headers: { authorization: "Bearer pool-token" },
  });
  assert.equal(response.status, 200);
  return (await response.json()) as PoolSnapshot;
}

function envMap(spec: DockerContainerCreateSpec): Map<string, string> {
  return new Map(
    spec.env.map((entry) => {
      const index = entry.indexOf("=");
      return [entry.slice(0, index), entry.slice(index + 1)];
    }),
  );
}

test("Node server startup selects the local Docker launcher and creates one labeled Runner container", async () => {
  const client = new FakeDockerClient();
  const relayKey = "-----BEGIN OPENSSH PRIVATE KEY-----\nTESTKEY\n-----END OPENSSH PRIVATE KEY-----";
  await withServer(
    {
      TUXPOOL_RUNNER_IMAGE: "tuxpool-runner:test",
      TUXPOOL_SERVER_ID: "server-test",
      TUXPOOL_POOL_ID: "pool-test",
      TUXPOOL_POOL_URL: "http://127.0.0.1:8787",
      TUXPOOL_RELAY_SSH_KEY: relayKey,
      TUXPOOL_RELAY_HOST: "relay.example",
      TUXPOOL_RELAY_USER: "tunnel",
      TUXPOOL_RELAY_PORT: "2222",
      TUXPOOL_RELAY_TOKEN: "relay-token",
      TUXPOOL_RELAY_KEY_PATH: "/run/tuxpool/relay_key",
      TUXLER_USERNAME: "email@example.com",
      TUXLER_PASSWD: "secret-password",
      EXIT_PROBE_INTERVAL_MS: "30000",
    },
    client,
    async (server) => {
      const health = await fetch(`${server.url}/health`);
      assert.equal(health.status, 200);

      const response = await fetch(`${server.url}/v1/command`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          action: "start",
          slot: "slot-0",
          arg: "DE",
          params: { roots: 4, branch: 3, holdMinutes: 5, maxCycles: 7 },
        }),
      });
      assert.equal(response.status, 202);
      const command = (await response.json()) as { status: string; result: string };
      assert.equal(command.status, "delivered");
      assert.equal(command.result, "container started");

      const snapshot = await readSnapshot(server.url);
      const slot = snapshot.slots.find((entry) => entry.slot === "slot-0");
      assert.equal(slot?.runtime, "awaiting-supervisor");
      const runId = slot?.runId ?? "";
      assert.match(runId, /^local-/);

      assert.equal(client.createSpecs.length, 1);
      const spec = client.createSpecs[0];
      assert.ok(spec !== undefined);
      assert.equal(spec.image, "tuxpool-runner:test");
      assert.deepEqual(spec.labels, {
        "tuxpool.managed": "true",
        "tuxpool.pool": "pool-test",
        "tuxpool.server": "server-test",
        "tuxpool.slot": "slot-0",
        "tuxpool.run_id": runId,
      });
      const env = envMap(spec);
      assert.equal(env.get("TUXPOOL_SLOT"), "slot-0");
      assert.equal(env.get("TUXPOOL_RUN_ID"), runId);
      assert.equal(env.get("GITHUB_RUN_ID"), runId);
      assert.equal(env.get("TUXPOOL_COUNTRY"), "DE");
      assert.equal(env.get("TUXPOOL_ROOTS"), "4");
      assert.equal(env.get("TUXPOOL_BRANCH"), "3");
      assert.equal(env.get("TUXPOOL_HOLD_MINUTES"), "5");
      assert.equal(env.get("TUXPOOL_MAX_CYCLES"), "7");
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
      assert.deepEqual(spec.hostConfig?.Devices, [
        {
          PathOnHost: "/dev/net/tun",
          PathInContainer: "/dev/net/tun",
          CgroupPermissions: "rwm",
        },
      ]);
      assert.deepEqual(spec.hostConfig?.RestartPolicy, { Name: "no" });
      assert.equal(spec.hostConfig?.NetworkMode, "host");
    },
  );
});

test("Node server startup surfaces local Docker launcher failures as named failed Commands", async () => {
  const client = new FakeDockerClient();
  client.createError = new Error("connect ENOENT /var/run/docker.sock");
  await withServer(
    {
      TUXPOOL_RUNNER_IMAGE: "tuxpool-runner:test",
      TUXPOOL_SERVER_ID: "server-test",
      TUXPOOL_POOL_ID: "pool-test",
    },
    client,
    async (server) => {
      const response = await fetch(`${server.url}/v1/command`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ action: "start", slot: "slot-0" }),
      });
      assert.equal(response.status, 502);
      const command = (await response.json()) as { id: string; status: string; result: string };
      assert.equal(command.status, "failed");
      assert.equal(
        command.result,
        "local Docker launcher failed (container create: connect ENOENT /var/run/docker.sock)",
      );
      const snapshot = await readSnapshot(server.url);
      assert.equal(
        snapshot.slots.find((entry) => entry.slot === "slot-0")?.runtime,
        "lost",
      );
      assert.equal(
        snapshot.commands.find((entry) => entry.id === command.id)?.status,
        "failed",
      );
      assert.equal(
        snapshot.commands.find((entry) => entry.id === command.id)?.result,
        command.result,
      );
    },
  );
});

test("HTTPS reverse-proxy headers keep Cockpit ticket writes and the live feed on HTTPS", async () => {
  await withServer({}, null, async (server) => {
    const host = new URL(server.url).host;
    const httpsOrigin = `https://${host}`;
    const login = await fetch(`${server.url}/v1/session`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ token: "pool-token" }),
    });
    assert.equal(login.status, 200);
    const setCookie = login.headers.getSetCookie()[0] ?? "";
    const cookie = setCookie.split(";")[0] ?? "";
    assert.match(cookie, /^tuxpool_session=/);

    const ticket = await fetch(`${server.url}/v1/ticket`, {
      method: "POST",
      headers: {
        "x-forwarded-proto": "https",
        origin: httpsOrigin,
        cookie,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ role: "ui" }),
    });
    assert.equal(ticket.status, 200);
    const body = (await ticket.json()) as { ticket?: string };
    assert.equal(typeof body.ticket, "string");

    const page = await fetch(`${server.url}/health`, {
      headers: { "x-forwarded-proto": "https" },
    });
    assert.equal(page.status, 200);
    const csp = page.headers.get("content-security-policy") ?? "";
    assert.match(csp, new RegExp(`wss://${host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  });
});

test("TUXPOOL_SLOT_LAUNCHER=github still selects the GitHub launcher at Node server startup", async () => {
  const client = new FakeDockerClient();
  await withServer(
    {
      TUXPOOL_SLOT_LAUNCHER: "github",
      TUXPOOL_RUNNER_IMAGE: "tuxpool-runner:test",
    },
    client,
    async (server) => {
      const response = await fetch(`${server.url}/v1/command`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ action: "start", slot: "slot-0" }),
      });
      assert.equal(response.status, 502);
      const command = (await response.json()) as { status: string; result: string };
      assert.equal(command.status, "failed");
      assert.equal(command.result, "workflow dispatch is not configured");
      assert.equal(client.createSpecs.length, 0);
    },
  );
});
