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

function leaseClaims(exit: string): LeaseClaims {
  return {
    version: LEASE_TOKEN_VERSION,
    lease: "lease-0001",
    slot: SLOT,
    exit,
    expiresAt: Date.now() + 60_000,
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
