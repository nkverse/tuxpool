import * as stylex from "@stylexjs/stylex";

import { colorVars } from "@astryxdesign/core/theme/tokens.stylex";

/** Row activation shared by both template tables: pointer cursor, and the open row one step past hover. */
export const tableRowStyles = stylex.create({
  clickableRow: {
    cursor: "pointer",
  },
  // One step past hover in the same neutral ramp, so the open row stays legible
  // when the table is scrolled under the pointer.
  activeRow: {
    backgroundColor: colorVars["--color-overlay-pressed"],
  },
});
