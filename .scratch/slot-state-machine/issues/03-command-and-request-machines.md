# 03: The command and request machines, with tests

**What to build:** The command machine and the request machine, each with pure tests. A command is `queued`, then `delivered`, then `acked` or `failed`; a delivered command whose acknowledgement never comes ages into `failed(stale)` at a deadline read from the runtime state it landed in. A request is `idle`, `editing`, `submitting`, then `accepted`, `rejected` or `timed-out`, and never writes slot state. Nothing in production imports either machine yet.

**Blocked by:** 02

**Status:** ready-for-agent

## Context

A command is not a slot state and must not be modelled as one. The request machine is the browser's short-lived actor for one operator action; "Starting…" is this actor, not a runtime state.

The two acknowledgement deadlines differ because a command that lands in `holding` is applied within seconds, while one that lands in `building` is applied only at a root boundary.

## Acceptance

- [ ] `queued → delivered → acked` and `queued → delivered → failed` are covered, and a terminal status never leaves.
- [ ] A delivered command that lands in `holding` ages to `failed(stale)` at the `holding` deadline.
- [ ] The same command landing in `building` gets the longer `building` deadline.
- [ ] A request covers `idle → editing → submitting → accepted`, `rejected` and `timed-out`.
- [ ] No request transition writes slot state.
- [ ] Nothing in production imports either machine yet.
