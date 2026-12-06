# 02: Probe every exit and retire dead or wrong-country exits

**What to build:** Every acquired exit is probed through its own tunnel to a configurable HTTP geo endpoint. A probe passes only when the endpoint sees the exit's IP and the requested country. The first probe is awaited before the exit is ready; during hold each exit is probed every 60 seconds. Two consecutive definitive failures retire the exit: a leasable leaf is replaced under the same parent when the parent bucket has allowance, otherwise dropped; a parent failure drops its subtree. `live` means probe-passed.

**Blocked by:** 01

**Status:** ready-for-agent

## Acceptance

- [ ] A fake probe returning the node's IP and `US` marks the exit verified; a `DE` result does not.
- [ ] A first definitive probe failure (wrong IP, wrong country, or exit tunnel failure) retries within the change retry count and then marks the node dead; it never appears as ready.
- [ ] A probe endpoint outage leaves exits unverified but does not kill the forest. An outage is detected when every probe in a round fails; no exit is retired in that round.
- [ ] Two consecutive definitive failures during hold replace a leasable leaf under the same parent when the parent bucket has allowance, and drop it when it does not.
- [ ] A parent failure drops its subtree and reports it; it does not try to replace a tunnel with no children.
- [ ] Removed exits are unregistered immediately; a runner heartbeat must not keep a dropped exit live.
- [ ] Probe cadence is 60 seconds by default and configurable; at most four probes run at once.
- [ ] `npm test` and `npm run lint` pass; no test calls the real endpoint.
- [ ] The probe endpoint is configurable through `EXIT_PROBE_URL`.

## Notes

The probe is a plain HTTP `GET` through the exit's own tunnel (`exitTunnelDialer` or the equivalent), not a registry lookup. A probe outage is not proof that every exit is dead: report it and retry rather than retiring the whole forest. The runner is the only prober; the browser never probes.

## Comments
