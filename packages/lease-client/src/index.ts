/**
 * The consumer's side of the Pool feed.
 *
 * A consumer app trades its token for a `consumer` ticket, joins the feed, and
 * declares how much work it wants. The Pool pushes Leases; this client hands
 * each one to the caller as a session, remembers it until release or loss, and
 * never polls. An empty Pool is a wait, not an error: `next()` resolves a
 * timeout after the caller's limit.
 *
 * A Lease is a credential with a deadline. The client stops offering a session
 * at `expiresAt` minus a skew, sends one release and reports a local `expired`
 * loss, so a consumer sees a terminal event even when the Pool's message is
 * lost. A Lease the Pool has already ended is not released again and does not
 * also expire locally. The socket is the whole feed state, so a close ends the
 * feed and clears every timer.
 */
import {
  probeLease,
  type LeaseProbeOptions,
  type LeaseProbeResult,
  type ProbeDial,
} from "./probe.ts";
import type {
  ClientMessage,
  Lease,
  LeaseLostReason,
  ServerMessage,
  TicketResponse,
} from "./types.ts";

/** The 30 second default: stop dialling this long before the token's expiry. */
export const DEFAULT_EXPIRY_SKEW_MS = 30_000;

/** The clock and timers this client uses; injectable so tests control time. */
export interface LeaseClock {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

const systemClock: LeaseClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, Math.max(0, delayMs)),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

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
  /** Stop offering a Lease this long before `expiresAt`. Default 30 seconds. */
  expirySkewMs?: number;
  /** Injectable clock and timers for tests. Default: the system clock. */
  clock?: LeaseClock;
  /** Injectable TCP dial for the session probe. Default: `net.connect`. */
  probeDial?: ProbeDial;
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

/** One held Lease as the caller acts on it: dial it, probe it, give it back. */
export interface LeaseSession {
  readonly lease: Lease;
  /** `socks5://username:password@host:port`, ready for a SOCKS5 proxy client. */
  readonly proxyUrl: string;
  /**
   * Open the Lease as a SOCKS5 client, fetch the echo endpoint and pass only
   * when the echo reports the Lease's `exitIp`. A probe after the expiry skew
   * refuses without opening a connection.
   */
  probe(options?: LeaseProbeOptions): Promise<LeaseProbeResult>;
  /** Give the Lease back. Idempotent, and harmless after a loss or expiry. */
  release(): void;
}

export type LeaseNextResult =
  | { kind: "lease"; lease: Lease; session: LeaseSession }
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

function proxyUrlFor(lease: Lease): string {
  const username = encodeURIComponent(lease.username);
  const password = encodeURIComponent(lease.password);
  return `socks5://${username}:${password}@${lease.gateway.host}:${lease.gateway.port}`;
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

type ClientConfig = Pick<
  LeaseClientOptions,
  "parallel" | "country" | "timeoutMs" | "expirySkewMs" | "clock" | "probeDial"
>;

class Session implements LeaseSession {
  readonly lease: Lease;
  readonly proxyUrl: string;
  readonly #client: LeaseClient;
  readonly #clock: LeaseClock;
  readonly #skewMs: number;
  readonly #dial: ProbeDial | undefined;

  constructor(
    lease: Lease,
    client: LeaseClient,
    clock: LeaseClock,
    skewMs: number,
    dial: ProbeDial | undefined,
  ) {
    this.lease = lease;
    this.proxyUrl = proxyUrlFor(lease);
    this.#client = client;
    this.#clock = clock;
    this.#skewMs = skewMs;
    this.#dial = dial;
  }

  probe(options: LeaseProbeOptions = {}): Promise<LeaseProbeResult> {
    if (this.#clock.now() >= this.lease.expiresAt - this.#skewMs) {
      return Promise.resolve({
        ok: false,
        kind: "expired",
        expiresAt: this.lease.expiresAt,
      });
    }
    return probeLease(this.lease, options, this.#dial);
  }

  release(): void {
    this.#client.release(this.lease.id);
  }
}

export class LeaseClient {
  readonly #socket: WebSocketLike;
  #country: string | null;
  readonly #timeoutMs: number | undefined;
  readonly #clock: LeaseClock;
  readonly #skewMs: number;
  readonly #dial: ProbeDial | undefined;
  readonly #closedError = new LeaseFeedClosedError();
  readonly #results: FeedEvent[] = [];
  readonly #waiters: Waiter[] = [];
  readonly #seen = new Set<string>();
  readonly #done = new Set<string>();
  readonly #timers = new Map<string, unknown>();
  readonly ready: Promise<void>;

  #parallel: number;
  #phase: Phase = "connecting";
  #demanded = false;
  #resolveReady!: () => void;
  #rejectReady!: (error: Error) => void;

  constructor(socket: WebSocketLike, options: ClientConfig) {
    this.#socket = socket;
    this.#parallel = options.parallel;
    this.#country = options.country ?? null;
    this.#timeoutMs = options.timeoutMs;
    this.#clock = options.clock ?? systemClock;
    this.#skewMs = Math.max(0, options.expirySkewMs ?? DEFAULT_EXPIRY_SKEW_MS);
    this.#dial = options.probeDial;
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
   * The next event: a Lease session, one loss, or a timeout. A Lease id is
   * yielded at most once, and a loss is matched to the Lease by that id.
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

  /**
   * Change how much work the consumer wants. The Pool ends the surplus with
   * `demand-reduced`; this client does not end a Lease on its own.
   */
  setDemand(parallel: number, country?: string | null): void {
    this.#parallel = parallel;
    if (country !== undefined) this.#country = country;
    if (!this.#demanded || this.#phase !== "open") return;
    this.#send({ type: "demand", parallel: this.#parallel, country: this.#country });
  }

  /** Report a Lease finished. The Pool returns its Exit; this client forgets it. */
  release(id: string): void {
    if (!this.#finish(id)) return;
    this.#send({ type: "release", id });
  }

  /**
   * Stop the feed. The Pool releases every Lease with the socket, so this sends
   * nothing, and it clears every expiry timer. A pending `next()` is a timeout.
   */
  close(): void {
    if (this.#phase === "caller-closed") return;
    const wasDropped = this.#phase === "dropped";
    this.#phase = "caller-closed";
    this.#clearTimers();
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
        this.#acceptLease(message.lease);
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

  #acceptLease(lease: Lease): void {
    if (lease === null || typeof lease !== "object" || typeof lease.id !== "string") return;
    if (this.#seen.has(lease.id) || this.#done.has(lease.id)) return;
    this.#seen.add(lease.id);

    const deadline = lease.expiresAt - this.#skewMs;
    const remaining = deadline - this.#clock.now();
    if (remaining <= 0) {
      // Already inside the skew: never offer a credential the Pool is about to
      // withdraw. Release it and report the local expiry as the terminal event.
      this.#finish(lease.id);
      this.#send({ type: "release", id: lease.id });
      this.#enqueue({ kind: "lost", id: lease.id, reason: "expired" });
      return;
    }

    this.#timers.set(
      lease.id,
      this.#clock.setTimeout(() => this.#expire(lease.id), remaining),
    );
    this.#enqueue({
      kind: "lease",
      lease,
      session: new Session(lease, this, this.#clock, this.#skewMs, this.#dial),
    });
  }

  #expire(id: string): void {
    this.#timers.delete(id);
    if (!this.#finish(id)) return;
    this.#send({ type: "release", id });
    this.#enqueue({ kind: "lost", id, reason: "expired" });
  }

  #onLost(id: string, reason: LeaseLostReason): void {
    this.#clearTimer(id);
    if (!this.#finish(id)) return;
    this.#enqueue({ kind: "lost", id, reason });
  }

  /** Mark a Lease terminal and drop it from the queue. True only the first time. */
  #finish(id: string): boolean {
    this.#clearTimer(id);
    if (!this.#seen.has(id) || this.#done.has(id)) return false;
    this.#done.add(id);
    const index = this.#results.findIndex(
      (result) => result.kind === "lease" && result.lease.id === id,
    );
    if (index !== -1) this.#results.splice(index, 1);
    return true;
  }

  #clearTimer(id: string): void {
    const handle = this.#timers.get(id);
    if (handle === undefined) return;
    this.#timers.delete(id);
    this.#clock.clearTimeout(handle);
  }

  #clearTimers(): void {
    for (const handle of this.#timers.values()) this.#clock.clearTimeout(handle);
    this.#timers.clear();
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
    this.#clearTimers();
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

export {
  parseProbeEndpoint,
  probeLease,
  type LeaseProbeResult,
  type LeaseProbeTarget,
  type ProbeDial,
  type ProbeEndpoint,
} from "./probe.ts";
