/**
 * The SOCKS5 client frames, parsed without a socket.
 *
 * The Gateway listener and the future Router must read the same handshake the
 * same way, so every rule lives here: what a full greeting is, where a
 * username/password pair ends, how a CONNECT target is decoded, and which
 * buffers are refused instead of guessed at. A buffer that arrives one byte at
 * a time must produce exactly the frame it would have produced in one segment.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  METHOD_NO_AUTH,
  METHOD_USERNAME_PASSWORD,
  parseSocksFrame,
  type SocksGreetingResult,
  type SocksParseInput,
} from "./socks-frames";

const GREETING = Buffer.from([0x05, 0x02, METHOD_NO_AUTH, METHOD_USERNAME_PASSWORD]);
const AUTH_USERNAME = "lease-0001";
const AUTH_PASSWORD = "the-signed-lease-token";
const AUTH_FRAME = (() => {
  const user = Buffer.from(AUTH_USERNAME, "latin1");
  const password = Buffer.from(AUTH_PASSWORD, "latin1");
  return Buffer.concat([
    Buffer.from([0x01, user.length]),
    user,
    Buffer.from([password.length]),
    password,
  ]);
})();

/** The greeting a username/password endpoint accepts. */
function authGreeting(buffer: Buffer): SocksGreetingResult {
  return parseSocksFrame({ stage: "greeting", methods: [METHOD_USERNAME_PASSWORD] }, buffer);
}

/** Feed a frame one chunk at a time; the last parse result is what a caller sees. */
function feed<T>(parse: (buffer: Buffer) => T, bytes: Buffer, chunkSize: number): T {
  let buffered = Buffer.alloc(0);
  let result = parse(buffered);
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    buffered = Buffer.concat([buffered, bytes.subarray(offset, offset + chunkSize)]);
    result = parse(buffered);
  }
  return result;
}

test("a greeting split at every byte boundary yields the same greeting", () => {
  const expected = {
    kind: "greeting",
    methods: [METHOD_NO_AUTH, METHOD_USERNAME_PASSWORD],
    method: METHOD_USERNAME_PASSWORD,
    consumed: GREETING.length,
  } as const;
  for (let split = 0; split < GREETING.length; split += 1) {
    const partial = authGreeting(GREETING.subarray(0, split));
    assert.equal(partial.kind, "incomplete", `split at byte ${split} must wait for more bytes`);
  }
  assert.deepEqual(authGreeting(GREETING), expected);

  let buffered = Buffer.alloc(0);
  for (let offset = 0; offset < GREETING.length; offset += 1) {
    buffered = Buffer.concat([buffered, GREETING.subarray(offset, offset + 1)]);
    const frame = authGreeting(buffered);
    if (offset < GREETING.length - 1) {
      assert.equal(frame.kind, "incomplete", `byte ${offset} cannot complete the greeting`);
    } else {
      assert.deepEqual(frame, expected);
    }
  }
});

test("an auth pair split at every byte boundary yields the same username and password", () => {
  const expected = {
    kind: "auth",
    username: AUTH_USERNAME,
    password: AUTH_PASSWORD,
    consumed: AUTH_FRAME.length,
  } as const;
  for (let split = 0; split < AUTH_FRAME.length; split += 1) {
    const partial = parseSocksFrame({ stage: "auth" }, AUTH_FRAME.subarray(0, split));
    assert.equal(partial.kind, "incomplete", `split at byte ${split} must wait for more bytes`);
  }
  assert.deepEqual(parseSocksFrame({ stage: "auth" }, AUTH_FRAME), expected);

  const streamed = feed((buffer) => parseSocksFrame({ stage: "auth" }, buffer), AUTH_FRAME, 1);
  assert.deepEqual(streamed, expected);
});

test("a greeting the endpoint cannot speak is malformed, not silently accepted", () => {
  assert.deepEqual(authGreeting(Buffer.from([0x05, 0x01, METHOD_NO_AUTH])), {
    kind: "malformed",
    reason: "method",
  });
  const noAuthOnly = parseSocksFrame(
    { stage: "greeting", methods: [METHOD_NO_AUTH] },
    GREETING,
  );
  assert.equal(noAuthOnly.kind, "greeting");
  if (noAuthOnly.kind !== "greeting") return;
  assert.equal(noAuthOnly.method, METHOD_NO_AUTH, "an endpoint picks the method it can speak");
});

test("a wrong version is malformed at the greeting and at the auth exchange", () => {
  assert.deepEqual(authGreeting(Buffer.from([0x04, 0x01, METHOD_USERNAME_PASSWORD])), {
    kind: "malformed",
    reason: "version",
  });
  assert.deepEqual(parseSocksFrame({ stage: "auth" }, Buffer.from([0x02, 0x00, 0x00])), {
    kind: "malformed",
    reason: "version",
  });
});

test("a length that cannot be satisfied is malformed once no more bytes can arrive", () => {
  const greeting = Buffer.from([0x05, 0x03, METHOD_NO_AUTH]);
  assert.equal(authGreeting(greeting).kind, "incomplete");
  assert.deepEqual(
    parseSocksFrame(
      { stage: "greeting", methods: [METHOD_USERNAME_PASSWORD], atEnd: true },
      greeting,
    ),
    { kind: "malformed", reason: "length" },
  );

  const auth = Buffer.from([0x01, 0x05, 0x61]);
  assert.equal(parseSocksFrame({ stage: "auth" }, auth).kind, "incomplete");
  assert.deepEqual(parseSocksFrame({ stage: "auth", atEnd: true }, auth), {
    kind: "malformed",
    reason: "length",
  });

  const passwordLengthMissing = Buffer.from([0x01, 0x01, 0x75]);
  assert.deepEqual(parseSocksFrame({ stage: "auth", atEnd: true }, passwordLengthMissing), {
    kind: "malformed",
    reason: "length",
  });

  const domain = Buffer.from([0x05, 0x01, 0x00, 0x03, 0x0a, 0x61, 0x62]);
  assert.equal(parseSocksFrame({ stage: "connect" }, domain).kind, "incomplete");
  assert.deepEqual(parseSocksFrame({ stage: "connect", atEnd: true }, domain), {
    kind: "malformed",
    reason: "length",
  });
});

test("no prefix of a valid frame is read past its available bytes", () => {
  const frames: Array<[SocksParseInput, Buffer]> = [
    [{ stage: "greeting", methods: [METHOD_USERNAME_PASSWORD] }, GREETING],
    [{ stage: "auth" }, AUTH_FRAME],
    [
      { stage: "connect" },
      Buffer.from([0x05, 0x01, 0x00, 0x01, 127, 0, 0, 1, 0x01, 0xbb]),
    ],
    [
      { stage: "connect" },
      Buffer.from([0x05, 0x01, 0x00, 0x03, 0x0c, ...Buffer.from("example.test"), 0x00, 0x50]),
    ],
  ];
  for (const [input, frame] of frames) {
    for (let split = 0; split < frame.length; split += 1) {
      const prefix = frame.subarray(0, split);
      assert.equal(
        parseSocksFrame(input, prefix).kind,
        "incomplete",
        `${input.stage} prefix ${split} must wait, not throw or decide`,
      );
      assert.equal(
        parseSocksFrame({ ...input, atEnd: true }, prefix).kind,
        "malformed",
        `${input.stage} prefix ${split} is malformed once no more bytes can arrive`,
      );
    }
  }
});

test("a declared field larger than the limit is malformed and never buffered", () => {
  const auth = Buffer.concat([
    Buffer.from([0x01, 0x09]),
    Buffer.from("username9", "latin1"),
    Buffer.from([0x01, 0x78]),
  ]);
  assert.deepEqual(parseSocksFrame({ stage: "auth", maxFieldBytes: 8 }, auth), {
    kind: "malformed",
    reason: "oversized",
  });

  const domain = Buffer.from([0x05, 0x01, 0x00, 0x03, 0x09, 0x61]);
  assert.deepEqual(parseSocksFrame({ stage: "connect", maxFieldBytes: 8 }, domain), {
    kind: "malformed",
    reason: "oversized",
  });

  const greeting = Buffer.from([0x05, 0x09, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02]);
  assert.deepEqual(
    parseSocksFrame({ stage: "greeting", methods: [METHOD_USERNAME_PASSWORD], maxFieldBytes: 8 }, greeting),
    { kind: "malformed", reason: "oversized" },
  );
});

test("a CONNECT keeps the listener's IPv4, IPv6, host name and truncation behaviour", () => {
  const ipv4 = parseSocksFrame(
    { stage: "connect" },
    Buffer.from([0x05, 0x01, 0x00, 0x01, 198, 51, 100, 7, 0x1f, 0x90]),
  );
  assert.deepEqual(ipv4, {
    kind: "connect",
    command: 0x01,
    target: { host: "198.51.100.7", port: 8080 },
    rest: Buffer.alloc(0),
    consumed: 10,
  });

  const address = [
    0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x01,
  ];
  const ipv6 = parseSocksFrame(
    { stage: "connect" },
    Buffer.from([0x05, 0x01, 0x00, 0x04, ...address, 0x01, 0xbb]),
  );
  assert.deepEqual(ipv6, {
    kind: "connect",
    command: 0x01,
    target: { host: "2001:db8:0:0:0:0:0:1", port: 443 },
    rest: Buffer.alloc(0),
    consumed: 22,
  });

  const name = Buffer.from("Example.TEST", "latin1");
  const hostName = parseSocksFrame(
    { stage: "connect" },
    Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x03, name.length]),
      name,
      Buffer.from([0x00, 0x50, 0x68, 0x69]),
    ]),
  );
  assert.equal(hostName.kind, "connect");
  if (hostName.kind !== "connect") return;
  assert.deepEqual(hostName.target, { host: "example.test", port: 80 });
  assert.equal(hostName.rest.toString("latin1"), "hi", "bytes after the request belong to the tunnel");

  const truncated = Buffer.from([0x05, 0x01, 0x00, 0x01, 10, 0, 0]);
  assert.equal(parseSocksFrame({ stage: "connect" }, truncated).kind, "incomplete");
  assert.deepEqual(parseSocksFrame({ stage: "connect", atEnd: true }, truncated), {
    kind: "malformed",
    reason: "length",
  });

  assert.deepEqual(
    parseSocksFrame({ stage: "connect" }, Buffer.from([0x05, 0x01, 0x00, 0x09])),
    { kind: "malformed", reason: "address-type" },
  );
});

test("the parser module has no socket, timer, logging or environment dependency", () => {
  const source = readFileSync(new URL("./socks-frames.ts", import.meta.url), "utf8");
  assert.equal(/^import\s/m.test(source), false, "a pure parser imports nothing");
  assert.equal(/\bprocess\b/.test(source), false, "the parser reads no environment");
  assert.equal(/\bsetTimeout\b|\bsetInterval\b/.test(source), false, "the parser owns no timer");
  assert.equal(/\bconsole\b/.test(source), false, "the parser does not log");
});
