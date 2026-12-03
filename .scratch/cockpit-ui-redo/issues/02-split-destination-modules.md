# 02: Split the cockpit into per-destination modules

**What to build:** A prefactor with no visual change. The cockpit's hand-composed shell,
login screen, pool totals and four destination bodies each get their own module, so the
rewrite tickets that follow each own one file instead of all editing the same one. This is
"make the change easy, then make the easy change".

**Blocked by:** None (can start immediately). Runs in parallel with 01; the two touch
different areas.

**Status:** ready-for-agent

- [ ] The signed-in shell, the login screen, the pool totals and each of the four
      destinations are separate modules with the same public behaviour as today.
- [ ] The rendered UI is pixel-identical to the current build at desktop width — same
      top bar, same tab strip, same tables.
- [ ] The existing browser scenario passes unchanged, with the same test identifiers.
- [ ] Unit tests and both typechecks pass.

