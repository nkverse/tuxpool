// Copyright (c) Meta Platforms, Inc. and affiliates.

import type { ReactNode } from "react";

import { ExitTable } from "./ExitTable";
import type { PoolSnapshot } from "@tuxpool/protocol";

export interface ExitsDestinationProps {
  snapshot: PoolSnapshot;
  /** A slot focus handed over by the slot inspector. */
  initialSlotFilter?: string;
  /** The stale-feed banner the shell owns; the page frame places it. */
  staleBanner?: ReactNode;
}

export function ExitsDestination({
  snapshot,
  initialSlotFilter,
  staleBanner,
}: ExitsDestinationProps) {
  return (
    <ExitTable
      snapshot={snapshot}
      initialSlotFilter={initialSlotFilter}
      staleBanner={staleBanner}
    />
  );
}
