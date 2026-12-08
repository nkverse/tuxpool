/**
 * The live proof: one Lease, one request through its Exit, one evidence line.
 *
 *   npm run live:proof
 *
 * The command joins the Pool feed as a consumer, waits a bounded time for one
 * Lease, opens that Lease's Gateway as a SOCKS5 client with the Lease's own
 * username and password, sends an HTTP GET to the echo endpoint (default
 * `http://ipwho.is/`), and prints:
 *
 *   live-proof lease=... slot=... exit=... gateway=host:port observed=... echo=...
 *
 * then releases the Lease. The pass condition is the echo naming the Lease's
 * Exit address: a healthy relay is not proof that the Exit serves.
 *
 * The consumer token arrives only from the environment. It is never printed,
 * never placed on a command line and never written to a file, and no failure
 * path echoes it. Exit codes separate "the Pool had nothing to lease" from
 * "the probe failed":
 *
 *   0  pass
 *   2  cannot start (configuration or the Pool feed)
 *   3  no supply (no Lease within the wait)
 *   4  wrong username (the Gateway refused the Lease username)
 *   5  wrong password (the Gateway refused the signed token)
 *   6  refused CONNECT (the Gateway did not grant the echo destination)
 *   7  probe failed (echo unreachable, HTTP error, bad body, address mismatch)
 *   130 interrupted (SIGINT)
 */
import net from "node:net";
import { pathToFileURL } from "node:url";
import {
  connectLeaseClient,
  type LeaseClientOptions,
  type LeaseNextResult,
} from "@tuxpool/lease-client";
import { parseProbeEndpoint, type ProbeEndpoint } from "../src/tree.ts";

export const EXIT_OK = 0;
export const EXIT_CANNOT_START = 2;
export const EXIT_NO_SUPPLY = 3;
export const EXIT_WRONG_USERNAME = 4;
export const EXIT_WRONG_PASSWORD = 5;
export const EXIT_CONNECT_REFUSED = 6;
export const EXIT_PROBE_FAILED = 7;
export const EXIT_INTERRUPTED = 130;

const DEFAULT_ECHO_URL = "http://ipwho.is/";
const DEFAULT_SUPPLY_TIMEOUT_MS = 20_000;
const DEFAULT_PROBE_TIMEOUT_MS = 20_000;

/** A release is a queued WebSocket send; one turn lets it leave before close. */
const RELEASE_FLUSH_MS = 25;

/** The credential fields the proof needs from a Lease. */
export interface ProbeLease {
  id: string;
  slot: string;
  exitIp: string;
  gateway: { host: string; port: number };
  username: string;
  password: string;
}

/** The slice of the lease feed the proof drives, so a test can stand one up. */
export interface LeaseFeed {
  next(timeoutMs?: number): Promise<LeaseNextResult>;
  release(id: string): void;
  close(): void;
}

export type ConnectFeed = (options: LeaseClientOptions) => Promise<LeaseFeed>;

export interface LiveProofOptions {
  env?: Record<string, string | undefined>;
  connectFeed?: ConnectFeed;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  signal?: AbortSignal;
}

/** The stable line a live-proof ticket pastes into its comment. */
export function formatEvidence(
  lease: ProbeLease,
  observedIp: string,
  echo: ProbeEndpoint,
): string {
  return (
    `live-proof lease=${lease.id} slot=${lease.slot} exit=${lease.exitIp}` +
    ` gateway=${lease.gateway.host}:${lease.gateway.port}` +
    ` observed=${observedIp} echo=http://${echo.host}:${echo.port}${echo.path}`
  );
}

class Interrupted extends Error {
  override name = "Interrupted";
}

class ProbeTimeout extends Error {
  override name = "ProbeTimeout";
}

type ProbeVerdict =
  | { kind: "ok"; observedIp: string }
  | { kind: "wrong-username"; username: string }
  | { kind: "wrong-password" }
  | { kind: "connect-refused"; host: string; port: number; code: number }
  | { kind: "failed"; detail: string }
  | { kind: "interrupted" };

/**
 * One socket attempt. `authenticated` is the stop-after-auth mode used to tell
 * a wrong username from a wrong password: retrying the Lease id without a
 * CONNECT proves the id still authenticates.
 */
type SocksAttempt =
  | { kind: "authenticated" }
  | { kind: "ok"; observedIp: string }
  | { kind: "auth-rejected" }
  | { kind: "connect-refused"; host: string; port: number; code: number }
  | { kind: "failed"; detail: string }
  | { kind: "interrupted" };

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A duration from the environment; an unusable value keeps the default. */
function readMs(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(new Interrupted());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Interrupted());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/* --- the SOCKS5 client ---------------------------------------------------- */

const METHOD_USERNAME_PASSWORD = 0x02;
const AUTH_SUCCEEDED = 0x00;
const REPLY_GRANTED = 0x00;

const REPLY_TEXT: Record<number, string> = {
  0x01: "general failure",
  0x02: "not allowed",
  0x03: "network unreachable",
  0x04: "host unreachable",
  0x05: "connection refused",
  0x06: "TTL expired",
  0x07: "command not supported",
  0x08: "address type not supported",
};

/** Buffers socket bytes so a SOCKS reply and the start of the body can share one read. */
class SocketBuffer {
  #buffer = Buffer.alloc(0);
  #ended = false;
  #failure: Error | null = null;
  #wake: (() => void) | null = null;

  constructor(socket: net.Socket) {
    socket.on("data", (chunk: Buffer) => {
      this.#buffer = Buffer.concat([this.#buffer, chunk]);
      this.#signal();
    });
    socket.on("end", () => {
      this.#ended = true;
      this.#signal();
    });
    socket.on("close", () => {
      this.#ended = true;
      this.#signal();
    });
    socket.on("error", (error) => {
      this.#failure = error;
      this.#signal();
    });
  }

  #signal(): void {
    const wake = this.#wake;
    this.#wake = null;
    wake?.();
  }

  #park(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.#wake = resolve;
    });
  }

  async take(size: number): Promise<Buffer> {
    while (this.#buffer.length < size) {
      if (this.#failure !== null) throw this.#failure;
      if (this.#ended) {
        throw new Error(`the Gateway closed after ${this.#buffer.length} of ${size} bytes`);
      }
      await this.#park();
    }
    const taken = this.#buffer.subarray(0, size);
    this.#buffer = this.#buffer.subarray(size);
    return taken;
  }

  /** Everything up to the close, which `Connection: close` makes the whole response. */
  async rest(limit = 1_048_576): Promise<Buffer> {
    while (!this.#ended && this.#failure === null && this.#buffer.length < limit) {
      await this.#park();
    }
    if (this.#failure !== null) throw this.#failure;
    const taken = this.#buffer;
    this.#buffer = Buffer.alloc(0);
    return taken;
  }

  /** The bytes through `marker`, so the header block ends the read, not the close. */
  async takeUntil(marker: Buffer, limit = 1_048_576): Promise<Buffer> {
    let index = this.#buffer.indexOf(marker);
    while (index === -1) {
      if (this.#failure !== null) throw this.#failure;
      if (this.#ended) throw new Error("the endpoint closed before its HTTP headers ended");
      if (this.#buffer.length >= limit) throw new Error("the HTTP headers exceeded the limit");
      await this.#park();
      index = this.#buffer.indexOf(marker);
    }
    const end = index + marker.length;
    const taken = this.#buffer.subarray(0, end);
    this.#buffer = this.#buffer.subarray(end);
    return taken;
  }

  /** A chunked body ends at its zero chunk, so a keep-alive socket is not waited on. */
  async takeChunked(limit = 1_048_576): Promise<Buffer> {
    while (!this.#chunkedComplete()) {
      if (this.#failure !== null) throw this.#failure;
      if (this.#ended) break;
      if (this.#buffer.length >= limit) throw new Error("the HTTP body exceeded the limit");
      await this.#park();
    }
    const taken = this.#buffer;
    this.#buffer = Buffer.alloc(0);
    return taken;
  }

  #chunkedComplete(): boolean {
    let index = 0;
    for (;;) {
      const lineEnd = this.#buffer.indexOf("\r\n", index);
      if (lineEnd === -1) return false;
      const size = Number.parseInt(
        this.#buffer.subarray(index, lineEnd).toString("latin1").split(";")[0]!.trim(),
        16,
      );
      if (!Number.isInteger(size)) return false;
      index = lineEnd + 2;
      if (size === 0) return this.#buffer.length >= index + 2;
      if (this.#buffer.length < index + size + 2) return false;
      index += size + 2;
    }
  }
}

interface AttemptOptions {
  username: string;
  timeoutMs: number;
  signal: AbortSignal | undefined;
  stopAfterAuth: boolean;
}

async function socksAttempt(
  lease: ProbeLease,
  echo: ProbeEndpoint,
  options: AttemptOptions,
): Promise<SocksAttempt> {
  if (isAborted(options.signal)) return { kind: "interrupted" };
  const socket = net.connect({ host: lease.gateway.host, port: lease.gateway.port });
  socket.setNoDelay(true);
  const onAbort = (): void => {
    socket.destroy(new Interrupted());
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  socket.setTimeout(options.timeoutMs, () => {
    socket.destroy(new ProbeTimeout(`no answer within ${options.timeoutMs} ms`));
  });

  const reader = new SocketBuffer(socket);
  try {
    await onceConnected(socket, options.timeoutMs, options.signal);

    socket.write(Buffer.from([0x05, 0x01, METHOD_USERNAME_PASSWORD]));
    const greeting = await reader.take(2);
    if (greeting[0] !== 0x05) {
      return { kind: "failed", detail: "the Gateway did not answer as SOCKS5" };
    }
    if (greeting[1] !== METHOD_USERNAME_PASSWORD) {
      return {
        kind: "failed",
        detail: "the Gateway did not offer username/password authentication",
      };
    }

    const username = Buffer.from(options.username, "latin1");
    const password = Buffer.from(lease.password, "latin1");
    if (username.length > 255 || password.length > 255) {
      return { kind: "failed", detail: "the Lease credential exceeds the SOCKS5 field limit" };
    }
    socket.write(
      Buffer.concat([
        Buffer.from([0x01, username.length]),
        username,
        Buffer.from([password.length]),
        password,
      ]),
    );
    const auth = await reader.take(2);
    if (auth[0] !== 0x01) {
      return { kind: "failed", detail: "the Gateway answered the credentials with a bad version" };
    }
    if (auth[1] !== AUTH_SUCCEEDED) return { kind: "auth-rejected" };
    if (options.stopAfterAuth) return { kind: "authenticated" };

    const host = Buffer.from(echo.host, "latin1");
    if (host.length === 0 || host.length > 255) {
      return { kind: "failed", detail: "the echo host does not fit a SOCKS5 domain name" };
    }
    socket.write(
      Buffer.concat([
        Buffer.from([0x05, 0x01, 0x00, 0x03, host.length]),
        host,
        Buffer.from([(echo.port >> 8) & 0xff, echo.port & 0xff]),
      ]),
    );

    const head = await reader.take(4);
    if (head[0] !== 0x05) {
      return { kind: "failed", detail: "the Gateway answered CONNECT with a bad version" };
    }
    const code = head[1]!;
    const addressType = head[3]!;
    if (addressType === 0x01) {
      await reader.take(6);
    } else if (addressType === 0x04) {
      await reader.take(18);
    } else if (addressType === 0x03) {
      const length = (await reader.take(1))[0]!;
      await reader.take(length + 2);
    } else {
      return { kind: "failed", detail: `the Gateway sent address type 0x${addressType.toString(16)}` };
    }
    if (code !== REPLY_GRANTED) {
      return { kind: "connect-refused", host: echo.host, port: echo.port, code };
    }

    const hostHeader = echo.port === 80 ? echo.host : `${echo.host}:${echo.port}`;
    socket.write(
      `GET ${echo.path} HTTP/1.1\r\n` +
        `Host: ${hostHeader}\r\n` +
        "Accept: application/json\r\n" +
        "Connection: close\r\n\r\n",
    );

    const headerBlock = await reader.takeUntil(Buffer.from("\r\n\r\n"));
    const headerText = headerBlock.subarray(0, headerBlock.length - 4).toString("latin1");
    const status = /^HTTP\/\d(?:\.\d)? (\d{3})/.exec(headerText);
    if (status === null) {
      return { kind: "failed", detail: "the echo response had no HTTP status" };
    }
    if (status[1] !== "200") {
      return { kind: "failed", detail: `the echo endpoint answered HTTP ${status[1]}` };
    }

    let bodyBytes: Buffer;
    const lengthHeader = /content-length:\s*(\d+)/i.exec(headerText);
    if (lengthHeader !== null) {
      bodyBytes = await reader.take(Number(lengthHeader[1]));
    } else if (/transfer-encoding:\s*chunked/i.test(headerText)) {
      bodyBytes = decodeChunked(await reader.takeChunked());
    } else {
      bodyBytes = await reader.rest();
    }
    let body: unknown;
    try {
      body = JSON.parse(bodyBytes.toString("utf8")) as unknown;
    } catch {
      return { kind: "failed", detail: "the echo body was not JSON" };
    }
    const observedIp =
      body !== null && typeof body === "object"
        ? (body as { ip?: unknown }).ip
        : undefined;
    if (typeof observedIp !== "string" || observedIp === "") {
      return { kind: "failed", detail: "the echo body carried no ip" };
    }
    return { kind: "ok", observedIp };
  } catch (error) {
    if (isAborted(options.signal) || error instanceof Interrupted) {
      return { kind: "interrupted" };
    }
    return { kind: "failed", detail: describe(error) };
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    socket.setTimeout(0);
    socket.destroy();
  }
}

/** Resolve on connect, reject on the socket's own timeout or an abort. */
function onceConnected(
  socket: net.Socket,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new ProbeTimeout(`the Gateway did not accept a connection within ${timeoutMs} ms`));
    }, timeoutMs);
    const onConnect = (): void => {
      cleanup();
      resolve();
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const onAbort = (): void => {
      cleanup();
      reject(new Interrupted());
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      socket.off("connect", onConnect);
      socket.off("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };
    socket.once("connect", onConnect);
    socket.once("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** A `Transfer-Encoding: chunked` body, decoded without a dependency. */
function decodeChunked(raw: Buffer): Buffer {
  const parts: Buffer[] = [];
  let index = 0;
  while (index < raw.length) {
    const lineEnd = raw.indexOf("\r\n", index);
    if (lineEnd === -1) break;
    const size = Number.parseInt(
      raw.subarray(index, lineEnd).toString("latin1").split(";")[0]!.trim(),
      16,
    );
    if (!Number.isInteger(size) || size <= 0) break;
    const start = lineEnd + 2;
    parts.push(raw.subarray(start, Math.min(start + size, raw.length)));
    index = start + size + 2;
  }
  return Buffer.concat(parts);
}

/* --- the proof ------------------------------------------------------------ */

async function probeLease(
  lease: ProbeLease,
  echo: ProbeEndpoint,
  options: { timeoutMs: number; signal: AbortSignal | undefined },
): Promise<ProbeVerdict> {
  const first = await socksAttempt(lease, echo, {
    username: lease.username,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    stopAfterAuth: false,
  });

  if (first.kind === "ok") return { kind: "ok", observedIp: first.observedIp };
  if (first.kind === "interrupted") return { kind: "interrupted" };
  if (first.kind === "connect-refused") {
    return {
      kind: "connect-refused",
      host: first.host,
      port: first.port,
      code: first.code,
    };
  }
  if (first.kind === "failed") return { kind: "failed", detail: first.detail };
  if (first.kind === "authenticated") {
    return { kind: "failed", detail: "the Gateway authenticated but the probe stopped early" };
  }

  // The Gateway refused the credential. Under the Lease contract the username is
  // the Lease id, so a username that is not the id is testable on its own: if
  // the id still authenticates, the username was the failure.
  if (lease.username !== lease.id) {
    const retry = await socksAttempt(lease, echo, {
      username: lease.id,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      stopAfterAuth: true,
    });
    if (retry.kind === "authenticated") {
      return { kind: "wrong-username", username: lease.username };
    }
    if (retry.kind === "interrupted") return { kind: "interrupted" };
    if (retry.kind === "failed") return { kind: "failed", detail: retry.detail };
  }
  return { kind: "wrong-password" };
}

function replyLabel(code: number): string {
  const text = REPLY_TEXT[code] ?? "unknown reply";
  return `0x${code.toString(16).padStart(2, "0")} ${text}`;
}

async function runProof(options: LiveProofOptions): Promise<number> {
  const env = options.env ?? process.env;
  const out = options.stdout ?? ((line: string) => console.log(line));
  const err = options.stderr ?? ((line: string) => console.error(line));
  const signal = options.signal;

  const url = env.TUXPOOL_POOL_URL ?? "";
  const token = env.TUXPOOL_POOL_TOKEN ?? "";
  if (url === "" || token === "") {
    err("cannot-start: set TUXPOOL_POOL_URL and TUXPOOL_POOL_TOKEN in the environment");
    return EXIT_CANNOT_START;
  }
  const echo = parseProbeEndpoint(env.EXIT_PROBE_URL ?? DEFAULT_ECHO_URL);
  if (echo === null) {
    err("cannot-start: EXIT_PROBE_URL must be an http:// URL; https:// needs a TLS client");
    return EXIT_CANNOT_START;
  }
  const supplyTimeout = readMs(env.TUXPOOL_SUPPLY_TIMEOUT_MS, DEFAULT_SUPPLY_TIMEOUT_MS);
  const probeTimeout = readMs(env.TUXPOOL_PROBE_TIMEOUT_MS, DEFAULT_PROBE_TIMEOUT_MS);

  const connectFeed: ConnectFeed =
    options.connectFeed ?? ((config) => connectLeaseClient(config));

  let feed: LeaseFeed | null = null;
  let lease: ProbeLease | null = null;
  try {
    try {
      feed = await raceAbort(connectFeed({ url, token, parallel: 1 }), signal);
      const next = await raceAbort(feed.next(supplyTimeout), signal);
      if (next.kind === "timeout") {
        err(`no-supply: the Pool sent no Lease within ${supplyTimeout} ms`);
        return EXIT_NO_SUPPLY;
      }
      if (next.kind === "lost") {
        err(`no-supply: the feed lost ${next.id} (${next.reason}) before one was held`);
        return EXIT_NO_SUPPLY;
      }
      lease = next.lease;
    } catch (error) {
      if (error instanceof Interrupted || isAborted(signal)) {
        err("interrupted: SIGINT before the proof finished");
        return EXIT_INTERRUPTED;
      }
      err(`cannot-start: the Pool feed could not be opened: ${describe(error)}`);
      return EXIT_CANNOT_START;
    }

    const verdict = await probeLease(lease, echo, { timeoutMs: probeTimeout, signal });
    switch (verdict.kind) {
      case "ok": {
        out(formatEvidence(lease, verdict.observedIp, echo));
        if (verdict.observedIp !== lease.exitIp) {
          err(
            `probe-failed: the echo returned ${verdict.observedIp}, ` +
              `not the Lease exit ${lease.exitIp}`,
          );
          return EXIT_PROBE_FAILED;
        }
        return EXIT_OK;
      }
      case "wrong-username": {
        err(
          `wrong-username: the Gateway refused username ${JSON.stringify(verdict.username)}; ` +
            `the Lease id ${JSON.stringify(lease.id)} authenticates, ` +
            "so the Lease username must equal its id",
        );
        return EXIT_WRONG_USERNAME;
      }
      case "wrong-password": {
        err("wrong-password: the Gateway refused the Lease password (the signed token)");
        return EXIT_WRONG_PASSWORD;
      }
      case "connect-refused": {
        err(
          `connect-refused: the Gateway refused CONNECT ${verdict.host}:${verdict.port} ` +
            `(SOCKS reply ${replyLabel(verdict.code)})`,
        );
        return EXIT_CONNECT_REFUSED;
      }
      case "interrupted": {
        err("interrupted: SIGINT before the proof finished");
        return EXIT_INTERRUPTED;
      }
      case "failed": {
        err(`probe-failed: ${verdict.detail}`);
        return EXIT_PROBE_FAILED;
      }
      default: {
        const unexpected: never = verdict;
        err(`probe-failed: unexpected verdict ${JSON.stringify(unexpected)}`);
        return EXIT_PROBE_FAILED;
      }
    }
  } finally {
    if (feed !== null) {
      if (lease !== null) {
        feed.release(lease.id);
        await delay(RELEASE_FLUSH_MS);
      }
      feed.close();
    }
  }
}

/**
 * The command. `signal` is injected by tests; when it is absent the process's
 * own SIGINT is wired to an abort so the Lease is released before exit.
 */
export async function main(options: LiveProofOptions = {}): Promise<number> {
  if (options.signal !== undefined) return runProof(options);

  const controller = new AbortController();
  const onSigint = (): void => controller.abort();
  process.once("SIGINT", onSigint);
  try {
    return await runProof({ ...options, signal: controller.signal });
  } finally {
    process.removeListener("SIGINT", onSigint);
  }
}

function isEntrypoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && pathToFileURL(entry).href === import.meta.url;
}

if (isEntrypoint()) {
  process.exitCode = await main();
}
