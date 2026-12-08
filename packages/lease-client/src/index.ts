/**
 * The consumer's side of the Pool feed.
 *
 * A consumer app trades its token for a `consumer` ticket, joins the feed, and
 * declares how much work it wants. The Pool pushes Leases; this client hands
 * each one to the caller unchanged, remembers it until release or loss, and
 * never polls. An empty Pool is a wait, not an error: `next()` resolves a
 * timeout after the caller's limit. The socket is the whole state, so a close
 * ends every Lease the client held.
 */
import type {
  ClientMessage,
  Lease,
  LeaseLostReason,
  ServerMessage,
  TicketResponse,
} from "@tuxpool/protocol";

export interface LeaseClientOptions {
  /** Base URL, e.g. https://tuxpool-edge.vonii.workers.dev */
  url: string;
  /** The consumer's standing credential. It mints only a consumer ticket. */
  token: string;
  /** How many active Leases the consumer wants at once. */
  parallel: number;
  /** ISO-2 country code, or null/omitted for any country. */
  country?: string | null;
  /** Default limit for `next()`; omitted means wait indefinitely. */
  timeoutMs?: number;
  /** Injectable for tests. Default: (url) => new WebSocket(url). */
  socketFactory?: (url: string) => WebSocketLike;
  /** Injectable for tests. Default: the global fetch. */
  fetch?: typeof fetch;
}

/** The slice of WebSocket this client needs, so tests need no real socket. */
export interface WebSocketLike {
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: any) => void): void;
}

export type LeaseNextResult =
  | { kind: "lease"; lease: Lease }
  | { kind: "lost"; id: string; reason: LeaseLostReason }
  | { kind: "timeout" };

/** An unexpected socket close; a caller's own `close()` is a timeout instead. */
export class LeaseFeedClosedError extends Error {
  constructor(message = "the lease feed closed unexpectedly") {
    super(message);
    this.name = "LeaseFeedClosedError";
  }
}

interface Waiter {
  resolve: (result: LeaseNextResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

type FeedEvent = Extract<LeaseNextResult, { kind: "lease" | "lost" }>;
type Phase = "connecting" | "open" | "caller-closed" | "dropped";

function defaultSocket(url: string): WebSocketLike {
  // Node 22 ships a global WebSocket; its event map is narrower than ours, so
  // the cast widens the listener signature without changing behaviour.
  return new WebSocket(url) as unknown as WebSocketLike;
}

function socketUrl(base: string, ticket: string): string {
  const url = new URL(base);
  const protocol =
    url.protocol === "http:" ? "ws:" : url.protocol === "https:" ? "wss:" : url.protocol;
  return `${protocol}//${url.host}/v1/socket?ticket=${encodeURIComponent(ticket)}`;
}

async function fetchTicket(base: string, options: LeaseClientOptions): Promise<string> {
  const request =
    options.fetch ??
    ((input: Parameters<typeof fetch>[0], init?: RequestInit) => fetch(input, init));
  const response = await request(`${base}/v1/ticket`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${options.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ role: "consumer" }),
  });
  if (!response.ok) {
    throw new Error(`ticket request failed: ${response.status}`);
  }
  const body = (await response.json()) as TicketResponse;
  if (typeof body?.ticket !== "string" || body.ticket === "") {
    throw new Error("ticket response did not contain a ticket");
  }
  return body.ticket;
}

export class LeaseClient {
  readonly #socket: WebSocketLike;
  readonly #parallel: number;
  readonly #country: string | null;
  readonly #timeoutMs: number | undefined;
  readonly #closedError = new LeaseFeedClosedError();
  readonly #results: FeedEvent[] = [];
  readonly #waiters: Waiter[] = [];
  readonly #seen = new Set<string>();
  readonly #done = new Set<string>();
  readonly ready: Promise<void>;

  #phase: Phase = "connecting";
  #demanded = false;
  #resolveReady!: () => void;
  #rejectReady!: (error: Error) => void;

  constructor(
    socket: WebSocketLike,
    options: Pick<LeaseClientOptions, "parallel" | "country" | "timeoutMs">,
  ) {
    this.#socket = socket;
    this.#parallel = options.parallel;
    this.#country = options.country ?? null;
    this.#timeoutMs = options.timeoutMs;
    this.ready = new Promise<void>((resolve, reject) => {
      this.#resolveReady = resolve;
      this.#rejectReady = reject;
    });

    socket.addEventListener("message", (event: any) => {
      const data = event?.data;
      if (typeof data === "string") this.#onMessage(data);
    });
    socket.addEventListener("close", () => this.#down());
    socket.addEventListener("error", () => this.#down());
  }

  /**
   * The next event: a Lease, one loss, or a timeout. A Lease id is yielded at
   * most once, and a loss is matched to the Lease by that id.
   */
  next(timeoutMs?: number): Promise<LeaseNextResult> {
    const immediate = this.#popResult();
    if (immediate !== undefined) return Promise.resolve(immediate);
    if (this.#phase === "caller-closed") return Promise.resolve({ kind: "timeout" });
    if (this.#phase === "dropped") return Promise.reject(this.#closedError);

    const limit = timeoutMs ?? this.#timeoutMs;
    return new Promise<LeaseNextResult>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, timer: null };
      if (limit !== undefined) {
        waiter.timer = setTimeout(() => {
          const index = this.#waiters.indexOf(waiter);
          if (index !== -1) this.#waiters.splice(index, 1);
          resolve({ kind: "timeout" });
        }, Math.max(0, limit));
      }
      this.#waiters.push(waiter);
    });
  }

  /** Report a Lease finished. The Pool returns its Exit; this client forgets it. */
  release(id: string): void {
    if (!this.#seen.has(id) || this.#done.has(id)) return;
    this.#done.add(id);
    const index = this.#results.findIndex(
      (result) => result.kind === "lease" && result.lease.id === id,
    );
    if (index !== -1) this.#results.splice(index, 1);
    this.#send({ type: "release", id });
  }

  /**
   * Stop the feed. The Pool releases every Lease with the socket. This is quiet
   * and idempotent, and a pending `next()` resolves as a timeout.
   */
  close(): void {
    if (this.#phase === "caller-closed") return;
    const wasDropped = this.#phase === "dropped";
    this.#phase = "caller-closed";
    this.#results.length = 0;
    for (const waiter of this.#waiters.splice(0)) {
      if (waiter.timer !== null) clearTimeout(waiter.timer);
      waiter.resolve({ kind: "timeout" });
    }
    if (wasDropped) return;
    try {
      this.#socket.close();
    } catch {
      // The socket already reported itself as gone.
    }
  }

  #onMessage(raw: string): void {
    let message: ServerMessage;
    try {
      message = JSON.parse(raw) as ServerMessage;
    } catch {
      return;
    }
    if (message === null || typeof message !== "object") return;

    switch (message.type) {
      case "hello": {
        if (this.#phase !== "connecting") return;
        if (message.role !== "consumer") {
          this.#fail(new LeaseFeedClosedError("the feed hello was not for a consumer"));
          return;
        }
        this.#phase = "open";
        if (!this.#demanded) {
          this.#demanded = true;
          this.#send({ type: "demand", parallel: this.#parallel, country: this.#country });
        }
        this.#resolveReady();
        return;
      }
      case "lease": {
        if (this.#phase !== "open") return;
        const lease = message.lease;
        if (lease === null || typeof lease !== "object" || typeof lease.id !== "string") return;
        if (this.#seen.has(lease.id) || this.#done.has(lease.id)) return;
        this.#seen.add(lease.id);
        this.#enqueue({ kind: "lease", lease });
        return;
      }
      case "lease-lost": {
        if (this.#phase !== "open") return;
        this.#onLost(message.id, message.reason);
        return;
      }
      default:
        return;
    }
  }

  #onLost(id: string, reason: LeaseLostReason): void {
    if (!this.#seen.has(id) || this.#done.has(id)) return;
    this.#done.add(id);
    const index = this.#results.findIndex(
      (result) => result.kind === "lease" && result.lease.id === id,
    );
    if (index !== -1) this.#results.splice(index, 1);
    this.#enqueue({ kind: "lost", id, reason });
  }

  #enqueue(result: FeedEvent): void {
    this.#results.push(result);
    this.#drain();
  }

  #drain(): void {
    while (this.#results.length > 0 && this.#waiters.length > 0) {
      const result = this.#results.shift()!;
      const waiter = this.#waiters.shift()!;
      if (waiter.timer !== null) clearTimeout(waiter.timer);
      waiter.resolve(result);
    }
  }

  #popResult(): FeedEvent | undefined {
    return this.#results.shift();
  }

  #down(): void {
    if (this.#phase === "caller-closed" || this.#phase === "dropped") return;
    this.#fail(this.#closedError);
  }

  #fail(error: Error): void {
    const wasConnecting = this.#phase === "connecting";
    this.#phase = "dropped";
    this.#results.length = 0;
    for (const waiter of this.#waiters.splice(0)) {
      if (waiter.timer !== null) clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    if (wasConnecting) this.#rejectReady(error);
  }

  #send(message: ClientMessage): void {
    if (this.#phase === "caller-closed" || this.#phase === "dropped") return;
    try {
      this.#socket.send(JSON.stringify(message));
    } catch {
      // A send after the socket went away is reported by the close event.
    }
  }
}

export async function connectLeaseClient(options: LeaseClientOptions): Promise<LeaseClient> {
  const base = options.url.replace(/\/+$/, "");
  const ticket = await fetchTicket(base, options);
  const socket = (options.socketFactory ?? defaultSocket)(socketUrl(base, ticket));
  const client = new LeaseClient(socket, options);
  await client.ready;
  return client;
}
