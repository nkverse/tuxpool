# 03: The command and request machines, with tests

**What to build:** The command machine and the request machine, each with pure tests. A command is `queued`, then `delivered`, then `acked` or `failed`; a delivered command whose acknowledgement never comes ages into `failed(stale)` at a deadline read from the runtime state it landed in. A request is `idle`, `editing`, `submitting`, then `accepted`, `rejected` or `timed-out`, and never writes slot state. Nothing in production imports either machine yet.

**Blocked by:** 02

**Status:** resolved

## Context

A command is not a slot state and must not be modelled as one. The request machine is the browser's short-lived actor for one operator action; "Starting…" is this actor, not a runtime state.

The two acknowledgement deadlines differ because a command that lands in `holding` is applied within seconds, while one that lands in `building` is applied only at a root boundary.

## Acceptance

- [x] `queued → delivered → acked` and `queued → delivered → failed` are covered, and a terminal status never leaves.
- [x] A delivered command that lands in `holding` ages to `failed(stale)` at the `holding` deadline.
- [x] The same command landing in `building` gets the longer `building` deadline.
- [x] A request covers `idle → editing → submitting → accepted`, `rejected` and `timed-out`.
- [x] No request transition writes slot state.
- [x] Nothing in production imports either machine yet.

## Comments

- Branch: `ticket/03-command-request-machines`
- Code commit: `6a700459` — command and request machines plus their tests
- Files: `packages/protocol/src/machines/command.ts`, `packages/protocol/src/machines/command.test.ts`, `packages/protocol/src/machines/request.ts`, `packages/protocol/src/machines/request.test.ts`
- `node --import tsx --test 'packages/protocol/src/**/*.test.ts'` — pass, 114/114
- `npm test` — pass, 411/411
- `npm run lint` — pass
- `npm run check:issues` — pass (8 tickets)
- Neither machine is exported from `packages/protocol/src/index.ts`; no file under `src/` or `web/src/` imports either one.
- `REQUEST_TIMEOUT_MS` (30 s) lives in `request.ts`, documented as the browser request window rather than a slot deadline; the slot deadline table is untouched.
- `FAILED` is also accepted from `queued`, matching the wire comment that `failed` means "had nowhere to go" (a command that can never be delivered). The acceptance paths above are unaffected.
