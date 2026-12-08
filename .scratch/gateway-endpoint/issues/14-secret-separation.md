# 14: Secret separation

**What to build:** Four secrets replace the one overworked token. `POOL_TOKEN` stays the runner and operator bearer. `LEASE_SECRET` signs and verifies Lease tokens in the Pool and the Gateway, and the runner reads it as `TUXPOOL_LEASE_SECRET`. `TICKET_SECRET` signs consumer, runner and operator tickets. `RELAY_TOKEN` authorises route registration at the Gateway relay. Every fallback that lets one secret stand in for another is removed, including the runner's use of the Pool token as its lease secret. The deploy order and per-secret rotation are documented and exercised.

**Blocked by:** 12

**Status:** ready-for-agent

- [ ] With `LEASE_SECRET` unset, the Pool issues no Leases and logs a configuration error; the Gateway serves nothing.
- [ ] A `POOL_TOKEN` cannot sign or verify a Lease token, and a Lease token cannot mint a ticket or register a route.
- [ ] Consumer, runner and operator tickets are signed and verified with `TICKET_SECRET`; a ticket signed by another secret is refused.
- [ ] Route registration requires `RELAY_TOKEN`; a Pool token is refused.
- [ ] The runner reads `TUXPOOL_LEASE_SECRET`; a deployment that provides only `TUXPOOL_POOL_TOKEN` fails closed rather than falling back.
- [ ] The deploy order is documented: set the new secrets, deploy the Worker and the workflow together, confirm a Slot registers and a consumer ticket mints.
- [ ] Rotation of any one secret does not require rotating the others, and the runbook names each one.

## Notes

Spec: D9, user stories 7, 8, 47. `RELAY_TOKEN` is introduced with the Router in 05; this ticket removes the remaining shared-secret paths. `TICKET_SECRET` is used at the ticket mint and verify sites, and the UI session cookie counts as a ticket. Changing one secret invalidates only its own artifacts. The workflow, the runner entry point, the Durable Object environment and the Gateway environment all change together; a partial deploy must fail closed.
