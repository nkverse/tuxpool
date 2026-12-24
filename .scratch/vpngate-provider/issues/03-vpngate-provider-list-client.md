# 03: VPN Gate provider list client and ranking

**What to build:** A provider client fetches the official VPN Gate CSV list, tolerates its preamble and header lines, validates every row, rejects malformed addresses and missing or undecodable OpenVPN configurations, deduplicates by node hostname, keeps the last good list when a fetch fails, and ranks US nodes by score descending, then ping ascending, then uptime descending, then hostname. It uses an injected fetch seam, does not add an HTTP or SOCKS proxy endpoint, and supports no protocol other than OpenVPN. Quality is ranking only, never a hard threshold.

**Blocked by:** None (can start immediately)

**Status:** resolved

**Checks:** `npm test`

- [x] A valid CSV with preamble and header yields deduplicated nodes carrying hostname, address, score, ping, speed, country and decoded OpenVPN configuration; malformed rows and undecodable configs are dropped without discarding valid rows.
- [x] A failed or malformed fetch returns the last good list when one exists and an empty list when none exists, with the outcome observable to the caller.
- [x] US ranking follows score descending, ping ascending, uptime descending, hostname ascending, and every tie-break is covered by fixtures.
- [x] The provider tests run without network access through the injected fetch seam.

## Comments

- Branch: `vpngate/03-vpngate-provider-list-client`
- Commit: `77b7d898` (provider client, CSV parsing, ranking and tests)
- Checks: `npm test` passed, `npm run lint` passed, `npm run check:issues` passed.
