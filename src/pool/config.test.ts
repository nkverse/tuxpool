/**
 * The pool config document and its validation.
 *
 * The important behaviour is the boundary: a document that reaches storage must
 * be usable by the supervisor, so every range and slot name is checked here and
 * an invalid write is refused with one stable message rather than a surprise
 * later. The default pool is a single slot with the documented start defaults.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_SLOTS,
  buildDispatchInputs,
  defaultPoolConfig,
  migrateLegacyDefaultPoolConfig,
  normalizeProxySettings,
  validatePoolConfig,
  validateStartParams,
  type PoolConfig,
  type PoolDefaults,
} from "./config.ts";

interface ConfigOverrides {
  slots?: string[];
  updatedAt?: number;
  defaults?: Partial<PoolDefaults>;
  proxies?: unknown;
}

function config(over: ConfigOverrides = {}): PoolConfig {
  const base = defaultPoolConfig(1_000);
  return {
    slots: over.slots ?? base.slots,
    updatedAt: over.updatedAt ?? base.updatedAt,
    defaults: { ...base.defaults, ...over.defaults },
    ...(over.proxies === undefined ? {} : { proxies: over.proxies as PoolConfig["proxies"] }),
  };
}

test("the default pool is the two-slot baseline with the documented start defaults", () => {
  const defaults = defaultPoolConfig(0);
  assert.deepEqual(defaults.slots, ["slot-0", "slot-1"]);
  assert.deepEqual(defaults.defaults, {
    country: "US",
    roots: 10,
    branch: 2,
    holdMinutes: 30,
    maxCycles: 500,
    maxConcurrentRunners: 5,
    runnerMinutesCeilingMinutes: 720,
    runnerMinutesReserveMinutes: 55,
    refillBudget: 10,
    allowPartiallySpentBucket: false,
    demandDrivenGrowth: false,
    branchFloor: 0,
  });
  assert.equal(defaults.updatedAt, 0);
});

test("spawn caps are operator-configurable inside their hard bounds", () => {
  assert.equal(
    validatePoolConfig(
      config({
        defaults: {
          maxConcurrentRunners: 5,
          runnerMinutesCeilingMinutes: 720,
          runnerMinutesReserveMinutes: 55,
          refillBudget: 10,
        },
      }),
    ),
    null,
  );
  assert.equal(
    validatePoolConfig(config({ defaults: { maxConcurrentRunners: 6 } })),
    "defaults.maxConcurrentRunners must be no more than the hard maximum of 5 concurrent runners",
  );
  assert.equal(
    validatePoolConfig(config({ defaults: { maxConcurrentRunners: 0 } })),
    "defaults.maxConcurrentRunners must be an integer between 1 and 5",
  );
  assert.equal(
    validatePoolConfig(config({ defaults: { runnerMinutesCeilingMinutes: 0 } })),
    "defaults.runnerMinutesCeilingMinutes must be an integer between 1 and 10080",
  );
  assert.equal(
    validatePoolConfig(config({ defaults: { runnerMinutesCeilingMinutes: 10081 } })),
    "defaults.runnerMinutesCeilingMinutes must be an integer between 1 and 10080",
  );
  assert.equal(
    validatePoolConfig(config({ defaults: { runnerMinutesReserveMinutes: 0 } })),
    "defaults.runnerMinutesReserveMinutes must be an integer between 1 and 1440",
  );
  assert.equal(
    validatePoolConfig(config({ defaults: { runnerMinutesReserveMinutes: 1441 } })),
    "defaults.runnerMinutesReserveMinutes must be an integer between 1 and 1440",
  );
  assert.equal(
    validatePoolConfig(config({ defaults: { refillBudget: 0 } })),
    "defaults.refillBudget must be an integer between 1 and 50",
  );
  assert.equal(
    validatePoolConfig(config({ defaults: { refillBudget: 51 } })),
    "defaults.refillBudget must be an integer between 1 and 50",
  );
});

test("a document written before the spawn caps existed still validates", () => {
  const legacy = {
    slots: ["slot-0"],
    defaults: { country: "US", roots: 10, branch: 10, holdMinutes: 30, maxCycles: 500 },
    updatedAt: 7,
  };
  assert.equal(validatePoolConfig(legacy), null);
});

test("a stored legacy default document raises to the two-slot baseline on load", () => {
  const legacy: PoolConfig = {
    slots: ["slot-0"],
    defaults: { country: "US", roots: 10, branch: 10, holdMinutes: 30, maxCycles: 500 },
    updatedAt: 7,
  };
  const migrated = migrateLegacyDefaultPoolConfig(legacy);
  assert.deepEqual(migrated.slots, ["slot-0", "slot-1"]);
  assert.deepEqual(migrated.defaults, legacy.defaults);
  assert.equal(migrated.updatedAt, 7);
});

test("a customized one-slot document is untouched by the baseline migration", () => {
  const customized: PoolConfig = {
    slots: ["slot-0"],
    defaults: { country: "DE", roots: 10, branch: 10, holdMinutes: 30, maxCycles: 500 },
    updatedAt: 7,
  };
  assert.deepEqual(migrateLegacyDefaultPoolConfig(customized), customized);
});

test("a one-slot document carrying spawn caps is operator-set and untouched", () => {
  // Spawn-cap fields are the version marker: every document written since
  // they existed carries them, so its slot count is a deliberate choice.
  const current: PoolConfig = {
    slots: ["slot-0"],
    defaults: {
      country: "US",
      roots: 10,
      branch: 10,
      holdMinutes: 30,
      maxCycles: 500,
      maxConcurrentRunners: 5,
      runnerMinutesCeilingMinutes: 720,
      runnerMinutesReserveMinutes: 55,
      refillBudget: 10,
    },
    updatedAt: 9,
  };
  assert.deepEqual(migrateLegacyDefaultPoolConfig(current), current);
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
        defaults: { country: "DE", roots: 10, branch: 1, holdMinutes: 1, maxCycles: 1 },
      }),
    ),
    null,
  );
});

test("roots above the daily change allowance are refused by name", () => {
  const allowance =
    "defaults.roots must not exceed the 10 changes a bucket has per day";

  assert.equal(
    validatePoolConfig(config({ defaults: { roots: 11 } })),
    allowance,
    "eleven roots would need eleven changes from a ten-change bucket",
  );
  assert.equal(
    validatePoolConfig(config({ defaults: { roots: 20 } })),
    allowance,
    "the growth ceiling does not raise what a fresh bucket can pay for",
  );
  assert.equal(
    validatePoolConfig(config({ defaults: { roots: 10 } })),
    null,
    "the allowance itself is storable",
  );

  assert.equal(
    validateStartParams({ roots: 11 }),
    "params.roots must not exceed the 10 changes a bucket has per day",
    "a start may not ask for more than a bucket can pay either",
  );
  assert.equal(validateStartParams({ roots: 10 }), null);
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
    ["roots", 0, "defaults.roots must be an integer between 1 and 10"],
    ["roots", 1.5, "defaults.roots must be an integer between 1 and 10"],
    ["roots", 21, "defaults.roots must not exceed the 10 changes a bucket has per day"],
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
  const narrowest = { roots: 10, branch: 1, holdMinutes: 1, maxCycles: 1 };
  assert.equal(validateStartParams(widest), null);
  assert.equal(validateStartParams(narrowest), null);
  assert.equal(validateStartParams({ country: "any" }), "params.country is not a start parameter; send country in arg");
  assert.equal(validateStartParams({ country: "US" }), "params.country is not a start parameter; send country in arg");

  assert.equal(validateStartParams("start"), "params must be an object");
  assert.equal(validateStartParams([]), "params must be an object");
  assert.equal(
    validateStartParams({ roots: 0 }),
    "params.roots must be an integer between 1 and 10",
  );
  assert.equal(
    validateStartParams({ roots: 21 }),
    "params.roots must not exceed the 10 changes a bucket has per day",
    "the allowance, not the growth ceiling, is what a start is capped by",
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
    refillBudget: "10",
    allowPartiallySpentBucket: "false",
    demandDrivenGrowth: "false",
    branchFloor: "0",
  });
  assert.deepEqual(buildDispatchInputs("slot-4", null, {}, defaults), {
    slot: "4",
    country: "DE",
    roots: "7",
    branch: "3",
    holdMinutes: "30",
    maxCycles: "25",
    refillBudget: "10",
    allowPartiallySpentBucket: "false",
    demandDrivenGrowth: "false",
    branchFloor: "0",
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
      refillBudget: "10",
      allowPartiallySpentBucket: "false",
      demandDrivenGrowth: "false",
      branchFloor: "0",
    },
  );
  assert.deepEqual(
    buildDispatchInputs("slot-4", "FR", { branch: 2 }, defaults),
    {
      slot: "4",
      country: "FR",
      roots: "10",
      branch: "2",
      holdMinutes: "30",
      maxCycles: "500",
      refillBudget: "10",
      allowPartiallySpentBucket: "false",
      demandDrivenGrowth: "false",
      branchFloor: "0",
    },
  );
  assert.deepEqual(
    buildDispatchInputs("slot-4", null, null, defaultPoolConfig(0).defaults),
    {
      slot: "4",
      country: "US",
      roots: "10",
      branch: "2",
      holdMinutes: "30",
      maxCycles: "500",
      refillBudget: "10",
      allowPartiallySpentBucket: "false",
      demandDrivenGrowth: "false",
      branchFloor: "0",
    },
    "a start with no arguments sends exactly the documented defaults",
  );
});

test("dispatch inputs forward configured rollout flags and validate their ranges", () => {
  const defaults: PoolDefaults = {
    country: "US",
    roots: 10,
    branch: 2,
    holdMinutes: 30,
    maxCycles: 500,
    allowPartiallySpentBucket: true,
    demandDrivenGrowth: true,
    branchFloor: 1,
  };
  assert.deepEqual(buildDispatchInputs("slot-1", null, null, defaults), {
    slot: "1",
    country: "US",
    roots: "10",
    branch: "2",
    holdMinutes: "30",
    maxCycles: "500",
    refillBudget: "10",
    allowPartiallySpentBucket: "true",
    demandDrivenGrowth: "true",
    branchFloor: "1",
  });
  const poolDefaults = defaultPoolConfig(0).defaults;
  assert.equal(poolDefaults.allowPartiallySpentBucket, false);
  assert.equal(poolDefaults.demandDrivenGrowth, false);
  assert.equal(poolDefaults.branchFloor, 0);
  const base = defaultPoolConfig(0);
  assert.equal(
    validatePoolConfig({ ...base, defaults: { ...base.defaults, allowPartiallySpentBucket: "yes" } }),
    "defaults.allowPartiallySpentBucket must be a boolean",
  );
  assert.equal(
    validatePoolConfig({ ...base, defaults: { ...base.defaults, demandDrivenGrowth: 1 } }),
    "defaults.demandDrivenGrowth must be a boolean",
  );
  assert.equal(
    validatePoolConfig({ ...base, defaults: { ...base.defaults, branchFloor: 2 } }),
    "defaults.branchFloor must be an integer between 0 and 1",
  );
});

test("the default config carries the documented proxies block", () => {
  assert.deepEqual(defaultPoolConfig(0).proxies, {
    knownGoodTtlMs: 86_400_000,
    hardCooldownMs: 86_400_000,
    softCooldownMs: 3_600_000,
    runnerFailureCooldownMs: 86_400_000,
    retentionMs: 604_800_000,
    maxRecords: 500,
  });
});

test("a config without a proxies block still validates and normalizes to defaults on load", () => {
  const legacy = {
    slots: ["slot-0"],
    defaults: defaultPoolConfig(0).defaults,
    updatedAt: 7,
  };
  assert.equal(validatePoolConfig(legacy), null);
  assert.deepEqual(normalizeProxySettings((legacy as PoolConfig).proxies), defaultPoolConfig(0).proxies);
});

test("proxy settings accept valid overrides and refuse invalid values", () => {
  const valid = config({
    proxies: {
      knownGoodTtlMs: 1_000,
      hardCooldownMs: 2_000,
      softCooldownMs: 3_000,
      runnerFailureCooldownMs: 4_000,
      retentionMs: 5_000,
      maxRecords: 10,
    },
  });
  assert.equal(validatePoolConfig(valid), null);
  assert.equal(validatePoolConfig({ ...valid, proxies: [] }), "proxies must be an object");
  assert.equal(validatePoolConfig({ ...valid, proxies: null }), "proxies must be an object");
  for (const [field, value] of [
    ["knownGoodTtlMs", 0],
    ["knownGoodTtlMs", 1.5],
    ["hardCooldownMs", -1],
    ["softCooldownMs", 999],
    ["runnerFailureCooldownMs", 2_592_000_001],
    ["retentionMs", 7_776_000_001],
    ["maxRecords", 0],
    ["maxRecords", 10_001],
  ] as const) {
    assert.match(
      validatePoolConfig({ ...valid, proxies: { ...valid.proxies, [field]: value } }) ?? "",
      new RegExp(`^proxies\\.${field} must be an integer between `),
    );
  }
  // Missing fields normalize to defaults, so a partial block loads safely.
  assert.deepEqual(normalizeProxySettings({ maxRecords: 25 }), {
    ...defaultPoolConfig(0).proxies,
    maxRecords: 25,
  });
});
