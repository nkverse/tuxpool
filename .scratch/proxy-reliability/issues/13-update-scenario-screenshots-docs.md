# 13: Update browser scenario, screenshots, docs, and GLOSSARY for the reduced cockpit

**What to build:** The browser acceptance scenario and its screenshots match the reduced cockpit. Steps no longer look for a Commands Destination or Recent commands, unknown `#/commands` falls back to Slots, and the Slots, Exits, and Config Destinations plus Slot controls are still exercised, including the new Slot removal wording and disappearance. Documentation and GLOSSARY describe three Destinations, Slots, Exits, and Config, and describe the Command log as a server-side record with `/v1/command` retained for Slot controls.

**Blocked by:** 11, 12

**Status:** ready-for-agent

- [ ] `npm run e2e:browser` passes against the reduced cockpit, exercising Slots, Exits, Config, Slot controls, and the updated Slot removal dialog and toast.
- [ ] Browser screenshot outputs for the reduced cockpit are refreshed and contain no Commands Destination, no Commands screen, and no Recent commands section.
- [ ] The scenario proves that an unknown `#/commands` hash lands on Slots and that Slot controls still issue Commands through `/v1/command`.
- [ ] Docs and GLOSSARY list the Cockpit Destinations as Slots, Exits, and Config, and describe the Command log as server-side while retaining Slot controls and `/v1/command`.
- [ ] `npm run check:issues` and `npm run lint` pass.

