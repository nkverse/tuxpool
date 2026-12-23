/**
 * Pure helpers behind the Pool session scripts, without any network call.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  parseEnvFile,
  poolConnection,
  redactSecrets,
  sessionCookieFromSetCookie,
  sessionCookieHeader,
} from "./lib/pool-session.mts";

test("parseEnvFile reads comments, export prefixes, quotes and first equals", () => {
  const parsed = parseEnvFile(
    [
      "# comment",
      "",
      "PLAIN=value",
      'export QUOTED="a b"',
      "SINGLE='one=two'",
      "EMPTY=",
      "NOT_AN_ASSIGNMENT",
    ].join("\n"),
  );
  assert.deepEqual(parsed, {
    PLAIN: "value",
    QUOTED: "a b",
    SINGLE: "one=two",
    EMPTY: "",
  });
});

test("sessionCookieFromSetCookie extracts only the tuxpool_session value", () => {
  assert.equal(
    sessionCookieFromSetCookie(
      "tuxpool_session=abc.def; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800",
    ),
    "abc.def",
  );
  assert.equal(sessionCookieFromSetCookie("other=1, tuxpool_session=xyz; Path=/"), "xyz");
  assert.equal(sessionCookieFromSetCookie("tuxpool_session=; Path=/"), null);
  assert.equal(sessionCookieFromSetCookie("other=1; Path=/"), null);
  assert.equal(sessionCookieFromSetCookie(null), null);
});

test("sessionCookieHeader names the session cookie", () => {
  assert.equal(sessionCookieHeader("abc.def"), "tuxpool_session=abc.def");
});

test("redactSecrets replaces every occurrence and ignores empty secrets", () => {
  const token = "token-123";
  assert.equal(
    redactSecrets(`a ${token} b ${token}`, [token]),
    "a [redacted] b [redacted]",
  );
  assert.equal(redactSecrets("unchanged", ["", token]), "unchanged");
});

test("poolConnection trims values, drops a trailing slash and keeps the origin", () => {
  assert.deepEqual(
    poolConnection({
      TUXPOOL_POOL_URL: " https://pool.example.com/base/ ",
      TUXPOOL_POOL_TOKEN: " token-123 ",
    }),
    {
      base: "https://pool.example.com/base",
      origin: "https://pool.example.com",
      token: "token-123",
    },
  );
});

test("poolConnection configuration errors never carry the token", () => {
  assert.throws(
    () => poolConnection({ TUXPOOL_POOL_TOKEN: "token-123" }),
    (error: Error) => error.message === "TUXPOOL_POOL_URL is not set",
  );
  assert.throws(
    () => poolConnection({ TUXPOOL_POOL_URL: "https://pool.example.com" }),
    (error: Error) => error.message === "TUXPOOL_POOL_TOKEN is not set",
  );
  assert.throws(
    () =>
      poolConnection({
        TUXPOOL_POOL_URL: "not a url",
        TUXPOOL_POOL_TOKEN: "token-123",
      }),
    (error: Error) =>
      error.message === "TUXPOOL_POOL_URL is not a valid URL" &&
      !error.message.includes("token-123"),
  );
});
