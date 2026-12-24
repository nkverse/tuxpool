# 11: Remove Cloudflare runtime support and update domain docs

**What to build:** After cutover is recorded, remove Cloudflare from tuxpool: delete the Worker and Durable Object adapter, asset binding, observability config, Worker deploy script path and `wrangler` dependency, and remove leftover wrangler-based local verification and browser scenario spawning now that the Node server checks own those seams. Keep the Pool core unit tests with the fake runtime context. Update the glossary entries for Slot, Runner, Supervisor and Dispatch, the state map persistence notes, and the README deploy and checks sections and runbooks for the self-hosted runtime pointing at the infra repository, including the optional GitHub launcher fallback. No document should still suggest Cloudflare is a supported runtime.

**Blocked by:** 10

**Status:** ready-for-agent

## Acceptance criteria

- [ ] The Cloudflare Worker and Durable Object adapter, asset binding, observability config, Worker deploy path and `wrangler` dependency are removed, and no default check or script invokes `wrangler`.
- [ ] Pool core unit tests with the fake runtime context still pass unchanged.
- [ ] Glossary, state map, README deploy and checks sections and runbooks describe the self-hosted Node server and infra stack accurately, with optional GitHub launcher fallback documented.
- [ ] `npm run preflight`, `npm test`, `npm run lint`, `npm run verify:server`, `npm run e2e:browser`, `npm run verify:local-runner`, the Astryx doctor on built web output and `npm run check:issues` pass with a temporary SQLite file.
