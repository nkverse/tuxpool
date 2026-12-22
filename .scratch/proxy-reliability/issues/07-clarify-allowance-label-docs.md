# 07: Clarify the Allowance label, tooltip, and measured docs

**What to build:** The cockpit explains that Allowance is the total live remaining across the home Bucket and every Root Bucket. The Slot table and Inspector label and tooltip say so in operator language, without changing the Allowance computation or adding country-based logic. The measurements and related docs explain the measured 10-per-Bucket limit, why the Snapshot total can read 49 after Root Buckets are added, and how 37 Changes were spent in that observed run.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The Slot table Allowance column and the Inspector Allowance field keep the existing value computation while their label and tooltip state that the figure is total live remaining across the home Bucket and Root Buckets.
- [ ] The Allowance number shown for a Slot is unchanged from before this ticket for the same Snapshot.
- [ ] The docs explain that Tuxler's free-tier limit is 10 Changes per Bucket, that a Root adds its own Bucket, and that the observed 49 total with 37 Changes spent is the Pool-wide total rather than a country-dependent quota.
- [ ] Web component tests cover the clarified label and tooltip text, and `npm run check:issues`, `npm test`, `npm run lint`, and the Astryx doctor on built web output pass.

