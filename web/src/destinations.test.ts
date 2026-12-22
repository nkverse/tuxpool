import assert from "node:assert/strict";
import { test } from "node:test";

import { DESTINATIONS, viewFromHash } from "./destinations.ts";

test("the cockpit exposes only Slots, Exits and Config Destinations", () => {
  assert.deepEqual(Object.keys(DESTINATIONS).sort(), ["config", "exits", "slots"]);
  assert.equal("commands" in DESTINATIONS, false);
  assert.deepEqual(DESTINATIONS, {
    slots: "#/slots",
    exits: "#/exits",
    config: "#/config",
  });
});

test("known hashes map to their Destination and unknown or retired hashes fall back to Slots", () => {
  assert.equal(viewFromHash("#/slots"), "slots");
  assert.equal(viewFromHash("#/exits"), "exits");
  assert.equal(viewFromHash("#/config"), "config");
  assert.equal(viewFromHash("#/commands"), "slots");
  assert.equal(viewFromHash("#/unknown"), "slots");
  assert.equal(viewFromHash(""), "slots");
});
