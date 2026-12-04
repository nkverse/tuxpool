# 01: One shared protocol package

**What to build:** One module exporting the wire contract that both the worker and the cockpit import, replacing the cockpit's hand-copied mirror. The two projects compile against the same types, and nothing the operator sees changes.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

## Context

The cockpit carries a hand-copied mirror of the wire contract, with a header saying it is a mirror and not an import. It exists only because the worker and the cockpit are separate npm projects with no shared import path. The mirror is deleted here so the machines can be shared next.

The cockpit also mirrors config bounds. Those are not wire types and stay untouched.

## Acceptance

- [ ] The worker and the cockpit both compile against one shared module for the wire contract.
- [ ] No hand-copied wire type remains in the cockpit.
- [ ] The shared module has no runtime dependency on React, the worker or the cockpit.
- [ ] `npm run lint`, `npm test`, `npm run web:build` and the local edge checks pass unchanged.
- [ ] No wire message, field, semantic or browser acceptance identifier changes.

## Notes

The cockpit is its own npm project with its own lockfile, so resolving the shared module is the real work. Fix the resolution here rather than reintroducing a mirror, and do not reinstall the cockpit's dependencies into the worker's build.
