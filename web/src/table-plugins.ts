/**
 * The Table plugins the cockpit uses.
 *
 * Rows and headers are entities, not controls: these only add the stable
 * `data-testid` the browser scenario uses to address a row or a sort header,
 * so scenario checks never select by document-wide label or text matching.
 */
import type { HTMLAttributes } from "react";

import type { TableColumn, TablePlugin } from "@astryxdesign/core/Table";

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

/** Stamp each header cell with a stable `data-testid` derived from its column. */
export function headerTestIdPlugin<T extends Record<string, unknown>>(
  testId: (column: TableColumn<T>) => string,
): TablePlugin<T> {
  return {
    transformHeaderCell: (props, column) => ({
      ...props,
      htmlProps: {
        ...props.htmlProps,
        ...({
          "data-testid": testId(column),
        } as HTMLAttributes<HTMLTableCellElement>),
      },
    }),
  };
}
