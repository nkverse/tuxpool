# Cockpit v1 — live pool inventory and controls

Status: implemented

Implementation record: tickets 01–15 resolved on `feat/cockpit-v1`; ticket 16 is the operator-run production acceptance. Code review fixes: `1cd14c1b`.

Related: ADR-0001 (Durable Object as control plane, §8; cockpit observability, §10)

## Problem Statement

I run a pool of independently leased residential exits, and I can only see it through
GitHub Actions logs and a JSON document. I cannot tell at a glance which slots are
building, which are holding, what each slot has left to spend, or which exit I should
rotate. When I stop a slot it comes back within ten minutes, because the supervisor
decides liveness from workflow titles and has never been told the slot was stopped on
purpose. Commands are workflow dispatches with tens of seconds of lag and no
confirmation that anything happened.

I need one screen, on the same origin as the pool, that shows live inventory, budget
and connection health, and that lets me start, stop, drain and rotate a slot with an
honest ack. And I need the pool to treat that intent as durable, so a stop stays a
stop.

## Solution

A dark, authenticated, same-origin cockpit served by the existing edge worker:

- Log in once with the pool token; the browser gets an HttpOnly session cookie and
  never holds the token.
- A live WebSocket feed replaces whole snapshots on every change, so the screen is
  correct after a reconnect without a refresh.
- Slots and exits are dense tables with phase, desired state, bucket, spend,
  allowance and age.
- A command bar per slot issues start, stop, drain and rotate; each shows
  `delivered`, then `acked` with the runner's result.
- A configurable slot list and start defaults replace hardcoded slot counts, and the
  supervisor reads that config and the per-slot desired state.
- The UI shell is scaffolded from an Astryx template and used as shipped; only the
  content and data are adapted.

## User Stories

1. As an operator, I want to log in with the pool token once, so that I can control the pool without a credential living in browser JavaScript.
2. As an operator, I want my session to survive a page reload, so that I do not retype the token while working.
3. As an operator, I want a logout action that clears the session server-side, so that a shared machine does not keep pool access.
4. As an operator, I want an expired or revoked session to return me to the login screen with an explanation, so that I am not staring at stale data wondering why nothing updates.
5. As an operator, I want a wrong token to produce an inline error and no token echo, so that a paste mistake is obvious and safe.
6. As an operator, I want a live connection indicator, so that I know whether what I see is current.
7. As an operator, I want to see when the last snapshot arrived, so that I can judge staleness instead of guessing.
8. As an operator, I want the cockpit to reconnect automatically after a deploy or a blip, so that the screen heals without a manual refresh.
9. As an operator, I want the tables to keep the last known state during a reconnect, visibly marked stale, so that I can still reason about the pool while the feed is down.
10. As an operator, I want pool totals at the top (exits, unique IPs, leasable, connected slots, changes spent, allowance left, duplicates removed), so that I understand inventory in one glance.
11. As an operator, I want each slot's phase (building, holding, draining, stopped, offline), so that I know what it is doing right now.
12. As an operator, I want desired state and actual phase shown separately, so that I can tell "stopped on purpose" from "died".
13. As an operator, I want each slot's bucket (its runner egress IP), so that I can reason about budget isolation.
14. As an operator, I want each slot's spent changes and remaining allowance, so that I know when that bucket is exhausted.
15. As an operator, I want an unmetered allowance rendered as "unmetered" rather than a number, so that I do not misread it as a limit.
16. As an operator, I want each exit's city and country, so that I can judge geography at a glance.
17. As an operator, I want to filter exits by slot, so that I can audit one slot's holdings.
18. As an operator, I want to filter exits by country, so that I can see whether a country is actually being served.
19. As an operator, I want each exit's first-seen age, so that I can spot long-lived or stale holdings.
20. As an operator, I want to see which exits are currently leasable, so that I know what inventory is actually usable.
21. As an operator, I want to start a stopped slot, so that I can bring capacity back without leaving the cockpit.
22. As an operator, I want a start popover with roots, branch, hold and country, so that one slot can differ from the defaults.
23. As an operator, I want the start popover prefilled from the pool defaults, so that the common case is one click.
24. As an operator, I want start to be refused with a reason when a runner is already connected, so that I do not queue a duplicate workflow run.
25. As an operator, I want to stop a slot only after a confirmation that names it, so that I do not kill capacity by accident.
26. As an operator, I want a stopped slot to stay stopped across supervisor cycles, so that my intent is respected.
27. As an operator, I want to drain a slot, so that it stops buying changes but keeps serving what it holds until the hold ends.
28. As an operator, I want to rotate a specific exit, so that I can replace a bad address without rebuilding the whole slot.
29. As an operator, I want rotate to tell me it spends one change, and to be refused with a reason when the allowance is gone, so that I never wonder why it failed.
30. As an operator, I want every command to show `delivered` and then `acked` with the runner's own result, so that "sent" is never confused with "done".
31. As an operator, I want a command log with time, action, slot, issuer, status and result, so that I can reconstruct what I did.
32. As an operator, I want to add a slot to the configured inventory, so that pool size is not a hardcoded ten.
33. As an operator, I want adding a slot to not spend a change immediately, so that configuring inventory is free.
34. As an operator, I want a newly added slot to show "waiting for supervisor" with a start-now action, so that I know why it is idle.
35. As an operator, I want to remove a slot from the inventory, so that the supervisor stops refilling it.
36. As an operator, I want removing a connected slot to stop it and to never be resurrected by a race, so that removal is safe.
37. As an operator, I want to edit pool defaults (country, roots, branch, hold minutes, max cycles), so that starts and supervisor fills agree.
38. As an operator, I want slot configuration to survive worker redeploys, so that I configure once.
39. As an operator, I want invalid slot names or out-of-range defaults rejected with a specific message, so that a typo cannot create an unusable pool.
40. As an operator, I want the supervisor to fill exactly the configured slots, so that the inventory is the source of truth.
41. As an operator, I want the supervisor to skip stopped slots, so that a deliberate stop is durable.
42. As an operator, I want the supervisor to fail visibly when it cannot read the pool, so that an outage never silently resurrects stopped slots.
43. As an operator, I want empty states that say what to do next ("no slots yet — add one", "this slot is still building"), so that a blank screen is not ambiguous.
44. As an operator, I want disabled actions to state why they are disabled, so that a dead button never looks like a bug.
45. As an operator, I want to issue a command even while my live feed is reconnecting, so that a UI socket problem does not block an HTTP control action.
46. As an operator, I want to open the matching GitHub run for a slot from the cockpit, so that logs are one click away.
47. As an operator, I want the cockpit to work on a narrow screen without breaking the tables, so that I can check the pool from a laptop or phone.
48. As an operator, I want keyboard navigation, labelled tables and announced command results, so that the cockpit is usable without a mouse.
49. As an operator, I want the UI built from a shipped Astryx template without custom layout surgery, so that it looks designed rather than improvised.
50. As a pool maintainer, I want the browser to never receive the pool token, so that a compromised page cannot exfiltrate it.
51. As a pool maintainer, I want cross-site requests to be unable to act with the session cookie, so that CSRF cannot drive the pool.
52. As a pool maintainer, I want UI and runner credentials to stay distinguishable, so that read access cannot silently become write access.
53. As a pool maintainer, I want the cockpit and API on one origin, so that cookies, WebSockets and CORS stay simple.
54. As a pool maintainer, I want the protocol version and worker health exposed, so that a mismatch is diagnosable.
55. As a pool maintainer, I want every cockpit read to come from the live snapshot, not polling, so that the pool has one source of truth.
56. As a reviewer, I want acceptance to be proven through the real HTTP/WebSocket surface and a real browser, so that a green build is not mistaken for working software.

## Implementation Decisions

### Durable Object owns intent

Add a per-slot intent map to the Durable Object's stored document. It is deliberately
separate from the runtime slot view, because runtime views are pruned on a TTL and
intent must outlive the runner:

```ts
desired: Record<string, { state: "running" | "stopped"; updatedAt: number }>
```

`stop` writes `stopped`, `start` writes `running`, `drain` and `rotate` leave it
alone, and no runner event (connect, report, disconnect) may overwrite it. `prune`
never touches this map.

The snapshot becomes the union of runtime slots and desired keys. A slot that exists
only in intent appears with phase `offline`, `connected: false`, zero counts and
`lastSeen` equal to the intent's timestamp. `SlotView` gains:

```ts
desired: "running" | "stopped"
```

This is additive; the protocol version stays 1.

### Configurable inventory and defaults

Add one config document to the same Durable Object, so inventory and intent share a
single writer:

```ts
interface PoolConfig {
  slots: string[];                 // e.g. ["slot-0", ..., "slot-9"]
  defaults: {
    country: string;               // ISO-2 or "any"
    roots: number;
    branch: number;
    holdMinutes: number;
    maxCycles: number;
  };
  updatedAt: number;
}
```

Defaults: ten slots named `slot-0`…`slot-9`, `US`, roots 10, branch 5, hold 60,
maxCycles 50. Validation: slot names match `slot-[a-z0-9-]{1,24}`, at most 50 slots,
roots 1–20, branch 1–10, hold 1–180, maxCycles 1–500.

Config is exposed in the snapshot so the UI has one read. Writes go through an
authenticated config endpoint and are broadcast like any other mutation.

- Adding a slot appends it and sets its intent to `running`, but does **not**
  dispatch. The UI shows "waiting for supervisor" plus a start-now action.
- Removing a slot drops it from config, sets intent `stopped`, and delivers a stop if
  a runner is connected. The intent entry remains so a concurrent supervisor cycle
  cannot resurrect it.
- The supervisor reads config for which slots to fill, and defaults for how to
  dispatch them.

### Command semantics

| Action | Runner connected | No runner | Intent |
|---|---|---|---|
| start | refused, "slot is already connected", no dispatch | dispatch workflow | running |
| stop | delivered, then acked | acked, "stopped; no runner connected" | stopped |
| drain | delivered | failed, "slot is not connected" | unchanged |
| rotate | delivered | failed, "slot is not connected" | unchanged |

`start` carries the popover's roots/branch/holdMinutes/country/maxCycles, falling back
to config defaults. The existing guard against rotating with zero allowance stays.

### Session authentication for the browser

- `POST /v1/session` accepts the pool token, verifies it in constant time, and sets
  `tuxpool_session` with `HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800`
  (seven days).
- `GET /v1/session` reports whether the cookie is valid; `DELETE /v1/session` clears
  it.
- Session value is the existing HMAC ticket format with the UI role. The signing
  secret is the pool token, so rotating the token invalidates every session.
- Every authenticated route accepts either `Authorization: Bearer` (runners, CLI) or
  the cookie (browser). WebSockets keep the short-lived ticket flow: the UI trades its
  cookie for a ticket, so no cookie rides a socket upgrade.
- Cookie-authenticated mutations require a same-origin `Origin` header when the
  header is present. CORS stays wildcard without credentials, so another origin
  cannot read responses; a cross-origin browser UI is explicitly unsupported.
- No rate limiting is added; the token is a 64-character secret, and inventing a
  limiter would be security theatre.

### Same-origin delivery

The cockpit is built as static assets and served by the same worker that serves the
API. Requests to the API and health path reach the worker; everything else is the
single-page app. `/health` replaces the old `/` JSON response.

The worker adds `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and a
content security policy that limits connections to the same origin and the same-origin
WebSocket.

### Cockpit shell: Astryx template, used as shipped

The UI shell must come from an Astryx template and keep that template's frame,
structure, spacing and components. Content is replaced with pool data; the layout is
not redesigned by hand. If the chosen template cannot hold dense tables without
altering its frame, choose a different template rather than editing the frame.

The template choice is now made: `shell-top-nav`. The build kit selected it as the
closest start for a cockpit, and it is scaffolded as shipped; the cockpit replaces its
page content only.

The environment is already set up, so no ticket should scaffold an app, install
Astryx, or choose a theme. The cockpit is a separate web workspace on Vite 8, React 19
and TypeScript, using Astryx 0.7.17 with the `shell-top-nav` template, the `neutral`
theme forced to dark mode, the StyleX compiler configured for templates and swizzles,
and `@heroicons/react` for the template's icons. Agent docs are generated in that
workspace, the project and global CLIs are both 0.7.17, and the Astryx doctor passes
with no warnings.

Within that shell:

- Dense data is rows (table/list), not card grids.
- Status and action labels are text; badges are reserved for counts.
- Styling uses Astryx components and tokens, never raw hex/px or global overrides.
- The theme is the shipped `neutral` theme in dark mode; no root-level colour
  overrides.
- The Astryx doctor must pass before delivery.

### UI data flow

- One live snapshot in React state; every socket message replaces it. No merging, no
  optimistic data.
- Connection state is explicit: connecting, live, reconnecting, offline, plus the last
  message timestamp. Tables keep the last snapshot during a reconnect and are marked
  stale.
- Commands are HTTP POSTs. They work while the UI socket is down; the UI says results
  may lag rather than disabling the action.
- A command response is shown immediately as returned; the authoritative status
  arrives in the next snapshot. The UI never invents `acked`.
- No client-side router; tabs switch views in memory. History is not added.
- Action enabling rules: start only when desired is stopped and not connected;
  a desired-running slot with no connected runner is waiting for the supervisor
  and may also be started deliberately with "Start now". Stop only when desired
  is running; drain only when connected and not already draining; rotate only
  when connected, leasable, and allowance is not zero. Every disabled action
  names its reason.

### Supervisor

The supervisor reads the snapshot before filling anything. It skips slots whose
intent is `stopped`. If the snapshot cannot be read, the job fails without
dispatching: resurrecting a deliberately stopped slot is worse than a visible failed
job.

### Interface changes (summary)

- Snapshot gains `desired` on each slot, the config document, and intent-only slots.
- New authenticated endpoints: session create/read/delete; config read/replace.
- Command command gains start parameters sourced from the popover or defaults.
- Supervisor workflow gains the pool URL and token and a config/intent pre-check.

## Testing Decisions

A good test asserts behaviour a client can observe through a public surface: HTTP
status and body, WebSocket messages, or what a browser can see and click. It must not
assert internal implementation shape, private method calls, or CSS class names.

Both seams below were confirmed with the operator: keep the API seam and add one
browser seam, rather than trading one for the other.

**Seam 1 — the worker's HTTP and WebSocket surface (existing, highest).**
The repo already has a scripted end-to-end harness that drives the real worker over
HTTP and WebSocket and runs against both local workerd and production. It is extended
to cover:

- session creation: wrong token rejected, correct token sets an HttpOnly/Secure/
  SameSite cookie, cookie authenticates reads, logout revokes it;
- origin enforcement on cookie-authenticated mutations;
- `stop` on a slot with no runner returning an ack and leaving durable stopped intent;
- intent surviving a prune with a tiny TTL;
- a runner connecting to a stopped slot not clearing intent;
- `start` while connected being refused without dispatch;
- config validation, add/remove semantics, and config surviving a prune;
- snapshot shape including intent-only slots and the config document.

Prior art: the existing harness checks and the `node:test` suites for the registry and
the remote registry (fake transport, observable outcomes).

**Seam 2 — the cockpit in a real browser (new, highest for UI).**
One scripted browser scenario against the cockpit served by local workerd. It logs in,
asserts the slot and exit tables render from live data, issues a stop and sees the ack,
confirms the slot's intent is stopped, issues a start and sees a dispatched result, and
checks that no page error appears. It is the only seam that can prove the UI actually
works; component-level React tests would assert implementation detail and are not
added.

Prior art: none in this repo for browser tests. The CLI browser automation already
available in the environment is the intended driver.

**Targeted unit tests (pure decision logic only).**
Session value round-trip, tamper and expiry; cookie serialization flags; origin
comparison; slot-name and start-parameter validation. These are cheap, decision-dense
and have no transport, matching the existing registry unit-test style.

**Live acceptance.**
Two slots; stop one through the cockpit; run the supervisor manually and confirm it
skips it; let one scheduled cycle pass; rotate an exit and confirm the old address is
gone at ack. Astryx doctor must pass, and the browser scenario must run against
production.

## Out of Scope

- The consumer CONNECT relay, lease allocation, API keys and billing.
- History, charts, "distinct today" and "changes left today" over time.
- Multi-user accounts, roles, or a per-user audit trail.
- Mobile-first layout; the cockpit is desktop-first with horizontal scroll on narrow
  screens.
- CI deployment.
- Alerting or paging when a slot dies.
- Per-exit actions beyond rotate (no per-exit kill or reserve).
- Internationalisation.

## Further Notes

- **ADR-0001 §10 deviation:** the cockpit shows *live now* counts only. "Distinct
  today" and "changes left today" require history the Durable Object does not keep in
  v1. This is a deliberate scope cut, recorded here so it is not mistaken for an
  oversight. The follow-up is a history store or analytics sink, not a UI change.
- **ADR-0001 §8 vocabulary:** the ADR lists `set-target` among commands. The
  configurable slot list plus defaults is v1's form of that target; no separate
  command is introduced.
- A seven-day session means a token rotation logs the operator out. That is accepted,
  and is the intended revocation mechanism.
- Sessions are stateless HMAC tickets signed with the pool token. Nothing is stored
  server-side, so logout (`DELETE /v1/session`) only clears the browser cookie; a
  copied cookie stays valid until it expires. Token rotation is the only global
  revocation, and no acceptance step may assume a replayed cookie is refused.
- GitHub throttles the `*/10` supervisor schedule on this repository; observed gaps
  between scheduled runs are roughly 1.5–2.5 hours, not ten minutes. Manual dispatch
  is therefore the acceptance path for "stop stays stopped"; the schedule is a safety
  net, not a timer to wait on.
- The supervisor's fail-closed choice trades automatic capacity for control
  integrity. A failed supervisor run is the alarm; it is visible in the Actions tab.
- The Astryx template decision is a hard constraint from the operator: use a shipped
  template as-is, adapt data only. The choice is `shell-top-nav`; the cockpit replaces
  its content and keeps its frame. If that template cannot hold the required tables
  without frame changes, the decision reopens with the operator rather than being
  edited silently.
