# 03: Reject and show country mismatches at the registry boundary

**What to build:** `/v1/register` refuses an exit whose relay claim, registry country or probe country differs from the slot's requested country when that country is a two-letter code. Records carry the relay, registry and probed country plus the last probe time, and the cockpit shows the verification. A record with `requestedCountry: any` is accepted regardless of country, but is still unverified until a probe passes.

**Blocked by:** 02

**Status:** ready-for-agent

## Acceptance

- [ ] Registering a US slot with a `DE` relay claim, registry country or probe country returns a clear refusal and stores nothing.
- [ ] An `any` slot accepts a non-US record, but `live` stays false until its probe passes.
- [ ] `live` is false when `probeOk` is false or the last probe is older than two probe intervals; a runner heartbeat does not make it live.
- [ ] The Exits table shows a verified/unverified state, and the inspector shows relay, registry and probed country plus the failure reason.
- [ ] `SNAPSHOT_SCHEMA` is 3 and `npm run prod:check` names it.
- [ ] `npm run verify:worker`, `npm run e2e:browser`, `npm test` and `npm run lint` pass.

## Notes

The Durable Object must not trust a writer's `live` flag. Existing stored records load with `null` countries and `probeOk: false`, so the pool starts empty-verified until runners re-register with probe evidence. The slot row's Country remains the requested country; the Exits table is where evidence lives.

## Comments
