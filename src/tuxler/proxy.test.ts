/**
 * Proxy URL parsing and the two outbound dialects (SOCKS5 and HTTP CONNECT).
 *
 * Every handshake test runs against a loopback proxy server written here, so the
 * client's real bytes are asserted: method negotiation, optional credentials,
 * the CONNECT target (host name preserved for remote DNS), and clean errors that
 * never echo credentials.
 */
import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import { once } from "node:events";
import type { Duplex } from "node:stream";
import {
  ProxyConfigError,
  connectViaProxy,
  formatProxyLabel,
  formatProxyUrl,
  parseProxyUrl,
  readProxyEnv,
  type ProxyConfig,
} from "./proxy";
import { directTransport, exitTunnelDialer } from "./transport";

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
    if (left <= 0) return Promise.reject(new Error("test proxy reader timed out"));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.wake = null;
        reject(new Error("test proxy reader timed out"));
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
      if (this.closed) throw new Error("test proxy connection closed");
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
      if (this.buffer.length > 16_384) throw new Error("test proxy header too large");
      if (this.closed) throw new Error("test proxy connection closed");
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

function closeServer(server: net.Server, sockets: Set<net.Socket>): Promise<void> {
  return new Promise<void>((resolve) => {
    for (const socket of sockets) socket.destroy();
    server.close(() => resolve());
  });
}

function pipeToUpstream(
  socket: net.Socket,
  reader: SocketReader,
  port: number,
  sockets: Set<net.Socket>,
): void {
  const upstream = net.connect({ host: "127.0.0.1", port });
  sockets.add(upstream);
  upstream.on("error", () => socket.destroy());
  upstream.on("close", () => sockets.delete(upstream));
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

interface EchoServer {
  port: number;
  close: () => Promise<void>;
}

async function startEcho(): Promise<EchoServer> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    socket.pipe(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no echo port");
  return { port: address.port, close: () => closeServer(server, sockets) };
}

interface FakeProxy {
  port: number;
  requests: Array<{ host: string; port: number }>;
  auth: Array<{ username: string; password: string }>;
  authHeaders: Array<string | null>;
  close: () => Promise<void>;
}

async function startFakeSocks5(options: {
  upstreamPort: number;
  requireAuth?: { username: string; password: string };
  refuseCode?: number;
}): Promise<FakeProxy> {
  const sockets = new Set<net.Socket>();
  const requests: Array<{ host: string; port: number }> = [];
  const auth: Array<{ username: string; password: string }> = [];
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    const reader = new SocketReader(socket);
    void (async () => {
      try {
        socket.on("error", () => {});
        const head = await reader.exact(2);
        if (head[0] !== 0x05) throw new Error("bad version");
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
          throw new Error(`unsupported atyp ${atyp}`);
        }
        const port = (await reader.exact(2)).readUInt16BE(0);
        requests.push({ host, port });
        if (options.refuseCode !== undefined) {
          socket.write(
            Buffer.from([0x05, options.refuseCode, 0x00, 0x01, 0, 0, 0, 0, 0, 0]),
          );
          socket.end();
          return;
        }
        socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0x1f, 0x90]));
        pipeToUpstream(socket, reader, options.upstreamPort, sockets);
      } catch {
        socket.destroy();
      }
    })();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no proxy port");
  return {
    port: address.port,
    requests,
    auth,
    authHeaders: [],
    close: () => closeServer(server, sockets),
  };
}

async function startFakeHttpProxy(options: {
  upstreamPort: number;
  requireAuth?: { username: string; password: string };
  status?: number;
}): Promise<FakeProxy> {
  const sockets = new Set<net.Socket>();
  const requests: Array<{ host: string; port: number }> = [];
  const authHeaders: Array<string | null> = [];
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    const reader = new SocketReader(socket);
    void (async () => {
      try {
        const raw = await reader.until(Buffer.from("\r\n\r\n"));
        const lines = raw.toString("latin1").split("\r\n");
        const first = lines[0] ?? "";
        const match = /^CONNECT (\S+) HTTP\/1\.[01]$/.exec(first);
        if (match === null) {
          socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
          return;
        }
        const authority = match[1]!;
        const colon = authority.lastIndexOf(":");
        const host = authority.slice(0, colon);
        const port = Number(authority.slice(colon + 1));
        requests.push({ host, port });
        let authHeader: string | null = null;
        for (const line of lines.slice(1)) {
          const index = line.indexOf(":");
          if (index !== -1 && line.slice(0, index).toLowerCase() === "proxy-authorization") {
            authHeader = line.slice(index + 1).trim();
          }
        }
        authHeaders.push(authHeader);
        if (options.requireAuth !== undefined) {
          const token = Buffer.from(
            `${options.requireAuth.username}:${options.requireAuth.password}`,
            "utf8",
          ).toString("base64");
          if (authHeader !== `Basic ${token}`) {
            socket.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
            return;
          }
        }
        const status = options.status ?? 200;
        if (status !== 200) {
          socket.end(`HTTP/1.1 ${status} Refused\r\n\r\n`);
          return;
        }
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        pipeToUpstream(socket, reader, options.upstreamPort, sockets);
      } catch {
        socket.destroy();
      }
    })();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no proxy port");
  return {
    port: address.port,
    requests,
    auth: [],
    authHeaders,
    close: () => closeServer(server, sockets),
  };
}

function readAtLeast(socket: Duplex, count: number, timeoutMs = 2_000): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const cleanup = (): void => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`socket produced ${total} of ${count} bytes`));
    }, timeoutMs);
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const onData = (chunk: Buffer): void => {
      chunks.push(Buffer.from(chunk));
      total += chunk.length;
      if (total >= count) {
        cleanup();
        resolve(Buffer.concat(chunks));
      }
    };
    socket.on("data", onData);
    socket.once("error", onError);
  });
}

async function exchange(socket: Duplex, payload: string): Promise<string> {
  const reply = readAtLeast(socket, payload.length);
  socket.write(Buffer.from(payload, "latin1"));
  return (await reply).toString("latin1");
}

test("parseProxyUrl accepts socks5/socks5h/http with optional credentials", () => {
  const socks = parseProxyUrl(" socks5://192.0.2.10:1080 ");
  assert.deepEqual(socks, { protocol: "socks5", host: "192.0.2.10", port: 1080 });
  assert.equal(formatProxyLabel(socks), "socks5://192.0.2.10:1080");

  const auth = parseProxyUrl("socks5h://alice:p%40ss@proxy.example:1081");
  assert.deepEqual(auth, {
    protocol: "socks5",
    host: "proxy.example",
    port: 1081,
    username: "alice",
    password: "p@ss",
  });
  assert.equal(formatProxyLabel(auth), "socks5://proxy.example:1081");
  assert.equal(formatProxyUrl(auth), "socks5://alice:p%40ss@proxy.example:1081");

  const http = parseProxyUrl("http://user:pass@198.51.100.4:3128");
  assert.equal(http.protocol, "http");
  assert.equal(http.username, "user");
  assert.equal(http.password, "pass");
});

test("parseProxyUrl rejects malformed, unsupported and out-of-range URLs", () => {
  for (const raw of [
    "",
    "not a url",
    "https://proxy.example:443",
    "socks5://proxy.example",
    "socks5://proxy.example:0",
    "socks5://proxy.example:70000",
    "socks5://proxy.example:1080/path",
    "socks5://proxy.example:1080?x=1",
  ]) {
    assert.throws(() => parseProxyUrl(raw), ProxyConfigError, raw);
  }
  assert.equal(readProxyEnv(undefined), undefined);
  assert.equal(readProxyEnv("  "), undefined);
  assert.throws(() => readProxyEnv("ftp://proxy.example:21"), ProxyConfigError);
});

test("SOCKS5 tunnels bytes to the named host and keeps the hostname for remote DNS", async () => {
  const echo = await startEcho();
  const proxy = await startFakeSocks5({ upstreamPort: echo.port });
  try {
    const config: ProxyConfig = { protocol: "socks5", host: "127.0.0.1", port: proxy.port };
    const socket = await connectViaProxy(config, { host: "server9.ipsharkk.com", port: 29_990 });
    try {
      assert.deepEqual(proxy.requests, [{ host: "server9.ipsharkk.com", port: 29_990 }]);
      assert.equal(await exchange(socket, "ping"), "ping");
    } finally {
      socket.destroy();
    }
  } finally {
    await proxy.close();
    await echo.close();
  }
});

test("SOCKS5 sends optional credentials and fails cleanly on wrong or unoffered auth", async () => {
  const echo = await startEcho();
  const proxy = await startFakeSocks5({
    upstreamPort: echo.port,
    requireAuth: { username: "alice", password: "s3cret" },
  });
  try {
    const good: ProxyConfig = {
      protocol: "socks5",
      host: "127.0.0.1",
      port: proxy.port,
      username: "alice",
      password: "s3cret",
    };
    const socket = await connectViaProxy(good, { host: "192.0.2.7", port: 8080 });
    try {
      assert.deepEqual(proxy.auth, [{ username: "alice", password: "s3cret" }]);
      assert.equal(await exchange(socket, "ok"), "ok");
    } finally {
      socket.destroy();
    }

    const bad: ProxyConfig = { ...good, password: "wrong-secret" };
    await assert.rejects(
      connectViaProxy(bad, { host: "192.0.2.7", port: 8080 }),
      (error: Error) => {
        assert.match(error.message, /authentication failed/);
        assert.ok(!error.message.includes("wrong-secret"));
        assert.ok(!error.message.includes("alice"));
        return true;
      },
    );

    const none: ProxyConfig = { protocol: "socks5", host: "127.0.0.1", port: proxy.port };
    await assert.rejects(
      connectViaProxy(none, { host: "192.0.2.7", port: 8080 }),
      /accepted none of the offered authentication methods|requires username/,
    );
  } finally {
    await proxy.close();
    await echo.close();
  }
});

test("SOCKS5 CONNECT refusal names the refusal and a silent proxy times out", async () => {
  const echo = await startEcho();
  const refusing = await startFakeSocks5({ upstreamPort: echo.port, refuseCode: 5 });
  const silentSockets = new Set<net.Socket>();
  const silent = net.createServer((socket) => {
    silentSockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => silentSockets.delete(socket));
  });
  silent.listen(0, "127.0.0.1");
  await once(silent, "listening");
  const silentAddress = silent.address();
  if (silentAddress === null || typeof silentAddress === "string") throw new Error("no port");
  try {
    await assert.rejects(
      connectViaProxy(
        { protocol: "socks5", host: "127.0.0.1", port: refusing.port },
        { host: "192.0.2.7", port: 8080 },
      ),
      /SOCKS5 CONNECT refused: connection refused/,
    );
    await assert.rejects(
      connectViaProxy(
        { protocol: "socks5", host: "127.0.0.1", port: silentAddress.port },
        { host: "192.0.2.7", port: 8080 },
        80,
      ),
      /SOCKS5 method choice timed out/,
    );
  } finally {
    await refusing.close();
    await closeServer(silent, silentSockets);
    await echo.close();
  }
});

test("HTTP CONNECT tunnels to the authority, sends Basic auth and rejects 407", async () => {
  const echo = await startEcho();
  const proxy = await startFakeHttpProxy({
    upstreamPort: echo.port,
    requireAuth: { username: "bob", password: "hunter2" },
  });
  try {
    const good: ProxyConfig = {
      protocol: "http",
      host: "127.0.0.1",
      port: proxy.port,
      username: "bob",
      password: "hunter2",
    };
    const socket = await connectViaProxy(good, { host: "server3.ipsharkk.com", port: 31_000 });
    try {
      assert.deepEqual(proxy.requests, [{ host: "server3.ipsharkk.com", port: 31_000 }]);
      assert.equal(
        proxy.authHeaders[0],
        `Basic ${Buffer.from("bob:hunter2", "utf8").toString("base64")}`,
      );
      assert.equal(await exchange(socket, "hello"), "hello");
    } finally {
      socket.destroy();
    }

    const wrong: ProxyConfig = { ...good, password: "nope-secret" };
    await assert.rejects(
      connectViaProxy(wrong, { host: "server3.ipsharkk.com", port: 31_000 }),
      (error: Error) => {
        assert.match(error.message, /status 407/);
        assert.ok(!error.message.includes("nope-secret"));
        return true;
      },
    );
  } finally {
    await proxy.close();
    await echo.close();
  }
});

test("HTTP CONNECT reports a non-2xx refusal", async () => {
  const echo = await startEcho();
  const proxy = await startFakeHttpProxy({ upstreamPort: echo.port, status: 403 });
  try {
    await assert.rejects(
      connectViaProxy(
        { protocol: "http", host: "127.0.0.1", port: proxy.port },
        { host: "192.0.2.7", port: 8080 },
      ),
      /HTTP proxy CONNECT refused with status 403/,
    );
  } finally {
    await proxy.close();
    await echo.close();
  }
});

test("directTransport and exitTunnelDialer dial through the configured proxy", async () => {
  const echo = await startEcho();
  const proxy = await startFakeSocks5({ upstreamPort: echo.port });
  const config: ProxyConfig = { protocol: "socks5", host: "127.0.0.1", port: proxy.port };
  try {
    const transport = directTransport({
      host: "server7.ipsharkk.com",
      port: 29_990,
      proxy: config,
    });
    const socket = await transport.openControl();
    try {
      assert.equal(await exchange(socket, "control"), "control");
      assert.deepEqual(proxy.requests[0], { host: "server7.ipsharkk.com", port: 29_990 });
    } finally {
      socket.destroy();
    }

    const dialer = exitTunnelDialer({
      relayHosts: ["server3.ipsharkk.com"],
      exitPort: 31_000,
      proxy: config,
      openGraceMs: 10,
    });
    const tunnel = await dialer({ host: "example.com", port: 80 });
    try {
      assert.deepEqual(proxy.requests[1], { host: "server3.ipsharkk.com", port: 31_000 });
    } finally {
      tunnel.destroy();
    }
  } finally {
    await proxy.close();
    await echo.close();
  }
});
