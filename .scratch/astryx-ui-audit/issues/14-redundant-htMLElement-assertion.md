# 14: A redundant `as HTMLElement` assertion survives the null check in `main.tsx`

**What to build:** The app mounts without a redundant type assertion, so a future change that makes the mount point nullable again fails the build instead of being hidden.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Cockpit shell
Source finding: shell.md, Code health row
Pass: first

## Acceptance criteria

- [ ] `web/src/main.tsx` mounts without the `as HTMLElement` assertion and the type-check passes. Proven by `npm run lint`.
- [ ] The app still renders after the change: `[data-testid="login-token"]` resolves on the signed-out screen. Proven by `npm run e2e:browser`.

## Problem

`main.tsx` looks the mount point up, rejects the null case, and then asserts the type it has already narrowed:

```ts
const root = document.getElementById("root");          // web/src/main.tsx:12
if (root === null) throw new Error("missing #root element"); // web/src/main.tsx:13
…
createRoot(root as HTMLElement).render(                 // web/src/main.tsx:29
```

`root` is a `const`, so the `throw` at `web/src/main.tsx:13` narrows it to `HTMLElement` for the rest of the module, including inside the `start()` closure that uses it at `:29`. The assertion adds nothing and would hide a future change that made the value nullable again.

## Reference

Rubric Code health, "Public imports resolve, client boundaries are necessary, reachable states are handled, and no dead code or wrapper hides a finding." `docs is-my-code-good` carries the same line.

## Fix

Delete the assertion at `web/src/main.tsx:29`:

```ts
createRoot(root).render(
```

Keep the null check at `web/src/main.tsx:13`, it is the guard that makes the assertion unnecessary.

## Behaviour change

None.

## Verify

`tsc --noEmit` must stay clean, which is the whole point of the change: if the assertion was not redundant, the build fails here. `npm run lint` as well. No render is needed.

## Not verified

`tsc --noEmit`, `npm run lint`, `npm test` and `astryx doctor --built .` were not run in this audit, so the redundancy is read from TypeScript's narrowing rules for `const` captured in a closure rather than proven by a build. If `tsc` reports an error after the assertion is removed, the null check at `:13` does not cover the closure and the fix is to keep the assertion or restructure `start()`.
