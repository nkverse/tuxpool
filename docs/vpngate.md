# VPN Gate provider

Reference facts for the VPN Gate Exit source. Live proof evidence is in
`docs/measurements.md` section 24.

## API

The official CSV API is `https://www.vpngate.net/api/iphone/`. The response starts
with the preamble `*vpn_servers`, then a header row, then relay rows, and ends
with a footer row `*`. Each row carries fields including the bare HostName (for
example `public-vpn-58` and `vpn932993769`), IP address, score, ping, speed,
country and a base64 OpenVPN config. The API returns rows carrying OpenVPN
configs.

## Partial list

The web table and the CSV expose only a partial slice of the service, about 96
rows in a sample. VPN Gate states this partial listing is to prevent DoS. The
site header advertises thousands of relays (about 4,696 observed), but they are
not enumerable through the list. Query parameters such as `country`, `protocol`,
`limit` and `full` are ignored, and mirror sites return the same partial list.
Quick repeated fetches overlap heavily (94 of 96 rows, union 98), so treat the
list as churny.

## Protocol coverage

The web table checkboxes indicate per-relay protocol availability. In the sample,
OpenVPN was present on about 94 of 98 unique exposed relays, alongside SoftEther
(93), L2TP (15) and MS-SSTP (67). Only a handful of non-US relays lacked OpenVPN.
The feature scope uses OpenVPN only; SoftEther, L2TP and SSTP are out of scope.

## Refresh cadence

The runner refreshes the list at cycle start, on exit death and refill, and about
every 5 minutes during the hold. Runner inventory reports older than 5 minutes
are stale for auto-spawn.
