# 02: Apply the measured exit-lifetime verdict to the pool

**What to build:** Exactly one policy, chosen by ticket 01's verdict, applied to the tree, the
runner and the registry.

- **Roots leasable:** a root that can serve traffic becomes a leasable exit as well as a tunnel.
  It is reported and registered like a leaf, the exit record carries the relay host, and the
  cockpit distinguishes a tunnel-that-is-also-a-lease from a leaf.
- **Children survive:** a parent failure retires the tunnel and keeps the children that still pass
  a probe. Unregister follows probe evidence, not ancestry.
- **Exits anonymous:** no tree change; record that a lease must be authenticated by the pool's
  edge because a discovered port is not a credential.
- **Exits session-bound:** no change. Record the rationale and close the question.

**Blocked by:** 01

**Status:** needs-triage

## Acceptance

- [ ] The implemented policy is named at the top of the spec's Further Notes and matches ticket
      01's verdict.
- [ ] The other two policies are recorded as rejected, with the measurement that rejected them.
- [ ] If roots become leasable, `npm test` proves a root is reported leasable and registered, and
      the cockpit shows it as a lease.
- [ ] If children survive, `npm test` proves a dead parent unregisters only the dead tunnel and
      keeps a child that still passes a probe.
- [ ] If the exit record gains a relay host, old records load without it and are not live until a
      probe passes.
- [ ] The bucket accounting is unchanged: roots still spend the home bucket and children still
      spend their parent's bucket.
- [ ] `npm test`, `npm run lint`, `npm run verify:worker` and `npm run check:issues` pass.

## Notes

Do not implement more than one policy in the same change. If ticket 01 is inconclusive, this
ticket closes as `wontfix` with the current behaviour kept and the open question recorded.
