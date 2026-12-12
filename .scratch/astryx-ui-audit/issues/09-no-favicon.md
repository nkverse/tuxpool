# 09: No favicon is declared or shipped

**What to build:** The browser tab shows the app's mark, and a cold load of the Cockpit logs no `/favicon.ico` 404.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Cockpit shell
Source finding: Shell-F8
Pass: first

## Acceptance criteria

- [ ] A cold load of the Cockpit logs no 404 for `/favicon.ico` in the browser console. Proven by a console capture on a cold load; no testid applies to a console log.
- [ ] The tab shows the app's mark on `npm run dev` and on the built output. Proven by a browser render of both.

## Problem

`web/index.html:1-13` declares no `<link rel="icon">`, and the project has no `web/public` directory, so the browser's automatic `/favicon.ico` request has nothing to resolve to. The app has a mark already, the rail header renders `NavIcon` with `ServerStackIcon` (`web/src/CockpitShell.tsx:163-166`), but nothing carries it into the tab.

## Reference

Rubric Images and assets, "Every image, font and other asset is intentional, accessible, stable and working from the product build path." `docs is-my-code-good` carries the same line. Fonts are fine: the theme's `fonts.css` imports (`web/src/astryx-themes.ts:8`, `:11`) load and `astryx doctor` passes `theme-fonts`.

## Fix

The shape is known, add an icon asset under `web/public/` and declare it in `web/index.html`:

```html
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
```

Not `ready-for-agent` because two things are open:

1. **The asset does not exist and is a product decision.** What mark goes in the tab, the `ServerStackIcon` the rail uses, a Tuxpool wordmark, something else, is not the audit's call, and no asset may be invented.
2. **The defect is not confirmed.** No console capture was taken, so it is not established that a 404 actually appears today; the finding rests on the absence of the declaration and the directory.

## Behaviour change

Yes, if implemented. The tab shows the app's mark instead of the browser default, and the browser stops requesting a `/favicon.ico` the build does not serve.

## Verify

A person must capture the browser console on a cold load of the Cockpit and confirm whether a `/favicon.ico` 404 is logged. After the asset and declaration land, confirm the tab shows the mark and the console is clean on both `npm run dev` and the built output.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

No console capture exists for any shot in this audit. Whether the build pipeline serves `web/public` at `/` was not inspected. No product build was run.

## Decision

Decided in the implementation pass (user delegated): Create a favicon.svg from the installed solid
ServerStackIcon path with fill F1F1F1 so it reads on light and dark tabs, and link it from
index.html with no ico copy. Verify there is no favicon 404 on cold load in dev or built output.
