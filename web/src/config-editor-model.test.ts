import assert from "node:assert/strict";
import { test } from "node:test";

import type { PoolConfig } from "@tuxpool/protocol";
import {
  MAX_SLOTS,
  addSlot,
  configWrite,
  defaultsError,
  removeSlot,
} from "./config-editor-model.ts";
import {
  FIELD_BOUNDS,
  FIELD_ORDER,
  boundsMessage,
  boundsText,
  rootsAllowanceMessage,
} from "./validation-bounds.ts";

const DEFAULTS = {
  country: "US",
  roots: 10,
  branch: 10,
  holdMinutes: 30,
  maxCycles: 500,
};

function config(overrides: Partial<PoolConfig> = {}): PoolConfig {
  return {
    slots: ["slot-0", "slot-1"],
    defaults: DEFAULTS,
    updatedAt: 0,
    ...overrides,
  };
}

test("a complete write keeps the slot order and carries the defaults", () => {
  assert.deepEqual(configWrite(config(), { ...DEFAULTS, roots: 8 }), {
    slots: ["slot-0", "slot-1"],
    defaults: { ...DEFAULTS, roots: 8 },
  });
});

test("a valid add appends the slot without inventing a timestamp", () => {
  const result = addSlot(config(), DEFAULTS, "slot-2");

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.write.slots, ["slot-0", "slot-1", "slot-2"]);
  assert.deepEqual(result.write.defaults, DEFAULTS);
  assert.equal("updatedAt" in result.write, false);
});

test("an invalid name is reported with the server's exact words and no write", () => {
  const result = addSlot(config(), DEFAULTS, "slots-3");

  assert.deepEqual(result, {
    ok: false,
    message: 'invalid slot name "slots-3": must match slot-[a-z0-9-]{1,24}',
  });
});

test("a duplicate name is refused before it reaches the server", () => {
  const result = addSlot(config(), DEFAULTS, "slot-1");

  assert.deepEqual(result, {
    ok: false,
    message: 'duplicate slot name "slot-1"',
  });
});

test("the last allowed slot can be added, one more is refused", () => {
  const full = config({
    slots: Array.from({ length: MAX_SLOTS }, (_, index) => `slot-${index}`),
  });

  const refused = addSlot(full, DEFAULTS, "slot-extra");
  assert.deepEqual(refused, {
    ok: false,
    message: `slots must hold at most ${MAX_SLOTS} entries`,
  });
});

test("removing a slot drops only that slot and keeps the others", () => {
  const write = removeSlot(
    config({ slots: ["slot-0", "slot-1", "slot-2"] }),
    DEFAULTS,
    "slot-1",
  );

  assert.deepEqual(write.slots, ["slot-0", "slot-2"]);
  assert.deepEqual(write.defaults, DEFAULTS);
});

test("the field descriptions and rejection messages share one set of bounds", () => {
  assert.deepEqual(FIELD_ORDER, ["roots", "branch", "holdMinutes", "maxCycles"]);

  for (const field of FIELD_ORDER) {
    const { min, max } = FIELD_BOUNDS[field];
    assert.equal(boundsText(field), `${min}–${max}`);
    assert.equal(
      boundsMessage("defaults", field),
      `defaults.${field} must be an integer between ${min} and ${max}`,
    );
  }
});

test("defaults inside the shared bounds are accepted at both ends", () => {
  for (const field of FIELD_ORDER) {
    const { min, max } = FIELD_BOUNDS[field];
    assert.equal(defaultsError({ ...DEFAULTS, [field]: min }), null);
    assert.equal(defaultsError({ ...DEFAULTS, [field]: max }), null);
  }
});

test("one step outside a bound is refused with the server's exact words", () => {
  for (const field of FIELD_ORDER) {
    const { min, max } = FIELD_BOUNDS[field];
    assert.equal(
      defaultsError({ ...DEFAULTS, [field]: min - 1 }),
      boundsMessage("defaults", field),
    );
    assert.equal(
      defaultsError({ ...DEFAULTS, [field]: max + 1 }),
      field === "roots" ? rootsAllowanceMessage("defaults") : boundsMessage("defaults", field),
    );
  }
});

test("roots above the daily change allowance are refused by name", () => {
  assert.equal(
    defaultsError({ ...DEFAULTS, roots: 11 }),
    "defaults.roots must not exceed the 10 changes a bucket has per day",
    "the editor mirrors the server's allowance refusal",
  );
  assert.equal(defaultsError({ ...DEFAULTS, roots: 10 }), null);
  assert.equal(boundsText("roots"), "1–10");
});

test("a missing or fractional default is refused before it reaches the server", () => {
  assert.equal(
    defaultsError({ ...DEFAULTS, roots: null }),
    boundsMessage("defaults", "roots"),
  );
  assert.equal(
    defaultsError({ ...DEFAULTS, maxCycles: 1.5 }),
    boundsMessage("defaults", "maxCycles"),
  );
});
