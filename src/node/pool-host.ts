/**
 * Node host for the runtime-agnostic Pool core.
 *
 * It binds the PoolRuntimeAdapter contract to:
 * - a SQLite document/alarm store (`SqlitePoolDocumentStore` by default),
 * - one single-writer promise queue around every Pool event (startup, HTTP
 *   fetch, WebSocket message/close/error and the alarm timer),
 * - an in-process alarm timer whose target is the SQLite-persisted alarm time,
 *   re-armed after every persist and alarm pass, and run immediately on boot
 *   when the stored alarm is due or past,
 * - Node WebSocket sockets bridged to real `ws` connections by the HTTP server.
 *
 * The core stays runtime-agnostic; only this file knows about Node timers and
 * the Node-side socket/101 handling.
 */
import { PoolCore } from "../pool/core.ts";
import type { PoolCoreEnv, PoolCoreOptions } from "../pool/core.ts";
import type { SlotLauncher } from "../pool/launcher-contract.ts";
import type { PoolRuntimeAdapter, PoolSocket } from "../pool/runtime.ts";
import { freshPoolConfig } from "./config.ts";
import type { PoolDocumentStore } from "./sqlite-store.ts";
import { OPEN_STATE, type NodeWebSocket } from "./ws-server.ts";

/** One Pool event at a time; a failed event never blocks the next. */
class SerialWriter {
  private tail: Promise<void> = Promise.resolve();

  runExclusive<T>(callback: () => Promise<T>): Promise<T> {
    const result = this.tail.then(callback, callback);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/** A Pool socket whose real WebSocket attaches after the HTTP upgrade. */
export class NodePoolSocket implements PoolSocket {
  private attachment: unknown = null;
  private connection: NodeWebSocket | null = null;
  private queued: string[] = [];
  private detached = false;

  send(data: string): void {
    if (this.detached) throw new Error("socket closed");
    if (this.connection === null) {
      this.queued.push(data);
      return;
    }
    if (this.connection.readyState !== OPEN_STATE) throw new Error("socket not open");
    this.connection.send(data);
  }

  deserializeAttachment(): unknown {
    return this.attachment;
  }

  serializeAttachment(value: unknown): void {
    this.attachment = value;
  }

  /** Bind the upgraded WebSocket and flush the queued hello frame. */
  attach(connection: NodeWebSocket): void {
    if (this.detached) {
      connection.close(1001, "server shutting down");
      return;
    }
    this.connection = connection;
    const queued = this.queued;
    this.queued = [];
    for (const data of queued) {
      if (connection.readyState !== OPEN_STATE) break;
      connection.send(data);
    }
  }

  /** Mark the socket closed and stop accepting sends. */
  detach(): void {
    this.detached = true;
    this.queued = [];
  }

  /** Close the underlying WebSocket during server shutdown. */
  shutdown(): void {
    this.detach();
    if (this.connection !== null) {
      try {
        this.connection.close(1001, "server shutting down");
      } catch {
        // Already closed.
      }
      this.connection = null;
    }
  }
}

/** The client half of a Node WebSocket pair, carrying the server socket. */
class NodeUpgradeClient {
  constructor(readonly serverSocket: NodePoolSocket) {}
}

/**
 * A 101 switching-protocols response carrier for Node.
 *
 * Node's Response constructor rejects status 101, so the runtime returns this
 * shape. The shared edge adds security headers through `withHeaders` and the
 * HTTP server performs the actual `ws` upgrade.
 */
class NodeUpgradeResponse {
  readonly status = 101;
  readonly statusText = "Switching Protocols";
  readonly ok = false;
  readonly body = null;
  readonly headers: Headers;
  readonly webSocket: NodeUpgradeClient;

  constructor(webSocket: NodeUpgradeClient, headers: Headers = new Headers()) {
    this.webSocket = webSocket;
    this.headers = headers;
  }

  withHeaders(headers: Headers): Response {
    return new NodeUpgradeResponse(this.webSocket, headers) as unknown as Response;
  }
}

/** The Pool server socket a 101 response expects to bind to a real socket. */
export function nodeUpgradeSocket(response: Response): NodePoolSocket | null {
  if (response.status !== 101) return null;
  const webSocket = (response as Response & { webSocket?: unknown }).webSocket;
  return webSocket instanceof NodeUpgradeClient ? webSocket.serverSocket : null;
}

export interface PoolHostOptions {
  store: PoolDocumentStore;
  env: PoolCoreEnv;
  /** Test seam for a shorter Lease expiry, as in the Pool core unit tests. */
  leaseMaxMs?: number;
  /** Slot launcher selected by the host runtime; absent selects from env. */
  launcher?: SlotLauncher;
}

export class PoolHost {
  private readonly store: PoolDocumentStore;
  private readonly queue = new SerialWriter();
  private readonly sockets = new Set<NodePoolSocket>();
  private readonly handledCloses = new WeakSet<NodePoolSocket>();
  private readonly runtime: PoolRuntimeAdapter;
  readonly core: PoolCore;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private armedAt: number | null = null;
  private closed = false;

  private constructor(options: PoolHostOptions) {
    this.store = options.store;
    this.runtime = {
      storage: {
        getPool: () => this.store.getPool(),
        putPool: async (value) => {
          await this.store.putPool(value);
        },
        getAlarm: () => this.store.getAlarm(),
        setAlarm: async (at) => {
          await this.store.setAlarm(at);
          this.onAlarmSet(at);
        },
      },
      runExclusive: (callback) => this.queue.runExclusive(callback),
      acceptWebSocket: (socket) => {
        this.sockets.add(socket as NodePoolSocket);
      },
      getWebSockets: () => [...this.sockets],
      createWebSocketPair: () => {
        const server = new NodePoolSocket();
        return {
          client: new NodeUpgradeClient(server),
          server,
        };
      },
      webSocketResponse: (client) =>
        new NodeUpgradeResponse(client as NodeUpgradeClient) as unknown as Response,
    };
    const coreOptions: PoolCoreOptions =
      options.launcher === undefined ? {} : { launcher: options.launcher };
    this.core =
      options.leaseMaxMs === undefined
        ? new PoolCore(this.runtime, options.env, undefined, coreOptions)
        : new PoolCore(this.runtime, options.env, options.leaseMaxMs, coreOptions);
  }

  /**
   * Load state, run constructor reconciliation, persist, seed the fresh Pool
   * config on an empty store, arm the timer and run catch-up immediately when
   * the stored alarm was due or past.
   */
  static async create(options: PoolHostOptions): Promise<PoolHost> {
    const storedAlarm = await options.store.getAlarm();
    const existingDocument = await options.store.getPool();
    const host = new PoolHost(options);
    await host.core.ready();
    if (existingDocument === undefined) {
      const response = await host.fetch(
        new Request("https://pool/config", {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-pool-role": "ui",
          },
          body: JSON.stringify(freshPoolConfig()),
        }),
      );
      if (response.status !== 200) {
        throw new Error(`fresh Pool config seed failed with status ${response.status}`);
      }
    }
    if (storedAlarm !== null && storedAlarm <= Date.now()) {
      await host.runAlarmPass();
    } else {
      await host.armFromStore();
    }
    return host;
  }

  /** Resolves once the Pool core constructor's load and persist finished. */
  ready(): Promise<void> {
    return this.core.ready();
  }

  /** Serialize one HTTP request through the single-writer critical section. */
  fetch(request: Request): Promise<Response> {
    return this.queue.runExclusive(() => this.core.fetch(request));
  }

  /** Serialize one WebSocket message through the single-writer section. */
  webSocketMessage(socket: PoolSocket, message: string | ArrayBuffer): Promise<void> {
    return this.queue.runExclusive(() => this.core.webSocketMessage(socket, message));
  }

  /** Serialize a socket close; error and close for one socket run once. */
  webSocketClose(socket: PoolSocket): Promise<void> {
    const nodeSocket = socket as NodePoolSocket;
    if (this.closed || !this.beginClose(nodeSocket)) return Promise.resolve();
    return this.queue.runExclusive(async () => {
      try {
        await this.core.webSocketClose(socket);
      } finally {
        this.finishClose(nodeSocket);
      }
    });
  }

  /** Serialize a socket error; it retires through the core's close path once. */
  webSocketError(socket: PoolSocket): Promise<void> {
    const nodeSocket = socket as NodePoolSocket;
    if (this.closed || !this.beginClose(nodeSocket)) return Promise.resolve();
    return this.queue.runExclusive(async () => {
      try {
        await this.core.webSocketError(socket);
      } finally {
        this.finishClose(nodeSocket);
      }
    });
  }

  /** The alarm time currently scheduled on the in-process timer. */
  scheduledAlarmAt(): number | null {
    return this.armedAt;
  }

  /** Run one alarm pass now under the single writer, then re-arm the timer. */
  async runAlarmPass(): Promise<void> {
    await this.queue.runExclusive(async () => {
      if (this.closed) return;
      await this.core.alarm();
    });
    if (!this.closed) await this.armFromStore();
  }

  /** Stop the timer and WebSockets, wait for the writer, and close SQLite. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.armedAt = null;
    await this.queue.runExclusive(async () => {});
    for (const socket of [...this.sockets]) {
      socket.shutdown();
    }
    this.sockets.clear();
    this.store.close();
  }

  private beginClose(socket: NodePoolSocket): boolean {
    if (this.handledCloses.has(socket)) return false;
    this.handledCloses.add(socket);
    return true;
  }

  private finishClose(socket: NodePoolSocket): void {
    socket.detach();
    this.sockets.delete(socket);
  }

  private onAlarmSet(at: number): void {
    if (this.closed) return;
    this.armedAt = at;
    this.scheduleTimer(at);
  }

  private async armFromStore(): Promise<void> {
    if (this.closed) return;
    const at = await this.store.getAlarm();
    if (at === null) {
      this.armedAt = null;
      if (this.timer !== null) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      return;
    }
    this.armedAt = at;
    this.scheduleTimer(at);
  }

  private scheduleTimer(at: number): void {
    if (this.closed) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.armedAt = at;
    const delay = Math.min(Math.max(0, at - Date.now()), 2_147_483_647);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.onTimer(at);
    }, delay);
  }

  private onTimer(at: number): void {
    if (this.closed) return;
    if (this.armedAt !== at) return;
    const remaining = at - Date.now();
    if (remaining > 0) {
      this.scheduleTimer(at);
      return;
    }
    void this.runAlarmPass().catch((error: unknown) => {
      console.error(`pool alarm failed: ${(error as Error).message}`);
      if (!this.closed) this.scheduleTimer(Date.now() + 1_000);
    });
  }
}
