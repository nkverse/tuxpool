# 13: Update browser scenario, screenshots, docs, and GLOSSARY for the reduced cockpit

**What to build:** The browser acceptance scenario and its screenshots match the reduced cockpit. Steps no longer look for a Commands Destination or Recent commands, unknown `#/commands` falls back to Slots, and the Slots, Exits, and Config Destinations plus Slot controls are still exercised, including the new Slot removal wording and disappearance. Documentation and GLOSSARY describe three Destinations, Slots, Exits, and Config, and describe the Command log as a server-side record with `/v1/command` retained for Slot controls.

**Blocked by:** 11, 12

**Status:** resolved

- [x] `npm run e2e:browser` passes against the reduced cockpit, exercising Slots, Exits, Config, Slot controls, and the updated Slot removal dialog and toast.
- [x] Browser screenshot outputs for the reduced cockpit are refreshed and contain no Commands Destination, no Commands screen, and no Recent commands section.
- [x] The scenario proves that an unknown `#/commands` hash lands on Slots and that Slot controls still issue Commands through `/v1/command`.
- [x] Docs and GLOSSARY list the Cockpit Destinations as Slots, Exits, and Config, and describe the Command log as server-side while retaining Slot controls and `/v1/command`.
- [x] `npm run check:issues` and `npm run lint` pass.


## Comments

- 2026-12-22: Implemented on branch `proxy-reliability/13-update-scenario-screenshots-docs` at `6ad5f9cf`, merged into `proxy-reliability-integration`. Updated the browser scenario for the three Destinations, retired #/commands fallback to Slots, Proxy health summary, server-side Command log checks, and permanent Slot removal wording/disappearance/add-back; refreshed the screenshot set with no Commands captures; updated README, docs/state-map and GLOSSARY. Checks: `npm run e2e:browser` passed, `npm run check:issues`, `npm test` (1068 pass), `npm run verify:worker` (104 checks), `npm run lint` and `astryx doctor --built dist` passed.
