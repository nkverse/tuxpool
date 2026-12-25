/**
 * Self-hosted Node HTTP/WebSocket server for the Pool.
 *
 * The shared edge handler (`src/edge/handler.ts`) owns every route, auth rule,
 * CORS header, security header and Cockpit fallback. This server supplies the
 * two runtime bindings that handler needs, performs the Node HTTP/WebSocket
 * transport work, and serializes every Pool event through the Pool host.
 */
import { createServer, STATUS_CODES } from "node:http";
import type {
  IncomingMessage,
  ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

import { handleEdgeRequest } from "../edge/handler.ts";
import { createNodeSlotLauncher } from "../runtime/docker-node.ts";
import type { DockerClient } from "../runtime/docker-types.ts";
import type { SlotLauncher } from "../pool/launcher-contract.ts";
import { readNodeServerConfig, type NodeServerConfig } from "./config.ts";
import { createStaticAssetServer } from "./assets.ts";
import { nodeUpgradeSocket, PoolHost } from "./pool-host.ts";
import { SqlitePoolDocumentStore } from "./sqlite-store.ts";
import {
  createWebSocketServer,
  onWebSocketCloseFrame,
  webSocketMessageText,
} from "./ws-server.ts";

export interface RunningNodeServer {
  readonly config: NodeServerConfig;
  readonly host: PoolHost;
  readonly url: string;
  readonly port: number;
  readonly hostname: string;
  close(): Promise<void>;
}

function requestScheme(request: IncomingMessage): "http" | "https" {
  const header = request.headers["x-forwarded-proto"];
  const raw = Array.isArray(header) ? header[0] : header;
  const first = raw?.split(",")[0]?.trim().toLowerCase();
  return first === "https" ? "https" : "http";
}

function requestUrl(request: IncomingMessage, config: NodeServerConfig): string {
  const hostHeader = request.headers.host;
  const host =
    typeof hostHeader === "string" && hostHeader !== ""
      ? hostHeader
      : `${config.host}:${config.port}`;
  return `${requestScheme(request)}://${host}${request.url ?? "/"}`;
}

function requestHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    const name = request.rawHeaders[index];
    const value = request.rawHeaders[index + 1];
    if (name === undefined || value === undefined) continue;
    try {
      headers.append(name, value);
    } catch {
      // Ignore a malformed header the fetch Request cannot represent.
    }
  }
  return headers;
}

async function toFetchRequest(
  request: IncomingMessage,
  config: NodeServerConfig,
): Promise<Request> {
  const method = request.method ?? "GET";
  const headers = requestHeaders(request);
  let body: Uint8Array | undefined;
  if (method !== "GET" && method !== "HEAD") {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array));
    if (chunks.length > 0) body = Buffer.concat(chunks);
  }
  const init = {
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  } as unknown as RequestInit;
  return new Request(requestUrl(request, config), init);
}

async function sendResponse(
  response: Response,
  request: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  res.statusCode = response.status;
  if (response.statusText !== "") res.statusMessage = response.statusText;
  for (const [name, value] of response.headers) {
    if (name.toLowerCase() === "content-length") continue;
    res.setHeader(name, value);
  }
  if (response.status === 204 || response.status === 304 || request.method === "HEAD") {
    res.end();
    return;
  }
  const body = response.body === null ? null : Buffer.from(await response.arrayBuffer());
  if (body !== null) res.setHeader("content-length", String(body.length));
  res.end(body ?? undefined);
}

function writeRejectedUpgrade(socket: Duplex, response: Response, body: Buffer): void {
  const reason = response.statusText || STATUS_CODES[response.status] || "Error";
  const headers = new Headers(response.headers);
  headers.set("connection", "close");
  headers.set("content-length", String(body.length));
  const lines = [`HTTP/1.1 ${response.status} ${reason}`];
  for (const [name, value] of headers) lines.push(`${name}: ${value}`);
  lines.push("", "");
  socket.write(lines.join("\r\n"));
  if (body.length > 0) socket.write(body);
  socket.end();
}

export interface StartNodeServerOptions {
  config?: NodeServerConfig;
  leaseMaxMs?: number;
  /** Inject a Slot launcher, for tests or another host runtime. */
  launcher?: SlotLauncher;
  /** Inject a Docker client into the startup-built local Docker launcher. */
  dockerClient?: DockerClient | null;
}

export async function startNodeServer(
  options: StartNodeServerOptions = {},
): Promise<RunningNodeServer> {
  const config = options.config ?? readNodeServerConfig();
  const launcher =
    options.launcher ??
    createNodeSlotLauncher(config.launcherEnv, {
      ...(options.dockerClient === undefined ? {} : { client: options.dockerClient }),
    });
  const store = new SqlitePoolDocumentStore(config.databasePath);
  let host: PoolHost;
  try {
    host = await PoolHost.create({
      store,
      env: config.poolEnv,
      launcher,
      ...(options.leaseMaxMs === undefined ? {} : { leaseMaxMs: options.leaseMaxMs }),
    });
  } catch (error) {
    try {
      store.close();
    } catch {
      // The startup error is the one worth reporting.
    }
    throw error;
  }

  const assets = createStaticAssetServer(config.assetsDir);
  const edgeRuntime = {
    pool: { fetch: (request: Request) => host.fetch(request) },
    assets,
  };
  const wss = createWebSocketServer();
  let pendingUpgradeHeaders: Headers | null = null;
  wss.on("headers", (headers) => {
    if (pendingUpgradeHeaders === null) return;
    for (const [name, value] of pendingUpgradeHeaders) {
      const lower = name.toLowerCase();
      if (lower === "content-length" || lower === "transfer-encoding") continue;
      headers.push(`${name}: ${value}`);
    }
    pendingUpgradeHeaders = null;
  });

  const send = (response: Response, request: IncomingMessage, res: ServerResponse): void => {
    void sendResponse(response, request, res).catch((error: unknown) => {
      console.error(`pool response failed: ${(error as Error).message}`);
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    });
  };

  const server = createServer((request, res) => {
    void (async () => {
      // A client may send a WebSocket close frame and an HTTP request in the
      // same turn. Let already-delivered socket events run so a close retires
      // before the following snapshot, as it does on the edge runtime.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const fetchRequest = await toFetchRequest(request, config);
      const response = await handleEdgeRequest(fetchRequest, config.edgeEnv, edgeRuntime);
      send(response, request, res);
    })().catch((error: unknown) => {
      console.error(`pool request failed: ${(error as Error).message}`);
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    });
  });

  const handleUpgrade = async (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> => {
    const fetchRequest = await toFetchRequest(request, config);
    const response = await handleEdgeRequest(fetchRequest, config.edgeEnv, edgeRuntime);
    if (response.status !== 101) {
      const body = response.body === null ? Buffer.alloc(0) : Buffer.from(await response.arrayBuffer());
      writeRejectedUpgrade(socket, response, body);
      return;
    }
    const poolSocket = nodeUpgradeSocket(response);
    if (poolSocket === null) {
      writeRejectedUpgrade(
        socket,
        new Response(JSON.stringify({ error: "internal error" }), {
          status: 500,
          headers: { "content-type": "application/json; charset=utf-8" },
        }),
        Buffer.from(JSON.stringify({ error: "internal error" })),
      );
      return;
    }
    pendingUpgradeHeaders = new Headers(response.headers);
    wss.handleUpgrade(request, socket, head, (connection) => {
      pendingUpgradeHeaders = null;
      const closeSocket = (): void => {
        void host.webSocketClose(poolSocket).catch((error: unknown) => {
          console.error(`pool socket close failed: ${(error as Error).message}`);
        });
      };
      onWebSocketCloseFrame(connection, closeSocket);
      connection.on("message", (data) => {
        const text = webSocketMessageText(data);
        void host.webSocketMessage(poolSocket, text).catch((error: unknown) => {
          console.error(`pool socket message failed: ${(error as Error).message}`);
        });
      });
      connection.on("close", closeSocket);
      connection.on("error", () => {
        void host.webSocketError(poolSocket).catch((error: unknown) => {
          console.error(`pool socket error failed: ${(error as Error).message}`);
        });
      });
      try {
        poolSocket.attach(connection);
      } catch (error) {
        console.error(`pool socket attach failed: ${(error as Error).message}`);
        connection.close(1011, "upgrade failed");
      }
    });
  };

  server.on("upgrade", (request, socket, head) => {
    // A refused or aborted handshake can reset the socket before `ws` takes
    // ownership; swallow that transport error instead of crashing the process.
    socket.on("error", () => {});
    void handleUpgrade(request, socket, head).catch((error: unknown) => {
      console.error(`pool upgrade failed: ${(error as Error).message}`);
      try {
        socket.write("HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n");
      } catch {
        // Socket already gone.
      }
      socket.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(config.port, config.host);
  });

  const address = server.address();
  const boundPort =
    address !== null && typeof address === "object"
      ? (address as AddressInfo).port
      : config.port;
  const displayHost = config.host.includes(":") ? `[${config.host}]` : config.host;
  let closing: Promise<void> | null = null;

  return {
    config,
    host,
    url: `http://${displayHost}:${boundPort}`,
    port: boundPort,
    hostname: config.host,
    close(): Promise<void> {
      if (closing !== null) return closing;
      closing = (async () => {
        const serverClosed = new Promise<void>((resolve) => {
          server.close(() => resolve());
        });
        await host.close();
        server.closeAllConnections?.();
        await serverClosed;
        wss.close();
      })();
      return closing;
    },
  };
}
