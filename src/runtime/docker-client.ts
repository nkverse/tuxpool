/**
 * Node-only Docker Engine client over the Unix socket. No Cloudflare or core
 * module imports this file; it implements the pure `DockerClient` boundary in
 * `docker-types.ts` with `node:http`.
 */
import http from "node:http";

import {
  DockerClientError,
  type DockerClient,
  type DockerContainer,
  type DockerContainerCreateSpec,
  type DockerContainerFilter,
  type DockerContainerInspect,
  type DockerContainerSummary,
} from "./docker-types.ts";

export * from "./docker-types.ts";

const DEFAULT_DOCKER_SOCKET = "/var/run/docker.sock";
const DEFAULT_DOCKER_TIMEOUT_MS = 15_000;

export interface DockerSocketClientOptions {
  socketPath?: string;
  timeoutMs?: number;
}

interface RawResponse {
  status: number;
  body: string;
}

class DockerSocketClient implements DockerClient {
  private readonly socketPath: string;
  private readonly timeoutMs: number;

  constructor(socketPath: string, timeoutMs: number) {
    this.socketPath = socketPath;
    this.timeoutMs = timeoutMs;
  }

  async createContainer(spec: DockerContainerCreateSpec): Promise<DockerContainer> {
    const query = spec.name === undefined ? "" : `?name=${encodeURIComponent(spec.name)}`;
    const payload: Record<string, unknown> = {
      Image: spec.image,
      Env: spec.env,
      Labels: spec.labels,
      ...(spec.cmd === undefined ? {} : { Cmd: spec.cmd }),
      ...(spec.workingDir === undefined ? {} : { WorkingDir: spec.workingDir }),
      ...(spec.hostConfig === undefined ? {} : { HostConfig: spec.hostConfig }),
    };
    const response = await this.request("POST", `/containers/create${query}`, payload);
    if (response.status !== 201) {
      throw statusError("create container", response);
    }
    const parsed = parseJsonObject(response.body);
    const id = typeof parsed?.Id === "string" ? parsed.Id : "";
    if (id === "") {
      throw new DockerClientError("Docker create container failed: response carried no container id");
    }
    return { id };
  }

  async inspectContainer(id: string): Promise<DockerContainerInspect | null> {
    const response = await this.request(
      "GET",
      `/containers/${encodeURIComponent(id)}/json`,
    );
    if (response.status === 404) return null;
    if (response.status !== 200) {
      throw statusError("inspect container", response);
    }
    const parsed = parseJsonObject(response.body);
    if (parsed === null) {
      throw new DockerClientError("Docker inspect container failed: invalid JSON response");
    }
    const config = isRecord(parsed.Config) ? parsed.Config : {};
    const state = isRecord(parsed.State) ? parsed.State : {};
    return {
      id: typeof parsed.Id === "string" ? parsed.Id : id,
      labels: readLabels(config.Labels),
      state: typeof state.Status === "string" ? state.Status : "unknown",
      running: state.Running === true,
      ...(typeof state.Status === "string" ? { status: state.Status } : {}),
    };
  }

  async startContainer(id: string): Promise<void> {
    const response = await this.request(
      "POST",
      `/containers/${encodeURIComponent(id)}/start`,
    );
    if (response.status === 204 || response.status === 304 || response.status === 200) return;
    throw statusError("start container", response);
  }

  async removeContainer(id: string, options: { force?: boolean } = {}): Promise<void> {
    const query = options.force === true ? "?force=1" : "";
    const response = await this.request(
      "DELETE",
      `/containers/${encodeURIComponent(id)}${query}`,
    );
    if (response.status === 204 || response.status === 200 || response.status === 404) return;
    throw statusError("remove container", response);
  }

  async listContainers(filter: DockerContainerFilter = {}): Promise<DockerContainerSummary[]> {
    const all = filter.all === false ? "0" : "1";
    const parts = [`all=${all}`];
    if (filter.labels !== undefined && filter.labels.length > 0) {
      const filters = JSON.stringify({ label: [...filter.labels] });
      parts.push(`filters=${encodeURIComponent(filters)}`);
    }
    const response = await this.request("GET", `/containers/json?${parts.join("&")}`);
    if (response.status !== 200) {
      throw statusError("list containers", response);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body);
    } catch {
      throw new DockerClientError("Docker list containers failed: invalid JSON response");
    }
    if (!Array.isArray(parsed)) {
      throw new DockerClientError("Docker list containers failed: expected an array");
    }
    const containers: DockerContainerSummary[] = [];
    for (const raw of parsed) {
      if (!isRecord(raw)) continue;
      const id = typeof raw.Id === "string" ? raw.Id : "";
      if (id === "") continue;
      const names = Array.isArray(raw.Names)
        ? raw.Names.filter((name): name is string => typeof name === "string")
        : undefined;
      containers.push({
        id,
        labels: readLabels(raw.Labels),
        ...(typeof raw.State === "string" ? { state: raw.State } : {}),
        ...(typeof raw.Status === "string" ? { status: raw.Status } : {}),
        ...(names === undefined ? {} : { names }),
      });
    }
    return containers;
  }

  private request(method: string, path: string, body?: unknown): Promise<RawResponse> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), "utf8");
      const headers: Record<string, string | number> = {
        host: "docker",
        accept: "application/json",
      };
      if (payload !== null) {
        headers["content-type"] = "application/json";
        headers["content-length"] = payload.length;
      }
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finishError = (error: unknown) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        const message =
          error instanceof DockerClientError
            ? error.message
            : error instanceof Error && error.message.trim() !== ""
              ? error.message.trim()
              : "unknown error";
        reject(
          new DockerClientError(
            `Docker socket unavailable (${this.socketPath}): ${message}`,
          ),
        );
      };
      const request = http.request(
        {
          socketPath: this.socketPath,
          path,
          method,
          headers,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer | string) => {
            chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
          });
          response.on("end", () => {
            if (settled) return;
            settled = true;
            if (timer !== undefined) clearTimeout(timer);
            resolve({
              status: response.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8"),
            });
          });
          response.on("error", finishError);
        },
      );
      timer = setTimeout(() => {
        request.destroy(new Error(`request timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
      request.on("error", finishError);
      request.on("timeout", () => {
        request.destroy(new Error(`request timed out after ${this.timeoutMs}ms`));
      });
      if (payload !== null) request.write(payload);
      request.end();
    });
  }
}

/** Create the Docker Engine client over the configured Unix socket. */
export function createDockerSocketClient(
  options: DockerSocketClientOptions = {},
): DockerClient {
  const socketPath =
    options.socketPath !== undefined && options.socketPath.trim() !== ""
      ? options.socketPath.trim()
      : DEFAULT_DOCKER_SOCKET;
  const timeoutMs =
    options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_DOCKER_TIMEOUT_MS;
  return new DockerSocketClient(socketPath, timeoutMs);
}

function statusError(action: string, response: RawResponse): DockerClientError {
  const parsed = parseJsonObject(response.body);
  const detail =
    typeof parsed?.message === "string" && parsed.message.trim() !== ""
      ? parsed.message.trim()
      : response.body.trim();
  const suffix =
    detail === "" ? "" : `: ${detail.replace(/\s+/g, " ").slice(0, 160)}`;
  return new DockerClientError(
    `Docker ${action} failed (HTTP ${response.status})${suffix}`,
  );
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readLabels(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const labels: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") labels[key] = entry;
  }
  return labels;
}
