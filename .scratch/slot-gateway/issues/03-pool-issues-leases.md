# 03: The Pool hands out Leases to declared demand

**What to build:** The Worker gains a consumer token and a consumer role, separate from the operator and runner tokens. A consumer joins the existing Pool feed and declares `parallel` and an optional country. The Pool issues one Lease per live Exit, up to that number, and only for Slots that have reported a Gateway. Each Lease carries the Gateway host and port, the SOCKS5 username `lease`, the signed token, the Exit IP, the country, and the expiry. One Exit, one Lease. A release returns the Exit to the Pool. An empty Pool sends nothing. The snapshot gains the Lease list and a leased count, and the snapshot schema is bumped.

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [ ] A consumer ticket is accepted on the feed, and an operator token and a runner token are both refused when they try to declare demand.
- [ ] A consumer that declares `parallel: 3` receives at most three Leases.
- [ ] Two consumers never hold the same Exit at once.
- [ ] Releasing a Lease leads the Pool to offer another live Exit when one exists, and to send nothing when none exists.
- [ ] With no live Exit, the consumer receives no Lease and no error, and receives a Lease when an Exit becomes live.
- [ ] Each Lease names a Gateway host and port, the username `lease`, a signed token, the Exit IP, the country, and an expiry.
- [ ] A Lease is never issued for a Slot that has not reported a Gateway.
- [ ] The snapshot carries the Lease list and a leased count, and its schema value is higher than before.
- [ ] `npm run verify:worker` proves the above over the real Worker and Durable Object.
