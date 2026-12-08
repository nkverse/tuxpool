# 10: cpaa adapter v2 and migration

**What to build:** The consumer repository stores each Lease under the username that is its Lease id, so the proxy unique key returns to `(host, port, username)` and no bearer password is indexed. The migration deletes only the ephemeral tuxpool rows, then narrows the key, and aborts clearly if a durable row would collide. The adapter probes each Lease through the new session before inserting it, releases and skips a Lease that fails, deletes the row on every terminal reason, ignores a reason it does not know, and handles a Lease lost while its probe is still in flight without inserting an orphan. The queue, the screens and the core do not change.

**Blocked by:** 09

**Status:** ready-for-agent

- [ ] The migration removes tuxpool rows, narrows the unique key to `(host, port, username)`, and leaves every non-tuxpool row intact.
- [ ] If a non-tuxpool duplicate would violate the new key, the migration aborts with the colliding rows named and changes nothing.
- [ ] Two Leases from one Slot coexist as two rows, and their usernames are their Lease ids.
- [ ] The password stays only in the credential column needed to dial; it is not part of the unique key.
- [ ] A Lease whose probe fails is released and never inserted; the feed keeps running and the next Lease is offered.
- [ ] A Lease lost while its probe is in flight is not inserted, and a later insert cannot resurrect it.
- [ ] `gateway-changed`, `demand-reduced`, `expired`, `dead`, `unregistered` and `slot-gone` each delete the row; an unknown reason does not throw.
- [ ] A loss deletes the row while a unit of work is using it, and the next lease request falls through to another row.
- [ ] The vendored client and types are replaced from the published package, the equality test compiles, and the provider tests, typecheck, Prisma validate and a rolled-back migration all pass.

## Notes

Spec: D11, user stories 25 to 30, 67. The insert-time probe replaces the old "healthy by construction" assumption; the stale re-test sweep still skips tuxpool rows because they are ephemeral. The probe is bounded so a slow Exit cannot wedge the feed. The migration is a data change, so run it in a transaction and prove the rollback. Deleting durable data to make the index fit is forbidden; abort instead. The adapter changes are limited to the one adapter and the one lifecycle hook; no queue, screen or core edits.
