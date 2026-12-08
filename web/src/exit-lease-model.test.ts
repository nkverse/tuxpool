import assert from "node:assert/strict";
import { test } from "node:test";

import type { LeaseView } from "@tuxpool/protocol";
import { leaseByExit, leaseHolder } from "./exit-lease-model.ts";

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

test("an Exit with no Lease has no holder to name", () => {
  assert.equal(leaseHolder(leaseByExit([]).get("198.51.100.10:31001")), null);
});

test("the newest Lease wins when two name the same Exit", () => {
  const byExit = leaseByExit([
    lease({ id: "old", consumer: "consumer-1", issuedAt: NOW - 1_000 }),
    lease({ id: "new", consumer: "consumer-2", issuedAt: NOW }),
  ]);

  const held = byExit.get("198.51.100.10:31001");
  assert.equal(leaseHolder(held), "consumer-2");
});
