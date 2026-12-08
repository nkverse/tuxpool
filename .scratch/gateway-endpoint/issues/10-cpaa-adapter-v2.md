# 10: cpaa adapter v2 and migration

**What to build:** The consumer repository stores each Lease under the username that is its Lease id, so the proxy unique key returns to `(host, port, username)` and no bearer password is indexed. The migration deletes only the ephemeral tuxpool rows, then narrows the key, and aborts clearly if a durable row would collide. The adapter probes each Lease through the new session before inserting it, releases and skips a Lease that fails, deletes the row on every terminal reason, ignores a reason it does not know, and handles a Lease lost while its probe is still in flight without inserting an orphan. The queue, the screens and the core do not change.

**Blocked by:** 09

**Status:** resolved

- [x] The migration removes tuxpool rows, narrows the unique key to `(host, port, username)`, and leaves every non-tuxpool row intact.
- [x] If a non-tuxpool duplicate would violate the new key, the migration aborts with the colliding rows named and changes nothing.
- [x] Two Leases from one Slot coexist as two rows, and their usernames are their Lease ids.
- [x] The password stays only in the credential column needed to dial; it is not part of the unique key.
- [x] A Lease whose probe fails is released and never inserted; the feed keeps running and the next Lease is offered.
- [x] A Lease lost while its probe is in flight is not inserted, and a later insert cannot resurrect it.
- [x] `gateway-changed`, `demand-reduced`, `expired`, `dead`, `unregistered` and `slot-gone` each delete the row; an unknown reason does not throw.
- [x] A loss deletes the row while a unit of work is using it, and the next lease request falls through to another row.
- [x] The vendored client and types are replaced from the published package, the equality test compiles, and the provider tests, typecheck, Prisma validate and a rolled-back migration all pass.

## Comments

Resolved in the cpaa repository on branch `ticket/gp-10`, commit `dceb8d3b`, 2026-12-08.

- Migration `20261208130000_lease_username_unique` deletes `tuxpool:%` rows, aborts on a durable duplicate under `(host, port, username)` naming both rows, then narrows the key. The abort run left every row and the old index intact. The clean run removed the tuxpool row and created `ProxyProfile_host_port_username_key`; a duplicate insert then failed with `23505`.
- The adapter stores the Lease id as `username`, probes through the session before insert, releases a failed Lease, tombstones a Lease lost mid-probe, and deletes the row for every terminal reason, including an unknown reason.
- Checks: provider suite 121 pass, provider typecheck exit 0, apps/api typecheck exit 0, Prisma validate valid, DB suite 39 pass, `db:push:test` accepted `syntheflow_test_gp10`, `prisma migrate diff` reports no difference.
- Deviation: cpaa has no `@tuxpool/protocol` dependency and no equality test of its own. The vendored files were diffed against `@tuxpool/lease-client` at `726fb8fd`; only the vendoring header and the `.ts` to `.js` import extensions differ. The package typecheck compiles them, and `.prettierignore` keeps the vendored sources byte-identical.

## Notes

Spec: D11, user stories 25 to 30, 67. The insert-time probe replaces the old "healthy by construction" assumption; the stale re-test sweep still skips tuxpool rows because they are ephemeral. The probe is bounded so a slow Exit cannot wedge the feed. The migration is a data change, so run it in a transaction and prove the rollback. Deleting durable data to make the index fit is forbidden; abort instead. The adapter changes are limited to the one adapter and the one lifecycle hook; no queue, screen or core edits.
