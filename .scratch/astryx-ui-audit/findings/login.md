# Login, source audit

- Revision: a55bc95e94ccb076f58b82237299b116af54fec3
- Template: `login-card`
- Files in scope: `web/src/LoginScreen.tsx` (audited), `web/src/CockpitShell.tsx:79-101` (mount), `web/src/App.tsx` (session lifecycle), `web/src/session.ts` (`logIn`), `web/src/main.tsx`, `web/src/globals.css` (context only)
- Astryx: 0.7.17 (project CLI, `npm --prefix web run astryx -- …`)

## Rubric

| Category | Result | Evidence | Fix |
|---|---|---|---|
| App fit and task completion | needs work | `web/src/LoginScreen.tsx:69-75` re-declares the page frame (`role="main"`, `padding={6}`) that `web/src/CockpitShell.tsx:91-99` already owns with `AppShell variant="surface" contentPadding={6}`; all four states are reachable in source (idle `:68`, submitting `:44,122`, error `:39,55,61`, expired notice `:96-98` fed from `web/src/App.tsx:20-24`) | Login-F2 (drop the second frame), Login-F1 (field-level error owner) |
| Astryx components | needs work | `web/src/LoginScreen.tsx:104-126`, native `<form>` is correct, but the field arrangement inside it is a raw `VStack` where `FormLayout` is the documented owner; `web/src/LoginScreen.tsx:100-102` puts a field-level validation message on a page-level `Banner` instead of `TextInput status` | Login-F3, Login-F1 |
| Icons | good | `web/src/LoginScreen.tsx:11,16,78`, the single glyph is `ServerStackIcon` passed through `<Icon icon={…} size="lg" />`; no raw SVG, no direct library render. `ServerStackIcon` is not in the semantic list (`docs icons`), so a direct SVG component is the documented form; `Icon` is decorative (`aria-hidden`) by default and the adjacent `Text` names the product | none |
| Styling | good | `web/src/LoginScreen.tsx:69-129`, no `stylex.create`, no `className`, no inline `style`, no hex, no literal spacing; every gap/padding is a spacing step (`:72,75,77,85,86,87,105`). `maxWidth={400}` (`:75`) is a structural width, which `docs layout/scaffold` reserves for raw px, and equals the template's own 400 cap (`/tmp/opencode/astryx-templates/login-card/page.tsx:65-68`) | none |
| Layout | needs work | `web/src/LoginScreen.tsx:69-75` nests a `Center` with its own `padding={6}` and `minHeight="100%"` inside `AppShell contentPadding={6}` plus a `VStack height="100%"` (`web/src/CockpitShell.tsx:91-92`), two paddings and two wrappers around the template's single `Center` root; `web/src/LoginScreen.tsx:105` rebuilds field spacing with `VStack`. Render: at 1440 the card is 400px wide and centred exactly like the template's, but at 390 it is 294px with 48px gutters against the template's 342px with 24px gutters, and the ground behind it is `#262626` under a `#1b1b1b` card where the template's ground and card are both `#1b1b1b` (`app-login-signed-out-390.png`, `login-card-390.png`, `app-login-signed-out-1440.png`, `login-card-1440.png`) | Login-F2, Login-F3 |
| Images and assets | good | The screen ships no image, font or remote asset: the "logo" is an Astryx `Icon` (`web/src/LoginScreen.tsx:78`) plus `Text` (`:79-81`), and `@heroicons/react` is a declared dependency (`web/package.json:20`), so it resolves from the product build path. Icon carries no `label`, which is correct because the adjacent `Text` names it | none |
| Code health | needs work | Every import resolves in 0.7.17 (`@astryxdesign/core/Stack` exports `VStack`/`HStack`; `Center` and `VStack` extend `BaseProps`, so `role="main"` and `data-testid` are typed). No dead code, no wrapper hides a pattern. Reachable states are handled, but the error state is stale: `error` is cleared only on the next submit (`web/src/LoginScreen.tsx:45`), never on input (`:110`) | Login-F1, Login-F4 |

## Findings

### Login-F1: Field-level token error is owned by a page-level Banner, and it never clears while the user types
- Severity: high
- Status suggestion: ready-for-agent
- Evidence: `web/src/LoginScreen.tsx:38-42` (empty-token check sets `error` + `announce`), `web/src/LoginScreen.tsx:100-102` (`<Banner status="error" …>` above the form), `web/src/LoginScreen.tsx:106-116` (`TextInput` has no `status`), `web/src/LoginScreen.tsx:45` (only place `error` is cleared), `web/src/LoginScreen.tsx:110` (`onChange={setToken}` does not clear)
- Reference: `login-card` puts the credential error on the input itself: `<TextInput … status={loginFailed ? {type:'error', message:'Incorrect password. Try again.'} : undefined} />` and clears `loginFailed` in `onChange` (`/tmp/opencode/astryx-templates/login-card/page.tsx:132-144`, scaffolded with `template login-card <path>` from the 0.7.17 CLI). `component TextInput --dense` documents `status: {type:'error'|'warning'|'success', message?}` and `statusVariant`. `Banner` source docblock: "Banner carries no live-region role by default: an async outcome is announced from its transition handler through `useAnnounce`", so the `announce(…, "assertive")` calls at `:40,56,62` are the documented pattern and are not the problem; the owner of a *field* message is the input's `status`.
- Fix: keep the page-level `Banner` only for the request outcome (`result.message` at `:55`, `UNREACHABLE` at `:61`), and move the empty-token message onto the control: `<TextInput … status={isTokenMissing ? {type:'error', message:'Enter the pool token.'} : undefined} />` driven by a `isTokenMissing` boolean set at `:39` and cleared in `onChange`. Do not clear the Banner on typing, only `setError(null)` when a new submit starts (`:45`) or the input changes after a failed attempt, matching the template.
- Behaviour change: yes, before: the empty-token message renders as a red banner above the form and stays on screen while the user types a token; after: it renders attached to the token field and disappears as soon as the field has content. The request-failure banner is unchanged.
- Needs human verification: no, what remains is whether the error banner's position above the form is preferred for the 401 message; it matches the `login` template, which also renders `<Banner status="error" title={error} container="card" />` inside the card (`/tmp/opencode/astryx-templates/login/page.tsx`).

### Login-F2: The login screen re-declares the page frame its shell already owns, nested `main` landmark and a doubled content gutter
- Severity: high
- Status suggestion: ready-for-agent
- Evidence: `web/src/LoginScreen.tsx:69-74` (`<Center role="main" axis="both" padding={6} width="100%" minHeight="100%">`), mounted under `web/src/CockpitShell.tsx:91-99` (`<AppShell variant="surface" contentPadding={6}><VStack width="100%" height="100%" hAlign="center">…<LoginScreen …/></VStack></AppShell>`)
- Reference: `component AppShell --dense`: `children` is the "main content area, rendered inside `<main>`" (confirmed at `node_modules/@astryxdesign/core/src/AppShell/AppShell.tsx:1271`, `role="main"`), and `contentPadding` is the "main content area padding". So `role="main"` at `LoginScreen.tsx:70` nests a second `main` landmark inside AppShell's. Both shipped templates root the screen in a single standalone `Center role="main" padding={6}` that paints its own ground (`backgroundColor: var(--color-background-body)`, `/tmp/opencode/astryx-templates/login-card/page.tsx:59-62,91`), because they have no host shell; the app has one. `docs layout/scaffold` also offers `AppShellContentOnly` as the shipped shell for "full-bleed pages, auth screens" (`template AppShellContentOnly`), AppShell with `contentPadding={6}` and no nav, i.e. the app is already on the right shell and only the duplicate frame is wrong.
- Fix: in `LoginScreen.tsx`, drop `role="main"` from `Center` (AppShell already provides the landmark) and drop `padding={6}` from `Center`; in `CockpitShell.tsx:91-92`, keep `<AppShell variant="surface" contentPadding={6}>` and drop the redundant `<VStack width="100%" height="100%" hAlign="center">` wrapper, rendering `<LoginScreen …/>` (and the "Checking session…" `Text`) directly, or keep the `VStack` only for the `checking` branch. `Center` keeps `axis="both"`, `width="100%"`, `minHeight="100%"`.
- Behaviour change: yes, before: two `main` landmarks and `contentPadding={6}` plus `Center padding={6}` around the card; after: one `main` landmark and a single padding layer, matching the template's gutter.
- Needs human verification: yes, the ground under the card (`AppShell variant="surface"` versus the template's `--color-background-body`) and the resulting vertical centring can only be judged in the render pass; the source shows the structural duplication, not its look.

### Login-F3: Field arrangement inside the form is a raw `VStack` where `FormLayout` is the documented owner
- Severity: medium
- Status suggestion: ready-for-agent
- Evidence: `web/src/LoginScreen.tsx:104-126` (`<form onSubmit={handleSubmit}><VStack gap={4}>…</VStack></form>`)
- Reference: `component --list` in 0.7.17 ships `Field`, `FieldLabel`, `FieldStatus` and `FormLayout` and no `Form` component; `search "form"` returns the same set. `component FormLayout --dense`: "A layout container that arranges form fields with consistent spacing and direction. FormLayout handles where fields go, not state or submission. Wrap it in a native `<form>` for that; `<form>` has no Astryx replacement, so it stays a plain element.", so the native `<form>` at `:104` is correct and is not a finding; the `VStack` at `:105` is the arrangement `FormLayout` owns. `component Field --dense` explicitly redirects: "Use TextInput … directly when they already expose label/description/status props", so `Field` must not be added here. Neither shipped login template uses `FormLayout`, which is why this is medium (a better owner exists) rather than high.
- Fix: replace `<VStack gap={4}>` at `:105` with `<FormLayout>` (`direction` defaults to `'vertical'`), imported from `@astryxdesign/core/FormLayout`, keeping the `TextInput` and the submit `Button` as its children; optionally set `defaultOptionality="required"` so `isRequired` (`:112`) is declared once by the layout instead of per field.
- Behaviour change: no, same vertical order and spacing; `FormLayout` also normalises the required marker.
- Needs human verification: no, but the rendered spacing should be compared against the template in the render pass, since `FormLayout`'s default gap is not stated in `--dense`.

### Login-F4: The token field blocks credential autofill and carries no `name`
- Severity: medium
- Status suggestion: needs-info
- Evidence: `web/src/LoginScreen.tsx:106-116`, `type="password"` and `autoComplete="off"` are set, `htmlName` is not, so the input renders with no `name` attribute
- Reference: `component TextInput --dense` documents `htmlName` ("HTML name attr for form submissions") and `autoComplete` ("Native autocomplete attr, forwarded unchanged"); the shipped source only writes `name={isDisabled ? undefined : htmlName}` (`node_modules/@astryxdesign/core/src/TextInput/TextInput.tsx:530`), so without `htmlName` there is nothing for a browser or password manager to key the credential on. 0.7.17 has no document on autofill (`search "autocomplete password autofill"` returns only unrelated components/docs, evidence gap; the fallback is WCAG 2.1 SC 1.3.5 Identify Input Purpose, which expects `autocomplete="current-password"` on a password credential field). The two shipped templates set neither `htmlName` nor `autoComplete`, so this is an app-level omission rather than a template deviation.
- Fix: add `htmlName="pool-token"` and change `autoComplete="off"` to `autoComplete="current-password"` unless suppressing browser storage of the pool token is a deliberate product decision, in that case keep `autoComplete="off"` and record the decision.
- Behaviour change: yes, before: no `name` and `autocomplete="off"`, so browsers and password managers cannot offer or save the token; after: the field is identifiable and autofill is offered.
- Needs human verification: yes, whether the pool token may be stored by the browser is a product/security decision, not a UI one; the audit cannot settle it from source.

### Login-F5: The expired-session notice is a `warning`, and it cannot be dismissed
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/LoginScreen.tsx:96-98` (`<Banner status="warning" title={notice} container="card" />`); `notice` is `"Your session ended. Log in again."` (`web/src/App.tsx:11,20-24`) and is cleared only on successful sign-in (`web/src/App.tsx:95-98`)
- Reference: `component Banner --dense`, `status: 'info' | 'warning' | 'error' | 'success'` "controls icon+color", `isDismissable`/`onDismiss` for dismissal, `container: 'card' | 'section'`. An ended session is a state to inform about, not a hazard; the pool-unreachable and bad-token messages already use `status="error"` (`:101`), so the three messages currently read as two different severities for one screen. `container="card"` inside the card matches the `login` template's banner placement.
- Fix: use `status="info"` for the notice and add `isDismissable` with `onDismiss` clearing the notice in the owner (`App.tsx` `setNotice(null)`), or leave it non-dismissable if the explanation must stay until sign-in.
- Behaviour change: yes, before: a yellow warning banner that persists until sign-in; after: a blue info banner the operator can dismiss.
- Needs human verification: yes, whether the notice should be dismissable is a product call.

### Login-F6: `isRequired` marks a single-field form as "Required"
- Severity: low
- Status suggestion: ready-for-agent
- Evidence: `web/src/LoginScreen.tsx:112` (`isRequired` on the only field, inside a form with no other fields)
- Reference: `component TextInput --dense`, `isRequired` "Shows 'Required' indicator + sets aria-required". Neither shipped login template marks its fields required (`/tmp/opencode/astryx-templates/login-card/page.tsx:116-145`, `/tmp/opencode/astryx-templates/login/page.tsx`); `login-card` additionally hides the labels (`isLabelHidden`) because the heading already says what to type. `docs layout/structure` is the nearest guidance ("Body copy is plain Text… rank with weight and the secondary color, not smaller text").
- Fix: drop `isRequired` and let the empty-submit message (Login-F1) carry the requirement, or keep it if the "Required" marker is wanted for screen-reader users; do not add a `Field` wrapper.
- Behaviour change: yes, before: a visible "Required" marker and `aria-required` on the token field; after: neither.
- Needs human verification: no, but the rendered marker should be confirmed in the render pass before removing it.

## Not inspected

- ~~Rendered appearance of every state (idle, submitting, error, expired notice), narrow and wide widths, and the ground under the card~~, **now inspected**, see "Rendered evidence": idle at 1440 and 390, both error states at 1440, expired notice at 1440 and 390, and the ground under the card. Still `not captured`: the submitting state (no shot exists for either the app or the template), and the two error states at 390.
- `astryx doctor --built`: no build is permitted for this pass, so setup correctness is taken from source only (`web/src/globals.css:1-2` imports `reset.css` and `astryx.css`; `web/src/main.tsx:31` wraps in `Theme … mode="dark"`). The renders show the stylesheets resolving (no unstyled components in any Login shot), which is weaker evidence than `doctor --built`.
- Product build, type check, tests and accessibility checks: not run here.
- ~~Whether the browser scenario reaches the error, submitting and expired-notice states~~, **now inspected**: the render pass reached both error states and the expired notice (`app-login-error-empty-token-1440.png`, `app-login-error-wrong-token-1440.png`, `app-session-expired-1440.png`, `app-session-expired-390.png`). The submitting state is still `not captured` in any shot.
- Contrast of the `Banner` and `Button` states in dark mode (Button's documented 4.5:1 / 3:1 checks need a render). The renders give the measured fills, error banner `#513836` on `#1b1b1b`, notice banner `#4a401c` on `#1b1b1b`, primary button `#f1f1f1`, but no contrast computation was run, so the check itself is still `not inspected`.
- Autofill guidance: 0.7.17 ships no doc on `autocomplete` for credential fields (searched); Login-F4 falls back to WCAG 1.3.5. Not visible in any render either way.
- The `checking` phase shown by the shell (`web/src/CockpitShell.tsx:93-95`) is outside this screen's file but is affected by the Login-F2 fix. `app-session-checking-1440.png` / `-390.png` exist but belong to the shell screen's pass.
- Template-side error and notice states: the `login-card` shots are the default render only, so the template's field-level `status` error (`/tmp/opencode/astryx-templates/login-card/page.tsx:137-144`) was **not captured**, login-R3 is verified on the app side only.

## Top three fixes

1. Login-F2, remove the duplicate frame: drop `role="main"` and `padding={6}` from `Center` (`LoginScreen.tsx:70,72`) and the `VStack` wrapper in `CockpitShell.tsx:92`, leaving AppShell as the single owner of `main` and the content gutter.
2. Login-F1, move the empty-token message from the page `Banner` onto `TextInput status={{type:'error', message:'Enter the pool token.'}}` (`LoginScreen.tsx:100-116`), clearing it on change as `login-card` does.
3. Login-F3, replace the `VStack` inside the form with `FormLayout` (`LoginScreen.tsx:105`); the native `<form>` stays.

## Rendered evidence

Produced by the separate render pass (`/tmp/opencode/astryx-ui-audit/manifest.md`). App shots are
the real running cockpit on `http://127.0.0.1:8787/`; template shots are the scaffolded
`login-card` page rendered unmodified in the neutral theme, dark mode. All measurements below are
pixel measurements of the named PNGs.

### Pairs compared

| # | App shot | Template shot | Viewport | Template side |
|---|---|---|---|---|
| P1 | `app-login-signed-out-1440.png` (idle, empty form) | `login-card-1440.png` (default render) | 1440x900 | captured |
| P2 | `app-login-signed-out-390.png` (idle, empty form) | `login-card-390.png` (default render) | 390x844 | captured |
| P3 | `app-login-error-empty-token-1440.png` ("Enter the pool token.") | `login-card-1440.png` | 1440x900 | **not captured**, the template's default render has no error state |
| P4 | `app-login-error-wrong-token-1440.png` (server 401 "Incorrect pool token.") | `login-card-1440.png` | 1440x900 | **not captured**, same reason |
| P5 | `app-session-expired-1440.png` (notice "Your session ended. Log in again.") | `login-card-1440.png` | 1440x900 | **no counterpart**, the template has no session notice |
| P6 | `app-session-expired-390.png` (same notice) | `login-card-390.png` | 390x844 | **no counterpart** |

### Like-for-like measurements (P1 / P2)

| Measure | App | Template | Verdict |
|---|---|---|---|
| Card outer box @1440 | x520–919 (400px), y366–606 | x520–919 (400px), y96–528 | same width |
| Card horizontal centring @1440 | 520px gutter each side | 520px gutter each side | same |
| Card border | 1px `#323232` | 1px `#323232` | same |
| Card fill | `#1b1b1b` | `#1b1b1b` | same token |
| Ground behind the card | `#262626`, whole viewport | `#1b1b1b`, y0–588 only | **differs** (login-R1, login-R7) |
| Card inner padding | 32px | 32px | same |
| Input | 336x36, fill `#262626`, border `#525252` | 336x36, fill `#262626`, border `#525252` | same |
| Submit button | 336x36, fill `#f1f1f1` | 336x36, fill `#f1f1f1` | same |
| Input → button gap | 16px | 16px | same |
| Heading cap height | 14px ink rows (`Log in`, y404–417) | 14px ink rows (`Welcome back`, y135–148) | same |
| Description ink height | 10 rows (y434–443) | 10 rows (y164–173) | same |
| Wordmark cap height | 12 rows (y331–342) | 12 rows (y62–73) | same |
| Lockup → card gap | 24px (baseline y342 → border y366) | 23px (baseline y73 → border y96) | same within 1px |
| Vertical centring | content y296–606 in a 900 viewport (296 above / 293 below) | content y25–560 in a 589px ground (25 above / 28 below) | both centred; grounds differ in height (login-R7) |
| Card @390 | x48–341 (294px), 48px gutters | x24–365 (342px), 24px gutters | **differs** (login-R2) |
| Input @390 | x81–308 (228px) | x56–333 (278px) | follows the card width |

### Differences

#### Login-R1: the ground behind the card is lighter than the card, inverting the template's relationship
- Severity: high
- Classification: **deviation from template**
- Evidence: `app-login-signed-out-1440.png` and `app-login-signed-out-390.png`, ground `#262626` fills the whole viewport (corners and x=300,y=300 all `#262626`); the card interior is `#1b1b1b`, so the card reads as a dark panel on a lighter grey field. `login-card-1440.png` and `login-card-390.png`, ground `#1b1b1b` and card interior `#1b1b1b` (sampled at y120, y340, y500 inside the card and outside it), so the template's card is only a 1px `#323232` outline on the page ground.
- Cause: the app mounts the screen in `AppShell variant="surface"` (`web/src/CockpitShell.tsx:91`), which paints the surface token; the template's standalone `Center` paints `var(--color-background-body)` (`/tmp/opencode/astryx-templates/login-card/page.tsx:59-62`). Both themes carry identical colour tokens, so this is a ground choice, not a palette difference, and it is not the `section`/`table-row` density override, which does not touch this.
- Confirms: the open question in Login-F2 ("the ground under the card … can only be judged in the render pass").

#### Login-R2: at phone width the card is 48px narrower than the template's, with double the gutter
- Severity: medium
- Classification: **deviation from template**
- Evidence: `app-login-signed-out-390.png`, card x48–341 (294px) with 48px gutters, input 228px wide. `login-card-390.png`, card x24–365 (342px) with 24px gutters, input 278px wide. At 1440 the difference is invisible because both cards hit the 400px cap (`app-login-signed-out-1440.png`, `login-card-1440.png`, both x520–919).
- Cause: `AppShell contentPadding={6}` plus the screen's own `Center padding={6}` (`web/src/CockpitShell.tsx:91`, `web/src/LoginScreen.tsx:72`), the doubled gutter from Login-F2, now measured.

#### Login-R3: the error is a card-level banner and the token field shows no error state
- Severity: high
- Classification: **deviation from template** (app side verified; template side `not captured`)
- Evidence: `app-login-error-empty-token-1440.png` and `app-login-error-wrong-token-1440.png`, a full-content-width banner (x552–887, y433–476, 44px tall, fill `#513836`, icon plus one line of text) sits between the description and the `Pool token` label; the input below it keeps its neutral `#525252` border and `#262626` fill, with no red border, no message under the field and an unchanged label.
- Template side: the `login-card` shots are the default render only, so the template's `status={{type:'error', message:'Incorrect password. Try again.'}}` (`/tmp/opencode/astryx-templates/login-card/page.tsx:137-144`) was **not captured**; the comparison rests on the template source plus the app renders.
- Refines Login-F1's wording: the banner is not "page-level" in the render, it is inside the card (`container="card"`, `LoginScreen.tsx:101`), above the form, at the same width as the field.

#### Login-R4: the token field shows a visible label and a "Required" marker, where the template hides both
- Severity: low
- Classification: **deviation from template**
- Evidence: `app-login-signed-out-1440.png`, a label row at y467–478 reading "Pool token" (x552–619) followed by a dimmer "Required" (x630–677); the input below has no placeholder. `login-card-1440.png`, no label rows at all (`isLabelHidden`, `page.tsx:118,128`) and both inputs carry placeholders ("name@company.com" y205–217, "Enter your password" y252–261).
- Note: a visible label is the stronger accessibility choice; the deviation is the extra "Required" marker on a one-field form (Login-F6, whose "rendered marker should be confirmed" line this answers) and the absence of any placeholder hint.

#### Login-R5: the expired-session notice is a yellow warning in the same slot as the error, with no dismiss affordance
- Severity: low
- Classification: **deviation from template** (no template counterpart exists, so only the app side is judged)
- Evidence: `app-session-expired-1440.png`, banner x552–887, y433–476, fill `#4a401c`, warning triangle plus "Your session ended. Log in again."; no close control anywhere in the banner. `app-session-expired-390.png`, same banner wrapping to two lines (y395–458, 64px tall). It occupies the exact box the error banner occupies in P3/P4, so an expired session and a bad token are told apart only by colour and icon.
- Confirms Login-F5 as rendered.

#### Login-R6: after a failed submit the field is empty, so the banner is the only cue
- Severity: low
- Classification: **app-intentional**, with a visible side effect
- Evidence: the two error shots differ in 914 pixels only, all inside the banner text (x598–728, y449–461); the field, label, button and card are pixel-identical between `app-login-error-empty-token-1440.png` and `app-login-error-wrong-token-1440.png`, and the field is empty in both.
- Cause: `web/src/LoginScreen.tsx:47-50` clears the token as the request starts, with the comment "Start the request, then clear the field copy of the secret. The message below never includes what was submitted.", a deliberate secret-handling decision, not a layout bug.
- Side effect: a wrong token and an empty token look identical apart from the banner wording, and because the error only clears on the next submit (`LoginScreen.tsx:45`), the operator sees an empty field under a persistent banner.

#### Login-R7: the template's ground does not fill the viewport
- Severity: none (does not count as a deviation)
- Classification: **rendering artefact**
- Evidence: `login-card-1440.png`, the `#1b1b1b` ground stops at y588 and y589–899 is `#121212`; `login-card-390.png`, ground stops at y608, `#121212` below.
- Why: the throwaway template host renders the unmodified page into `#root` with no height (`/tmp/opencode/astryx-ui-audit/template-app/src/main.tsx:35-44`), so the template's `minHeight: '100%'` (`page.tsx:60`) resolves against an auto-height parent and the ground paints only to content height. The app's ground fills the viewport because `AppShell` owns the frame.
- Consequence: the template's vertical centring is centring within a 589px box, not within the viewport, so P1/P2 cannot be used to argue the app's vertical position is wrong, the app's own centring measures 296px above / 293px below at 1440 and 268 / 265 at 390.

#### Login-R8: logo and wordmark ink differ in height
- Severity: none
- Classification: **rendering artefact**
- Evidence: `app-login-signed-out-1440.png`, icon ink y296–313 (18 rows), wordmark ink y331–346 (16 rows). `login-card-1440.png`, icon ink y25–46 (22 rows), wordmark ink y62–73 (12 rows).
- Why: different glyphs, not different sizes, `ServerStackIcon` versus `CubeIcon` fill the 24px `Icon size="lg"` box differently, and "Tuxpool" has a descender where "Product Inc." does not. Cap heights are equal (12 rows in both) and the lockup-to-card gap is equal within 1px, so the lockup size matches.

#### Login-R9: the token input is focused in the idle shot
- Severity: none
- Classification: **app-intentional**
- Evidence: `app-login-signed-out-1440.png`, a 1px `#e1e1e1` ring at y487 and y522 outside the input's `#434343` border, plus a caret at x552, y496–512. `login-card-1440.png`, both inputs unfocused, plain `#525252` border.
- Why: `hasAutoFocus` (`web/src/LoginScreen.tsx:113`); the template sets no autofocus, so the two idle shots are not like-for-like on focus styling. Not a deviation. In the error and notice shots the input is unfocused (`app-login-error-empty-token-1440.png`, border `#525252`), which is consistent with focus having moved to the clicked submit button.

#### Login-R10: content the template has and the app does not
- Severity: none
- Classification: **not a deviation** (content, not layout)
- Evidence: `login-card-1440.png` carries two fields, a "Or continue with" divider (y347–354), two secondary social buttons (y377–412, y425–460), a sign-up line (y483–492) and a terms line below the card (y551–560); `app-login-signed-out-1440.png` carries one token field and one button. The app authenticates with a single pool token, so the extra controls have no counterpart; they are listed only because they change the template card's height (433px vs the app's 241px) and therefore the vertical position comparison.

### What the renders say about the source findings

- **Login-F2's fix is incomplete against the template.** The fix keeps `AppShell variant="surface"`; the render shows that this is exactly what produces the `#262626` ground under a `#1b1b1b` card (login-R1). Removing the duplicate frame fixes the 390 gutter (login-R2) and the nested `main`, but the screen will still not look like `login-card` until the ground is the body colour, either `variant` changes for this screen or the login screen paints its own ground as the template does. This is a correction to the fix as written, not to the finding.
- **Login-F3 has no rendered consequence.** The app's form spacing already matches the template's measured spacing (input → button 16px in both; the template's field → field gap is 8px and the app's label → input gap is the same 8px), so replacing the `VStack` with `FormLayout` is a structural improvement only. The open "rendered spacing should be compared" line in Login-F3 is now answered.
- **Login-F1 is confirmed as rendered**, with the wording refined by login-R3 (the banner is inside the card, not above it).
- **Login-F6 is confirmed as rendered**: the "Required" marker is visible in every Login shot at both widths.
- **Login-F4 is not visible in any render** (no `name` attribute can be seen in a screenshot) and stays source-only.
- No render contradicts a finding's evidence; the only correction is to Login-F2's proposed fix.

### Still not captured

- The submitting state (`isLoading` on the submit button, `LoginScreen.tsx:122`), no app shot and no template shot exist.
- The two error states at 390x844 (the manifest lists narrow-width variants as 1440-only for login errors).
- The template's own error state and any notice state, the `login-card` shots are the default render only.
