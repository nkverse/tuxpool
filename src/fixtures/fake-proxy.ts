/**
 * A loopback upstream proxy for SOCKS5 or HTTP CONNECT, optionally authenticated.
 *
 * Tests point Runner exit-fill candidates and the Slot Gateway at this server so
 * a qualified P2P Exit and a leased CONNECT traverse real proxy bytes without
 * touching the network. Credentials are checked, recorded and never logged.
 */
import net from "node:net";
import { once } from "node:events";

interface FakeProxyRequest {
  host: string;
  port: number;
}

interface FakeProxyAuth {
  username: string;
  password: string;
}

export interface FakeProxyOptions {
  protocol: "socks5" | "http";
  requireAuth?: FakeProxyAuth;
  /** Answer every CONNECT with a refusal instead of dialing upstream. */
  refuse?: boolean;
  /** Ignore the requested target and always dial this loopback destination. */
  forwardTo?: { host: string; port: number };
}

export interface FakeProxy {
  protocol: "socks5" | "http";
  port: number;
  requests: FakeProxyRequest[];
  auth: FakeProxyAuth[];
  authHeaders: Array<string | null>;
  connections: () => number;
  close: () => Promise<void>;
}

class SocketReader {
  private buffer = Buffer.alloc(0);
  private wake: (() => void) | null = null;
  private error: Error | null = null;
  private closed = false;

  private readonly onData = (chunk: Buffer): void => {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this.signal();
  };
  private readonly onError = (error: Error): void => {
    this.error = error;
    this.signal();
  };
  private readonly onClose = (): void => {
    this.closed = true;
    this.signal();
  };

  constructor(private readonly socket: net.Socket) {
    socket.on("data", this.onData);
    socket.on("error", this.onError);
    socket.on("close", this.onClose);
  }

  private signal(): void {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }

  private wait(deadline: number): Promise<void> {
    const left = deadline - Date.now();
    if (left <= 0) return Promise.reject(new Error("fake proxy reader timed out"));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.wake = null;
        reject(new Error("fake proxy reader timed out"));
      }, left);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  async exact(count: number, deadline = Date.now() + 3_000): Promise<Buffer> {
    for (;;) {
      if (this.error !== null) throw this.error;
      if (this.buffer.length >= count) {
        const out = Buffer.from(this.buffer.subarray(0, count));
        this.buffer = this.buffer.subarray(count);
        return out;
      }
      if (this.closed) throw new Error("fake proxy connection closed");
      await this.wait(deadline);
    }
  }

  async until(marker: Buffer, deadline = Date.now() + 3_000): Promise<Buffer> {
    for (;;) {
      if (this.error !== null) throw this.error;
      const index = this.buffer.indexOf(marker);
      if (index !== -1) {
        const end = index + marker.length;
        const out = Buffer.from(this.buffer.subarray(0, end));
        this.buffer = this.buffer.subarray(end);
        return out;
      }
      if (this.buffer.length > 16_384) throw new Error("fake proxy header too large");
      if (this.closed) throw new Error("fake proxy connection closed");
      await this.wait(deadline);
    }
  }

  detach(): Buffer {
    this.socket.off("data", this.onData);
    this.socket.off("error", this.onError);
    this.socket.off("close", this.onClose);
    const leftover = this.buffer;
    this.buffer = Buffer.alloc(0);
    return leftover;
  }
}

function pipeUpstream(
  socket: net.Socket,
  reader: SocketReader,
  destination: { host: string; port: number },
  sockets: Set<net.Socket>,
): void {
  const upstream = net.connect({ host: destination.host, port: destination.port });
  sockets.add(upstream);
  upstream.on("error", () => socket.destroy());
  upstream.on("close", () => {
    sockets.delete(upstream);
    socket.destroy();
  });
  socket.on("close", () => upstream.destroy());
  void once(upstream, "connect").then(
    () => {
      const leftover = reader.detach();
      if (leftover.length > 0) socket.unshift(leftover);
      socket.pipe(upstream);
      upstream.pipe(socket);
    },
    () => socket.destroy(),
  );
}

function closeServer(server: net.Server, sockets: Set<net.Socket>): Promise<void> {
  return new Promise<void>((resolve) => {
    for (const socket of sockets) socket.destroy();
    server.close(() => resolve());
  });
}

export async function startFakeProxy(options: FakeProxyOptions): Promise<FakeProxy> {
  const sockets = new Set<net.Socket>();
  const requests: FakeProxyRequest[] = [];
  const auth: FakeProxyAuth[] = [];
  const authHeaders: Array<string | null> = [];
  let connections = 0;

  const server = net.createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.setNoDelay(true);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    const reader = new SocketReader(socket);
    void (async () => {
      try {
        let destination: { host: string; port: number };
        if (options.protocol === "socks5") {
          const head = await reader.exact(2);
          if (head[0] !== 0x05) throw new Error("bad SOCKS5 version");
          const methods = await reader.exact(head[1]!);
          const method = options.requireAuth === undefined ? 0x00 : 0x02;
          if (!methods.includes(method)) {
            socket.write(Buffer.from([0x05, 0xff]));
            socket.end();
            return;
          }
          socket.write(Buffer.from([0x05, method]));
          if (method === 0x02) {
            const authHead = await reader.exact(2);
            const username = (await reader.exact(authHead[1]!)).toString("utf8");
            const passLength = (await reader.exact(1))[0] ?? 0;
            const password = (await reader.exact(passLength)).toString("utf8");
            auth.push({ username, password });
            const ok =
              authHead[0] === 0x01 &&
              username === options.requireAuth!.username &&
              password === options.requireAuth!.password;
            socket.write(Buffer.from([0x01, ok ? 0x00 : 0x01]));
            if (!ok) {
              socket.end();
              return;
            }
          }
          const request = await reader.exact(4);
          const atyp = request[3];
          let host: string;
          if (atyp === 0x01) {
            host = [...(await reader.exact(4))].join(".");
          } else if (atyp === 0x03) {
            const length = (await reader.exact(1))[0] ?? 0;
            host = (await reader.exact(length)).toString("utf8");
          } else {
            throw new Error(`unsupported SOCKS5 atyp ${atyp}`);
          }
          const port = (await reader.exact(2)).readUInt16BE(0);
          destination = { host, port };
          requests.push(destination);
          if (options.refuse === true) {
            socket.write(Buffer.from([0x05, 0x02, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            socket.end();
            return;
          }
          socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0x1f, 0x90]));
        } else {
          const header = (await reader.until(Buffer.from("\r\n\r\n"))).toString("latin1");
          const lines = header.split("\r\n");
          const match = /^CONNECT\s+(\S+):(\d+)\s+HTTP\//i.exec(lines[0] ?? "");
          if (match === null) {
            socket.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
            return;
          }
          const headers = new Map<string, string>();
          for (const line of lines.slice(1)) {
            const at = line.indexOf(":");
            if (at === -1) continue;
            headers.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim());
          }
          const authHeader = headers.get("proxy-authorization") ?? null;
          authHeaders.push(authHeader);
          if (options.requireAuth !== undefined) {
            const decoded =
              authHeader !== null && /^Basic\s+/i.test(authHeader)
                ? Buffer.from(authHeader.replace(/^Basic\s+/i, ""), "base64").toString("utf8")
                : "";
            const at = decoded.indexOf(":");
            const pair =
              at === -1
                ? { username: decoded, password: "" }
                : { username: decoded.slice(0, at), password: decoded.slice(at + 1) };
            auth.push(pair);
            const ok =
              pair.username === options.requireAuth.username &&
              pair.password === options.requireAuth.password;
            if (!ok) {
              socket.end(
                "HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n",
              );
              return;
            }
          }
          destination = { host: match[1]!, port: Number(match[2]) };
          requests.push(destination);
          if (options.refuse === true) {
            socket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
            return;
          }
          socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        }
        pipeUpstream(socket, reader, options.forwardTo ?? destination, sockets);
      } catch {
        socket.destroy();
      }
    })();
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no fake proxy port");
  return {
    protocol: options.protocol,
    port: address.port,
    requests,
    auth,
    authHeaders,
    connections: () => connections,
    close: () => closeServer(server, sockets),
  };
}
