// Copyright (c) Meta Platforms, Inc. and affiliates.

import { ExitTable } from "./ExitTable.tsx";
import type { PoolSnapshot } from "@tuxpool/protocol";

export interface ExitsDestinationProps {
  snapshot: PoolSnapshot;
  /** A slot focus handed over by the slot inspector. */
  initialSlotFilter?: string;
}

export function ExitsDestination({
  snapshot,
  initialSlotFilter,
}: ExitsDestinationProps) {
  return (
    <ExitTable
      snapshot={snapshot}
      initialSlotFilter={initialSlotFilter}
    />
  );
}
