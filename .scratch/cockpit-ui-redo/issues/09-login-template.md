# 09: Rebuild Login from the login template

**What to build:** The signed-out screen is the shipped login card: the Tuxpool mark and
heading, one supporting line, a single password-type token field, one primary button, and the
template's inline error. An ended session shows its notice as a banner on that card. No social
buttons, divider, signup link or terms block.

**Blocked by:** 02.

**Status:** ready-for-agent

- [ ] The login screen renders the login template's card at its shipped width with the
      template's spacing.
- [ ] A wrong token produces the inline error and never echoes the submitted value.
- [ ] An ended session lands on the card with an explanatory banner.
- [ ] A valid token enters the cockpit, and a page reload keeps the session.
- [ ] The screen contains no social login, "continue with" divider, signup link or terms
      block.
- [ ] The browser scenario logs in with the same field and submit identifiers.

