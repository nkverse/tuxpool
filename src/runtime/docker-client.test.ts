/**
 * Node Unix-socket Docker client seam: a tiny Unix HTTP server proves the
 * request shapes, response parsing, missing-container 404 handling and socket
 * failure message without needing a Docker daemon.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createDockerSocketClient } from "./docker-client.ts";

interface SeenRequest {
  method: string;
  url: string;
  body: string;
}

test("the Unix-socket Docker client maps create, inspect, start, list and remove", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tuxpool-docker-"));
  const socketPath = path.join(dir, "docker.sock");
  const seen: SeenRequest[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    request.on("end", () => {
      const url = request.url ?? "";
      const body = Buffer.concat(chunks).toString("utf8");
      seen.push({ method: request.method ?? "", url, body });
      if (request.method === "POST" && url.startsWith("/containers/create")) {
        response.writeHead(201, { "content-type": "application/json" });
        response.end(JSON.stringify({ Id: "c1" }));
        return;
      }
      if (request.method === "GET" && url === "/containers/c1/json") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            Id: "c1",
            Config: { Labels: { "tuxpool.slot": "slot-a" } },
            State: { Status: "running", Running: true },
          }),
        );
        return;
      }
      if (request.method === "GET" && url.endsWith("/json")) {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ message: "No such container" }));
        return;
      }
      if (request.method === "POST" && url === "/containers/c1/start") {
        response.writeHead(204);
        response.end();
        return;
      }
      if (request.method === "GET" && url.startsWith("/containers/json?")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify([
            {
              Id: "c1",
              Labels: { "tuxpool.slot": "slot-a", "tuxpool.run_id": "run-1" },
              State: "running",
              Status: "Up",
              Names: ["/tuxpool-slot-a"],
            },
          ]),
        );
        return;
      }
      if (request.method === "DELETE" && url.startsWith("/containers/")) {
        if (url.startsWith("/containers/missing")) {
          response.writeHead(404, { "content-type": "application/json" });
          response.end(JSON.stringify({ message: "No such container" }));
          return;
        }
        response.writeHead(204);
        response.end();
        return;
      }
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ message: "unexpected request" }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });
  try {
    const client = createDockerSocketClient({ socketPath, timeoutMs: 2000 });
    const created = await client.createContainer({
      name: "tuxpool-slot-a-run-1",
      image: "tuxpool-runner:test",
      labels: { "tuxpool.slot": "slot-a" },
      env: ["TUXPOOL_SLOT=slot-a"],
      cmd: ["node", "scripts/runner.mts"],
      hostConfig: { RestartPolicy: { Name: "no" } },
    });
    assert.equal(created.id, "c1");
    const createRequest = seen[0];
    assert.equal(createRequest?.method, "POST");
    assert.equal(createRequest?.url, "/containers/create?name=tuxpool-slot-a-run-1");
    const createBody = JSON.parse(createRequest?.body ?? "{}") as Record<string, unknown>;
    assert.equal(createBody.Image, "tuxpool-runner:test");
    assert.deepEqual(createBody.Labels, { "tuxpool.slot": "slot-a" });
    assert.deepEqual(createBody.Env, ["TUXPOOL_SLOT=slot-a"]);
    assert.deepEqual(createBody.Cmd, ["node", "scripts/runner.mts"]);

    const inspected = await client.inspectContainer("c1");
    assert.deepEqual(inspected, {
      id: "c1",
      labels: { "tuxpool.slot": "slot-a" },
      state: "running",
      running: true,
      status: "running",
    });
    assert.equal(await client.inspectContainer("missing"), null);

    await client.startContainer("c1");
    assert.equal(seen.some((entry) => entry.url === "/containers/c1/start"), true);

    const listed = await client.listContainers({
      labels: ["tuxpool.managed=true", "tuxpool.slot=slot-a"],
      all: true,
    });
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.id, "c1");
    assert.equal(listed[0]?.state, "running");
    const listRequest = seen.find((entry) => entry.url.startsWith("/containers/json?"));
    const listUrl = new URL(listRequest?.url ?? "/", "http://docker");
    assert.equal(listUrl.searchParams.get("all"), "1");
    assert.deepEqual(
      JSON.parse(listUrl.searchParams.get("filters") ?? "{}") as { label?: string[] },
      { label: ["tuxpool.managed=true", "tuxpool.slot=slot-a"] },
    );

    await client.removeContainer("c1", { force: true });
    assert.equal(
      seen.some((entry) => entry.method === "DELETE" && entry.url === "/containers/c1?force=1"),
      true,
    );
    await client.removeContainer("missing", { force: true });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

test("the Unix-socket Docker client names an unavailable socket", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tuxpool-docker-"));
  try {
    const client = createDockerSocketClient({
      socketPath: path.join(dir, "absent.sock"),
      timeoutMs: 1000,
    });
    await assert.rejects(
      () => client.listContainers(),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes("Docker socket unavailable") &&
        error.message.includes("absent.sock"),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
