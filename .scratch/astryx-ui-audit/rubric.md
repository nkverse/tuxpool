# Rubric, is this Astryx code good?

Shared yardstick for every auditor. Transcribed from `astryx docs is-my-code-good` (the 0.7.24
text; the project is pinned to 0.7.17, if the installed CLI's copy differs, the installed copy
wins and the difference is noted in the findings).

## Rule

Mark each category `good`, `needs work`, or `not inspected`. Cite a file and line for every
source result, and name the rendered state for every visual result. A **blocker** is a finding
that prevents the surface from building, rendering, operating, letting the target user complete
the task, or meeting an accessibility requirement. Everything else is `needs work`. Never turn
missing evidence into a pass.

## Categories

| Category | What good means |
|---|---|
| App fit and task completion | The surface uses the app's established shell, page pattern, theme, density, wrappers and interaction conventions unless a deviation is intentional and evidenced. The target user can complete the surface's job across the real states and permissions in scope. |
| Astryx components | Astryx owns each visible or interactive pattern for which it has a suitable component. Raw elements remain only when their native semantics are necessary or Astryx has no equivalent. |
| Icons | Icons render through `Icon`, `IconButton`, or the receiving component's icon prop, not as raw SVG or a library component used directly. |
| Styling | Component props and design tokens do the work before custom StyleX declarations, inline styles or classes. Each custom rule has a reason because no supported Astryx surface fits. |
| Layout | Astryx layout primitives express the visible structure, hierarchy, spacing and responsive behaviour without rebuilding the same patterns in raw containers or CSS. |
| Images and assets | Every image, font and other asset is intentional, accessible, stable and working from the product build path. |
| Code health | Public imports resolve, client boundaries are necessary, reachable states are handled, and no dead code or wrapper hides a finding. |

## Severity

- **blocker**, prevents the surface from building, rendering, operating, letting the target user
  complete the task, or meeting an accessibility requirement.
- **high**, contradicts documented Astryx guidance or the template frame in a way the user sees:
  the wrong pattern owns a job, the frame differs from the template, or an accessibility gap
  degrades the task without blocking it.
- **medium**, works, but two screens do the same job differently, or a better Astryx owner
  exists for the pattern.
- **low**, nit, comment or doc mismatch, or an uncertain item that needs a person to look.

## Common replacements

| Raw pattern | Common Astryx owner |
|---|---|
| Layout `div` | `VStack`, `HStack`, `Grid`, `Card`, `Section`, `Center` |
| `span`, `p`, `h1`–`h6` | `Text` or `Heading` |
| `button` or linked action | `Button`, `IconButton`, `Link` |
| In-page `nav` or `aside` | `LayoutPanel` |
| `header` or `main` | `LayoutHeader` or `LayoutContent` inside `Layout` |
| `ul`, `ol`, `li` | `List` and `ListItem` |
| `input`, `textarea`, `select` | The matching Astryx form control |
| `table`, `tr`, `td` | `Table` |
| `hr`, `dialog`, `details`, `summary` | `Divider`, `Dialog`, `Collapsible` |

Keep a native element when its semantics are necessary and Astryx has no equivalent (a `form`
for native submission, `input type="hidden"`, an `img` with no general Astryx image component).

## How to inspect

- Compare the route with sibling surfaces doing the same or an adjacent job. Identify the app's
  shared header, actions, shell, page pattern, spacing and density before judging the target.
- Inspect every JSX opening tag. Moving raw HTML behind a PascalCase helper does not make the
  underlying pattern an Astryx component.
- Count every raw SVG element used as an icon. For an inline SVG helper, count its elements once
  in the helper definition. Count each icon-library component rendered directly outside an Astryx
  icon surface.
- Look up a possible replacement with `component <Name> --dense`. Do not invent a component or
  prop that the installed version does not provide.
- Run `component --list` and inspect app-owned wrappers before calling a pattern custom.
- Inspect every `stylex.create` declaration, inline style, `className` and `stylex.props` use.
  Look for a component prop or token first.
- When replacing a literal spacing value, read `docs spacing --full` and the target component's
  docs. Do not guess a pixel-to-step mapping.
- Choose the root that matches the surface: `Layout` for a page, `Center` for centred content,
  `AppShell` only when the surface owns global application chrome.
- Render realistic empty, loading, error, long-content and interactive states; narrow and wide
  widths; each supported colour mode.
- Run the product build, type check, tests and accessibility checks. Keep a missing or failed
  check visible instead of calling the result good.

## App conventions that are not findings

- Dark-only mode is intentional. Do not flag it.
- The local `tuxpool` theme is out of scope. Do not propose theme or density changes.
- A documented app convention is not a finding merely because it differs from a generic pattern;
  cite the convention and verify the user's task and accessibility requirements still work.

## Anti-patterns from `astryx docs principles`

- Inline styles on raw elements, use `xstyle` on components.
- Hardcoded colours (`#fff`), use `var(--color-*)` or semantic tokens.
- Hardcoded spacing (`16px`), use spacing tokens.
- Hardcoded `<a>`, use `useLinkComponent()` so a framework router can be plugged in.
- Wrapping every list item or page section in a `Card`. Dense data renders as rows.
- `Badge` as decoration, reserve it for counts and enumerated states.
- Inventing props, read the component docs first.
