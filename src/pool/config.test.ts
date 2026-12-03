/**
 * The pool config document and its validation.
 *
 * The important behaviour is the boundary: a document that reaches storage must
 * be usable by the supervisor, so every range and slot name is checked here and
 * an invalid write is refused with one stable message rather than a surprise
 * later. The default pool is ten slots with the documented start defaults.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_SLOTS,
  buildDispatchInputs,
  defaultPoolConfig,
  validatePoolConfig,
  validateStartParams,
  type PoolConfig,
  type PoolDefaults,
} from "./config.ts";

interface ConfigOverrides {
  slots?: string[];
  updatedAt?: number;
  defaults?: Partial<PoolDefaults>;
}

function config(over: ConfigOverrides = {}): PoolConfig {
  const base = defaultPoolConfig(1_000);
  return {
    slots: over.slots ?? base.slots,
    updatedAt: over.updatedAt ?? base.updatedAt,
    defaults: { ...base.defaults, ...over.defaults },
  };
}

test("the default pool is ten slots with the documented start defaults", () => {
  const defaults = defaultPoolConfig(0);
  assert.deepEqual(defaults.slots, [
    "slot-0",
    "slot-1",
    "slot-2",
    "slot-3",
    "slot-4",
    "slot-5",
    "slot-6",
    "slot-7",
    "slot-8",
    "slot-9",
  ]);
  assert.deepEqual(defaults.defaults, {
    country: "US",
    roots: 10,
    branch: 5,
    holdMinutes: 60,
    maxCycles: 50,
  });
  assert.equal(defaults.updatedAt, 0);
});

test("valid documents pass validation, including an empty slot list", () => {
  assert.equal(validatePoolConfig(defaultPoolConfig(5)), null);
  assert.equal(validatePoolConfig(config({ slots: [] })), null);
  assert.equal(validatePoolConfig(config({ slots: ["slot-a", "slot-b-2"] })), null);
  assert.equal(
    validatePoolConfig(
      config({
        defaults: { country: "any", roots: 1, branch: 10, holdMinutes: 180, maxCycles: 500 },
      }),
    ),
    null,
  );
  assert.equal(
    validatePoolConfig(
      config({
        defaults: { country: "DE", roots: 20, branch: 1, holdMinutes: 1, maxCycles: 1 },
      }),
    ),
    null,
  );
});

test("a document must be an object with slots and defaults", () => {
  assert.equal(validatePoolConfig(null), "config must be an object");
  assert.equal(validatePoolConfig([]), "config must be an object");
  assert.equal(validatePoolConfig("slots"), "config must be an object");
  assert.equal(validatePoolConfig({}), "slots must be an array");
  assert.equal(validatePoolConfig({ slots: "slot-0" }), "slots must be an array");
  assert.equal(validatePoolConfig({ slots: [] }), "defaults must be an object");
  assert.equal(validatePoolConfig({ slots: [], defaults: null }), "defaults must be an object");
});

test("more than fifty slots is refused", () => {
  const slots = Array.from({ length: MAX_SLOTS + 1 }, (_, index) => `slot-${index}`);
  assert.equal(slots.length, 51);
  assert.equal(validatePoolConfig(config({ slots })), "slots must hold at most 50 entries");
});

test("slot names must be strings matching the slot pattern", () => {
  assert.equal(
    validatePoolConfig(config({ slots: [42 as unknown as string] })),
    "slots[0] must be a string",
  );
  const invalid = ["slot-", "Slot-0", "slot_0", "slot 0", "edge-slot-0", `slot-${"a".repeat(25)}`];
  for (const name of invalid) {
    assert.equal(
      validatePoolConfig(config({ slots: [name] })),
      `invalid slot name "${name}": must match slot-[a-z0-9-]{1,24}`,
      name,
    );
  }
});

test("duplicate slot names are refused", () => {
  assert.equal(
    validatePoolConfig(config({ slots: ["slot-0", "slot-1", "slot-0"] })),
    'duplicate slot name "slot-0"',
  );
});

test("every numeric start default has a documented range", () => {
  const cases: [keyof PoolConfig["defaults"], number, string][] = [
    ["roots", 0, "defaults.roots must be an integer between 1 and 20"],
    ["roots", 21, "defaults.roots must be an integer between 1 and 20"],
    ["roots", 1.5, "defaults.roots must be an integer between 1 and 20"],
    ["branch", 0, "defaults.branch must be an integer between 1 and 10"],
    ["branch", 11, "defaults.branch must be an integer between 1 and 10"],
    ["holdMinutes", 0, "defaults.holdMinutes must be an integer between 1 and 180"],
    ["holdMinutes", 181, "defaults.holdMinutes must be an integer between 1 and 180"],
    ["maxCycles", 0, "defaults.maxCycles must be an integer between 1 and 500"],
    ["maxCycles", 501, "defaults.maxCycles must be an integer between 1 and 500"],
  ];
  for (const [field, value, message] of cases) {
    assert.equal(
      validatePoolConfig(config({ defaults: { [field]: value } as Partial<PoolDefaults> })),
      message,
    );
  }
});

test("country must be an ISO-2 code or any", () => {
  for (const country of ["", "USA", "U", 5]) {
    assert.equal(
      validatePoolConfig(config({ defaults: { country: country as string } })),
      'defaults.country must be "any" or a two-letter code',
    );
  }
});

test("start params are optional but present values use the same ranges", () => {
  assert.equal(validateStartParams(undefined), null);
  assert.equal(validateStartParams(null), null);
  assert.equal(validateStartParams({}), null);
  const widest = { roots: 1, branch: 10, holdMinutes: 180, maxCycles: 500 };
  const narrowest = { roots: 20, branch: 1, holdMinutes: 1, maxCycles: 1 };
  assert.equal(validateStartParams(widest), null);
  assert.equal(validateStartParams(narrowest), null);
  assert.equal(validateStartParams({ country: "any" }), "params.country is not a start parameter; send country in arg");
  assert.equal(validateStartParams({ country: "US" }), "params.country is not a start parameter; send country in arg");

  assert.equal(validateStartParams("start"), "params must be an object");
  assert.equal(validateStartParams([]), "params must be an object");
  assert.equal(
    validateStartParams({ roots: 0 }),
    "params.roots must be an integer between 1 and 20",
  );
  assert.equal(
    validateStartParams({ roots: 21 }),
    "params.roots must be an integer between 1 and 20",
  );
  assert.equal(
    validateStartParams({ branch: 0 }),
    "params.branch must be an integer between 1 and 10",
  );
  assert.equal(
    validateStartParams({ branch: 11 }),
    "params.branch must be an integer between 1 and 10",
  );
  assert.equal(
    validateStartParams({ holdMinutes: 0 }),
    "params.holdMinutes must be an integer between 1 and 180",
  );
  assert.equal(
    validateStartParams({ holdMinutes: 181 }),
    "params.holdMinutes must be an integer between 1 and 180",
  );
  assert.equal(
    validateStartParams({ maxCycles: 0 }),
    "params.maxCycles must be an integer between 1 and 500",
  );
  assert.equal(
    validateStartParams({ maxCycles: 501 }),
    "params.maxCycles must be an integer between 1 and 500",
  );
  assert.equal(
    validateStartParams({ country: "USA" }),
    "params.country is not a start parameter; send country in arg",
  );
});

test("dispatch inputs fall back to the config defaults", () => {
  const defaults: PoolDefaults = {
    country: "DE",
    roots: 7,
    branch: 3,
    holdMinutes: 30,
    maxCycles: 25,
  };

  assert.deepEqual(buildDispatchInputs("slot-4", null, null, defaults), {
    slot: "4",
    country: "DE",
    roots: "7",
    branch: "3",
    holdMinutes: "30",
    maxCycles: "25",
  });
  assert.deepEqual(buildDispatchInputs("slot-4", null, {}, defaults), {
    slot: "4",
    country: "DE",
    roots: "7",
    branch: "3",
    holdMinutes: "30",
    maxCycles: "25",
  });
});

test("dispatch inputs prefer command values over the config defaults", () => {
  const defaults = defaultPoolConfig(0).defaults;

  assert.deepEqual(
    buildDispatchInputs(
      "slot-4",
      "any",
      { roots: 1, branch: 10, holdMinutes: 180, maxCycles: 500 },
      defaults,
    ),
    {
      slot: "4",
      country: "any",
      roots: "1",
      branch: "10",
      holdMinutes: "180",
      maxCycles: "500",
    },
  );
  assert.deepEqual(
    buildDispatchInputs("slot-4", "FR", { branch: 2 }, defaults),
    {
      slot: "4",
      country: "FR",
      roots: "10",
      branch: "2",
      holdMinutes: "60",
      maxCycles: "50",
    },
  );
});
