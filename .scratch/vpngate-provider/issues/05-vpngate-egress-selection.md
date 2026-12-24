# 05: VPN Gate egress selection and fixed-cycle egress

**What to build:** The runner chooses Tuxler egress before login and owns its cleanup. It tries non-US VPN Gate nodes first, falls back to a US VPN Gate node only when no non-US node passes, and then falls back to the existing sweep feeds. A VPN Gate egress candidate must pass the existing login-only fresh-bucket probe: login and account frames arrive, no `BANNED_IP_HOSTING` arrives through the settle window, `YOUR_IP` is not the runner's direct egress, the bucket on that egress IP is fresh, and the proxy carries the required confirm connections, spending no Change. Egress selection excludes running Slots' previous bucket egress IPs and active Lease identities from the Pool snapshot, including VPN Gate identities. The selected egress is fixed for the whole cycle: tunnel loss or Tuxler rejection ends the cycle with no in-place egress switch. The runner reports its egress identity as the credential-free `vpngate:<HostName>` identity or the sweep proxy key, and that identity is excluded from leasing and exit-fill while the Slot runs. The pre-run workflow egress step no longer has to choose the sole egress, while existing manual probe scripts keep their current behaviour.

**Blocked by:** 01 (VPN Gate exit source and identity contract), 03 (VPN Gate provider list client and ranking), 04 (VPN tunnel supervisor runtime)

**Status:** resolved

**Checks:** `npm test`

- [x] Egress candidates are tried in the order non-US VPN Gate, US VPN Gate, existing sweep feeds; a rejected candidate allows the next candidate, and missing VPN Gate privileges, fetch failure or no passing candidate degrades to the sweep feeds without stopping startup.
- [x] A VPN Gate candidate that passes login, no-ban settle, own-IP exclusion, fresh-bucket and confirm-connection checks is selected with zero Changes; a candidate failing any one check is rejected with its named verdict.
- [x] Pool snapshot exclusions keep the runner from reusing a running Slot's previous bucket egress IP or an active Lease identity, and the reported VPN Gate egress identity is refused as a Lease or exit-fill candidate while the Slot runs.
- [x] A tunnel drop or Tuxler login rejection after selection ends the cycle with a named reason and does not select a new egress in that cycle.
- [x] A production-style slot run selects and cleans up its egress without relying on the separate pre-run sweep step, and manual probe selection retains its existing behaviour.

## Comments

- Branch: `vpngate/05-vpngate-egress-selection`
- Commit: `29eae9a4` (runner-owned egress selection, fixed-cycle egress, supervisor cleanup, snapshot exclusions, production workflow and tests)
- Checks: `npm test` passed (1285 tests), `npm run lint` passed, `npm run check:issues` passed.
