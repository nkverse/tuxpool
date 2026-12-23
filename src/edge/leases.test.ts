/**
 * The Lease allocator, exercised as a pure decision.
 *
 * Exclusivity, the country match, and the per-consumer bound are decided here
 * once, so the Durable Object never has to re-prove them. Every case builds the
 * same three facts the object holds: the current Leases, the live Exits, and the
 * Slots that reported a Gateway.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { exitIdentity, type ExitRecord, type SlotView } from "../pool/protocol.ts";
import {
  MAX_CONSUMER_PARALLEL,
  MAX_CONSUMER_PARALLEL_CEILING,
  allocateLeases,
  clampParallel,
  countLeasable,
  readMaxConsumerParallel,
  surplusLeaseIds,
  type LeaseAssignment,
  type LeaseDemand,
} from "./leases.ts";

const NOW = 1_700_000_000_000;

function exit(over: Partial<ExitRecord> & Pick<ExitRecord, "ip" | "slot">): ExitRecord {
  return {
    relayHost: "server53.ipsharkk.com",
    port: 30_000,
    depth: 0,
    via: [],
    country: "United States",
    city: null,
    bucket: "203.0.113.9",
    live: true,
    source: "tuxler",
    firstSeen: NOW,
    lastSeen: NOW,
    ...over,
  };
}

function slot(over: Partial<SlotView> & Pick<SlotView, "slot">): SlotView {
  return {
    desired: "running",
    bucket: "203.0.113.9",
    country: "US",
    connected: true,
    leasable: 5,
    uniqueIps: 5,
    changesSpent: 0,
    allowance: null,
    runId: null,
    gateway: { host: "127.0.0.1", port: 41_000 },
    holdUntil: null,
    connectedAt: NOW,
    lastSeen: NOW,
    runtime: "holding",
    runtimeLabel: "holding",
    runtimeTone: "success",
    runtimeSince: NOW,
    runtimeDeadlineMs: null,
    runtimeDeadlineAt: null,
    actions: [],
    ...over,
  };
}

function demand(
  consumer: string,
  parallel: number,
  country: string | null = null,
): LeaseDemand {
  return { consumer, parallel, country };
}

const keys = (assignments: LeaseAssignment[]): string[] =>
  assignments.map((assignment) => exitIdentity(assignment.exit));

test("P2P residential identities are namespaced and allocate alongside distinct Tuxler Exits", () => {
  const tuxler = exit({
    ip: "198.51.100.1",
    port: 30_001,
    slot: "slot-a",
    firstSeen: 1,
  });
  const p2p = exit({
    ip: "198.51.100.2",
    port: 1080,
    slot: "slot-a",
    source: "p2p-residential",
    protocol: "socks5",
    host: "198.51.100.2",
    feed: "stormsia",
    firstSeen: 2,
  });
  const slots = [slot({ slot: "slot-a" })];
  const assignments = allocateLeases({
    leases: [],
    exits: [tuxler, p2p],
    slots,
    demands: [demand("consumer-1", 2)],
    reserved: [],
    now: NOW,
  });
  assert.deepEqual(keys(assignments).sort(), [
    "198.51.100.1:30001",
    "p2p:socks5:198.51.100.2:1080",
  ]);
  assert.equal(countLeasable({ leases: [], exits: [tuxler, p2p], slots, now: NOW }), 2);

  const heldP2p = allocateLeases({
    leases: [
      {
        consumer: "consumer-1",
        exit: "p2p:socks5:198.51.100.2:1080",
        expiresAt: NOW + 60_000,
      },
    ],
    exits: [tuxler, p2p],
    slots,
    demands: [demand("consumer-2", 2)],
    reserved: [],
    now: NOW,
  });
  assert.deepEqual(keys(heldP2p), ["198.51.100.1:30001"], "holding the P2P key leaves the Tuxler key free");
});

test("an Exit whose proxy key is excluded is not leased or counted, and clears when the exclusion lifts", () => {
  const p2p = exit({
    ip: "198.51.100.2",
    port: 1080,
    slot: "slot-a",
    source: "p2p-residential",
    protocol: "socks5",
    host: "192.0.2.20",
    feed: "stormsia",
  });
  const tuxler = exit({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" });
  const slots = [slot({ slot: "slot-a" })];
  const excluded = new Set(["socks5:192.0.2.20:1080"]);
  assert.equal(
    countLeasable({ leases: [], exits: [tuxler, p2p], slots, now: NOW, excludedProxyKeys: excluded }),
    1,
  );
  assert.deepEqual(
    keys(
      allocateLeases({
        leases: [],
        exits: [tuxler, p2p],
        slots,
        demands: [demand("consumer-1", 2)],
        reserved: [],
        now: NOW,
        excludedProxyKeys: excluded,
      }),
    ),
    ["198.51.100.1:30001"],
    "a Tuxler Exit is unaffected by the proxy-key exclusion",
  );
  assert.equal(
    countLeasable({ leases: [], exits: [tuxler, p2p], slots, now: NOW }),
    2,
    "clearing the exclusion restores the P2P Exit",
  );
  assert.deepEqual(
    keys(
      allocateLeases({
        leases: [],
        exits: [tuxler, p2p],
        slots,
        demands: [demand("consumer-1", 2)],
        reserved: [],
        now: NOW,
      }),
    ).sort(),
    ["198.51.100.1:30001", "p2p:socks5:192.0.2.20:1080"],
  );
});

test("allocation tie-break is source-neutral and never orders by the P2P identity prefix", () => {
  const slots = [slot({ slot: "slot-a" })];
  const p2pLowerIp = exit({
    ip: "198.51.100.1",
    port: 1080,
    slot: "slot-a",
    source: "p2p-residential",
    protocol: "socks5",
    host: "192.0.2.10",
    firstSeen: NOW,
  });
  const tuxlerHigherIp = exit({
    ip: "198.51.100.2",
    port: 30_001,
    slot: "slot-a",
    firstSeen: NOW,
  });
  const first = allocateLeases({
    leases: [],
    exits: [tuxlerHigherIp, p2pLowerIp],
    slots,
    demands: [demand("consumer-1", 1)],
    reserved: [],
    now: NOW,
  });
  assert.deepEqual(
    keys(first),
    ["p2p:socks5:192.0.2.10:1080"],
    "the lower exit IP wins the tie whether its source is Tuxler or P2P",
  );

  const tuxlerLowerIp = exit({
    ip: "198.51.100.1",
    port: 30_001,
    slot: "slot-a",
    firstSeen: NOW,
  });
  const p2pHigherIp = exit({
    ip: "198.51.100.2",
    port: 1080,
    slot: "slot-a",
    source: "p2p-residential",
    protocol: "socks5",
    host: "192.0.2.10",
    firstSeen: NOW,
  });
  const second = allocateLeases({
    leases: [],
    exits: [p2pHigherIp, tuxlerLowerIp],
    slots,
    demands: [demand("consumer-1", 1)],
    reserved: [],
    now: NOW,
  });
  assert.deepEqual(keys(second), ["198.51.100.1:30001"]);
});

test("an exact mixed-source tie keeps insertion order in either direction", () => {
  const slots = [slot({ slot: "slot-a" })];
  const p2p = exit({
    ip: "198.51.100.1",
    port: 1080,
    slot: "slot-a",
    source: "p2p-residential",
    protocol: "socks5",
    host: "192.0.2.10",
    firstSeen: NOW,
  });
  const tuxler = exit({
    ip: "198.51.100.1",
    port: 1080,
    slot: "slot-a",
    firstSeen: NOW,
  });
  const tuxlerFirst = allocateLeases({
    leases: [],
    exits: [tuxler, p2p],
    slots,
    demands: [demand("consumer-1", 1)],
    reserved: [],
    now: NOW,
  });
  assert.deepEqual(keys(tuxlerFirst), ["198.51.100.1:1080"]);
  const p2pFirst = allocateLeases({
    leases: [],
    exits: [p2p, tuxler],
    slots,
    demands: [demand("consumer-1", 1)],
    reserved: [],
    now: NOW,
  });
  assert.deepEqual(
    keys(p2pFirst),
    ["p2p:socks5:192.0.2.10:1080"],
    "neither source is preferred when every source-neutral key ties",
  );
});

test("a demand of three receives at most three Leases from five live Exits", () => {
  const exits = Array.from({ length: 5 }, (_, index) =>
    exit({ ip: `198.51.100.${index + 1}`, port: 30_000 + index, slot: "slot-a" }),
  );

  const assignments = allocateLeases({
    leases: [],
    exits,
    slots: [slot({ slot: "slot-a" })],
    demands: [demand("consumer-1", 3)],
    reserved: [],
    now: NOW,
  });

  assert.equal(assignments.length, 3);
  assert.deepEqual(keys(assignments), [
    "198.51.100.1:30000",
    "198.51.100.2:30001",
    "198.51.100.3:30002",
  ]);
});

test("two consumers never receive the same Exit", () => {
  const exits = Array.from({ length: 4 }, (_, index) =>
    exit({ ip: `198.51.100.${index + 1}`, port: 30_000 + index, slot: "slot-a" }),
  );

  const assignments = allocateLeases({
    leases: [],
    exits,
    slots: [slot({ slot: "slot-a" })],
    demands: [demand("consumer-1", 2), demand("consumer-2", 2)],
    reserved: [],
    now: NOW,
  });

  const first = assignments.filter((entry) => entry.consumer === "consumer-1");
  const second = assignments.filter((entry) => entry.consumer === "consumer-2");
  assert.equal(first.length, 2);
  assert.equal(second.length, 2);
  assert.equal(new Set(keys(assignments)).size, 4, "every Exit is handed out once");
  assert.deepEqual(
    keys(first).filter((key) => keys(second).includes(key)),
    [],
    "the two consumers hold disjoint Exits",
  );
});

test("an Exit under an active Lease is not offered again", () => {
  const exits = [
    exit({ ip: "198.51.100.1", port: 30_001, slot: "slot-a", firstSeen: 1 }),
    exit({ ip: "198.51.100.2", port: 30_002, slot: "slot-a", firstSeen: 2 }),
  ];

  const assignments = allocateLeases({
    leases: [
      { consumer: "consumer-1", exit: "198.51.100.1:30001", expiresAt: NOW + 60_000 },
    ],
    exits,
    slots: [slot({ slot: "slot-a" })],
    demands: [demand("consumer-2", 2)],
    reserved: [],
    now: NOW,
  });

  assert.deepEqual(keys(assignments), ["198.51.100.2:30002"]);
});

test("an expired Lease frees its Exit for the next consumer", () => {
  const exits = [exit({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" })];

  const assignments = allocateLeases({
    leases: [
      { consumer: "consumer-1", exit: "198.51.100.1:30001", expiresAt: NOW - 1 },
    ],
    exits,
    slots: [slot({ slot: "slot-a" })],
    demands: [demand("consumer-2", 1)],
    reserved: [],
    now: NOW,
  });

  assert.deepEqual(keys(assignments), ["198.51.100.1:30001"]);
});

test("a consumer's current Leases count against its parallel demand", () => {
  const exits = [
    exit({ ip: "198.51.100.1", port: 30_001, slot: "slot-a", firstSeen: 1 }),
    exit({ ip: "198.51.100.2", port: 30_002, slot: "slot-a", firstSeen: 2 }),
  ];

  const assignments = allocateLeases({
    leases: [
      { consumer: "consumer-1", exit: "198.51.100.9:30009", expiresAt: NOW + 60_000 },
    ],
    exits,
    slots: [slot({ slot: "slot-a" })],
    demands: [demand("consumer-1", 2)],
    reserved: [],
    now: NOW,
  });

  assert.equal(assignments.length, 1, "one active Lease leaves room for one more");
});

test("an Exit qualifies only when its Slot is connected, has a Gateway, and the Exit is live", () => {
  const exits = [
    exit({ ip: "198.51.100.1", port: 30_001, slot: "slot-good" }),
    exit({ ip: "198.51.100.2", port: 30_002, slot: "slot-offline" }),
    exit({ ip: "198.51.100.3", port: 30_003, slot: "slot-no-gateway" }),
    exit({ ip: "198.51.100.4", port: 30_004, slot: "slot-dead", live: false }),
  ];

  const assignments = allocateLeases({
    leases: [],
    exits,
    slots: [
      slot({ slot: "slot-good" }),
      slot({ slot: "slot-offline", connected: false }),
      slot({ slot: "slot-no-gateway", gateway: null }),
      slot({ slot: "slot-dead" }),
    ],
    demands: [demand("consumer-1", 4)],
    reserved: [],
    now: NOW,
  });

  assert.deepEqual(keys(assignments), ["198.51.100.1:30001"]);
  assert.deepEqual(assignments[0]?.gateway, { host: "127.0.0.1", port: 41_000 });
});

test("an Exit with no Slot view is never leased", () => {
  const assignments = allocateLeases({
    leases: [],
    exits: [exit({ ip: "198.51.100.1", port: 30_001, slot: "slot-unknown" })],
    slots: [],
    demands: [demand("consumer-1", 1)],
    reserved: [],
    now: NOW,
  });

  assert.deepEqual(assignments, []);
});

test("a null country demand accepts any country and an ISO or display name matches case-insensitively", () => {
  const exits = [
    exit({
      ip: "198.51.100.1",
      port: 30_001,
      slot: "slot-a",
      country: "United States",
      relayCountryIso: "US",
      firstSeen: 1,
    }),
    exit({
      ip: "198.51.100.2",
      port: 30_002,
      slot: "slot-a",
      country: "Germany",
      relayCountryIso: "DE",
      firstSeen: 2,
    }),
  ];
  const slots = [slot({ slot: "slot-a" })];

  const any = allocateLeases({
    leases: [],
    exits,
    slots,
    demands: [demand("consumer-any", 2, null)],
    reserved: [],
    now: NOW,
  });
  assert.equal(any.length, 2);

  const iso = allocateLeases({
    leases: [],
    exits,
    slots,
    demands: [demand("consumer-iso", 2, "de")],
    reserved: [],
    now: NOW,
  });
  assert.deepEqual(keys(iso), ["198.51.100.2:30002"]);

  const name = allocateLeases({
    leases: [],
    exits,
    slots,
    demands: [demand("consumer-name", 2, "united states")],
    reserved: [],
    now: NOW,
  });
  assert.deepEqual(keys(name), ["198.51.100.1:30001"]);
});

test("a country with no matching Exit yields no Lease", () => {
  const assignments = allocateLeases({
    leases: [],
    exits: [
      exit({
        ip: "198.51.100.1",
        port: 30_001,
        slot: "slot-a",
        country: "Germany",
        relayCountryIso: "DE",
      }),
    ],
    slots: [slot({ slot: "slot-a" })],
    demands: [demand("consumer-1", 1, "US")],
    reserved: [],
    now: NOW,
  });

  assert.deepEqual(assignments, []);
});

test("parallel is clamped to zero through the maximum", () => {
  assert.equal(clampParallel(-3), 0);
  assert.equal(clampParallel(0), 0);
  assert.equal(clampParallel(3.9), 3);
  assert.equal(MAX_CONSUMER_PARALLEL, 64);
  assert.equal(clampParallel(1_000), MAX_CONSUMER_PARALLEL);
  assert.equal(clampParallel(Number.NaN), 0);
  assert.equal(clampParallel(50, 10), 10, "a configured ceiling bounds a demand");
});

test("the parallel ceiling is read from the environment, defaulting to 64 and clamping to 1..1000", () => {
  assert.equal(readMaxConsumerParallel(undefined), 64);
  assert.equal(readMaxConsumerParallel(""), 64);
  assert.equal(readMaxConsumerParallel("not-a-number"), 64);
  assert.equal(readMaxConsumerParallel("12"), 12);
  assert.equal(readMaxConsumerParallel("0"), 1, "zero is raised to one");
  assert.equal(readMaxConsumerParallel("-5"), 1, "a negative ceiling is raised to one");
  assert.equal(readMaxConsumerParallel("5000"), MAX_CONSUMER_PARALLEL_CEILING);
  assert.equal(readMaxConsumerParallel("41.9"), 41);
});

test("a suppressed Exit is skipped for that consumer but still offered to another", () => {
  const exits = [
    exit({ ip: "198.51.100.1", port: 30_001, slot: "slot-a", firstSeen: 1 }),
    exit({ ip: "198.51.100.2", port: 30_002, slot: "slot-a", firstSeen: 2 }),
  ];

  const assignments = allocateLeases({
    leases: [],
    exits,
    slots: [slot({ slot: "slot-a" })],
    demands: [demand("consumer-1", 1), demand("consumer-2", 1)],
    reserved: [],
    suppressedExits: new Map([["consumer-1", new Set(["198.51.100.1:30001"])]]),
    now: NOW,
  });

  assert.deepEqual(
    keys(assignments.filter((entry) => entry.consumer === "consumer-1")),
    ["198.51.100.2:30002"],
    "the suppressed Exit is skipped for the consumer it is suppressed for",
  );
  assert.deepEqual(
    keys(assignments.filter((entry) => entry.consumer === "consumer-2")),
    ["198.51.100.1:30001"],
    "another consumer is unaffected by the first consumer's suppression",
  );
});

test("a consumer whose only Exit is suppressed receives nothing", () => {
  const assignments = allocateLeases({
    leases: [],
    exits: [exit({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" })],
    slots: [slot({ slot: "slot-a" })],
    demands: [demand("consumer-1", 1)],
    reserved: [],
    suppressedExits: new Map([["consumer-1", new Set(["198.51.100.1:30001"])]]),
    now: NOW,
  });

  assert.deepEqual(assignments, []);
});

test("a reserved Exit is not offered while its Lease is still being signed", () => {
  const exits = [
    exit({ ip: "198.51.100.1", port: 30_001, slot: "slot-a", firstSeen: 1 }),
    exit({ ip: "198.51.100.2", port: 30_002, slot: "slot-a", firstSeen: 2 }),
  ];

  const assignments = allocateLeases({
    leases: [],
    exits,
    slots: [slot({ slot: "slot-a" })],
    demands: [demand("consumer-1", 2), demand("consumer-2", 2)],
    reserved: ["198.51.100.1:30001"],
    now: NOW,
  });

  assert.deepEqual(keys(assignments), ["198.51.100.2:30002"]);
});

test("the leasable count is the allocator's supply, not a runner's arithmetic", () => {
  const exits = [
    exit({ ip: "198.51.100.1", port: 30_001, slot: "slot-a", firstSeen: 1 }),
    exit({ ip: "198.51.100.2", port: 30_002, slot: "slot-a", firstSeen: 2 }),
    exit({ ip: "198.51.100.3", port: 30_003, slot: "slot-offline", firstSeen: 3 }),
    exit({ ip: "198.51.100.4", port: 30_004, slot: "slot-dead", live: false, firstSeen: 4 }),
    exit({ ip: "198.51.100.5", port: 30_005, slot: "slot-no-gateway", firstSeen: 5 }),
  ];
  const slots = [
    slot({ slot: "slot-a" }),
    slot({ slot: "slot-offline", connected: false }),
    slot({ slot: "slot-dead" }),
    slot({ slot: "slot-no-gateway", gateway: null }),
  ];

  assert.equal(
    countLeasable({ leases: [], exits, slots, now: NOW }),
    2,
    "only the two qualified Exits count, whatever the runner reported",
  );
  assert.equal(
    countLeasable({
      leases: [{ exit: "198.51.100.1:30001", expiresAt: NOW + 60_000 }],
      exits,
      slots,
      now: NOW,
    }),
    1,
    "a leased Exit is no longer leasable",
  );
  assert.equal(
    countLeasable({
      leases: [],
      exits: [
        exit({ ip: "198.51.100.1", port: 30_001, slot: "slot-a", firstSeen: 1 }),
        exit({ ip: "198.51.100.2", port: 30_002, slot: "slot-a", firstSeen: 2 }),
      ],
      slots: [slot({ slot: "slot-a", holdUntil: NOW - 1 })],
      now: NOW,
    }),
    0,
    "a finished hold offers nothing",
  );
});

test("a draining Slot is offered no new Leases and a finished hold offers nothing", () => {
  const exits = [
    exit({ ip: "198.51.100.1", port: 30_001, slot: "slot-a", firstSeen: 1 }),
    exit({ ip: "198.51.100.2", port: 30_002, slot: "slot-a", firstSeen: 2 }),
  ];

  const draining = allocateLeases({
    leases: [
      { consumer: "consumer-1", exit: "198.51.100.1:30001", expiresAt: NOW + 60_000 },
    ],
    exits,
    slots: [slot({ slot: "slot-a", runtime: "draining" })],
    demands: [demand("consumer-1", 2)],
    reserved: [],
    now: NOW,
  });
  assert.deepEqual(draining, [], "a draining Slot takes no second Lease");

  const finished = allocateLeases({
    leases: [],
    exits,
    slots: [slot({ slot: "slot-a", holdUntil: NOW - 1 })],
    demands: [demand("consumer-1", 2)],
    reserved: [],
    now: NOW,
  });
  assert.deepEqual(finished, [], "a Slot past its hold offers nothing");
});

test("a Lease expires at the earlier of the Slot's hold deadline and the ceiling", () => {
  const exits = [exit({ ip: "198.51.100.1", port: 30_001, slot: "slot-a" })];

  const held = allocateLeases({
    leases: [],
    exits,
    slots: [slot({ slot: "slot-a", holdUntil: NOW + 5_000 })],
    demands: [demand("consumer-1", 1)],
    leaseMaxMs: 60_000,
    reserved: [],
    now: NOW,
  });
  assert.equal(held[0]?.expiresAt, NOW + 5_000, "the hold deadline comes first");

  const ceiling = allocateLeases({
    leases: [],
    exits,
    slots: [slot({ slot: "slot-a", holdUntil: NOW + 120_000 })],
    demands: [demand("consumer-1", 1)],
    leaseMaxMs: 60_000,
    reserved: [],
    now: NOW,
  });
  assert.equal(ceiling[0]?.expiresAt, NOW + 60_000, "the ceiling bounds a longer hold");
});

test("an empty pool sends nothing rather than failing", () => {
  assert.deepEqual(
    allocateLeases({
      leases: [],
      exits: [],
      slots: [],
      demands: [demand("consumer-1", 3)],
      reserved: [],
      now: NOW,
    }),
    [],
  );
});

test("countLeasable is exactly the number the allocator would offer under unlimited demand", () => {
  const exits = [
    exit({ ip: "198.51.100.1", port: 30_001, slot: "slot-a", firstSeen: 1 }),
    exit({ ip: "198.51.100.2", port: 30_002, slot: "slot-a", firstSeen: 2 }),
    exit({ ip: "198.51.100.3", port: 30_003, slot: "slot-offline", firstSeen: 3 }),
    exit({ ip: "198.51.100.4", port: 30_004, slot: "slot-dead", live: false, firstSeen: 4 }),
    exit({ ip: "198.51.100.5", port: 30_005, slot: "slot-no-gateway", firstSeen: 5 }),
    exit({ ip: "198.51.100.6", port: 30_006, slot: "slot-draining", firstSeen: 6 }),
    exit({ ip: "198.51.100.7", port: 30_007, slot: "slot-over", firstSeen: 7 }),
  ];
  const slots = [
    slot({ slot: "slot-a" }),
    slot({ slot: "slot-offline", connected: false }),
    slot({ slot: "slot-dead" }),
    slot({ slot: "slot-no-gateway", gateway: null }),
    slot({ slot: "slot-draining", runtime: "draining" }),
    slot({ slot: "slot-over", holdUntil: NOW - 1 }),
  ];
  const leases = [
    { consumer: "consumer-1", exit: "198.51.100.1:30001", expiresAt: NOW + 60_000 },
  ];

  const count = countLeasable({ leases, exits, slots, now: NOW });
  const offered = allocateLeases({
    leases,
    exits,
    slots,
    demands: [demand("unlimited", exits.length)],
    reserved: [],
    now: NOW,
  });

  assert.equal(count, offered.length, "the snapshot count and the allocator agree");
  assert.equal(count, 1, "only the unleased Exit on a healthy Slot remains");
});

test("a lower demand selects the newest surplus Leases first", () => {
  const leases = [
    { id: "old", consumer: "consumer-1", issuedAt: 1, expiresAt: NOW + 60_000 },
    { id: "middle", consumer: "consumer-1", issuedAt: 2, expiresAt: NOW + 60_000 },
    { id: "new", consumer: "consumer-1", issuedAt: 3, expiresAt: NOW + 60_000 },
    { id: "other", consumer: "consumer-2", issuedAt: 4, expiresAt: NOW + 60_000 },
    { id: "expired", consumer: "consumer-1", issuedAt: 5, expiresAt: NOW - 1 },
  ];

  assert.deepEqual(
    surplusLeaseIds({ leases, consumer: "consumer-1", parallel: 2, now: NOW }),
    ["new"],
    "one surplus is the newest active Lease",
  );
  assert.deepEqual(
    surplusLeaseIds({ leases, consumer: "consumer-1", parallel: 1, now: NOW }),
    ["new", "middle"],
    "a larger surplus walks back in time so the oldest survives",
  );
  assert.deepEqual(
    surplusLeaseIds({ leases, consumer: "consumer-1", parallel: 0, now: NOW }),
    ["new", "middle", "old"],
    "zero demand ends every active Lease",
  );
  assert.deepEqual(
    surplusLeaseIds({ leases, consumer: "consumer-1", parallel: 3, now: NOW }),
    [],
    "no surplus means no reduction",
  );
});

test("same-instant Leases are reduced newest-first by issuance order", () => {
  const leases = [
    { id: "first", consumer: "consumer-1", issuedAt: NOW, expiresAt: NOW + 60_000 },
    { id: "second", consumer: "consumer-1", issuedAt: NOW, expiresAt: NOW + 60_000 },
  ];

  assert.deepEqual(
    surplusLeaseIds({ leases, consumer: "consumer-1", parallel: 1, now: NOW }),
    ["second"],
    "the later Lease in issuance order is the newest",
  );
});
