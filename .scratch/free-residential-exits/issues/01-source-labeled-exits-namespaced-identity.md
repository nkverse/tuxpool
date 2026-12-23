# 01: Source-labeled Exits, namespaced P2P identity, and read-only Cockpit labels

**What to build:** Every Exit and Lease carries a read-only `source` label of `tuxler` or `p2p-residential`, with an optional free-feed name as secondary attribution for P2P Exits and `tuxler` as the default for legacy stored data and older Snapshots. P2P residential Exits use the credential-free `p2p:<protocol>:<host>:<port>` identity while Tuxler Exits keep `ip:port`, so lease tokens, routes, and dialer maps cannot collide. The shared protocol contract adds the additive source and attribution fields to Snapshot exits, Lease metadata, and the proxy health summary, bumps the Snapshot schema version, and keeps older stored configs, Snapshots, and Consumers working with defaults. The Exits Destination and Slot Inspector show the source tag with feed name as secondary text for P2P Exits, with no new Destination and no source filter. Consumers cannot request or filter by source.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Snapshot exits and active Leases carry `source`; legacy stored state without `source` loads as `tuxler`; the Snapshot schema version is bumped and older Snapshot and lease-client fixtures are tolerated.
- [ ] A `p2p-residential` Exit identity is namespaced as `p2p:<protocol>:<host>:<port>` with credentials omitted, parses back to its protocol, host, and port, and never collides with a Tuxler `ip:port` identity in lease tokens, routes, or dialer maps.
- [ ] A `p2p-residential` Exit reported with a feed name carries that name as secondary attribution in the Snapshot, and credentials never appear there.
- [ ] The Exits Destination and Slot Inspector display the `tuxler` or `p2p-residential` tag and feed secondary text for seeded Exits of both sources; no new Destination and no source filter appear.
- [ ] Consumer lease issuance and lease-client decoding succeed when the additive fields are present or absent.
- [ ] `npm test`, `npm run lint`, `npm run verify:worker`, `npm run e2e:browser`, and the Astryx doctor on built web output pass.
