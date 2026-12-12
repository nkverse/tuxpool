# 87: The section nav panel exposes no landmark role

**What to build:** A screen-reader user can jump to Config's section list as a navigation landmark named "Configuration sections".

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Config
Source finding: Config-F11
Pass: second

## Acceptance criteria

- [ ] At 1440x900 the accessibility tree exposes one navigation landmark named "Configuration sections". Proven by reading the tree in a browser render of the Destination opened through `[data-testid="destination-config"]`.

## Problem

The wide Config frame renders its section navigator as
`<LayoutPanel hasDivider padding={0} width={220} label="Configuration sections">`
(`web/src/ConfigEditor.tsx:431-437`) with an accessible label but no `role`, so the section list is not exposed as a
navigation landmark.

## Reference

- `template LayoutSidebarLayout`, Astryx's own block for a settings page with a navigation sidebar panel uses
  `<LayoutPanel hasDivider role="navigation" width={150}>`.
- `component LayoutPanel --props`, `role: AriaRole` and `label` are both exposed.
- The `settings-sidebar` template omits the role, so this is the block and the component docs against the template.

## Fix

Add `role="navigation"` beside `label="Configuration sections"` at `web/src/ConfigEditor.tsx:435`.

## Behaviour change

Yes, the section list becomes a navigation landmark for assistive technology. No visual change.

## Verify

- In the accessibility tree at 1440×900, confirm one navigation landmark named "Configuration sections".

## Not verified

- No accessibility-tree, screen-reader or axe pass was run; the claim is read from `component LayoutPanel --props` and the
  block.
- The narrow branch (`web/src/ConfigEditor.tsx:408-422`) renders `navList` with no panel at all, so no landmark exists at
  390px; whether the narrow view should have one is outside this fix.
