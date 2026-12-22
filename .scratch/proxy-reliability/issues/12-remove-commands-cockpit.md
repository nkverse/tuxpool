# 12: Remove the Commands Destination and Recent commands from the cockpit

**What to build:** The cockpit no longer has a Commands Destination. The navigation entry identified by `destination-commands`, its route and hash mapping, its view union member, and its screen are removed, along with timeline and model helpers that become unused. Unknown `#/commands` hashes fall back to Slots. The Slot Inspector no longer shows a Recent commands section. Slot controls, the server Command log, the Snapshot commands array, and `/v1/command` remain intact.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Cockpit navigation shows Slots, Exits, and Config Destinations and has no entry identified by `destination-commands`.
- [x] Opening `#/commands` falls back to the Slots Destination instead of rendering a Commands screen.
- [x] The Slot Inspector opened from a Slot row has no Recent commands section while its Slot controls still operate.
- [x] Unused Commands screen and timeline or model helpers are removed, and the web view union and route mapping no longer include Commands.
- [x] Slot start, stop, drain, and rotate controls still call `/v1/command`, and the server Command log and Snapshot commands array still record them.
- [x] Web tests updated for the reduced cockpit, `npm test`, `npm run lint`, and the Astryx doctor on built web output pass.


## Comments

- 2026-12-22: Implemented on branch `proxy-reliability/12-remove-commands-cockpit` at the branch tip, merged into `proxy-reliability-integration`. Removed the Commands Destination, hash mapping, view union member, screen, timeline and model files, and the Slot Inspector Recent commands section while keeping Slot controls, the server Command log, Snapshot commands and `/v1/command`. Unknown `#/commands` falls back to Slots with tests. Checks: `npm test` (1068 pass), `npm run lint`, `npm run web:build` and `astryx doctor --built dist` passed.
