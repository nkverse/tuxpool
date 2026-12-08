# 14: Secret separation

**What to build:** Four secrets replace the one overworked token. `POOL_TOKEN` stays the runner and operator bearer. `LEASE_SECRET` signs and verifies Lease tokens in the Pool and the Gateway, and the runner reads it as `TUXPOOL_LEASE_SECRET`. `TICKET_SECRET` signs consumer, runner and operator tickets. `RELAY_TOKEN` authorises route registration at the Gateway relay. Every fallback that lets one secret stand in for another is removed, including the runner's use of the Pool token as its lease secret. The deploy order and per-secret rotation are documented and exercised.

**Blocked by:** 12

**Status:** resolved

- [x] With `LEASE_SECRET` unset, the Pool issues no Leases and logs a configuration error; the Gateway serves nothing.
- [x] A `POOL_TOKEN` cannot sign or verify a Lease token, and a Lease token cannot mint a ticket or register a route.
- [x] Consumer, runner and operator tickets are signed and verified with `TICKET_SECRET`; a ticket signed by another secret is refused.
- [x] Route registration requires `RELAY_TOKEN`; a Pool token is refused.
- [x] The runner reads `TUXPOOL_LEASE_SECRET`; a deployment that provides only `TUXPOOL_POOL_TOKEN` fails closed rather than falling back.
- [x] The deploy order is documented: set the new secrets, deploy the Worker and the workflow together, confirm a Slot registers and a consumer ticket mints.
- [x] Rotation of any one secret does not require rotating the others, and the runbook names each one.

## Notes

Spec: D9, user stories 7, 8, 47. `RELAY_TOKEN` is introduced with the Router in 05; this ticket removes the remaining shared-secret paths. `TICKET_SECRET` is used at the ticket mint and verify sites, and the UI session cookie counts as a ticket. Changing one secret invalidates only its own artifacts. The workflow, the runner entry point, the Durable Object environment and the Gateway environment all change together; a partial deploy must fail closed.

## Comments

- Branch: `ticket/gp-14`.
- Implementation commit: `9b691137`.
- Final env names: Worker `POOL_TOKEN`, `LEASE_SECRET`, `TICKET_SECRET`; runner `TUXPOOL_POOL_TOKEN`, `TUXPOOL_LEASE_SECRET`, `TUXPOOL_RELAY_TOKEN`; relay `RELAY_TOKEN`.
- Evidence: `src/edge/pool-object.test.ts` proves a missing `LEASE_SECRET` sends no Lease and logs `lease-secret-missing`. `src/tuxler/gateway.test.ts` and `src/runner-gateway.test.ts` prove a blank key starts no Gateway. `src/runner-secrets.test.ts` proves `TUXPOOL_POOL_TOKEN` is never read as the lease secret. `src/edge/auth.test.ts`, `packages/protocol/src/lease-token.test.ts`, `src/tuxler/router.test.ts` and `src/tuxler/router-config.test.ts` prove cross-secret refusal in both directions. `scripts/edge-check.mts` proves a ticket signed with `POOL_TOKEN` is refused and a Lease token cannot mint a ticket.
- Merged `feat/gateway-endpoint` at `d3d844b6`; the only conflict was `fulfillDemands`, resolved by keeping the upstream `skipSlots` parameter with the separate `LEASE_SECRET`.
- `npm test` after the merge: pass, 824 tests, 824 pass, 0 fail.
- `npm run lint` after the merge: pass (typecheck, web typecheck, test typecheck, knip), exit 0.
- `npm run verify:worker` after the merge: pass, 100 checks, `worker verification passed`.
- `npm run check:issues`: pass (`gateway-endpoint: 17 tickets`, `slot-gateway: 8 tickets`).
- Docs: README, `deploy/gateway-relay/runbook.md`, `relay.env.example` and `docs/agents/live-runs.md` carry the four-secret table, deploy order and per-secret rotation.
- Deviation: no deploy or live dispatch was run; the instructions forbid deploying. The runbook documents the live confirmation steps.
