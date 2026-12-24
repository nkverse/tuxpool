# 10: Cutover, cpaa Lease proof and Cloudflare decommission

**What to build:** The operator cuts over from Cloudflare to the local stack with a fresh start and no Durable Object state migration. The gitignored infra env file gets newly generated local `POOL_TOKEN`, `LEASE_SECRET`, `TICKET_SECRET` and `CONSUMER_TOKEN` values while reusing the Tuxler credentials, relay token and relay key. The stack is built and started, the Cockpit is opened at `http://localhost:8787` and through Tailscale Serve HTTPS on the private tailnet, and the local Slot starts and holds exits with start, stop, drain and rotate commands reaching its local Runner and being acked. cpaa changes only its pool URL and consumer token and restarts its API; a cpaa Lease issued by the local Pool is proven end to end through the existing Gateway relay stable endpoint, including release or loss behavior. After that proof, the old Cloudflare Worker and Durable Object are stopped and decommissioned so they cannot resume dispatching Slots after the daily UTC reset. Any live check that cannot run is recorded as a failure to run, never as a pass.

**Blocked by:** 08, 09

**Status:** ready-for-agent

## Acceptance criteria

- [ ] The local infra env file contains fresh generated Pool, Lease, ticket and consumer secrets and reuses the existing Tuxler credentials, relay token and relay key, with no old Durable Object state migrated.
- [ ] The local stack is built and started, and the Cockpit is reachable at `http://localhost:8787` and through Tailscale Serve HTTPS with Session login and live feed working.
- [ ] The local Slot starts and holds exits, and start, stop, drain and rotate commands reach the local Runner and are acked through `npm run pool:command` and the Cockpit.
- [ ] cpaa changes only its pool URL and consumer token and restarts its API; a cpaa Lease issued by the local Pool is proven end to end through the existing Gateway relay stable endpoint, with no cpaa protocol or code change.
- [ ] The old Cloudflare Worker and Durable Object are stopped and decommissioned so they cannot resume dispatching after the UTC reset.
- [ ] Evidence is recorded in the ticket Comments: commands and checks that passed, live proof results, Cloudflare decommission evidence, and any check that could not run.
