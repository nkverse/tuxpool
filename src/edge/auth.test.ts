/**
 * Session cookies: the browser's standing credential is the existing HMAC
 * ticket, signed with the pool token and carried in an HttpOnly cookie.
 *
 * These tests stay on the decision surface: a value survives a round trip, a
 * tampered or expired value does not, the cookie serialises with the flags the
 * spec names, and an Origin header is compared on scheme, host and port.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  clearSessionCookie,
  issueSession,
  issueTicket,
  originAllowed,
  readCookie,
  sessionCookie,
  verifySession,
  verifyTicket,
} from "./auth.ts";

const SECRET = "pool-token-for-tests";

function flipLastCharacter(value: string): string {
  const last = value.slice(-1);
  return value.slice(0, -1) + (last === "A" ? "B" : "A");
}

test("a session value survives a round trip as the ui role", async () => {
  const ticket = await issueSession(SECRET);
  const claims = await verifySession(SECRET, ticket);

  assert.ok(claims !== null, "session verifies");
  assert.equal(claims?.role, "ui");
  assert.equal(claims?.slot, null);
  assert.equal(claims?.runId, null);
  assert.equal(claims?.bucket, null);
  assert.equal(claims?.country, null);
  assert.ok((claims?.expiresAt ?? 0) > Date.now());
  assert.ok((claims?.expiresAt ?? 0) <= Date.now() + SESSION_TTL_MS);
});

test("a session signed with a different secret is rejected", async () => {
  const ticket = await issueSession("some-other-pool-token");
  assert.equal(await verifySession(SECRET, ticket), null);
});

test("a ticket signed with the lease secret or the pool token is refused", async () => {
  const ticketSecret = "the-ticket-secret";
  const claims = { role: "ui" as const, slot: null, runId: null, bucket: null, country: null };
  for (const foreign of ["the-lease-secret", "the-pool-token"]) {
    const { ticket } = await issueTicket(foreign, claims);
    assert.equal(
      await verifyTicket(ticketSecret, ticket),
      null,
      `a ticket signed with ${foreign} must not verify with TICKET_SECRET`,
    );
  }
});

test("a tampered payload is rejected", async () => {
  const ticket = await issueSession(SECRET);
  const dot = ticket.indexOf(".");
  const tampered = flipLastCharacter(ticket.slice(0, dot)) + ticket.slice(dot);
  assert.equal(await verifySession(SECRET, tampered), null);
});

test("a tampered signature is rejected", async () => {
  const ticket = await issueSession(SECRET);
  const dot = ticket.indexOf(".");
  // Flip the first signature character: the last one carries padding bits, so
  // some last-character flips decode to the same signature bytes.
  const signature = ticket.slice(dot + 1);
  const flipped = (signature[0] === "A" ? "B" : "A") + signature.slice(1);
  assert.equal(await verifySession(SECRET, ticket.slice(0, dot + 1) + flipped), null);
});

test("a malformed session value is rejected without throwing", async () => {
  for (const value of ["", "onlyonepart", ".", "a.b.c", "===", "a.b"]) {
    assert.equal(await verifySession(SECRET, value), null, value);
  }
});

test("an expired session is rejected, including a negative ttl", async () => {
  const past = await issueSession(SECRET, -1_000);
  assert.equal(await verifySession(SECRET, past), null);

  const brief = await issueSession(SECRET, 5);
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(await verifySession(SECRET, brief), null);
});

test("a runner ticket does not pass as a session", async () => {
  const { ticket } = await issueTicket(SECRET, {
    role: "runner",
    slot: "slot-0",
    runId: "run-1",
    bucket: null,
    country: null,
  });
  assert.ok((await verifyTicket(SECRET, ticket)) !== null, "the ticket itself is valid");
  assert.equal(await verifySession(SECRET, ticket), null);
});

test("a consumer ticket verifies as the consumer role and is not a session", async () => {
  const { ticket } = await issueTicket(SECRET, {
    role: "consumer",
    slot: null,
    runId: null,
    bucket: null,
    country: null,
  });

  const claims = await verifyTicket(SECRET, ticket);
  assert.equal(claims?.role, "consumer");
  assert.equal(claims?.slot, null);
  assert.equal(await verifySession(SECRET, ticket), null);
});

test("the session cookie carries the exact spec flags", () => {
  assert.equal(
    sessionCookie("abc.def"),
    `${SESSION_COOKIE}=abc.def; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800`,
  );
  assert.equal(SESSION_TTL_MS / 1_000, 604_800);
});

test("clearing the session cookie sets Max-Age to zero", () => {
  const value = clearSessionCookie();
  assert.match(value, new RegExp(`^${SESSION_COOKIE}=;`));
  assert.match(value, /Max-Age=0(?:;|$)/);
  assert.match(value, /HttpOnly/);
  assert.match(value, /Secure/);
  assert.match(value, /SameSite=Strict/);
  assert.match(value, /Path=\//);
});

test("cookie parsing reads the named cookie and ignores the rest", () => {
  const header = "other=1; tuxpool_session=abc.def; trailing=2";
  assert.equal(readCookie(header, SESSION_COOKIE), "abc.def");
  assert.equal(readCookie("other=1; session=abc", SESSION_COOKIE), null);
  assert.equal(readCookie("tuxpool_session=", SESSION_COOKIE), "");
  assert.equal(readCookie(null, SESSION_COOKIE), null);
  assert.equal(readCookie("no-equals-sign", SESSION_COOKIE), null);
});

test("origin comparison matches the request origin exactly", () => {
  const url = new URL("https://pool.example.com:8443/health");
  assert.equal(originAllowed("https://pool.example.com:8443", url), true);
  assert.equal(originAllowed("https://pool.example.com:8443/", url), true);
  assert.equal(originAllowed(null, url), true, "no Origin header is allowed");
});

test("origin comparison rejects scheme, host and port mismatches", () => {
  const url = new URL("https://pool.example.com:8443/health");
  assert.equal(originAllowed("http://pool.example.com:8443", url), false, "scheme");
  assert.equal(originAllowed("https://other.example.com:8443", url), false, "host");
  assert.equal(originAllowed("https://pool.example.com:9443", url), false, "port");
  assert.equal(originAllowed("not a url", url), false, "unparseable");
  assert.equal(originAllowed("null", url), false, "opaque origin");
});
