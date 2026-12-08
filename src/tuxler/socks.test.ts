/**
 * The loopback SOCKS5 listener, driven by a real SOCKS client.
 *
 * The one thing this file refuses to be is lenient: only loopback peers, only
 * CONNECT, and a destination that refuses is told so with a SOCKS reply instead of
 * an unexplained close. The unauthenticated tunnel is injected; the authenticated
 * cases run through the fake relay, because the token must pick the exit.
 */
import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import { Duplex } from "node:stream";
import { once } from "node:events";
import { FakeRelay } from "./fake-relay";
import { startSession, type TuxlerSession } from "./control";
import { exitTunnelDialer } from "./transport";
import {
  LEASE_TOKEN_VERSION,
  signLeaseToken,
  type LeaseClaims,
} from "@tuxpool/protocol";
import { startGateway, GATEWAY_USERNAME, type GatewayOptions } from "./gateway";
import {
  isLoopbackPeer,
  startSocksServer,
  type SocksServer,
  type SocksTarget,
  type TunnelDialer,
} from "./socks";

/** A tunnel stand-in: bytes written by the SOCKS side are collected, replies are pushed. */
class FakeTunnel extends Duplex {
  readonly written: Buffer[] = [];
  _read(): void {}
  _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.written.push(Buffer.from(chunk));
    callback();
  }
  reply(bytes: string): void {
    this.push(Buffer.from(bytes, "latin1"));
  }
  get text(): string {
    return Buffer.concat(this.written).toString("latin1");
  }
}

async function withServer(
  dial: (target: SocksTarget) => Promise<Duplex>,
  run: (port: number) => Promise<void>,
): Promise<void> {
  const server = await startSocksServer({ dial, refusalWindowMs: 60 });
  try {
    await run(server.port);
  } finally {
    await server.close();
  }
}

/** Greet, ask for CONNECT, return the reply and the socket positioned after it. */
async function socksConnect(
  port: number,
  target: SocksTarget,
  command = 0x01,
): Promise<{ reply: Buffer; socket: net.Socket }> {
  const socket = net.connect({ host: "127.0.0.1", port });
  socket.setNoDelay(true);
  await once(socket, "connect");
  socket.write(Buffer.from([0x05, 0x01, 0x00]));
  const greeting = await readExactly(socket, 2);
  assert.deepEqual([...greeting], [0x05, 0x00]);

  const host = Buffer.from(target.host, "latin1");
  const request = Buffer.concat([
    Buffer.from([0x05, command, 0x00, 0x03, host.length]),
    host,
    Buffer.from([target.port >> 8, target.port & 0xff]),
  ]);
  socket.write(request);
  const reply = await readExactly(socket, 10);
  return { reply, socket };
}

function readExactly(socket: net.Socket, size: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length >= size) {
        socket.off("data", onData);
        socket.off("error", onError);
        resolve(buffer);
      }
    };
    const onError = (error: Error) => {
      socket.off("data", onData);
      reject(error);
    };
    socket.on("data", onData);
    socket.on("error", onError);
  });
}

/** Poll until the condition holds; the pipe is asynchronous, so read after, not with. */
async function waitFor(condition: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition never held");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("a hostname destination is handed to the relay verbatim, and bytes flow both ways", async () => {
  const tunnel = new FakeTunnel();
  const seen: SocksTarget[] = [];
  await withServer(
    async (target) => {
      seen.push(target);
      return tunnel;
    },
    async (port) => {
      const { reply, socket } = await socksConnect(port, {
        host: "chatty.example.test",
        port: 443,
      });
      assert.equal(reply[1], 0x00, "a reachable destination must be granted");
      assert.deepEqual(seen, [{ host: "chatty.example.test", port: 443 }]);

      socket.write("ping");
      tunnel.reply("pong");
      const answer = await readExactly(socket, 4);
      assert.equal(answer.toString("latin1"), "pong");
      await waitFor(() => tunnel.text === "ping");
      socket.destroy();
    },
  );
});

test("a destination that refuses is told, not silently closed", async () => {
  await withServer(
    async () => {
      throw new Error("connect ECONNREFUSED 10.0.0.9:9");
    },
    async (port) => {
      const { reply, socket } = await socksConnect(port, { host: "10.0.0.9", port: 9 });
      assert.equal(reply[0], 0x05);
      assert.equal(reply[1], 0x05, "reply 0x05 is `connection refused`");
      socket.destroy();
    },
  );
});

test("a tunnel that closes before the destination answers is a refusal too", async () => {
  await withServer(
    async () => {
      const tunnel = new FakeTunnel();
      tunnel.destroy();
      return tunnel;
    },
    async (port) => {
      const { reply, socket } = await socksConnect(port, { host: "gone.example.test", port: 80 });
      assert.equal(reply[1], 0x05);
      socket.destroy();
    },
  );
});

test("a refusal from inside the window names the destination and the exit", async () => {
  const lines: string[] = [];
  const exitLabel = "24.90.211.117:32516";
  const server = await startSocksServer({
    dial: async () => {
      const tunnel = new FakeTunnel();
      tunnel.destroy();
      return tunnel;
    },
    refusalWindowMs: 60,
    exitLabel,
    log: (line) => lines.push(line),
  });
  try {
    const { reply, socket } = await socksConnect(server.port, {
      host: "example.com",
      port: 443,
    });
    assert.equal(reply[1], 0x05, "the window's refusal keeps its wire reply");
    socket.destroy();

    await waitFor(() => lines.length > 0);
    const said = lines[lines.length - 1]!;
    assert.ok(said.includes("example.com:443"), `the destination is named: ${said}`);
    assert.ok(said.includes(exitLabel), `the exit is named: ${said}`);
    assert.ok(/refused/.test(said) && /upstream refused/.test(said), said);
    assert.equal(said.includes("\n"), false, "a log line is one line");
  } finally {
    await server.close();
  }
});

test("only CONNECT is accepted", async () => {
  await withServer(
    async () => new FakeTunnel(),
    async (port) => {
      const { reply, socket } = await socksConnect(port, { host: "example.test", port: 80 }, 0x02);
      assert.equal(reply[1], 0x07, "bind is not supported");
      socket.destroy();
    },
  );
});

test("a client that offers no acceptable method is refused", async () => {
  await withServer(
    async () => new FakeTunnel(),
    async (port) => {
      const socket = net.connect({ host: "127.0.0.1", port });
      await once(socket, "connect");
      socket.write(Buffer.from([0x05, 0x01, 0x02]));
      const greeting = await readExactly(socket, 2);
      assert.deepEqual([...greeting], [0x05, 0xff]);
      socket.destroy();
    },
  );
});

test("the listener binds loopback only and refuses any other host", async () => {
  await assert.rejects(
    startSocksServer({ host: "0.0.0.0", dial: async () => new FakeTunnel() }),
    /loopback/,
  );
  await assert.rejects(
    startSocksServer({ host: "example.test", dial: async () => new FakeTunnel() }),
    /loopback/,
  );
  const server = await startSocksServer({ dial: async () => new FakeTunnel() });
  try {
    assert.equal(server.host, "127.0.0.1");
  } finally {
    await server.close();
  }
});

test("a peer is loopback or it is not", () => {
  for (const address of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
    assert.equal(isLoopbackPeer(address), true, address);
  }
  for (const address of ["10.0.0.5", "192.168.1.20", "203.0.113.9", "::ffff:203.0.113.9", undefined]) {
    assert.equal(isLoopbackPeer(address), false, String(address));
  }
});

const SLOT = "slot-1";
const SECRET = "the-shared-slot-secret";

interface LiveExit {
  relay: FakeRelay;
  exitIp: string;
  exitKey: string;
  dial: TunnelDialer;
}

/** One real exit from the fake relay, reached through its own relay port. */
async function withLeaseExit(run: (exit: LiveExit) => Promise<void>): Promise<void> {
  const relay = await FakeRelay.start({});
  let session: TuxlerSession | null = null;
  try {
    session = await startSession({
      host: "server1.ipsharkk.com",
      port: 29990,
      email: "operator@example.test",
      password: "correct-horse-battery",
      resolveEndpoint: relay.resolve,
    });
    const outcome = await session.requestChange({ country: "US", city: "any", nearby: false });
    assert.equal(outcome.kind, "changed", "the fake relay must name an exit");
    if (outcome.kind !== "changed") return;
    await run({
      relay,
      exitIp: outcome.ip,
      exitKey: `${outcome.ip}:${outcome.port}`,
      dial: exitTunnelDialer({
        relayHosts: ["server1.ipsharkk.com"],
        exitPort: outcome.port,
        resolve: relay.resolve,
        openGraceMs: 40,
      }),
    });
  } finally {
    session?.stop();
    await relay.close();
  }
}

function leaseClaims(exit: string, overrides: Partial<LeaseClaims> = {}): LeaseClaims {
  return {
    version: LEASE_TOKEN_VERSION,
    lease: "lease-0001",
    slot: SLOT,
    exit,
    expiresAt: Date.now() + 60_000,
    ...overrides,
  };
}

/** One gateway over the real Slot policy, closed with the test. */
async function withGateway(
  options: GatewayOptions,
  run: (server: SocksServer) => Promise<void>,
): Promise<void> {
  const server = await startGateway({ refusalWindowMs: 60, ...options });
  try {
    await run(server);
  } finally {
    await server.close();
  }
}

/** A buffered client: the grant and the tunnel's first bytes can share a segment. */
class SocksPeer {
  private buffer = Buffer.alloc(0);
  private closed = false;
  private wake: (() => void) | null = null;

  private constructor(private readonly socket: net.Socket) {
    socket.on("data", (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.signal();
    });
    socket.on("close", () => {
      this.closed = true;
      this.signal();
    });
    socket.on("error", () => {
      this.closed = true;
      this.signal();
    });
  }

  static async open(port: number): Promise<SocksPeer> {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.setNoDelay(true);
    await once(socket, "connect");
    return new SocksPeer(socket);
  }

  private signal(): void {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }

  private park(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  async take(size: number, timeoutMs = 2_000): Promise<Buffer> {
    const deadline = Date.now() + timeoutMs;
    while (this.buffer.length < size) {
      if (this.closed) throw new Error("the SOCKS peer closed before enough bytes arrived");
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${size} bytes`);
      await this.park(Math.min(20, Math.max(1, deadline - Date.now())));
    }
    const taken = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return taken;
  }

  async drain(timeoutMs = 400): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (!this.closed && Date.now() < deadline) {
      await this.park(Math.min(20, Math.max(1, deadline - Date.now())));
    }
    const text = this.buffer.toString("latin1");
    this.buffer = Buffer.alloc(0);
    return text;
  }

  async waitForClose(timeoutMs = 1_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!this.closed) {
      if (Date.now() > deadline) throw new Error("the SOCKS peer stayed open");
      await this.park(Math.min(20, Math.max(1, deadline - Date.now())));
    }
  }

  async greet(methods: number[]): Promise<number> {
    this.socket.write(Buffer.from([0x05, methods.length, ...methods]));
    const reply = await this.take(2);
    assert.equal(reply[0], 0x05);
    return reply[1];
  }

  async authenticate(username: string, password: string): Promise<Buffer> {
    const user = Buffer.from(username, "latin1");
    const pass = Buffer.from(password, "latin1");
    this.socket.write(
      Buffer.concat([Buffer.from([0x01, user.length]), user, Buffer.from([pass.length]), pass]),
    );
    return this.take(2);
  }

  async connect(host: string, port: number): Promise<Buffer> {
    const name = Buffer.from(host, "latin1");
    this.socket.write(
      Buffer.concat([
        Buffer.from([0x05, 0x01, 0x00, 0x03, name.length]),
        name,
        Buffer.from([port >> 8, port & 0xff]),
      ]),
    );
    return this.take(10);
  }

  close(): void {
    this.socket.destroy();
  }
}

async function assertRefused(
  port: number,
  token: string,
  username = GATEWAY_USERNAME,
): Promise<void> {
  const peer = await SocksPeer.open(port);
  try {
    assert.equal(await peer.greet([0x02]), 0x02);
    assert.deepEqual([...(await peer.authenticate(username, token))], [0x01, 0x01]);
    await peer.waitForClose();
  } finally {
    peer.close();
  }
}

test("a lease token reaches the target through the exit it names", async () => {
  await withLeaseExit(async ({ relay, exitIp, exitKey, dial }) => {
    await withGateway({ secret: SECRET, slot: SLOT, dials: new Map([[exitKey, dial]]) }, async (server) => {
      const token = await signLeaseToken(SECRET, leaseClaims(exitKey));
      const peer = await SocksPeer.open(server.port);
      try {
        assert.equal(await peer.greet([0x00, 0x02]), 0x02, "the auth method is selected");
        assert.deepEqual([...(await peer.authenticate("lease", token))], [0x01, 0x00]);
        const reply = await peer.connect("echo.example.test", 80);
        assert.equal(reply[1], 0x00, "the token's exit must be granted");
        const body = await peer.drain();
        assert.match(body, new RegExp(`ip=${exitIp.replace(/\./g, "\\.")}`), body);
      } finally {
        peer.close();
      }
    });
    assert.deepEqual(
      relay.stats().tunnelTargets.map((target) => target.host),
      ["echo.example.test"],
    );
  });
});

test("a wrong password is refused with a readable reply", async () => {
  await withLeaseExit(async ({ exitKey, dial }) => {
    await withGateway({ secret: SECRET, slot: SLOT, dials: new Map([[exitKey, dial]]) }, async (server) => {
      await assertRefused(server.port, "not-a-lease-token");
    });
  });
});

test("a valid token with username root is refused with a readable reply", async () => {
  await withLeaseExit(async ({ exitKey, dial }) => {
    await withGateway({ secret: SECRET, slot: SLOT, dials: new Map([[exitKey, dial]]) }, async (server) => {
      const token = await signLeaseToken(SECRET, leaseClaims(exitKey));
      await assertRefused(server.port, token, "root");
    });
  });
});

test("an expired token is refused", async () => {
  await withLeaseExit(async ({ exitKey, dial }) => {
    await withGateway({ secret: SECRET, slot: SLOT, dials: new Map([[exitKey, dial]]) }, async (server) => {
      const token = await signLeaseToken(
        SECRET,
        leaseClaims(exitKey, { expiresAt: Date.now() - 1 }),
      );
      await assertRefused(server.port, token);
    });
  });
});

test("a token for another slot is refused", async () => {
  await withLeaseExit(async ({ exitKey, dial }) => {
    await withGateway({ secret: SECRET, slot: SLOT, dials: new Map([[exitKey, dial]]) }, async (server) => {
      const token = await signLeaseToken(SECRET, leaseClaims(exitKey, { slot: "slot-2" }));
      await assertRefused(server.port, token);
    });
  });
});

test("a token for an exit the slot no longer holds is refused", async () => {
  await withLeaseExit(async ({ exitIp, exitKey, dial }) => {
    await withGateway({ secret: SECRET, slot: SLOT, dials: new Map([[exitKey, dial]]) }, async (server) => {
      const token = await signLeaseToken(SECRET, leaseClaims(`${exitIp}:1`));
      await assertRefused(server.port, token);
    });
  });
});

test("a host name arrives at the exit unresolved", async () => {
  await withLeaseExit(async ({ relay, exitKey, dial }) => {
    await withGateway({ secret: SECRET, slot: SLOT, dials: new Map([[exitKey, dial]]) }, async (server) => {
      const token = await signLeaseToken(SECRET, leaseClaims(exitKey));
      const peer = await SocksPeer.open(server.port);
      try {
        assert.equal(await peer.greet([0x02]), 0x02);
        assert.deepEqual([...(await peer.authenticate("lease", token))], [0x01, 0x00]);
        const reply = await peer.connect("echo.example.test", 80);
        assert.equal(reply[1], 0x00);
        await peer.drain();
      } finally {
        peer.close();
      }
    });
    const target = relay.stats().tunnelTargets.at(-1);
    assert.equal(target?.host, "echo.example.test", "the host name reaches the exit as a name");
    assert.notEqual(target?.host, "127.0.0.1", "nothing resolved the name locally");
  });
});
