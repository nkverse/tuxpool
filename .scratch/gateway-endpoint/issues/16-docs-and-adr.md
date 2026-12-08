# 16: Documentation and ADR

**What to build:** One ADR records why the Pool owns the consumer-facing endpoint, why the Gateway stays inside the Slot, and why the Durable Object stays out of the data path. The glossary adds Gateway relay and Router and keeps Relay host meaning Tuxler. The architecture review brief's topology and live-proof sections describe what shipped. The live-runs guide lists every relay variable, secret and the route token. The README's deploy claim matches schema 6.

**Blocked by:** 14

**Status:** ready-for-agent

- [ ] The glossary defines Gateway relay, Router and Relay host, and never shortens the first two to "relay".
- [ ] The ADR records the alternatives (consumer colocation, Pool bytes, Cloudflare Tunnel, Spectrum) and why each was rejected.
- [ ] The review brief's section 6 describes the stable endpoint, and its section 9 proof list matches tickets 04, 07 and 17.
- [ ] The live-runs guide names the relay SSH host, SSH port, stable endpoint, admin port, route token, SSH key and every new secret, with the private-bind default and the public-bind risk.
- [ ] The README no longer claims an immediate object update that ignores the schema-6 deploy gate.
- [ ] `npm run check:issues` passes.

## Notes

Spec: D1, D12, user stories 6, 64, 65. The review brief is currently untracked; add it to the repository as part of this ticket. Do not rewrite the historical Slot Gateway spec; the ADR records the supersession. The ADR number is the next free one. The glossary is the project vocabulary, not a renamed section of the brief.
