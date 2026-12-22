# 07: Clarify the Allowance label, tooltip, and measured docs

**What to build:** The cockpit explains that Allowance is the total live remaining across the home Bucket and every Root Bucket. The Slot table and Inspector label and tooltip say so in operator language, without changing the Allowance computation or adding country-based logic. The measurements and related docs explain the measured 10-per-Bucket limit, why the Snapshot total can read 49 after Root Buckets are added, and how 37 Changes were spent in that observed run.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] The Slot table Allowance column and the Inspector Allowance field keep the existing value computation while their label and tooltip state that the figure is total live remaining across the home Bucket and Root Buckets.
- [x] The Allowance number shown for a Slot is unchanged from before this ticket for the same Snapshot.
- [x] The docs explain that Tuxler's free-tier limit is 10 Changes per Bucket, that a Root adds its own Bucket, and that the observed 49 total with 37 Changes spent is the Pool-wide total rather than a country-dependent quota.
- [x] Web component tests cover the clarified label and tooltip text, and `npm run check:issues`, `npm test`, `npm run lint`, and the Astryx doctor on built web output pass.


## Comments

- 2026-12-22: Implemented on branch `proxy-reliability/07-clarify-allowance-label-docs` at `00db76a2`, merged into `proxy-reliability-integration`. Clarified the Slot table column and Inspector label and tooltip as the Pool-wide home plus Root Bucket total with unchanged value computations, and documented the 10-per-Bucket limit and 49-with-37-spent example in measurements, state-map and GLOSSARY. Checks: `npm run check:issues`, `npm test` (1062 pass), `npm run lint`, `npm run web:build` and `astryx doctor --built dist` passed.
