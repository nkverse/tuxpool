/**
 * The runtime adapter contract between the runtime-agnostic Pool core and the
 * host it runs on.
 *
 * Cloudflare's Durable Object runtime, the self-hosted Node server and the
 * fake-context tests each bind this small surface. The Pool core owns the state
 * machine, HTTP handling, alarm pass and WebSocket protocol; it never imports
 * runtime-specific types.
 */

/** One WebSocket as the Pool core sees it: send plus its persisted attachment. */
export interface PoolSocket {
  send(data: string): void;
  deserializeAttachment(): unknown;
  serializeAttachment(value: unknown): void;
}

/** Storage for the single pool document and the runtime alarm. */
interface PoolStorage {
  /** Read the stored `pool` document, or `undefined` when none was written. */
  getPool(): Promise<unknown>;
  /** Replace the stored `pool` document atomically. */
  putPool(value: unknown): Promise<void>;
  /** The currently armed alarm time, or `null` when none is armed. */
  getAlarm(): Promise<number | null>;
  /** Arm the alarm at the given epoch ms. */
  setAlarm(at: number): Promise<void>;
}

/** Everything the Pool core needs from its host runtime. */
export interface PoolRuntimeAdapter {
  storage: PoolStorage;
  /**
   * Run one callback as the single writer for this Pool, blocking other
   * runtime events until it settles. In a Durable Object this wraps
   * `blockConcurrencyWhile`.
   */
  runExclusive<T>(fn: () => Promise<T>): Promise<T>;
  /** Accept a server-side socket into the runtime's live socket set. */
  acceptWebSocket(socket: PoolSocket): void;
  /** Every live socket known to the runtime, including hibernated ones. */
  getWebSockets(): readonly PoolSocket[];
  /** Create a connected client/server socket pair for an upgrade. */
  createWebSocketPair(): { client: unknown; server: PoolSocket };
  /** Build the 101 switching-protocols response carrying the client socket. */
  webSocketResponse(client: unknown): Response;
}
