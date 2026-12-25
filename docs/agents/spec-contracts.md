# Spec contracts

What an agent may assume when it picks up a spec and its tickets, and what
`npm run check:issues` enforces. This file is the contract; the checker is its executable
form. Change both together.

## Layout

- One feature per directory: `.scratch/<feature>/`.
- The spec is `.scratch/<feature>/spec.md`.
- Tickets are one file per ticket: `.scratch/<feature>/issues/<NN>-<slug>.md`, numbered from
  `01`, never combined into one file.
- A wayfinding effort has `.scratch/<effort>/map.md` and child tickets in the same `issues/`
  directory. Child tickets follow the ticket contract; the map is not a spec.

## Spec contract

- The spec begins with a level-1 title and carries a `Status:` line near the top.
- Spec status values are the triage vocabulary in `triage-labels.md`, plus `implemented` for a
  spec whose work has shipped. Tickets use only the lifecycle vocabulary below.
- The expected sections are Problem Statement, Solution, User Stories, Implementation
  Decisions, Testing Decisions, Out of Scope, and Further Notes. A spec may add sections,
  but these carry the decisions an implementer needs.
- When a feature has at least one ticket and every ticket's `Status:` is `resolved`, the
  spec's `Status:` must be `implemented`; `check:issues` reports a spec that still carries
  an earlier status.
- A spec names its test seams and the checks that prove it. If a seam is new, say so; prefer
  extending an existing seam.

## Ticket contract

Each ticket file contains, in order:

1. A level-1 title: `# <NN>: <title>`.
2. A `What to build` field describing end-to-end behaviour from the user's perspective, not
   a layer-by-layer implementation list.
3. A `Blocked by` field: either `None (can start immediately)` or a comma-separated list of
   ticket numbers in the same feature directory.
4. A `Status:` field.
5. At least one acceptance criterion as a task checkbox.

Fields may be written plain (`Status: ready-for-agent`) or bold (`**Status:** ready-for-agent`);
the checker accepts both. Bold is preferred for new tickets.

**Blocked by** rules:

- Every referenced number must exist as a ticket in the same feature.
- A ticket may not block itself.
- A blocker must have a lower number than the ticket it blocks. Tickets are numbered in
  dependency order, so the frontier is always "open, unblocked, lowest number first".
- The graph must be acyclic. Lower-number-only edges make cycles impossible, so the checker
  treats a forward or self reference as the cycle error.
- A ticket whose blockers are all `resolved` is unblocked. `ready-for-human`, `needs-info`,
  `needs-triage`, `wontfix` and `claimed` are not resolved, so they hold their dependents.

**Numbering** rules:

- Files are prefixed with a two-digit number starting at `01`.
- Numbers are contiguous. A gap means someone deleted a ticket instead of closing it, which
  breaks the "blockers are lower-numbered" reading for every later ticket.

## Status lifecycle

| Status | Meaning |
|---|---|
| `needs-triage` | Not yet evaluated |
| `needs-info` | Waiting on the reporter |
| `ready-for-agent` | Fully specified, grabbable without a human |
| `claimed` | An agent is working on it now |
| `ready-for-human` | Requires human implementation or judgement |
| `resolved` | Acceptance criteria are met and the evidence is recorded |
| `wontfix` | Deliberately not actioned |

An agent claims a ticket by setting `Status: claimed` before starting. It resolves a ticket by
ticking the acceptance criteria, setting `Status: resolved`, and appending a `## Comments`
entry with the branch, commit, and the checks that passed.

## Definition of ready

A ticket is ready for an agent when all of these hold:

- Every blocker is `resolved`.
- The behaviour to build is stated in user-visible terms.
- Acceptance criteria are observable through a public surface (HTTP, WebSocket, or what a
  browser can see and click), not through internal structure or class names.
- A criterion about a browser control names that control by its existing `data-testid`, so the
  check that proves it selects the same element.
- A criterion that requires two events in one run names the mechanism that makes both
  observable; "a rotation is evidenced and a second probe sweep runs in the same Cycle" was
  not ready, because a rotation that ends the run on the first sweep cannot also evidence a
  second sweep.
- The checks that prove it are named.

## Definition of done

- Every acceptance criterion is ticked.
- Each criterion is proven by a check that exercises the same public surface and control the
  criterion names; a check against a different control is missing evidence.
- `npm run check:issues` rejects a `resolved` ticket with any unticked box.
- The named checks pass locally.
- The comment records the evidence: branch, commit, check results.
- A check that was expected but could not run is reported as a failure to run, never as a
  pass.
- Domain docs are updated when persisted state or domain vocabulary changes (`GLOSSARY.md`,
  `docs/state-map.md`).

## Checks

- `npm run check:issues`: this contract, structurally, plus the tracker, docs and README prose
  rules: no em dash character, no tab character, and a sentence-case heading that opens with a
  capital.
- `npm run check:repo-refs`: operational files reference the canonical repository owner from
  `package.json` `repository`, with historical records and the lockfile skipped.
- `npm run lint`: typecheck (including the web typecheck), test typecheck, unused-code
  analysis, canonical protocol guardrail, and repository reference guardrail.
- `npm test`: unit and model tests.
- `npm run verify:server`: the local Node server on free ports with a temporary SQLite
  data folder plus `scripts/edge-check.mts`; CI runs it.
- `npm run verify:restart`: the process-boundary restart durability and boot catch-up seam
  against the Node server and SQLite; CI runs it.
- `npm run verify:local-runner`: the documented local Docker Runner image and Slot
  integration seam. It is not part of `gate:all` because it requires Docker and builds
  the Runner image; run it explicitly on a Docker host.
- `npm run e2e:browser`: the browser acceptance seam against the local Node server with
  temporary SQLite state.
- `npm run preflight`: the pinned Node major.
- The Astryx doctor on built output, for any ticket that changes the web workspace.
