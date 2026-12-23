import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_PROXY_SETTINGS, type PoolConfig } from "@tuxpool/protocol";
import {
  MAX_SLOTS,
  PROXY_FIELD_BOUNDS,
  PROXY_FIELD_ORDER,
  addSlot,
  configWrite,
  defaultsDraft,
  defaultsError,
  proxyBoundsText,
  proxyFieldError,
  proxySettingsDraft,
  proxySettingsError,
  removeSlot,
  removeSlotConfirmation,
  removeSlotToast,
  spawnCapFieldError,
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
  autoSpawnEnabled: true,
  maxTotalSlots: 8,
  vpnTunnelCap: 32,
  runnerMinutesCeilingMinutes: 720,
  runnerMinutesReserveMinutes: 55,
  refillBudget: 10,
};

const PROXIES = { ...DEFAULT_PROXY_SETTINGS };

function config(overrides: Partial<PoolConfig> = {}): PoolConfig {
  return {
    slots: ["slot-0", "slot-1"],
    defaults: DEFAULTS,
    proxies: PROXIES,
    updatedAt: 0,
    ...overrides,
  };
}

test("a complete write keeps the slot order and carries the defaults", () => {
  assert.deepEqual(configWrite(config(), { ...DEFAULTS, roots: 8 }), {
    slots: ["slot-0", "slot-1"],
    defaults: { ...DEFAULTS, roots: 8 },
    proxies: PROXIES,
  });
});

test("a valid add appends the slot without inventing a timestamp", () => {
  const result = addSlot(config(), DEFAULTS, "slot-2");

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.write.slots, ["slot-0", "slot-1", "slot-2"]);
  assert.deepEqual(result.write.defaults, DEFAULTS);
  assert.deepEqual(result.write.proxies, PROXIES);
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
  assert.deepEqual(write.proxies, PROXIES);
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

test("a legacy config draft fills the spawn caps with their defaults", () => {
  const legacy = config({
    defaults: { country: "US", roots: 10, branch: 10, holdMinutes: 30, maxCycles: 500 },
  });
  assert.deepEqual(defaultsDraft(legacy), {
    country: "US",
    roots: 10,
    branch: 10,
    holdMinutes: 30,
    maxCycles: 500,
    autoSpawnEnabled: true,
    maxTotalSlots: 8,
    vpnTunnelCap: 32,
    runnerMinutesCeilingMinutes: 720,
    runnerMinutesReserveMinutes: 55,
    refillBudget: 10,
  });
});

test("spawn caps above their bounds are refused with the server's exact words", () => {
  assert.equal(
    spawnCapFieldError("maxTotalSlots", 0),
    "defaults.maxTotalSlots must be an integer between 1 and 50",
  );
  assert.equal(
    spawnCapFieldError("maxTotalSlots", 51),
    "defaults.maxTotalSlots must be an integer between 1 and 50",
  );
  assert.equal(
    spawnCapFieldError("vpnTunnelCap", 1),
    "defaults.vpnTunnelCap must be an integer between 2 and 64",
  );
  assert.equal(
    spawnCapFieldError("vpnTunnelCap", 65),
    "defaults.vpnTunnelCap must be an integer between 2 and 64",
  );
  assert.equal(
    spawnCapFieldError("runnerMinutesCeilingMinutes", 10081),
    "defaults.runnerMinutesCeilingMinutes must be an integer between 1 and 10080",
  );
  assert.equal(
    spawnCapFieldError("runnerMinutesReserveMinutes", 1441),
    "defaults.runnerMinutesReserveMinutes must be an integer between 1 and 1440",
  );
  assert.equal(
    spawnCapFieldError("refillBudget", 51),
    "defaults.refillBudget must be an integer between 1 and 50",
  );
  assert.equal(spawnCapFieldError("refillBudget", null), "defaults.refillBudget must be an integer between 1 and 50");
  assert.equal(spawnCapFieldError("maxTotalSlots", 50), null);
  assert.equal(spawnCapFieldError("vpnTunnelCap", 2), null);
  assert.equal(defaultsError({ ...DEFAULTS, runnerMinutesCeilingMinutes: 720 }), null);
  assert.equal(
    defaultsError({ ...DEFAULTS, autoSpawnEnabled: "yes" as never }),
    "defaults.autoSpawnEnabled must be a boolean",
  );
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


test("proxy health draft fills defaults for a legacy config and keeps stored values", () => {
  const legacy = {
    slots: ["slot-0"],
    defaults: DEFAULTS,
    updatedAt: 0,
  } satisfies PoolConfig;
  assert.deepEqual(proxySettingsDraft(legacy), PROXIES);
  const custom = config({
    proxies: { ...PROXIES, maxRecords: 25, softCooldownMs: 5_000 },
  });
  assert.deepEqual(proxySettingsDraft(custom), { ...PROXIES, maxRecords: 25, softCooldownMs: 5_000 });
});

test("proxy health field errors mirror the server bounds and name the field", () => {
  assert.deepEqual(PROXY_FIELD_ORDER, [
    "knownGoodTtlMs",
    "hardCooldownMs",
    "softCooldownMs",
    "runnerFailureCooldownMs",
    "retentionMs",
    "maxRecords",
  ]);
  for (const field of PROXY_FIELD_ORDER) {
    const { min, max } = PROXY_FIELD_BOUNDS[field];
    assert.equal(proxyBoundsText(field), `${min}–${max}`);
    assert.equal(proxyFieldError(field, min), null);
    assert.equal(proxyFieldError(field, max), null);
    assert.equal(
      proxyFieldError(field, min - 1),
      `proxies.${field} must be an integer between ${min} and ${max}`,
    );
    assert.equal(
      proxyFieldError(field, max + 1),
      `proxies.${field} must be an integer between ${min} and ${max}`,
    );
    assert.equal(
      proxyFieldError(field, null),
      `proxies.${field} must be an integer between ${min} and ${max}`,
    );
    assert.equal(
      proxyFieldError(field, 1.5),
      `proxies.${field} must be an integer between ${min} and ${max}`,
    );
  }
  assert.equal(proxySettingsError(PROXIES), null);
  assert.equal(
    proxySettingsError({ ...PROXIES, knownGoodTtlMs: 0, maxRecords: 0 }),
    `proxies.knownGoodTtlMs must be an integer between ${PROXY_FIELD_BOUNDS.knownGoodTtlMs.min} and ${PROXY_FIELD_BOUNDS.knownGoodTtlMs.max}`,
  );
});

test("a config write carries saved proxy health values", () => {
  const custom = { ...PROXIES, maxRecords: 25 };
  assert.deepEqual(
    configWrite(config(), DEFAULTS, custom).proxies,
    custom,
  );
});


test("Slot removal wording describes permanent removal, Runner stop and workflow cancellation", () => {
  const confirm = removeSlotConfirmation("slot-2");
  assert.match(confirm, /permanently removes it from inventory/);
  assert.match(confirm, /Snapshot row disappears/);
  assert.match(confirm, /attached Runner is stopped/);
  assert.match(confirm, /workflow run is cancelled/);
  assert.equal(confirm.includes("stays stopped"), false);
  assert.equal(confirm.includes("supervisor cycles"), false);

  const toast = removeSlotToast("slot-2");
  assert.match(toast, /slot-2 removed permanently/);
  assert.match(toast, /Snapshot row is gone/);
  assert.match(toast, /attached Runner is stopped/);
  assert.match(toast, /workflow run is cancelled/);
  assert.equal(toast.includes("stays stopped"), false);
  assert.equal(toast.includes("supervisor cycles"), false);
});
