/**
 * The lease token, without a gateway or a relay.
 *
 * A token has to survive exactly one reader: the Slot's gateway. These cases pin
 * the two halves that matter — a signature only the secret holder can produce, and
 * an offline check that the Lease is still this Slot's and still live.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  LEASE_TOKEN_VERSION,
  MAX_LEASE_TOKEN_BYTES,
  readLeaseTokenClaims,
  signLeaseToken,
  verifyLeaseToken,
  type LeaseClaims,
} from "./lease-token.ts";

const SECRET = "the-shared-slot-secret";
const SLOT = "slot-1";
const EXIT = "198.51.100.7:32516";

function claims(overrides: Partial<LeaseClaims> = {}): LeaseClaims {
  return {
    version: LEASE_TOKEN_VERSION,
    lease: "lease-0001",
    slot: SLOT,
    exit: EXIT,
    expiresAt: Date.now() + 60_000,
    ...overrides,
  };
}

const expected = { slot: SLOT, exits: new Set([EXIT]), username: "lease-0001" };

test("a signed token round-trips with the lease, slot, exit and expiry it names", async () => {
  const issued = claims();
  const token = await signLeaseToken(SECRET, issued);
  assert.deepEqual(await verifyLeaseToken(SECRET, token, expected), issued);
});

test("the payload reader returns the claims without verifying the signature", async () => {
  const issued = claims();
  const token = await signLeaseToken(SECRET, issued);
  assert.deepEqual(readLeaseTokenClaims(token), issued, "the Router reads the same shape");

  const [encoded] = token.split(".");
  assert.deepEqual(
    readLeaseTokenClaims(`${encoded}.not-a-real-signature`),
    issued,
    "a forged signature does not stop the payload reader",
  );
});

test("the payload reader refuses a token the verifier would not parse", async () => {
  assert.equal(readLeaseTokenClaims("not-a-token"), null);
  assert.equal(readLeaseTokenClaims(""), null);
  assert.equal(readLeaseTokenClaims(".signature"), null);
  assert.equal(readLeaseTokenClaims("payload."), null);
  const [encoded] = (await signLeaseToken(SECRET, claims())).split(".");
  assert.equal(readLeaseTokenClaims(`${encoded}!.abc`), null, "non-base64url is refused");
  const badPayload = Buffer.from(JSON.stringify({ v: 1, l: "lease-1", s: "slot-1" })).toString(
    "base64url",
  );
  assert.equal(
    readLeaseTokenClaims(`${badPayload}.abc`),
    null,
    "a payload without every field is refused",
  );
  assert.equal(
    readLeaseTokenClaims(`${encoded}.${"a".repeat(MAX_LEASE_TOKEN_BYTES)}`),
    null,
    "an oversized token is refused",
  );
});

test("a token signed with another secret is refused", async () => {
  const token = await signLeaseToken("a-different-secret", claims());
  assert.equal(await verifyLeaseToken(SECRET, token, expected), null);
});

test("the pool token cannot sign or verify a Lease token", async () => {
  const poolToken = "the-pool-token";
  const leaseSecret = "the-lease-secret";
  const signedWithPool = await signLeaseToken(poolToken, claims());
  assert.equal(
    await verifyLeaseToken(leaseSecret, signedWithPool, expected),
    null,
    "a Lease signed with the pool token is refused by the lease secret",
  );
  const signedWithLease = await signLeaseToken(leaseSecret, claims());
  assert.equal(
    await verifyLeaseToken(poolToken, signedWithLease, expected),
    null,
    "the pool token cannot verify a Lease token",
  );
});

test("a token whose signature was changed is refused", async () => {
  const token = await signLeaseToken(SECRET, claims());
  const separator = token.indexOf(".");
  const first = token[separator + 1];
  const changed = first === "A" ? "B" : "A";
  const tampered = `${token.slice(0, separator + 1)}${changed}${token.slice(separator + 2)}`;
  assert.equal(await verifyLeaseToken(SECRET, tampered, expected), null);
});

test("a malformed payload is refused even with a valid signature", async () => {
  const incomplete = await signLeaseToken(SECRET, { version: LEASE_TOKEN_VERSION } as LeaseClaims);
  assert.equal(await verifyLeaseToken(SECRET, incomplete, expected), null);
  assert.equal(await verifyLeaseToken(SECRET, "not-a-token", expected), null);
});

test("an unknown token version is refused", async () => {
  const token = await signLeaseToken(SECRET, claims({ version: LEASE_TOKEN_VERSION + 1 }));
  assert.equal(await verifyLeaseToken(SECRET, token, expected), null);
});

test("an expired token is refused", async () => {
  const token = await signLeaseToken(SECRET, claims({ expiresAt: Date.now() - 1 }));
  assert.equal(await verifyLeaseToken(SECRET, token, expected), null);
});

test("a token for another slot is refused", async () => {
  const token = await signLeaseToken(SECRET, claims({ slot: "slot-2" }));
  assert.equal(await verifyLeaseToken(SECRET, token, expected), null);
});

test("a token for an exit the slot no longer holds is refused", async () => {
  const token = await signLeaseToken(SECRET, claims({ exit: "198.51.100.7:1" }));
  assert.equal(await verifyLeaseToken(SECRET, token, expected), null);
});

test("a token presented with a username other than its Lease id is refused", async () => {
  const issued = claims();
  const token = await signLeaseToken(SECRET, issued);
  assert.equal(
    await verifyLeaseToken(SECRET, token, { ...expected, username: "root" }),
    null,
    "the SOCKS5 username must equal the token's lease claim",
  );
  assert.equal(
    await verifyLeaseToken(SECRET, token, { ...expected, username: "lease-0002" }),
    null,
    "a token for one Lease is never accepted under another Lease's id",
  );
});

test("a token fits inside the SOCKS5 password field", async () => {
  const token = await signLeaseToken(SECRET, claims({ lease: "lease-".padEnd(48, "x") }));
  assert.ok(token.length <= MAX_LEASE_TOKEN_BYTES, `${token.length} bytes`);
  assert.ok(token.length <= 255, "the SOCKS5 password limit is one length byte");
});

test("a slot name long enough to overflow the SOCKS5 password field is refused when signing", async () => {
  await assert.rejects(
    () => signLeaseToken(SECRET, claims({ slot: "slot-".padEnd(150, "x") })),
    /SOCKS5 password limit/,
    "signing must fail instead of producing a token the Gateway cannot receive",
  );
});
