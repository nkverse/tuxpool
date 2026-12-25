/**
 * Minimal typed facade over the `ws` WebSocket server dependency.
 *
 * The package ships no TypeScript declarations in this repo's install, and the
 * Node server only needs the noServer upgrade handshake and event listener
 * surface. Keeping the require in one small file keeps the rest of the Node
 * adapter strongly typed.
 */
import type { IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import type { Duplex } from "node:stream";

export interface NodeWebSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "message", listener: (data: unknown, isBinary: boolean) => void): void;
  on(event: "close", listener: (code: number, reason: Buffer) => void): void;
  on(event: "error", listener: (error: Error) => void): void;
}

export interface NodeWebSocketServer {
  on(
    event: "headers",
    listener: (headers: string[], request: IncomingMessage) => void,
  ): void;
  handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    callback: (socket: NodeWebSocket, request: IncomingMessage) => void,
  ): void;
  close(callback?: () => void): void;
}

const require = createRequire(import.meta.url);
const ws = require("ws") as {
  WebSocketServer: new (options: { noServer: boolean }) => NodeWebSocketServer;
};

export const OPEN_STATE = 1;

export function createWebSocketServer(): NodeWebSocketServer {
  return new ws.WebSocketServer({ noServer: true });
}

interface ReceiverLike {
  once(event: "conclude", listener: () => void): void;
}

/**
 * Run a callback as soon as the peer's close frame is parsed, before `ws`
 * waits for both TCP directions to finish the close handshake. A snapshot
 * requested immediately after the client closes its socket should already see
 * the Slot as disconnected.
 */
export function onWebSocketCloseFrame(socket: NodeWebSocket, listener: () => void): void {
  const receiver = (socket as NodeWebSocket & { _receiver?: ReceiverLike })._receiver;
  receiver?.once("conclude", listener);
}

/** Decode one `ws` message payload into the Pool core's string input. */
export function webSocketMessageText(data: unknown): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return (data as Buffer).toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]).toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  return "";
}
