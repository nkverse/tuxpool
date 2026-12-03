/**
 * The one Table plugin the cockpit uses.
 *
 * Rows are entities, not controls: this only adds the stable `data-testid` the
 * browser scenario uses to address a row.
 */
import type { HTMLAttributes } from "react";

import type { TablePlugin } from "@astryxdesign/core/Table";

export function rowTestIdPlugin<T extends Record<string, unknown>>(
  testId: (row: T) => string,
): TablePlugin<T> {
  return {
    rowModel: "flat",
    transformBodyRow: (props, row) => ({
      ...props,
      htmlProps: {
        ...props.htmlProps,
        ...({
          "data-testid": testId(row),
        } as HTMLAttributes<HTMLTableRowElement>),
      },
    }),
  };
}
