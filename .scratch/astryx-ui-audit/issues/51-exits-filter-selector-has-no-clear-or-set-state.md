# 51: A set filter is pixel-identical to an unset one and cannot be cleared from its trigger

**What to build:** A set Exits filter looks different from an unset one and can be cleared from its own trigger in one click.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Exits
Source finding: Exits-F9; exits.md Rendered evidence R4
Pass: second

## Acceptance criteria

- [ ] Setting `[data-testid="exit-slot-filter"]` fills the trigger and shows a clear control; clicking it resets the filter and restores the rows. Proven by a browser run.
- [ ] An unset trigger still reads "All slots" or "All countries" and is not filled, and `[data-testid="exit-count"]` returns to the unfiltered count. Proven by the same run.

## Problem

The two filter `Selector`s keep the template's clause half and drop the other two props, so the filter bar
cannot show or undo its own state (`web/src/ExitTable.tsx:664-693`).

`app-exits-filter-no-match-1440.png` shows the result: the set filter reads "Slot is slot-1" inside a pill
that is pixel-for-pixel the same outlined shape and fill as the unset "All countries" beside it, no clear
(×) control and no `--color-overlay-pressed` fill. The only way to clear it is to reopen the list and
choose "All slots" / "All countries".

The source half: `renderValue` produces the clause (`:671-675`, `:686-690`), but `hasClear` and
`controlXstyle` are absent, and `placeholder="All slots"` / `"All countries"` (`:667`, `:682`) stand in for
the template's bare field name.

## Reference

`table-filter`'s filter control is the same component with two more props, `hasClear` and
`controlXstyle={active ? styles.filterFill : undefined}` (`table-filter/page.tsx:3245-3273`), and its
docstring explains the pair: "unset it reads as the bare field name … once set it fills in and expands to
the whole clause (`Status is Overdue`) with a clear beside it".

`component Selector --dense` documents `hasClear` ("with it, `value` becomes required and accepts null")
and `controlXstyle`.

## Fix

1. Add `hasClear` to both `Selector`s (`:664-693`).
2. Pass `null` instead of `ALL` when the filter is unset, `value={slotFilter === ALL ? null : slotFilter}`
   and `value={countryFilter === ALL ? null : countryFilter}`. The existing `onChange={next => setSlotFilter(next ?? ALL)}`
   fallbacks (`:676`, `:691`) already handle the cleared `null`, and the `ALL` branches in `filtered`
   (`:543-552`) and `hasFilters` (`:640`) keep working.
3. Add one rule to the existing `stylex.create` block and apply it while the filter is set:

   ```tsx
   filterFill: {
     backgroundColor: colorVars["--color-overlay-pressed"],
   },
   ```

   ```tsx
   controlXstyle={slotFilter !== ALL ? styles.filterFill : undefined}
   ```

   Spec decision 17 keeps `stylex.create` in this file, so adding a rule here is acceptable; `colorVars` is
   already imported (`web/src/ExitTable.tsx:42`).

Keep `placeholder="All slots"` / `"All countries"`, the app's wording is not part of this problem. The
template's bare field name is an option if the unset state should read as a field name instead.

## Behaviour change

Yes. Before: a set filter looks exactly like an unset one and can only be cleared by reopening its list.
After: a set filter's trigger fills and grows a clear (×) control that resets it in one click.

## Verify

- Set the Slot filter: the trigger must fill and show the clear control; the Summary line must read
  "0 of 23 exits" style, as in `app-exits-filter-no-match-1440.png`.
- Click the clear control: the filter resets, the Summary line returns to the unfiltered count
  (`:694-698`) and the rows come back.
- Confirm the unset trigger still reads "All slots" / "All countries" and is not filled.

## Not verified

The `Selector`'s option list was never captured open at any width, and no hover or pressed state was
captured. `table-filter` was never rendered, so its filled trigger is a source reading (decision 22). The
`controlXstyle` fill colour is taken from the template's `styles.filterFill` rather than measured.
