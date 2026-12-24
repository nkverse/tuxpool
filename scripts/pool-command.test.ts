/**
 * Pool command argument validation and response sanitization, without network.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  USAGE,
  parseCommandArgs,
  redactCredentialText,
  sanitizeForOutput,
} from "./pool-command.mts";

test("parseCommandArgs accepts each action with its valid arguments", () => {
  assert.deepEqual(parseCommandArgs(["stop", "slot-0"]), {
    kind: "run",
    command: { action: "stop", slot: "slot-0" },
  });
  assert.deepEqual(parseCommandArgs(["drain", "slot-1"]), {
    kind: "run",
    command: { action: "drain", slot: "slot-1" },
  });
  assert.deepEqual(parseCommandArgs(["start", "slot-0"]), {
    kind: "run",
    command: { action: "start", slot: "slot-0" },
  });
  assert.deepEqual(parseCommandArgs(["start", "slot-0", "US"]), {
    kind: "run",
    command: { action: "start", slot: "slot-0", arg: "US" },
  });
  assert.deepEqual(parseCommandArgs(["start", "slot-0", "any"]), {
    kind: "run",
    command: { action: "start", slot: "slot-0", arg: "any" },
  });
  assert.deepEqual(parseCommandArgs(["rotate", "slot-0", "198.51.100.7"]), {
    kind: "run",
    command: { action: "rotate", slot: "slot-0", arg: "198.51.100.7" },
  });
  assert.deepEqual(parseCommandArgs(["rotate", "slot-0"]), {
    kind: "run",
    command: { action: "rotate", slot: "slot-0" },
  });
  for (const action of ["start", "stop", "drain", "rotate"]) {
    assert.deepEqual(parseCommandArgs([action, "auto-0"]), {
      kind: "run",
      command: { action, slot: "auto-0" },
    });
    assert.deepEqual(parseCommandArgs([action, "auto-12"]), {
      kind: "run",
      command: { action, slot: "auto-12" },
    });
  }
});

test("parseCommandArgs returns help for --help and -h", () => {
  assert.deepEqual(parseCommandArgs(["--help"]), { kind: "help" });
  assert.deepEqual(parseCommandArgs(["start", "-h"]), { kind: "help" });
});

test("parseCommandArgs rejects bad action, slot, arg counts and values", () => {
  const error = (args: string[]): string => {
    const result = parseCommandArgs(args);
    assert.equal(result.kind, "error", `expected an error for ${JSON.stringify(args)}`);
    return result.kind === "error" ? result.message : "";
  };

  assert.match(error([]), /missing action and slot/);
  assert.match(error(["restart", "slot-0"]), /unknown action/);
  assert.match(error(["start"]), /slot is required/);
  for (const bad of [
    "Slot-0",
    "slot-",
    "slot_0",
    "slot 0",
    "edge-slot-0",
    `slot-${"a".repeat(25)}`,
    "auto-",
    "auto-01",
    "auto--1",
    "auto-x",
    "Auto-0",
  ]) {
    assert.match(error(["stop", bad]), /invalid slot name/);
  }
  assert.match(error(["stop", "slot-0", "US"]), /stop takes no arg/);
  assert.match(error(["drain", "slot-0", "US"]), /drain takes no arg/);
  assert.match(error(["stop", "slot-0", "US", "extra"]), /too many arguments/);
  assert.match(error(["start", "slot-0", "USA"]), /two-letter country code/);
  assert.match(error(["start", "slot-0", ""]), /two-letter country code/);
  assert.match(error(["rotate", "slot-0", "not-an-ip"]), /exit IP address/);
  assert.match(error(["rotate", "slot-0", ""]), /exit IP address/);
});

test("redactCredentialText removes secrets, URL credentials and user:pass forms", () => {
  const token = "token-123";
  const cookie = "cookie-456";
  assert.equal(
    redactCredentialText(`token ${token} cookie ${cookie}`, [token, cookie]),
    "token [redacted] cookie [redacted]",
  );
  assert.equal(
    redactCredentialText("http://user:pass@proxy.example:8080", []),
    "http://[redacted]@proxy.example:8080",
  );
  assert.equal(redactCredentialText("user:pass@host", []), "[redacted]@host");
});

test("sanitizeForOutput redacts credential fields and string secrets recursively", () => {
  const token = "token-123";
  const cookie = "cookie-456";
  const payload = {
    id: "command-1",
    action: "start",
    status: "queued",
    result: `sent with ${token} and ${cookie}`,
    nested: {
      password: "secret",
      username: "operator",
      proxyUrl: "http://user:pass@proxy.example:8080",
      ok: true,
    },
    list: [`Bearer ${token}`],
  };
  const sanitized = sanitizeForOutput(payload, [token, cookie]);
  assert.deepEqual(sanitized, {
    id: "command-1",
    action: "start",
    status: "queued",
    result: "sent with [redacted] and [redacted]",
    nested: {
      password: "[redacted]",
      username: "[redacted]",
      proxyUrl: "[redacted]",
      ok: true,
    },
    list: ["Bearer [redacted]"],
  });
  assert.ok(!JSON.stringify(sanitized).includes(token));
  assert.ok(!JSON.stringify(sanitized).includes(cookie));
});

test("usage makes the write tool and the read-only snapshot distinct", () => {
  assert.match(USAGE, /Write:/);
  assert.match(USAGE, /npm run pool:snapshot/);
  assert.match(USAGE, /start.*stop.*drain.*rotate|start <slot>/);
});
