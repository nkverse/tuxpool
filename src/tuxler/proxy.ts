/**
 * Outbound proxy support for the runner's direct Tuxler sockets.
 *
 * Tuxler meters and classifies by client egress IP, so when a datacenter egress
 * (such as a GitHub-hosted runner) is refused as hosting, the runner can dial its
 * direct Tuxler connections through a proxy and be seen as that proxy's IP
 * instead. Only direct sockets are wrapped; a child session's control path is
 * already tunneled through its parent exit, and the runner's Pool/relay traffic
 * stays direct.
 *
 * Two URL dialects are supported:
 *   socks5://[user:pass@]host:port   (remote DNS: the host name goes to the proxy)
 *   http://[user:pass@]host:port     (HTTP CONNECT to the target authority)
 *
 * Credentials never appear in labels or error messages.
 */
import net from "node:net";

export type ProxyProtocol = "socks5" | "http";

export interface ProxyConfig {
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string;
  password?: string;
}

export interface ProxyTarget {
  host: string;
  port: number;
}

/** A malformed proxy URL, named so a script fails before opening any socket. */
export class ProxyConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProxyConfigError";
  }
}

const MAX_HTTP_HEADER_BYTES = 16 * 1024;
const SOCKS5_REPLY_TEXT: Record<number, string> = {
  1: "general failure",
  2: "connection not allowed by ruleset",
  3: "network unreachable",
  4: "host unreachable",
  5: "connection refused",
  6: "TTL expired",
  7: "command not supported",
  8: "address type not supported",
};

function decodeCredential(value: string, field: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ProxyConfigError(`proxy URL has a malformed ${field}`);
  }
}

/** Parse `socks5://`, `socks5h://` or `http://` into a proxy config. */
export function parseProxyUrl(raw: string): ProxyConfig {
  const trimmed = raw.trim();
  if (trimmed === "") throw new ProxyConfigError("proxy URL is empty");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new ProxyConfigError("proxy URL is malformed");
  }

  const scheme = url.protocol.toLowerCase();
  const protocol: ProxyProtocol =
    scheme === "socks5:" || scheme === "socks5h:"
      ? "socks5"
      : scheme === "http:"
        ? "http"
        : (() => {
            throw new ProxyConfigError(
              `unsupported proxy scheme ${url.protocol}; use socks5:// or http://`,
            );
          })();

  if (url.pathname !== "" && url.pathname !== "/") {
    throw new ProxyConfigError("proxy URL must not carry a path");
  }
  if (url.search !== "" || url.hash !== "") {
    throw new ProxyConfigError("proxy URL must not carry a query or fragment");
  }

  const rawHost = url.hostname;
  const host =
    rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
  if (host === "") throw new ProxyConfigError("proxy URL has no host");

  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new ProxyConfigError("proxy URL needs a port from 1 to 65535");
  }

  const hasCredentials = url.username !== "" || url.password !== "";
  const username = hasCredentials ? decodeCredential(url.username, "username") : undefined;
  const password = hasCredentials ? decodeCredential(url.password, "password") : undefined;
  return {
    protocol,
    host,
    port,
    ...(username === undefined ? {} : { username }),
    ...(password === undefined ? {} : { password }),
  };
}

/** Read `TUXLER_PROXY`; blank or unset means no proxy, malformed throws. */
export function readProxyEnv(raw: string | undefined): ProxyConfig | undefined {
  const value = raw?.trim() ?? "";
  return value === "" ? undefined : parseProxyUrl(value);
}

/** Safe for logs: protocol and endpoint only, never the credentials. */
export function formatProxyLabel(proxy: ProxyConfig): string {
  const host = net.isIPv6(proxy.host) ? `[${proxy.host}]` : proxy.host;
  return `${proxy.protocol}://${host}:${proxy.port}`;
}

/** Credential-free identity used by Pool memory and deduplication: `protocol:host:port`. */
export function formatProxyKey(proxy: Pick<ProxyConfig, "protocol" | "host" | "port">): string {
  return `${proxy.protocol}:${proxy.host}:${proxy.port}`;
}

/** Full URL including credentials, for passing to a child process or env. */
export function formatProxyUrl(proxy: ProxyConfig): string {
  if (proxy.username === undefined && proxy.password === undefined) {
    return formatProxyLabel(proxy);
  }
  const host = net.isIPv6(proxy.host) ? `[${proxy.host}]` : proxy.host;
  const user = encodeURIComponent(proxy.username ?? "");
  const pass = encodeURIComponent(proxy.password ?? "");
  return `${proxy.protocol}://${user}:${pass}@${host}:${proxy.port}`;
}

function connectTcp(
  host: string,
  port: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<net.Socket> {
  if (signal?.aborted) {
    return Promise.reject(new Error("connect aborted"));
  }
  const socket = net.connect({ host, port });
  socket.setNoDelay(true);
  socket.setKeepAlive(true, 15_000);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      socket.off("connect", onConnect);
      socket.off("error", onError);
      if (error !== undefined) {
        socket.destroy();
        reject(error);
      } else {
        resolve(socket);
      }
    };
    const onConnect = (): void => finish();
    const onError = (error: Error): void => finish(error);
    const onAbort = (): void => finish(new Error("connect aborted"));
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(
      () => finish(new Error(`connect to ${host}:${port} timed out`)),
      Math.max(1, timeoutMs),
    );
    socket.once("connect", onConnect);
    socket.once("error", onError);
  });
}

/**
 * Handshake reader in paused/readable mode. It reads only the bytes the
 * handshake needs, so any bytes past the handshake stay in the socket's own
 * readable buffer and reach the caller untouched once it attaches a data
 * listener or pipes the socket. The socket is never put into flowing mode here,
 * so returning it matches a freshly connected socket.
 */
class HandshakeStream {
  private error: Error | null = null;
  private ended = false;
  private wake: (() => void) | null = null;

  private readonly onReadable = (): void => {
    this.signal();
  };
  private readonly onError = (error: Error): void => {
    this.error = error;
    this.signal();
  };
  private readonly onEnd = (): void => {
    this.ended = true;
    this.signal();
  };

  constructor(private readonly socket: net.Socket) {
    socket.on("readable", this.onReadable);
    socket.on("error", this.onError);
    socket.on("end", this.onEnd);
    socket.on("close", this.onEnd);
  }

  private signal(): void {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }

  private waitForReadable(deadline: number, label: string): Promise<void> {
    if (this.error !== null) return Promise.reject(this.error);
    if (this.ended) return Promise.resolve();
    const remaining = deadline - Date.now();
    if (remaining <= 0) return Promise.reject(new Error(`${label} timed out`));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.wake = null;
        reject(new Error(`${label} timed out`));
      }, remaining);
      this.wake = (): void => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  async readExact(count: number, label: string, deadline: number): Promise<Buffer> {
    for (;;) {
      if (this.error !== null) throw this.error;
      const chunk = this.socket.read(count);
      if (chunk !== null) {
        const out = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        if (out.length === count) return out;
        // Node only returns a short read at end-of-stream; treat it as closed.
        throw new Error(`proxy closed the connection during ${label}`);
      }
      if (this.ended || this.socket.readableEnded) {
        throw new Error(`proxy closed the connection during ${label}`);
      }
      await this.waitForReadable(deadline, label);
    }
  }

  async readUntil(
    delimiter: Buffer,
    label: string,
    deadline: number,
    maxBytes = MAX_HTTP_HEADER_BYTES,
  ): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      if (this.error !== null) throw this.error;
      for (;;) {
        const byte = this.socket.read(1);
        if (byte === null) break;
        chunks.push(Buffer.isBuffer(byte) ? byte : Buffer.from(byte as string));
        total += 1;
        if (total > maxBytes) {
          throw new Error(`${label} response exceeded ${maxBytes} bytes`);
        }
        if (total >= delimiter.length) {
          const all = Buffer.concat(chunks);
          if (all.subarray(total - delimiter.length).equals(delimiter)) return all;
        }
      }
      if (this.ended || this.socket.readableEnded) {
        throw new Error(`proxy closed the connection during ${label}`);
      }
      await this.waitForReadable(deadline, label);
    }
  }

  /** Leave the socket in its normal paused state with any extra bytes buffered. */
  finish(): void {
    this.detach();
  }

  detach(): void {
    this.socket.off("readable", this.onReadable);
    this.socket.off("error", this.onError);
    this.socket.off("end", this.onEnd);
    this.socket.off("close", this.onEnd);
  }
}

function socks5Target(host: string): Buffer {
  if (net.isIPv4(host)) {
    return Buffer.from([0x01, ...host.split(".").map((part) => Number(part))]);
  }
  if (net.isIPv6(host)) {
    throw new Error("SOCKS5 IPv6 targets are not supported");
  }
  const name = Buffer.from(host, "utf8");
  if (name.length === 0 || name.length > 255) {
    throw new Error("SOCKS5 target host name is empty or longer than 255 bytes");
  }
  return Buffer.concat([Buffer.from([0x03, name.length]), name]);
}

async function socks5Handshake(
  socket: net.Socket,
  stream: HandshakeStream,
  proxy: ProxyConfig,
  target: ProxyTarget,
  deadline: number,
): Promise<void> {
  const hasCredentials = proxy.username !== undefined || proxy.password !== undefined;
  socket.write(hasCredentials ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
  const greeting = await stream.readExact(2, "SOCKS5 method choice", deadline);
  if (greeting[0] !== 0x05) {
    throw new Error(`unexpected SOCKS5 version ${greeting[0] ?? "none"}`);
  }
  const method = greeting[1];
  if (method === 0x02) {
    if (!hasCredentials) {
      throw new Error("SOCKS5 proxy requires username/password, but the URL has none");
    }
    const user = Buffer.from(proxy.username ?? "", "utf8");
    const pass = Buffer.from(proxy.password ?? "", "utf8");
    if (user.length > 255 || pass.length > 255) {
      throw new Error("SOCKS5 credentials are longer than 255 bytes");
    }
    socket.write(
      Buffer.concat([
        Buffer.from([0x01, user.length]),
        user,
        Buffer.from([pass.length]),
        pass,
      ]),
    );
    const auth = await stream.readExact(2, "SOCKS5 authentication", deadline);
    if (auth[0] !== 0x01 || auth[1] !== 0x00) {
      throw new Error(`SOCKS5 authentication failed (status ${auth[1] ?? "none"})`);
    }
  } else if (method === 0xff) {
    throw new Error("SOCKS5 proxy accepted none of the offered authentication methods");
  } else if (method !== 0x00) {
    throw new Error(`SOCKS5 proxy chose an unsupported authentication method ${method}`);
  }

  const port = Buffer.alloc(2);
  port.writeUInt16BE(target.port);
  socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), socks5Target(target.host), port]));
  const reply = await stream.readExact(4, "SOCKS5 CONNECT reply", deadline);
  if (reply[0] !== 0x05) {
    throw new Error(`unexpected SOCKS5 reply version ${reply[0] ?? "none"}`);
  }
  if (reply[1] !== 0x00) {
    const code = reply[1] ?? 0;
    throw new Error(`SOCKS5 CONNECT refused: ${SOCKS5_REPLY_TEXT[code] ?? `code ${code}`}`);
  }
  const atyp = reply[3];
  if (atyp === 0x01) {
    await stream.readExact(4 + 2, "SOCKS5 CONNECT bound address", deadline);
  } else if (atyp === 0x04) {
    await stream.readExact(16 + 2, "SOCKS5 CONNECT bound address", deadline);
  } else if (atyp === 0x03) {
    const length = (await stream.readExact(1, "SOCKS5 CONNECT bound name", deadline))[0] ?? 0;
    await stream.readExact(length + 2, "SOCKS5 CONNECT bound address", deadline);
  } else {
    throw new Error(`SOCKS5 CONNECT reply used unknown address type ${atyp ?? "none"}`);
  }
}

async function httpConnectHandshake(
  socket: net.Socket,
  stream: HandshakeStream,
  proxy: ProxyConfig,
  target: ProxyTarget,
  deadline: number,
): Promise<void> {
  const host = net.isIPv6(target.host) ? `[${target.host}]` : target.host;
  const authority = `${host}:${target.port}`;
  let request = `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n`;
  if (proxy.username !== undefined || proxy.password !== undefined) {
    const token = Buffer.from(`${proxy.username ?? ""}:${proxy.password ?? ""}`, "utf8").toString(
      "base64",
    );
    request += `Proxy-Authorization: Basic ${token}\r\n`;
  }
  request += "\r\n";
  socket.write(Buffer.from(request, "latin1"));
  const raw = await stream.readUntil(
    Buffer.from("\r\n\r\n", "latin1"),
    "HTTP CONNECT response",
    deadline,
    MAX_HTTP_HEADER_BYTES,
  );
  const statusLine = raw.toString("latin1").split("\r\n", 1)[0] ?? "";
  const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/.exec(statusLine);
  if (match === null) {
    throw new Error("malformed HTTP proxy CONNECT response");
  }
  const status = Number(match[1]);
  if (status < 200 || status >= 300) {
    throw new Error(`HTTP proxy CONNECT refused with status ${status}`);
  }
}

const PROXY_CONNECT_TIMEOUT_MS = 15_000;

/**
 * Connect to `target` through `proxy` and resolve once the tunnel is open.
 * `timeoutMs` covers the TCP connect and the proxy handshake together; the
 * returned socket is ready for application bytes.
 */
export async function connectViaProxy(
  proxy: ProxyConfig,
  target: ProxyTarget,
  timeoutMs = PROXY_CONNECT_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<net.Socket> {
  const deadline = Date.now() + Math.max(1, timeoutMs);
  const socket = await connectTcp(
    proxy.host,
    proxy.port,
    deadline - Date.now(),
    signal,
  );
  const stream = new HandshakeStream(socket);
  const onAbort = (): void => {
    socket.destroy(new Error("connect aborted"));
  };
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (proxy.protocol === "socks5") {
      await socks5Handshake(socket, stream, proxy, target, deadline);
    } else {
      await httpConnectHandshake(socket, stream, proxy, target, deadline);
    }
    stream.finish();
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 15_000);
    return socket;
  } catch (error) {
    stream.detach();
    socket.destroy();
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `proxy ${formatProxyLabel(proxy)} CONNECT ${target.host}:${target.port} failed: ${reason}`,
    );
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}
