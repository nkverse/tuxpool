/**
 * A Slot's Gateway, driven over the fake relay.
 *
 * The Gateway belongs to the Slot, so its life is the hold's life: it starts once
 * the Slot holds an Exit, serves the address the report publishes, and stops
 * before the last report says the Cycle is over.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import test from "node:test";

import type { BucketState } from "./bucket.ts";
import { LEASE_TOKEN_VERSION, signLeaseToken, type GatewayAddress } from "./pool/protocol.ts";
import type { RunnerReport } from "./pool/protocol.ts";
import {
  MemoryRegistry,
  type ExitRecord,
  type PoolRegistry,
  type RegisterResult,
} from "./pool/registry.ts";
import { runSlot, type SlotOptions } from "./runner.ts";
import type { ProbeResult } from "./tree.ts";
import type { TunnelSpawn } from "./tunnel.ts";
import { FakeRelay, type FakeChange } from "./tuxler/fake-relay.ts";

const EMAIL = "operator@example.test";
const PASSWORD = "correct-horse-battery";
const LEASE_SECRET = "slot-lease-secret";
const TUNNEL_FIXTURE = fileURLToPath(new URL("./fixtures/fake-ssh.mjs", import.meta.url));

const probeOk = async (input: { ip: string }): Promise<ProbeResult> => ({
  kind: "ok",
  ip: input.ip,
  country: "US",
});

const TUNNELS = {
  "server1.ipsharkk.com": "forward" as const,
  "127.0.0.1": "forward" as const,
  "chatty.example.test": "echo" as const,
};

const idleBucket = (): BucketState => ({
  clientIp: "203.0.113.9",
  changesUsed: 0,
  changesLimit: 10,
  premium: false,
  resetAt: null,
  tier: "free",
});

function distinctChanges(count: number): FakeChange[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: "changed" as const,
    ip: `198.51.100.${10 + index}`,
  }));
}

interface TunnelSeam {
  spawn: TunnelSpawn;
  calls: string[][];
}

/**
 * A real fixture child in place of ssh. By default it allocates the Gateway's
 * own port, so a report's address is reachable from the test process and the
 * reporter proves a published address rather than a loopback short cut.
 */
function tunnelSeam(env: Record<string, string> = {}): TunnelSeam {
  const calls: string[][] = [];
  return {
    calls,
    spawn: (_command, args, options) => {
      calls.push([...args]);
      return spawn(process.execPath, [TUNNEL_FIXTURE, ...args], {
        ...options,
        env: { ...process.env, FAKE_SSH_ALLOCATED: "gateway", ...env },
      });
    },
  };
}

/** Slot defaults for the gateway tests; the hold is milliseconds, not minutes. */
function options(relay: FakeRelay, extra: Partial<SlotOptions> = {}): SlotOptions {
  return {
    email: EMAIL,
    password: PASSWORD,
    relayHost: "127.0.0.1",
    roots: 1,
    branch: 2,
    country: "any",
    holdMinutes: 0.003,
    pacingMs: 0,
    tickMs: 5,
    probeIntervalMs: 0,
    resolveEndpoint: relay.resolve,
    probe: probeOk,
    bucketReader: async () => idleBucket(),
    tunnel: { host: "relay.example.test", user: "operator", spawn: tunnelSeam().spawn },
    log: () => {},
    ...extra,
  };
}

async function refillRelay(): Promise<FakeRelay> {
  return FakeRelay.start({
    changes: distinctChanges(30),
    changesUsed: 0,
    changesLimit: 10,
    tunnelHosts: TUNNELS,
  });
}

/** Keeps every registration, so the token can name a child's registry key. */
class RecordingRegistry implements PoolRegistry {
  private readonly inner = new MemoryRegistry();
  readonly registered: ExitRecord[] = [];

  async register(record: ExitRecord, now?: number): Promise<RegisterResult> {
    this.registered.push(record);
    return this.inner.register(record, now);
  }

  async heartbeat(slot: string, now?: number): Promise<void> {
    return this.inner.heartbeat(slot, now);
  }

  async prune(ttlMs: number, now?: number): Promise<ExitRecord[]> {
    return this.inner.prune(ttlMs, now);
  }

  async unregister(ip: string, port: number, slot: string): Promise<boolean> {
    return this.inner.unregister(ip, port, slot);
  }

  async list(): Promise<ExitRecord[]> {
    return this.inner.list();
  }
}

/** A TCP connection against the address a report published. */
function reachable(address: GatewayAddress): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: address.host, port: address.port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

function nextChunk(socket: net.Socket): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const cleanup = (): void => {
      socket.off("data", onData);
      socket.off("close", onClose);
      socket.off("error", onClose);
    };
    const onData = (chunk: Buffer): void => {
      cleanup();
      resolve(chunk);
    };
    const onClose = (): void => {
      cleanup();
      resolve(null);
    };
    socket.on("data", onData);
    socket.on("close", onClose);
    socket.on("error", onClose);
  });
}

async function readBytes(socket: net.Socket, size: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  while (length < size) {
    const chunk = await nextChunk(socket);
    if (chunk === null) throw new Error(`socket closed after ${length} of ${size} bytes`);
    chunks.push(chunk);
    length += chunk.length;
  }
  return Buffer.concat(chunks).subarray(0, size);
}

/** One leased CONNECT through the Slot's Gateway, echoed back by the fake relay. */
async function leaseEcho(
  address: GatewayAddress,
  exit: string,
  host: string,
): Promise<string> {
  const token = await signLeaseToken(LEASE_SECRET, {
    version: LEASE_TOKEN_VERSION,
    lease: "lease-child",
    slot: "local",
    exit,
    expiresAt: Date.now() + 60_000,
  });
  const socket = net.connect({ host: address.host, port: address.port });
  socket.setNoDelay(true);
  try {
    await once(socket, "connect");
    socket.write(Buffer.from([0x05, 0x01, 0x02]));
    assert.deepEqual([...(await readBytes(socket, 2))], [0x05, 0x02]);

    const username = Buffer.from("lease-child", "latin1");
    const password = Buffer.from(token, "latin1");
    socket.write(
      Buffer.concat([
        Buffer.from([0x01, username.length]),
        username,
        Buffer.from([password.length]),
        password,
      ]),
    );
    assert.deepEqual([...(await readBytes(socket, 2))], [0x01, 0x00]);

    const name = Buffer.from(host, "latin1");
    socket.write(
      Buffer.concat([
        Buffer.from([0x05, 0x01, 0x00, 0x03, name.length]),
        name,
        Buffer.from([0x00, 0x50]),
      ]),
    );
    const reply = await readBytes(socket, 10);
    assert.equal(reply[1], 0x00, "the lease is granted");

    const payload = Buffer.from("hello-through-the-child", "latin1");
    socket.write(payload);
    return (await readBytes(socket, payload.length)).toString("latin1");
  } finally {
    socket.destroy();
  }
}

test("a slot that holds an exit reports the gateway that serves it", async () => {
  const relay = await refillRelay();
  const reports: RunnerReport[] = [];
  let listening: Promise<boolean> | null = null;
  try {
    const result = await runSlot({
      ...options(relay),
      slot: "local",
      leaseSecret: LEASE_SECRET,
      report: (report) => {
        reports.push(report);
        const gateway = report.gateway ?? null;
        if (gateway !== null && listening === null) listening = reachable(gateway);
      },
    });

    const served = reports
      .map((report) => report.gateway ?? null)
      .find((gateway) => gateway !== null);
    assert.ok(served !== null && served !== undefined, "a holding report publishes an address");
    assert.ok(
      reports
        .filter((report) => report.gateway !== null)
        .every((report) => report.gatewayReason === null),
      "a published gateway carries no gateway-null reason",
    );
    assert.equal(served.host, "127.0.0.1");
    assert.ok(served.port > 0);
    assert.equal(await listening, true, "the published port accepts a connection while held");
    assert.ok(result.leasable > 0, "the address belongs to a Slot that still holds exits");
  } finally {
    await relay.close();
  }
});

test("the gateway stops when the cycle ends and the slot reports no address", async () => {
  const relay = await refillRelay();
  const reports: RunnerReport[] = [];
  let served: GatewayAddress | null = null;
  try {
    await runSlot({
      ...options(relay, { holdMinutes: 0.002 }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
      report: (report) => {
        reports.push(report);
        served = report.gateway ?? served;
      },
    });

    const address = served;
    assert.ok(address !== null, "the slot published an address before it ended");
    assert.equal(reports.at(-1)?.gateway, null, "the final report carries no address");
    assert.equal(await reachable(address), false, "the gateway port is closed");
  } finally {
    await relay.close();
  }
});

test("the holding report carries the hold deadline and the final report clears it", async () => {
  const relay = await refillRelay();
  const reports: RunnerReport[] = [];
  try {
    await runSlot({
      ...options(relay, { holdMinutes: 0.01 }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
      report: (report) => reports.push(report),
    });

    const holding = reports.filter((report) => report.gateway !== null);
    assert.ok(holding.length > 0, "the slot reported its hold");
    const deadlines = new Set(holding.map((report) => report.holdUntil));
    assert.equal(deadlines.size, 1, "every holding report names the same deadline");
    const [deadline] = [...deadlines];
    assert.equal(typeof deadline, "number", "a holding report carries its hold deadline");
    assert.equal(reports.at(-1)?.holdUntil, null, "the final report clears it");
    assert.equal(reports.at(-1)?.gateway, null, "the final report carries no address");
    assert.ok(
      reports
        .filter((report) => report.phase === "building")
        .every((report) => report.holdUntil === null),
      "before the hold there is no deadline to report",
    );
  } finally {
    await relay.close();
  }
});

test("a blank lease secret starts no gateway and reports no address", async () => {
  const relay = await refillRelay();
  const reports: RunnerReport[] = [];
  try {
    await runSlot({
      ...options(relay, { holdMinutes: 0.002 }),
      slot: "local",
      report: (report) => reports.push(report),
    });

    assert.ok(reports.length > 0, "the slot reported its hold");
    assert.ok(
      reports.every((report) => report.gateway === null),
      "no lease key means no address",
    );
    assert.ok(
      reports.every((report) => report.gatewayReason === "lease-credential-missing"),
      "a blank lease secret is named as the reason no address is published",
    );
  } finally {
    await relay.close();
  }
});

test("a tunnel that dies publishes no gateway and the slot keeps holding", async () => {
  const relay = await refillRelay();
  const seam = tunnelSeam({ FAKE_SSH_EXIT_AFTER_MS: "150" });
  const reports: RunnerReport[] = [];
  try {
    const result = await runSlot({
      ...options(relay, {
        holdMinutes: 0.02,
        tickMs: 10,
        tunnel: { host: "relay.example.test", user: "operator", spawn: seam.spawn },
      }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
      report: (report) => reports.push(report),
    });

    const first = reports.findIndex((report) => report.gateway !== null);
    assert.ok(first >= 0, "the tunnel published an address");
    const died = reports.findIndex(
      (report, index) => index > first && report.gateway === null,
    );
    assert.ok(died > first, "the tunnel's death published no address");
    assert.equal(reports[died]?.phase, "holding", "the slot was still in its hold");
    assert.ok(
      reports.slice(died).every((report) => report.gateway === null),
      "no address is published after the tunnel died",
    );
    assert.ok(
      reports.slice(died).every((report) => report.gatewayReason === "tunnel-failed"),
      "a died tunnel is named as the reason no address is published",
    );
    assert.ok(result.leasable > 0, "the slot still holds its exits");
  } finally {
    await relay.close();
  }
});

test("blank relay config leaves the local gateway unpublished", async () => {
  const relay = await refillRelay();
  const seam = tunnelSeam();
  const reports: RunnerReport[] = [];
  try {
    const result = await runSlot({
      ...options(relay, {
        holdMinutes: 0.002,
        tunnel: { host: " ", user: "", spawn: seam.spawn },
      }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
      report: (report) => reports.push(report),
    });

    assert.equal(seam.calls.length, 0, "no ssh process is started");
    assert.ok(reports.length > 0, "the slot reported its hold");
    assert.ok(
      reports.every((report) => report.gateway === null),
      "no tunnel config means no published address",
    );
    assert.ok(
      reports.every((report) => report.gatewayReason === "tunnel-not-published"),
      "an unconfigured tunnel is named as not yet published, not failed",
    );
    assert.ok(result.leasable > 0, "the slot still holds its exits");
  } finally {
    await relay.close();
  }
});

test("an invalid tunnel is no supply without ending the cycle", async () => {
  const relay = await refillRelay();
  const seam = tunnelSeam({ FAKE_SSH_SILENT: "1", FAKE_SSH_EXIT_AFTER_MS: "10" });
  const reports: RunnerReport[] = [];
  try {
    const result = await runSlot({
      ...options(relay, {
        holdMinutes: 0.002,
        tunnel: { host: "relay.example.test", user: "operator", spawn: seam.spawn },
      }),
      slot: "local",
      leaseSecret: LEASE_SECRET,
      report: (report) => reports.push(report),
    });

    assert.equal(seam.calls.length, 1, "one attempt, never a retry loop");
    assert.ok(
      reports.every((report) => report.gateway === null),
      "a refused tunnel publishes no address",
    );
    assert.ok(
      reports.at(-1)?.gatewayReason === "tunnel-failed",
      "a tunnel that could not start is named as failed",
    );
    assert.ok(result.leasable > 0, "the cycle continues with its exits");
  } finally {
    await relay.close();
  }
});

test("a routed slot reports the stable endpoint and never the relay port", async () => {
  const relay = await refillRelay();
  const seam = tunnelSeam();
  const routes: { slot: string; port: number }[] = [];
  const reports: RunnerReport[] = [];
  const fetches: string[] = [];
  try {
    const result = await runSlot({
      ...options(relay, {
        holdMinutes: 0.02,
        heartbeatMs: 40,
        tunnel: {
          host: "relay.example.test",
          user: "operator",
          requestedPort: 39100,
          spawn: seam.spawn,
        },
        relay: {
          stable: { host: "relay.example.test", port: 1080 },
          token: "route-token",
          acceptTimeoutMs: 20,
          pickLocalPort: async () => 18787,
          fetch: async (input, init) => {
            fetches.push(String(input));
            routes.push(JSON.parse(String(init?.body)) as { slot: string; port: number });
            return new Response("{}", { status: 200 });
          },
        },
      }),
      slot: "slot-3",
      leaseSecret: LEASE_SECRET,
      report: (report) => reports.push(report),
    });

    const published = reports
      .map((report) => report.gateway ?? null)
      .filter((gateway) => gateway !== null);
    assert.ok(published.length > 0, "the slot reported the stable endpoint");
    assert.ok(
      published.every(
        (gateway) => gateway.host === "relay.example.test" && gateway.port === 1080,
      ),
      "every reported gateway is the stable endpoint",
    );
    assert.ok(
      published.every((gateway) => gateway.port !== 39100),
      "the allocated relay port never reaches a report",
    );
    assert.deepEqual(routes[0], { slot: "slot-3", port: 39100 });
    assert.ok(
      fetches.every((url) => url === "http://127.0.0.1:18787/v1/route"),
      "the admin is reached over the loopback local forward",
    );
    assert.ok(routes.length > 1, "the route is refreshed on each heartbeat");
    assert.ok(result.leasable > 0, "the slot still holds its exits");
  } finally {
    await relay.close();
  }
});

test("a lease token for a child exit is dialled through its ancestors", async () => {
  const relay = await refillRelay();
  const registry = new RecordingRegistry();
  let exchange: Promise<string> | null = null;
  try {
    await runSlot({
      ...options(relay, { holdMinutes: 0.02 }),
      registry,
      slot: "local",
      leaseSecret: LEASE_SECRET,
      report: (report) => {
        const gateway = report.gateway ?? null;
        if (gateway === null || exchange !== null) return;
        const child = registry.registered.find(
          (record) => record.slot === "local" && record.depth === 1,
        );
        if (child === undefined) return;
        exchange = leaseEcho(gateway, `${child.ip}:${child.port}`, "chatty.example.test");
      },
    });

    const pending = exchange;
    assert.ok(pending !== null, "the gateway and a child exit were published");
    assert.equal(await pending, "hello-through-the-child");
  } finally {
    await relay.close();
  }
});
