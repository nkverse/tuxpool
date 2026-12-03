/**
 * The runner's side of the pool WebSocket.
 *
 * A runner authenticates over HTTP, trades its bearer token for a single-use
 * ticket, and then attaches that ticket to the socket URL. The ticket never
 * appears in a log line: the token stays in the request header, and everything
 * this class prints is the URL host plus a status or a phase.
 *
 * The socket is deliberately disposable. A dropped runner is normal — the
 * tunnel process restarts, the workflow cancels, the edge redeploys — so a
 * close re-fetches a ticket and dials again with exponential backoff. Reports
 * are fire-and-forget: a dropped report is superseded by the next one, so
 * buffering them would only replay stale state.
 */
import type {
  ClientMessage,
  CommandRecord,
  PoolSnapshot,
  RunnerReport,
  ServerMessage,
  TicketResponse,
} from "./protocol.ts";

export interface SlotChannelOptions {
  /** Base URL, e.g. https://tuxpool-edge.vonii.workers.dev */
  url: string;
  token: string;
  slot: string;
  runId?: string | null;
  bucket?: string | null;
  country?: string | null;
  /** Called for each command; the returned string is sent back as the ack result. */
  onCommand: (command: CommandRecord) => string | void | Promise<string | void>;
  onSnapshot?: (snapshot: PoolSnapshot) => void;
  /** Reconnect backoff. Defaults 500 -> 30_000. */
  reconnect?: { minMs?: number; maxMs?: number };
  /** Injectable for tests. Default: (url) => new WebSocket(url). */
  connect?: (url: string) => WebSocketLike;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
}

/** The slice of WebSocket this client needs, so tests need no real socket. */
export interface WebSocketLike {
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: any) => void): void;
}

const DEFAULT_MIN_MS = 500;
const DEFAULT_MAX_MS = 30_000;

function defaultConnect(url: string): WebSocketLike {
  // Node 22 ships a global WebSocket; its event map is narrower than ours, so
  // the cast is only widening the listener signature, not changing behaviour.
  return new WebSocket(url) as unknown as WebSocketLike;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class SlotChannel {
  readonly #baseUrl: string;
  readonly #token: string;
  readonly #slot: string;
  readonly #runId: string | null;
  readonly #bucket: string | null;
  readonly #country: string | null;
  readonly #onCommand: SlotChannelOptions["onCommand"];
  readonly #onSnapshot: ((snapshot: PoolSnapshot) => void) | undefined;
  readonly #connect: (url: string) => WebSocketLike;
  readonly #fetch: typeof fetch;
  readonly #log: (line: string) => void;
  readonly #minMs: number;
  readonly #maxMs: number;

  #socket: WebSocketLike | null = null;
  #open = false;
  #stopped = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #attempt = 0;
  #startPromise: Promise<void> | null = null;

  constructor(options: SlotChannelOptions) {
    this.#baseUrl = options.url.replace(/\/+$/, "");
    this.#token = options.token;
    this.#slot = options.slot;
    this.#runId = options.runId ?? null;
    this.#bucket = options.bucket ?? null;
    this.#country = options.country ?? null;
    this.#onCommand = options.onCommand;
    this.#onSnapshot = options.onSnapshot;
    this.#connect = options.connect ?? defaultConnect;
    this.#fetch = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.#log = options.log ?? (() => {});
    this.#minMs = options.reconnect?.minMs ?? DEFAULT_MIN_MS;
    this.#maxMs = options.reconnect?.maxMs ?? DEFAULT_MAX_MS;
  }

  get isOpen(): boolean {
    return this.#open && this.#socket !== null;
  }

  /** Fetch a ticket, connect, resolve on open. */
  start(): Promise<void> {
    this.#startPromise ??= this.#begin();
    return this.#startPromise;
  }

  /** Send a report if connected; drop it if not (the next report supersedes it). */
  report(report: RunnerReport): void {
    this.#send({ type: "report", report });
  }

  /** Close and never reconnect. */
  stop(): void {
    this.#stopped = true;
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    const socket = this.#socket;
    this.#socket = null;
    this.#open = false;
    if (socket) {
      try {
        socket.close();
      } catch {
        // Already closed; nothing left to release.
      }
    }
  }

  async #begin(): Promise<void> {
    if (this.#stopped) throw new Error("SlotChannel: cannot start after stop()");
    const ticket = await this.#fetchTicket();
    await new Promise<void>((resolve, reject) => {
      this.#dial(ticket, (error) => {
        if (error === undefined) resolve();
        else reject(error);
      });
    });
  }

  /**
   * Open one socket. `onFirstSettle` is present only for the initial dial: the
   * first socket settles `start()`, later sockets reconnect in the background.
   */
  #dial(ticket: string, onFirstSettle?: (error?: unknown) => void): void {
    let settled = false;
    const settle = (error?: unknown): void => {
      if (settled) return;
      settled = true;
      onFirstSettle?.(error);
    };

    let socket: WebSocketLike;
    try {
      socket = this.#connect(this.#socketUrl(ticket));
    } catch (error) {
      this.#log(`connect failed: ${describe(error)}`);
      if (onFirstSettle) settle(error);
      else this.#scheduleReconnect();
      return;
    }

    let opened = false;
    this.#socket = socket;
    this.#open = false;

    socket.addEventListener("open", () => {
      if (this.#socket !== socket) return;
      opened = true;
      this.#open = true;
      this.#attempt = 0;
      this.#log("socket open");
      this.#send({ type: "hello", role: "runner" });
      settle();
    });

    socket.addEventListener("message", (event: any) => {
      if (this.#socket !== socket) return;
      const data = event?.data;
      if (typeof data !== "string") return;
      void this.#onMessage(data);
    });

    const down = (error: unknown): void => {
      if (this.#socket !== socket) return;
      const wasOpen = opened;
      this.#socket = null;
      this.#open = false;
      try {
        socket.close();
      } catch {
        // The socket already reported itself as gone.
      }
      if (this.#stopped) return;
      if (!wasOpen) {
        this.#log(`socket failed before opening: ${describe(error)}`);
        settle(error);
        return;
      }
      this.#log(`socket closed: ${describe(error)}`);
      this.#scheduleReconnect();
    };

    socket.addEventListener("close", () => down(new Error("socket closed")));
    socket.addEventListener("error", (event: any) => down(event?.error ?? new Error("socket error")));
  }

  #scheduleReconnect(): void {
    if (this.#stopped || this.#timer !== null) return;
    const delay = Math.min(this.#maxMs, this.#minMs * 2 ** this.#attempt);
    this.#attempt += 1;
    this.#log(`reconnecting in ${delay}ms`);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (this.#stopped) return;
      void this.#reconnect();
    }, delay);
  }

  async #reconnect(): Promise<void> {
    let ticket: string;
    try {
      ticket = await this.#fetchTicket();
    } catch (error) {
      this.#log(`ticket refetch failed: ${describe(error)}`);
      this.#scheduleReconnect();
      return;
    }
    if (this.#stopped) return;
    this.#dial(ticket);
  }

  async #onMessage(raw: string): Promise<void> {
    let message: ServerMessage;
    try {
      message = JSON.parse(raw) as ServerMessage;
    } catch {
      this.#log("ignored a message that was not JSON");
      return;
    }
    if (message === null || typeof message !== "object") return;

    switch (message.type) {
      case "command": {
        const command = message.command;
        try {
          const result = await this.#onCommand(command);
          this.#send({
            type: "ack",
            id: command.id,
            ok: true,
            result: typeof result === "string" ? result : undefined,
          });
        } catch (error) {
          // A failing handler is a failed command, not a failed socket.
          this.#send({ type: "ack", id: command.id, ok: false, result: describe(error) });
        }
        return;
      }
      case "snapshot": {
        this.#onSnapshot?.(message.snapshot);
        return;
      }
      default:
        return;
    }
  }

  #send(message: ClientMessage): void {
    const socket = this.#socket;
    if (socket === null || !this.#open) return;
    try {
      socket.send(JSON.stringify(message));
    } catch (error) {
      this.#log(`send failed: ${describe(error)}`);
    }
  }

  async #fetchTicket(): Promise<string> {
    const response = await this.#fetch(`${this.#baseUrl}/v1/ticket`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.#token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        role: "runner",
        slot: this.#slot,
        runId: this.#runId,
        bucket: this.#bucket,
        country: this.#country,
      }),
    });
    if (!response.ok) {
      throw new Error(`ticket request failed: ${response.status}`);
    }
    const body = (await response.json()) as TicketResponse;
    if (body === null || typeof body !== "object" || typeof body.ticket !== "string" || body.ticket === "") {
      throw new Error("ticket response did not contain a ticket");
    }
    return body.ticket;
  }

  #socketUrl(ticket: string): string {
    const url = new URL(this.#baseUrl);
    const protocol = url.protocol === "http:" ? "ws:" : url.protocol === "https:" ? "wss:" : url.protocol;
    return `${protocol}//${url.host}/v1/socket?ticket=${encodeURIComponent(ticket)}`;
  }
}
