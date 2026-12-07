# 02: Lease roots while the runner holds them

**What to build:** The measured verdict from ticket 01 says a root is a standalone exit while its
session is alive, and it can share its port with its children's control sessions. So a root
becomes a **leasable** exit in addition to being a tunnel. The pool can dial every exit it lists
from the record alone. The cockpit shows which exits are roots and which are leaves. Nothing may
be leased after the runner's session ends, and a child still dies with its root. A lease is
authenticated by the pool, never by knowing the port.

**Blocked by:** 01

**Status:** resolved

## Acceptance

- [x] A runner's ready roots appear in the pool and the cockpit as leasable exits, alongside the
      leaves.
- [x] Every listed exit carries enough addressing for a consumer to dial it; a stored record that
      lacks that addressing loads unverified and is not live until a probe passes.
- [x] The live snapshot reports schema 4.
- [x] The cockpit labels a root lease and a leaf so the operator can tell them apart without
      reading the IP.
- [x] A child never appears as a standalone exit and is unregistered when its root dies.
- [x] `rotate` on a root replaces the whole subtree or is refused with a named reason; it never
      leaves children registered behind an unregistered root.
- [x] A root lease stops being live when its runner unregisters or its probe expires; a heartbeat
      cannot keep it live.
- [x] `npm test`, `npm run lint`, `npm run verify:worker` and `npm run check:issues` pass.
- [x] The operator-approved deploy ran, and `npm run prod:check` passes 11/11 at schema 4.

## Notes

**Verdict from 01 (`docs/measurements.md` §12):**

- `root-alive: works`, `root-concurrent: both-work`, `root-with-child: works` — a root is a
  standalone exit and can be leased while it carries children.
- `root-after-stop: refused` — a root does not outlive its session.
- `child-alive: works` through `[root, child]`, `child-direct: refused` — a child is not
  standalone.
- `child-after-parent-stop: refused` — a child dies with its root.

**Rejected policies:** exits are not session-independent, so nothing is leased after the creating
session ends. Ports are anonymous while alive, so a lease must be authenticated by the pool's edge;
this ticket does not build that edge, it only records the constraint.

**Addressing:** `ip` is the egress identity. `(relayHost, port)` is what a consumer dials. A child
is only reachable through its parent, so its record carries `via`, the ordered parent chain;
`/v1/register` refuses a child without it. Liveness requires a passing probe **and** a complete
dial path (`relayHost`, `port`, `depth`, and `via` for a child); ancestry alone never keeps an exit
live.

**Scope:** the record's addressing, the tree/runner reporting, the registry liveness rule and the
cockpit label. No deploy, and no change to the edge relay (not built yet). The schema bump and
`prod:check` are the human gate.

## Comments

- Branch: `ticket/root-lease-tree`, `ticket/root-lease-edge`, `ticket/root-lease-ui`, merged on
  `main` after the protocol commit.
- Commits: `6d7bb986` (protocol: `relayHost`, `depth`, `via`, schema 4), `4e784d6f` (tree/runner),
  `9f75eaed` (edge), `340cef58` (cockpit), then the `via` follow-up and review fixes on `main`.
- `npm test` — 489/489 pass
- `npm run lint` — pass (typecheck, worker typecheck, web typecheck, test tsconfig, knip)
- `npm run verify:worker` — 67 checks pass against local workerd
- `npm run e2e:browser` — pass, 21.1s; the scenario seeds a root and a child and asserts the Role
  cells read `Root` and `Child`
- `npx astryx doctor --built web/dist` — 25 checks, 0 failures
- `npm run check:issues` — pass
- `npm run prod:check` has **not** been run. The live object is on schema 3, so it will fail until
  the deploy; that is the human gate, not a code failure.
- Two review findings changed the shape before close: a child was registered with its own relay
  host but no chain, which is not dialable (fixed with `via`), and liveness now requires a complete
  dial path, not just a fresh probe.
- The `Role` column is in the default set; `First seen` moved to the picker and the inspector so
  the default row still fits beside the open panel. That is a deliberate layout call, not an
  acceptance criterion.
- Deploy: pushed `origin/main` to `334d759b` first (so dispatched runners send the fields), then
  deployed `tuxpool-edge` version `2494dffe-2f3c-4b08-af40-5d63cebff6d7` at
  `https://tuxpool-edge.vonii.workers.dev`. `npm run prod:check` — 11/11 pass, snapshot schema 4.
  This ran after the operator's explicit "deploy and push", not on the agent's own initiative.
