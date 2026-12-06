# 02: Lease roots while the runner holds them

**What to build:** The measured verdict from ticket 01 says a root is a standalone exit while its
session is alive, and it can share its port with its children's control sessions. So a root
becomes a **leasable** exit in addition to being a tunnel. The exit record gains the relay host,
because `ip:port` alone cannot be dialled. The cockpit shows which exits are roots and which are
leaves. Nothing may be leased after the runner's session ends, and a child still dies with its
root. A lease is authenticated by the pool, never by knowing the port.

**Blocked by:** 01

**Status:** ready-for-human

## Acceptance

- [ ] A runner reports a ready root in `TreeReport.exits` as leasable, and the runner registers it
      alongside the leaves.
- [ ] `ExitRecord` carries `relayHost`; `SNAPSHOT_SCHEMA` becomes 4; a stored record without it
      loads with `null` and is not live until a probe passes.
- [ ] The cockpit labels a leasable root and a leaf, and the operator can tell them apart without
      reading the IP.
- [ ] A child is still reachable only through its parent chain and is unregistered when its root
      dies; the tree does not report a standalone child.
- [ ] `rotate` on a root either replaces the whole subtree or is refused with a named reason; it
      never unregisters a root and leaves its children registered.
- [ ] A root lease stops being live when its runner unregisters or the probe expires; a heartbeat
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

**Scope:** the wire field, the tree/runner reporting, the registry liveness rule and the cockpit
label. No deploy, and no change to the edge relay (not built yet). The schema bump and
`prod:check` are the human gate.

## Comments

