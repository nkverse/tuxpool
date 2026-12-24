/**
 * The shared cross-repo contract fixtures, driven through this consumer.
 *
 * The fixture file is byte-identical in tuxpool and cpaa: the same payloads
 * the fake pool feed in cpaa consumes are the ones this client is fed here.
 * Expected values below are literals from the live-proxy-funnel spec, not
 * values read back out of the fixture, so a fixture edit that drifts from
 * the spec fails here.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  connectLeaseClient,
  type LeaseClock,
  type WebSocketLike,
} from "./index.ts";
import type { ClientMessage, ServerMessage } from "./types.ts";

interface ContractFixtures {
  lease: ServerMessage;
  leaseLost: ServerMessage;
  snapshot: ServerMessage;
  demand: ClientMessage;
  runnerReport: ClientMessage;
  runnerReportChannelDown: ClientMessage;
  runnerReportLegacy: ClientMessage;
}

const fixtures = JSON.parse(
  readFileSync(
    new URL("../../protocol/src/fixtures/contract.json", import.meta.url),
    "utf8",
  ),
) as ContractFixtures;

class FakeSocket implements WebSocketLike {
  readonly sent: string[] = [];
  readonly #listeners = new Map<string, Array<(event: any) => void>>();

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.emit("close", {});
  }

  addEventListener(type: string, listener: (event: any) => void): void {
    const bucket = this.#listeners.get(type) ?? [];
    bucket.push(listener);
    this.#listeners.set(type, bucket);
  }

  emit(type: string, event: any = {}): void {
    for (const listener of [...(this.#listeners.get(type) ?? [])]) listener(event);
  }

  receive(message: unknown): void {
    this.emit("message", { data: JSON.stringify(message) });
  }

  get messages(): any[] {
    return this.sent.map((line) => JSON.parse(line));
  }
}

const FIXED_NOW = 1_760_000_000_000;

const clock: LeaseClock = {
  now: () => FIXED_NOW,
  setTimeout: () => 0,
  clearTimeout: () => {},
};

async function connectWithFixtureDemand() {
  assert.equal(fixtures.demand.type, "demand");
  if (fixtures.demand.type !== "demand") throw new Error("demand fixture shape");
  const sockets: FakeSocket[] = [];
  const connecting = connectLeaseClient({
    url: "https://pool.example/",
    token: "consumer-token",
    parallel: fixtures.demand.parallel,
    country: fixtures.demand.country ?? null,
    clock,
    fetch: (async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({ ticket: "ticket-1", expiresAt: 1 }),
      }) as unknown as Response) as typeof fetch,
    socketFactory: (url) => {
      void url;
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
  });
  for (let spins = 0; sockets.length === 0; spins++) {
    if (spins > 1000) throw new Error("timed out waiting for socket");
    await new Promise((resolve) => setImmediate(resolve));
  }
  const socket = sockets[0]!;
  socket.receive({ type: "hello", role: "consumer", slot: null, snapshot: null });
  const client = await connecting;
  return { client, socket };
}

test("the snapshot fixture is schema 10 with vpngate, auto slots, config defaults and tunnel health", () => {
  const message: ServerMessage = fixtures.snapshot;
  assert.equal(message.type, "snapshot");
  if (message.type !== "snapshot") return;
  const snapshot = message.snapshot;
  assert.equal(snapshot.schema, 10);
  assert.equal(snapshot.proxyHealth.bySource?.vpngate?.live, 1);
  assert.equal(snapshot.config.defaults.autoSpawnEnabled, true);
  assert.equal(snapshot.config.defaults.maxTotalSlots, 8);
  assert.equal(snapshot.config.defaults.vpnTunnelCap, 32);
  assert.equal(snapshot.slots.find((slot) => slot.slot === "auto-0")?.auto, true);
  assert.deepEqual(snapshot.slots.find((slot) => slot.slot === "slot-1")?.tunnelHealth, {
    egressNode: "vpngate:egress.opengw.net",
    activeUsExitTunnels: 2,
    lastRefreshAt: 1_759_999_900_000,
    onlineUsNodes: 32,
    stale: false,
  });
});

test("the demand fixture is declared verbatim on hello", async () => {
  const { client, socket } = await connectWithFixtureDemand();
  try {
    assert.deepEqual(socket.messages, [{ type: "demand", parallel: 3, country: "DE" }]);
  } finally {
    client.close();
  }
});

test("the lease fixture is yielded unchanged with a session for its gateway", async () => {
  const { client, socket } = await connectWithFixtureDemand();
  try {
    socket.receive(fixtures.lease);
    const result = await client.next(50);
    assert.equal(result.kind, "lease");
    if (result.kind !== "lease") return;
    assert.deepEqual(result.lease, {
      id: "lease-1",
      slot: "slot-1",
      exitIp: "203.0.113.7",
      gateway: { host: "gw.tuxpool.test", port: 1080 },
      username: "lease-1",
      password: "signed-token-1",
      country: "DE",
      issuedAt: 1_760_000_000_000,
      expiresAt: 1_760_001_800_000,
    });
    assert.equal(
      result.session.proxyUrl,
      "socks5://lease-1:signed-token-1@gw.tuxpool.test:1080",
    );
  } finally {
    client.close();
  }
});

test("a Lease with an additive source and feed is yielded with them preserved", async () => {
  const { client, socket } = await connectWithFixtureDemand();
  try {
    if (fixtures.lease.type !== "lease") throw new Error("lease fixture shape");
    socket.receive({
      type: "lease",
      lease: {
        ...fixtures.lease.lease,
        source: "p2p-residential",
        feed: "stormsia",
      },
    });
    const result = await client.next(50);
    assert.equal(result.kind, "lease");
    if (result.kind !== "lease") return;
    assert.equal(result.lease.source, "p2p-residential");
    assert.equal(result.lease.feed, "stormsia");
    assert.equal(result.session.lease.source, "p2p-residential");
  } finally {
    client.close();
  }
});

test("a legacy Lease without source still decodes and stays unchanged", async () => {
  const { client, socket } = await connectWithFixtureDemand();
  try {
    socket.receive(fixtures.lease);
    const result = await client.next(50);
    assert.equal(result.kind, "lease");
    if (result.kind !== "lease") return;
    assert.equal("source" in result.lease, false);
    assert.equal("feed" in result.lease, false);
  } finally {
    client.close();
  }
});

test("the lease-lost fixture is yielded as the terminal loss for that lease", async () => {
  const { client, socket } = await connectWithFixtureDemand();
  try {
    socket.receive(fixtures.lease);
    assert.equal((await client.next(50)).kind, "lease");
    socket.receive(fixtures.leaseLost);
    assert.deepEqual(await client.next(50), {
      kind: "lost",
      id: "lease-1",
      reason: "dead",
    });
  } finally {
    client.close();
  }
});
