import assert from "node:assert/strict";
import { test } from "node:test";

import type { LeaseView } from "@tuxpool/protocol";
import {
  leaseByExit,
  leaseErrorCount,
  leaseIdentity,
} from "./exit-lease-model.ts";

const NOW = 1_700_000_000_000;

function lease(overrides: Partial<LeaseView>): LeaseView {
  return {
    id: "lease-1",
    slot: "slot-0",
    exit: "198.51.100.10:31001",
    exitIp: "198.51.100.10",
    gateway: { host: "127.0.0.1", port: 45_000 },
    username: "lease-1",
    country: "US",
    source: "tuxler",
    issuedAt: NOW,
    expiresAt: NOW + 60_000,
    consumer: "consumer-1",
    ...overrides,
  };
}

test("a Lease is indexed by the Exit address the table shows", () => {
  const leases = [
    lease({ id: "one", exit: "198.51.100.10:31001" }),
    lease({ id: "two", exit: "198.51.100.11:31002", consumer: "consumer-2" }),
  ];

  const byExit = leaseByExit(leases);

  assert.equal(byExit.get("198.51.100.10:31001")?.consumer, "consumer-1");
  assert.equal(byExit.get("198.51.100.11:31002")?.consumer, "consumer-2");
  assert.equal(byExit.get("198.51.100.12:31003"), undefined);
});

test("an Exit with no Lease has no identity to name", () => {
  assert.equal(leaseIdentity(leaseByExit([]).get("198.51.100.10:31001")), null);
});

test("the newest Lease wins when two name the same Exit", () => {
  const byExit = leaseByExit([
    lease({ id: "old", consumer: "consumer-1", issuedAt: NOW - 1_000 }),
    lease({ id: "new", consumer: "consumer-2", issuedAt: NOW }),
  ]);

  const held = byExit.get("198.51.100.10:31001");
  assert.equal(leaseIdentity(held), "new · consumer-2");
});

test("the Lease id is the identity and the consumer is named beside it", () => {
  assert.equal(
    leaseIdentity(lease({ id: "550e8400-e29b-41d4-a716-446655440000" })),
    "550e8400-e29b-41d4-a716-446655440000 · consumer-1",
  );
  assert.equal(
    leaseIdentity(lease({ id: "lease-2", consumer: "" })),
    "lease-2",
    "a Lease without a consumer label still names its id",
  );
});

test("a zero Lease error count is not shown", () => {
  assert.equal(leaseErrorCount(0), null);
  assert.equal(leaseErrorCount(1), 1);
  assert.equal(leaseErrorCount(3), 3);
});
