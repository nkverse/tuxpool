/**
 * The Gateway's live dial map.
 *
 * A Slot heals an Exit by buying a new one, and the dead relay port goes with it.
 * The listener therefore reads the Slot's dial map on every authentication, not a
 * snapshot taken when it started: a healed Exit's key must be usable at once.
 */
import assert from "node:assert/strict";
import net from "node:net";
import { PassThrough } from "node:stream";
import { once } from "node:events";
import test from "node:test";

import { LEASE_TOKEN_VERSION, signLeaseToken, type LeaseClaims } from "@tuxpool/protocol";
import { startGateway } from "./gateway";
import type { SocksTarget, TunnelDialer } from "./socks";

const SECRET = "slot-lease-secret";
const SLOT = "slot-1";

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

/** A dialer that records its destinations; the tunnel stays open with no bytes. */
function recordingDialer(targets: SocksTarget[]): TunnelDialer {
  return async (target) => {
    targets.push(target);
    return new PassThrough();
  };
}

async function take(socket: net.Socket, size: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  while (length < size) {
    const [chunk] = (await once(socket, "data")) as [Buffer];
    chunks.push(chunk);
    length += chunk.length;
  }
  return Buffer.concat(chunks).subarray(0, size);
}

/** Authenticate and CONNECT through one gateway; the socket is closed on return. */
async function leaseConnect(
  port: number,
  username: string,
  token: string,
  target: SocksTarget,
): Promise<{ granted: boolean; result: number }> {
  const socket = net.connect({ host: "127.0.0.1", port });
  socket.setNoDelay(true);
  try {
    await once(socket, "connect");
    socket.write(Buffer.from([0x05, 0x01, 0x02]));
    const method = await take(socket, 2);
    assert.deepEqual([...method], [0x05, 0x02]);

    const user = Buffer.from(username, "latin1");
    const password = Buffer.from(token, "latin1");
    socket.write(
      Buffer.concat([
        Buffer.from([0x01, user.length]),
        user,
        Buffer.from([password.length]),
        password,
      ]),
    );
    const auth = await take(socket, 2);
    if (auth[1] !== 0x00) return { granted: false, result: auth[1] ?? 0xff };

    const host = Buffer.from(target.host, "latin1");
    socket.write(
      Buffer.concat([
        Buffer.from([0x05, 0x01, 0x00, 0x03, host.length]),
        host,
        Buffer.from([target.port >> 8, target.port & 0xff]),
      ]),
    );
    const reply = await take(socket, 10);
    return { granted: reply[1] === 0x00, result: reply[1] ?? 0xff };
  } finally {
    socket.destroy();
  }
}

test("a gateway with no lease secret refuses to serve", async () => {
  for (const secret of ["", "   "]) {
    await assert.rejects(
      () => startGateway({ secret, slot: SLOT, dials: new Map() }),
      /LEASE_SECRET is required/,
      "a blank signing secret must not start a listener",
    );
  }
});

test("a gateway reads the current dial map on every authentication", async () => {
  const firstExit = "198.51.100.10:40001";
  const secondExit = "198.51.100.11:40002";
  const firstTargets: SocksTarget[] = [];
  const secondTargets: SocksTarget[] = [];
  let dials = new Map<string, TunnelDialer>([[firstExit, recordingDialer(firstTargets)]]);
  const server = await startGateway({
    secret: SECRET,
    slot: SLOT,
    dials: () => dials,
    refusalWindowMs: 20,
  });

  try {
    const firstToken = await signLeaseToken(SECRET, leaseClaims(firstExit));
    const first = await leaseConnect(server.port, "lease-0001", firstToken, {
      host: "first.example.test",
      port: 80,
    });
    assert.equal(first.granted, true, "the exit held at start is served");
    assert.equal(firstTargets.length, 1);

    dials = new Map([[secondExit, recordingDialer(secondTargets)]]);
    const secondToken = await signLeaseToken(SECRET, leaseClaims(secondExit));
    const second = await leaseConnect(server.port, "lease-0001", secondToken, {
      host: "healed.example.test",
      port: 80,
    });
    assert.equal(second.granted, true, "a healed exit is served without a restart");
    assert.equal(secondTargets.length, 1, "the current map picked the healed exit's dialer");

    const stale = await leaseConnect(server.port, "lease-0001", firstToken, {
      host: "gone.example.test",
      port: 80,
    });
    assert.equal(stale.granted, false, "an exit the slot no longer holds is refused");
    assert.equal(stale.result, 0x01, "the refusal is the auth rejection, not a dial failure");

    const wrongName = await leaseConnect(server.port, "another-lease", secondToken, {
      host: "wrong-name.example.test",
      port: 80,
    });
    assert.equal(wrongName.granted, false, "a token presented under another username is refused");
    assert.equal(wrongName.result, 0x01, "the username mismatch is a readable auth rejection");
    assert.equal(secondTargets.length, 1, "a refused username never opens a tunnel");
  } finally {
    await server.close();
  }
});

/** A real SOCKS client that stays open, so a sweep and a cap can act on it. */
class LeasePeer {
  private buffer = Buffer.alloc(0);
  private closed = false;
  private wake: (() => void) | null = null;
  private readonly socket: net.Socket;

  private constructor(socket: net.Socket) {
    this.socket = socket;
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

  static async open(port: number): Promise<LeasePeer> {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.setNoDelay(true);
    await once(socket, "connect");
    return new LeasePeer(socket);
  }

  get isClosed(): boolean {
    return this.closed;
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

  async greet(methods: number[]): Promise<number> {
    this.socket.write(Buffer.from([0x05, methods.length, ...methods]));
    const reply = await this.take(2);
    assert.equal(reply[0], 0x05);
    return reply[1]!;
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

  async waitForClose(timeoutMs = 2_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!this.closed) {
      if (Date.now() > deadline) throw new Error("the SOCKS peer stayed open");
      await this.park(Math.min(20, Math.max(1, deadline - Date.now())));
    }
  }

  close(): void {
    this.socket.destroy();
  }
}

/** Authenticate and CONNECT, leaving the socket open for a sweep to act on it. */
async function openLeased(
  port: number,
  token: string,
  target: SocksTarget,
  username = "lease-0001",
): Promise<LeasePeer> {
  const peer = await LeasePeer.open(port);
  assert.equal(await peer.greet([0x02]), 0x02);
  assert.deepEqual([...(await peer.authenticate(username, token))], [0x01, 0x00]);
  const reply = await peer.connect(target.host, target.port);
  assert.equal(reply[1], 0x00, "the lease must be granted before the sweep matters");
  return peer;
}

test("a socket is closed within one sweep once its lease expires", async () => {
  const exit = "198.51.100.10:40001";
  const log: string[] = [];
  const server = await startGateway({
    secret: SECRET,
    slot: SLOT,
    dials: new Map([[exit, recordingDialer([])]]),
    refusalWindowMs: 5,
    sweepIntervalMs: 20,
    log: (line) => log.push(line),
  });

  try {
    const token = await signLeaseToken(
      SECRET,
      leaseClaims(exit, { expiresAt: Date.now() + 150 }),
    );
    const peer = await openLeased(server.port, token, { host: "expire.example.test", port: 80 });
    try {
      await peer.waitForClose();
    } finally {
      peer.close();
    }
    assert.ok(
      log.some((line) => line.includes("lease=lease-0001") && line.includes("expired")),
      "the close names the lease and the expiry",
    );
  } finally {
    await server.close();
  }
});

test("a socket is closed within one sweep when its exit leaves the held set", async () => {
  const exit = "198.51.100.11:40002";
  const log: string[] = [];
  let dials = new Map<string, TunnelDialer>([[exit, recordingDialer([])]]);
  const server = await startGateway({
    secret: SECRET,
    slot: SLOT,
    dials: () => dials,
    refusalWindowMs: 5,
    sweepIntervalMs: 20,
    log: (line) => log.push(line),
  });

  try {
    const token = await signLeaseToken(SECRET, leaseClaims(exit));
    const peer = await openLeased(server.port, token, { host: "held.example.test", port: 80 });
    try {
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(peer.isClosed, false, "a live lease survives several sweeps");

      dials = new Map();
      await peer.waitForClose();
      assert.ok(
        log.some((line) => line.includes("lease=lease-0001") && line.includes("exit")),
        "the close names the lease and the lost exit",
      );
    } finally {
      peer.close();
    }
  } finally {
    await server.close();
  }
});

test("the 5th concurrent socket for one lease is refused at an explicit cap of 4 and the first 4 keep working", async () => {
  const exit = "198.51.100.12:40003";
  const log: string[] = [];
  const server = await startGateway({
    secret: SECRET,
    slot: SLOT,
    dials: new Map([[exit, recordingDialer([])]]),
    // Explicit, so this test pins the cap mechanism and never the default
    // (512): opening the default number of sockets would prove nothing extra.
    maxSocketsPerLease: 4,
    refusalWindowMs: 1,
    sweepIntervalMs: 60_000,
    log: (line) => log.push(line),
  });
  const peers: LeasePeer[] = [];

  try {
    const token = await signLeaseToken(SECRET, leaseClaims(exit));
    for (let index = 0; index < 4; index += 1) {
      peers.push(await openLeased(server.port, token, { host: "many.example.test", port: 80 }));
    }
    for (const peer of peers) {
      assert.equal(peer.isClosed, false, "each of the first 4 sockets keeps working");
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const over = await LeasePeer.open(server.port);
      try {
        assert.equal(await over.greet([0x02]), 0x02);
        assert.deepEqual(
          [...(await over.authenticate("lease-0001", token))],
          [0x01, 0x01],
          "a socket over the cap is refused with a readable SOCKS failure",
        );
        await over.waitForClose();
      } finally {
        over.close();
      }
    }

    const refusals = log.filter(
      (line) => line.includes("lease=lease-0001") && line.includes("cap"),
    );
    assert.equal(
      refusals.length,
      1,
      "one log line names the lease that hit the cap; a repeat inside the window is not re-logged",
    );
  } finally {
    for (const peer of peers) peer.close();
    await server.close();
  }
});

test("lowering the cap below the current count closes the excess on the next sweep", async () => {
  const exit = "198.51.100.13:40004";
  let cap = 4;
  const server = await startGateway({
    secret: SECRET,
    slot: SLOT,
    dials: new Map([[exit, recordingDialer([])]]),
    maxSocketsPerLease: () => cap,
    refusalWindowMs: 1,
    sweepIntervalMs: 20,
  });

  try {
    const token = await signLeaseToken(SECRET, leaseClaims(exit));
    const peers: LeasePeer[] = [];
    for (let index = 0; index < 4; index += 1) {
      peers.push(await openLeased(server.port, token, { host: "shrink.example.test", port: 80 }));
    }

    cap = 2;
    await peers[2]!.waitForClose();
    await peers[3]!.waitForClose();
    assert.equal(peers[0]!.isClosed, false, "the oldest sockets survive the shrink");
    assert.equal(peers[1]!.isClosed, false, "the oldest sockets survive the shrink");

    const over = await LeasePeer.open(server.port);
    try {
      assert.equal(await over.greet([0x02]), 0x02);
      assert.deepEqual(
        [...(await over.authenticate("lease-0001", token))],
        [0x01, 0x01],
        "a new socket over the lowered cap is refused",
      );
      await over.waitForClose();
    } finally {
      over.close();
      for (const peer of peers) peer.close();
    }
  } finally {
    await server.close();
  }
});

test("a bad signature is logged once per lease id and never logs the secret", async () => {
  const exit = "198.51.100.14:40005";
  const log: string[] = [];
  const server = await startGateway({
    secret: SECRET,
    slot: SLOT,
    dials: new Map([[exit, recordingDialer([])]]),
    refusalWindowMs: 1,
    sweepIntervalMs: 60_000,
    log: (line) => log.push(line),
  });

  try {
    const forged = await signLeaseToken("another-secret", leaseClaims(exit));
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const peer = await LeasePeer.open(server.port);
      try {
        assert.equal(await peer.greet([0x02]), 0x02);
        assert.deepEqual(
          [...(await peer.authenticate("lease-0001", forged))],
          [0x01, 0x01],
          "a forged token is refused",
        );
        await peer.waitForClose();
      } finally {
        peer.close();
      }
    }

    const lines = log.filter((line) => line.includes("lease=lease-0001"));
    assert.equal(lines.length, 1, "three attempts produce one line, not three");
    assert.equal(lines[0]!.includes(SECRET), false, "the secret is never logged");
    assert.equal(lines[0]!.includes(forged), false, "the token is never logged");
    assert.ok(lines[0]!.includes("reason=signature"), "the line keeps the reason=signature class");
  } finally {
    await server.close();
  }
});

/**
 * Every non-signature refusal class is logged once per Lease id, in the same
 * `refused lease=<id> reason=<class>` shape, and never with token material.
 * Each case signs correctly (except where noted) so the class under test is
 * the only thing wrong with the token.
 */
const refusalCases: Array<{
  name: string;
  reason: string;
  token: (exit: string) => Promise<string>;
  username?: string;
}> = [
  {
    name: "a token of the wrong version",
    reason: "version",
    token: (exit) =>
      signLeaseToken(SECRET, leaseClaims(exit, { version: LEASE_TOKEN_VERSION + 1 })),
  },
  {
    name: "an expired token",
    reason: "expired",
    token: (exit) => signLeaseToken(SECRET, leaseClaims(exit, { expiresAt: Date.now() - 1_000 })),
  },
  {
    name: "a token for another slot",
    reason: "slot",
    token: (exit) => signLeaseToken(SECRET, leaseClaims(exit, { slot: "slot-other" })),
  },
  {
    name: "a token presented under another username",
    reason: "username",
    token: (exit) => signLeaseToken(SECRET, leaseClaims(exit)),
    username: "another-lease",
  },
  {
    name: "a token whose exit the slot no longer holds",
    reason: "exit-not-held",
    token: () => signLeaseToken(SECRET, leaseClaims("198.51.100.99:40099")),
  },
];

for (const refusal of refusalCases) {
  test(`a refusal for ${refusal.name} is logged once as reason=${refusal.reason}`, async () => {
    const exit = "198.51.100.15:40006";
    const log: string[] = [];
    const server = await startGateway({
      secret: SECRET,
      slot: SLOT,
      dials: new Map([[exit, recordingDialer([])]]),
      refusalWindowMs: 1,
      sweepIntervalMs: 60_000,
      log: (line) => log.push(line),
    });

    try {
      const token = await refusal.token(exit);
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const peer = await LeasePeer.open(server.port);
        try {
          assert.equal(await peer.greet([0x02]), 0x02);
          assert.deepEqual(
            [...(await peer.authenticate(refusal.username ?? "lease-0001", token))],
            [0x01, 0x01],
            "the token is refused on the wire",
          );
          await peer.waitForClose();
        } finally {
          peer.close();
        }
      }

      const lines = log.filter((line) => line.includes("lease=lease-0001"));
      assert.equal(lines.length, 1, "two attempts produce one line, not two");
      assert.ok(
        lines[0]!.includes(`reason=${refusal.reason}`),
        `the line names reason=${refusal.reason}, got: ${lines[0] ?? ""}`,
      );
      assert.equal(lines[0]!.includes(SECRET), false, "the secret is never logged");
      assert.equal(lines[0]!.includes(token), false, "the token is never logged");
    } finally {
      await server.close();
    }
  });
}
