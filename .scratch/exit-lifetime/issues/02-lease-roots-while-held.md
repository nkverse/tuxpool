# 02: Lease roots while the runner holds them

**What to build:** The measured verdict from ticket 01 says a root is a standalone exit while its
session is alive, and it can share its port with its children's control sessions. So a root
becomes a **leasable** exit in addition to being a tunnel. The pool can dial every exit it lists
from the record alone. The cockpit shows which exits are roots and which are leaves. Nothing may
be leased after the runner's session ends, and a child still dies with its root. A lease is
authenticated by the pool, never by knowing the port.

**Blocked by:** 01

**Status:** ready-for-agent

## Acceptance

- [ ] A runner's ready roots appear in the pool and the cockpit as leasable exits, alongside the
      leaves.
- [ ] Every listed exit carries enough addressing for a consumer to dial it; a stored record that
      lacks that addressing loads unverified and is not live until a probe passes.
- [ ] The live snapshot reports schema 4.
- [ ] The cockpit labels a root lease and a leaf so the operator can tell them apart without
      reading the IP.
- [ ] A child never appears as a standalone exit and is unregistered when its root dies.
- [ ] `rotate` on a root replaces the whole subtree or is refused with a named reason; it never
      leaves children registered behind an unregistered root.
- [ ] A root lease stops being live when its runner unregisters or its probe expires; a heartbeat
      cannot keep it live.
- [ ] `npm test`, `npm run lint`, `npm run verify:worker` and `npm run check:issues` pass.
- [ ] `npm run prod:check` is the human deploy gate and is not run by the implementing agent.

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

**Scope:** the record's addressing, the tree/runner reporting, the registry liveness rule and the
cockpit label. No deploy, and no change to the edge relay (not built yet). The schema bump and
`prod:check` are the human gate.

## Comments
