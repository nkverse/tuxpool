# 03: Reject and show country mismatches at the registry boundary

**What to build:** `/v1/register` refuses an exit whose relay claim, registry country or probe country differs from the slot's requested country when that country is a two-letter code. Records carry the relay, registry and probed country plus the last probe time, and the cockpit shows the verification. A record with `requestedCountry: any` is accepted regardless of country, but is still unverified until a probe passes.

**Blocked by:** 02

**Status:** resolved

## Acceptance

- [x] Registering a US slot with a `DE` relay claim, registry country or probe country returns a clear refusal and stores nothing.
- [x] An `any` slot accepts a non-US record, but `live` stays false until its probe passes.
- [x] `live` is false when `probeOk` is false or `probeExpiresAt` has passed; a runner heartbeat does not make it live.
- [x] The Exits table shows a verified/unverified state, and the inspector shows relay, registry and probed country plus the failure reason.
- [x] `SNAPSHOT_SCHEMA` is 3 and `prod:check` reads that constant rather than a hard-coded number; the live production check is the deploy gate.
- [x] `npm run verify:worker`, `npm run e2e:browser`, `npm test` and `npm run lint` pass.

## Notes

The Durable Object must not trust a writer's `live` flag. Existing stored records load with `null` countries and `probeOk: false`, so the pool starts empty-verified until runners re-register with probe evidence. The slot row's Country remains the requested country; the Exits table is where evidence lives.

## Comments

- Branch: `ticket/country-registry`
- Commits: `b92e9558` (boundary and effective live), `7943344c` (relay two-letter country), merged as `07f5c8d8`
- UI branch `ticket/country-ui` merged earlier; its commit is `b84a3d18`
- `npm test` — 452/452 pass
- `npm run lint` — pass (typecheck, worker typecheck, web typecheck, test tsconfig, knip)
- `npm run verify:worker` — 64 checks pass against local workerd
- `npm run e2e:browser` — pass, 20.9s; the exit row shows the Probe cell and the Verified state
- `npx astryx doctor --built web/dist` — pass, 25 checks, 0 failures
- `npm run prod:check` has not been run against production. The live object is still on schema 2, so it will fail until a deploy; that is the deploy gate, not a code failure.
- Correction found before merge: the relay's full display name (`"United States"`) was being compared to `"US"`, which would have refused every valid US exit. The record now carries `relayCountryIso` and the boundary compares that; a full name alone is never a refusal.
