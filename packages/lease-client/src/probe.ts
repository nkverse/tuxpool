/**
 * One Lease's health, proved through the Exit it names.
 *
 * The probe opens the Lease's Gateway as a SOCKS5 client with the Lease's own
 * username and password, sends an HTTP GET to an echo endpoint and passes only
 * when the echoed address is the Lease's `exitIp`. A relay that answers is not
 * proof that the Exit serves; the echoed address is.
 *
 * The endpoint is plain `http:` because the tunnel is raw TCP. `https:` would
 * need a TLS client layered over it, so it is refused rather than silently
 * treated as an origin request.
 *
 * This module imports nothing from the tuxpool repository: `cpaa` vendors this
 * source and compiles it without tuxpool's path aliases.
 */
import net from "node:net";

/** The default echo endpoint; it answers with the address it observed. */
const DEFAULT_PROBE_ENDPOINT = "http://ipwho.is/";

/** The default bound for the whole probe, handshake and echo included. */
const DEFAULT_PROBE_TIMEOUT_MS = 20_000;

/** A parsed echo endpoint. Only `http:` is supported. */
export interface ProbeEndpoint {
  host: string;
  port: number;
  path: string;
}

/**
 * Parse an echo URL. Only plain `http:` is supported: the tunnel is raw TCP, so
 * `https:` would need a TLS client layered over it, which the probe does not do.
 * It is exported so the live-proof harness validates an endpoint with the same
 * rule the probe applies, instead of a second parser that could drift.
 */
export function parseProbeEndpoint(raw: string): ProbeEndpoint | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || url.hostname === "") return null;
  return {
    host: url.hostname,
    port: url.port === "" ? 80 : Number(url.port),
    path: `${url.pathname === "" ? "/" : url.pathname}${url.search}`,
  };
}

/** The credential and address fields the probe needs from one Lease. */
export interface LeaseProbeTarget {
  /** The Lease id; a retry with this username separates a bad username from a bad token. */
  id: string;
  /** The address the echo must report for the probe to pass. */
  exitIp: string;
  gateway: { host: string; port: number };
  username: string;
  password: string;
}

export interface LeaseProbeOptions {
  /** Echo endpoint, e.g. `http://ipwho.is/`. Default `DEFAULT_PROBE_ENDPOINT`. */
  endpoint?: string;
  /** Bound for the whole probe. Default `DEFAULT_PROBE_TIMEOUT_MS`. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Why a probe did not pass; each maps to one consumer decision. */
export type LeaseProbeResult =
  | { ok: true; observedIp: string }
  | { ok: false; kind: "wrong-username"; username: string }
  | { ok: false; kind: "wrong-password" }
  | { ok: false; kind: "connect-refused"; host: string; port: number; code: number; detail: string }
  | { ok: false; kind: "mismatch"; observedIp: string; expectedIp: string }
  | { ok: false; kind: "expired"; expiresAt: number }
  | { ok: false; kind: "timeout"; detail: string }
  | { ok: false; kind: "interrupted" }
  | { ok: false; kind: "failed"; detail: string };

/** Opens the TCP connection a probe uses. Injectable so tests can watch it. */
export type ProbeDial = (target: { host: string; port: number }) => net.Socket;

const defaultDial: ProbeDial = ({ host, port }) => net.connect({ host, port });

const METHOD_USERNAME_PASSWORD = 0x02;
const AUTH_SUCCEEDED = 0x00;
const REPLY_GRANTED = 0x00;

class Interrupted extends Error {
  override name = "Interrupted";
}

class ProbeTimeout extends Error {
  override name = "ProbeTimeout";
}

/**
 * One socket attempt. `stopAfterAuth` is the stop-after-auth mode used to tell
 * a wrong username from a wrong token: retrying the Lease id without a CONNECT
 * proves the id still authenticates.
 */
type SocksAttempt =
  | { kind: "authenticated" }
  | { kind: "ok"; observedIp: string }
  | { kind: "auth-rejected" }
  | { kind: "connect-refused"; host: string; port: number; code: number; detail: string }
  | { kind: "timeout"; detail: string }
  | { kind: "failed"; detail: string }
  | { kind: "interrupted" };

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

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
  dial: ProbeDial;
}

async function socksAttempt(
  target: LeaseProbeTarget,
  echo: ProbeEndpoint,
  options: AttemptOptions,
): Promise<SocksAttempt> {
  if (isAborted(options.signal)) return { kind: "interrupted" };
  const socket = options.dial({ host: target.gateway.host, port: target.gateway.port });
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
    const password = Buffer.from(target.password, "latin1");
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
      return {
        kind: "failed",
        detail: `the Gateway sent address type 0x${addressType.toString(16)}`,
      };
    }
    if (code !== REPLY_GRANTED) {
      return {
        kind: "connect-refused",
        host: echo.host,
        port: echo.port,
        code,
        detail: `SOCKS reply 0x${code.toString(16).padStart(2, "0")}`,
      };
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
    if (error instanceof ProbeTimeout) return { kind: "timeout", detail: error.message };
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

/**
 * Probe one Lease. The result says what a consumer should do with it: insert it,
 * release it, or report a credential or transport failure.
 */
export async function probeLease(
  target: LeaseProbeTarget,
  options: LeaseProbeOptions = {},
  dial: ProbeDial = defaultDial,
): Promise<LeaseProbeResult> {
  if (isAborted(options.signal)) return { ok: false, kind: "interrupted" };

  const echo = parseProbeEndpoint(options.endpoint ?? DEFAULT_PROBE_ENDPOINT);
  if (echo === null) {
    return {
      ok: false,
      kind: "failed",
      detail: "the echo endpoint must be an http:// URL; https:// needs a TLS client",
    };
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

  const first = await socksAttempt(target, echo, {
    username: target.username,
    timeoutMs,
    signal: options.signal,
    stopAfterAuth: false,
    dial,
  });

  if (first.kind === "ok") {
    return first.observedIp === target.exitIp
      ? { ok: true, observedIp: first.observedIp }
      : {
          ok: false,
          kind: "mismatch",
          observedIp: first.observedIp,
          expectedIp: target.exitIp,
        };
  }
  if (first.kind === "interrupted") return { ok: false, kind: "interrupted" };
  if (first.kind === "timeout") return { ok: false, kind: "timeout", detail: first.detail };
  if (first.kind === "connect-refused") {
    return {
      ok: false,
      kind: "connect-refused",
      host: first.host,
      port: first.port,
      code: first.code,
      detail: first.detail,
    };
  }
  if (first.kind === "failed") return { ok: false, kind: "failed", detail: first.detail };
  if (first.kind === "authenticated") {
    return {
      ok: false,
      kind: "failed",
      detail: "the Gateway authenticated but the probe stopped early",
    };
  }

  // The Gateway refused the credential. Under the Lease contract the username is
  // the Lease id, so a username that is not the id is testable on its own: if
  // the id still authenticates, the username was the failure.
  if (target.username !== target.id) {
    const retry = await socksAttempt(target, echo, {
      username: target.id,
      timeoutMs,
      signal: options.signal,
      stopAfterAuth: true,
      dial,
    });
    if (retry.kind === "authenticated") {
      return { ok: false, kind: "wrong-username", username: target.username };
    }
    if (retry.kind === "interrupted") return { ok: false, kind: "interrupted" };
    if (retry.kind === "timeout") return { ok: false, kind: "timeout", detail: retry.detail };
    if (retry.kind === "failed") return { ok: false, kind: "failed", detail: retry.detail };
  }
  return { ok: false, kind: "wrong-password" };
}
