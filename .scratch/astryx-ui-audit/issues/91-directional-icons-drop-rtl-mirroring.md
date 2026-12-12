# 91: Directional icons drop the template's RTL mirroring

**What to build:** Directional icons in Config mirror in a right-to-left locale, as the settings template's do.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Config
Source finding: Config-F16
Pass: second

## Acceptance criteria

- [ ] In a right-to-left render the nav chevron and the narrow back arrow mirror. Proven by a browser render with a right-to-left locale; no testid exists for either icon, so one would need adding.

## Problem

The nav chevron (`web/src/ConfigEditor.tsx:234`) and the narrow back arrow (`web/src/ConfigEditor.tsx:454`) are rendered
without the template's `xstyle={rtlStyles.mirror}` (`settings-sidebar/page.tsx:286-287`, `:363-365`).

## Reference

- The app declares one locale (`web/index.html:2`, `lang="en"`) and ships no translator, so there is no RTL to mirror.
- Recorded so the render pass does not raise it as a frame difference; the renders show the icons correct in LTR.

## Fix

None unless the app adds a locale. If one is added, apply the template's mirroring to both icons.

## Behaviour change

None.

## Verify

Not applicable. If a locale is added, render in RTL and confirm the chevron and the back arrow mirror.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- **Blocking question:** does the app plan a second locale? If not, close this as `wontfix`.
- `docs internationalization` was not read in full, and no RTL render was made.

## Decision

Decided in the implementation pass (user delegated): Add rtlStyles mirror styling to the Config nav
chevron and narrow back arrow, importing rtlStyles from core utils. The style only transforms under
right-to-left direction so left-to-right renders are unchanged, as future-proofing at zero current
cost.
