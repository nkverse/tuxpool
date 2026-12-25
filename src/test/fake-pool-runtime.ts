/**
 * Shared in-memory Pool runtime adapter fake for core tests. Mirrors storage,
 * the alarm timer, upgrade pairs and sockets without any host runtime.
 */
import type { PoolRuntimeAdapter, PoolSocket } from "../pool/runtime.ts";

export interface FakeSocket extends PoolSocket {
  attachment: unknown;
  sent: string[];
  /** How many times the attachment was written, so a no-op read is provable. */
  writes: number;
  /** When true, `send` throws the way a closed socket does. */
  failSend?: boolean;
  /** When true, the platform no longer lists the socket in `getWebSockets`. */
  closed?: boolean;
  send(data: string): void;
  deserializeAttachment(): unknown;
  serializeAttachment(value: unknown): void;
}

export function fakeSocket(attachment: unknown = null): FakeSocket {
  return {
    attachment,
    sent: [],
    writes: 0,
    send(data: string) {
      if (this.failSend === true) throw new Error("socket closed");
      this.sent.push(data);
    },
    deserializeAttachment() {
      return this.attachment;
    },
    serializeAttachment(value: unknown) {
      this.writes += 1;
      this.attachment = value;
    },
  };
}

let pendingUpgradeServer: FakeSocket | null = null;

/** Queue the server socket the next test upgrade pair should return. */
export function setPendingUpgradeServer(socket: FakeSocket | null): void {
  pendingUpgradeServer = socket;
}

export interface FakePoolRuntimeOptions {
  /** Record sockets the core accepts, for tests that open upgrades directly. */
  trackAcceptedSockets?: boolean;
  /** Use a plain 200 upgrade response with a test header. */
  testUpgradeResponse?: boolean;
}

export function fakeRuntime(
  initial: unknown,
  sockets: FakeSocket[] = [],
  options: FakePoolRuntimeOptions = {},
) {
  let stored: unknown = initial;
  let puts = 0;
  let failNextPut = false;
  let onPut: ((value: unknown, count: number) => void) | null = null;
  let alarm: number | null = null;
  const alarms: number[] = [];
  const runtime: PoolRuntimeAdapter = {
    storage: {
      getPool: async () => stored,
      putPool: async (value: unknown) => {
        if (failNextPut) {
          failNextPut = false;
          throw new Error("storage unavailable");
        }
        stored = value;
        puts += 1;
        onPut?.(value, puts);
      },
      getAlarm: async () => alarm,
      setAlarm: async (at: number) => {
        alarm = at;
        alarms.push(at);
      },
    },
    runExclusive: async <T>(fn: () => Promise<T>): Promise<T> => await fn(),
    acceptWebSocket: (socket) => {
      if (options.trackAcceptedSockets === true) sockets.push(socket as FakeSocket);
    },
    getWebSockets: () => sockets.filter((socket) => socket.closed !== true),
    createWebSocketPair: () => {
      const server = pendingUpgradeServer ?? fakeSocket(null);
      pendingUpgradeServer = null;
      return { client: fakeSocket(null), server };
    },
    webSocketResponse: (client) =>
      options.testUpgradeResponse === true
        ? new Response(null, {
            status: 200,
            headers: { "x-test-upgrade": "accepted" },
          })
        : new Response(null, {
            status: 101,
            webSocket: client,
          } as ResponseInit & { webSocket: unknown }),
  };
  return {
    runtime,
    sockets,
    puts: () => puts,
    alarms: () => alarms,
    state: () => stored as Record<string, unknown>,
    /** Observe every storage write, after `stored` has been replaced. */
    setOnPut: (fn: ((value: unknown, count: number) => void) | null) => {
      onPut = fn;
    },
    /** Make the next storage write throw, the way a failed persist does. */
    failNextPersist: () => {
      failNextPut = true;
    },
  };
}
