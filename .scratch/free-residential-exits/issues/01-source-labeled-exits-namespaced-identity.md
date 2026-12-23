# 01: Source-labeled Exits, namespaced P2P identity, and read-only Cockpit labels

**What to build:** Every Exit and Lease carries a read-only `source` label of `tuxler` or `p2p-residential`, with an optional free-feed name as secondary attribution for P2P Exits and `tuxler` as the default for legacy stored data and older Snapshots. P2P residential Exits use the credential-free `p2p:<protocol>:<host>:<port>` identity while Tuxler Exits keep `ip:port`, so lease tokens, routes, and dialer maps cannot collide. The shared protocol contract adds the additive source and attribution fields to Snapshot exits, Lease metadata, and the proxy health summary, bumps the Snapshot schema version, and keeps older stored configs, Snapshots, and Consumers working with defaults. The Exits Destination and Slot Inspector show the source tag with feed name as secondary text for P2P Exits, with no new Destination and no source filter. Consumers cannot request or filter by source.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Snapshot exits and active Leases carry `source`; legacy stored state without `source` loads as `tuxler`; the Snapshot schema version is bumped and older Snapshot and lease-client fixtures are tolerated.
- [x] A `p2p-residential` Exit identity is namespaced as `p2p:<protocol>:<host>:<port>` with credentials omitted, parses back to its protocol, host, and port, and never collides with a Tuxler `ip:port` identity in lease tokens, routes, or dialer maps.
- [x] A `p2p-residential` Exit reported with a feed name carries that name as secondary attribution in the Snapshot, and credentials never appear there.
- [x] The Exits Destination and Slot Inspector display the `tuxler` or `p2p-residential` tag and feed secondary text for seeded Exits of both sources; no new Destination and no source filter appear.
- [x] Consumer lease issuance and lease-client decoding succeed when the additive fields are present or absent.
- [x] `npm test`, `npm run lint`, `npm run verify:worker`, `npm run e2e:browser`, and the Astryx doctor on built web output pass.

## Comments

- Branch: `free-residential-exits/01-source-labeled-exits`
- Commit: `97a6d2bce9b62924171396e32ad5810cea51e3f7`
- Added `ExitSource`/`ProxyProtocol`, `exitIdentity`, `parseExitIdentity`, additive source, feed, protocol and host fields, `ProxyRecordView.exitSource`, and `SNAPSHOT_SCHEMA` 9 in the shared protocol.
- Pool, registry, remote registry and lease allocation use the credential-free identity, accept P2P records without a Tuxler relay chain, default legacy records and Leases to `tuxler`, keep credentials out of the Snapshot, and offer optional unregister `identity`.
- Lease client mirrors the protocol types and tolerates additive fields present or absent; fixtures cover both cases.
- Cockpit Exits and the Slot Inspector render read-only source tags with P2P feed text; lease joins use the namespaced identity; no new Destination or source filter was added.
- Browser scenario seeds Tuxler, legacy child and P2P feed Exits; worker checks cover source labels, namespaced leases and tokens, credential-free feed text, legacy records and old config defaults.
- `npm run check:issues`: passed.
- `npm run lint`: passed.
- `npm test`: passed (1114 tests, 0 failures).
- `npm run verify:worker`: passed (108 checks).
- `npm run e2e:browser`: passed (local scenario).
- `npm --prefix web run astryx -- doctor --built dist`: passed (26 pass, 0 fail).
- `npm run preflight`: passed.
