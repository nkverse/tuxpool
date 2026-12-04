// Copyright (c) Meta Platforms, Inc. and affiliates.

import type { ReactNode } from "react";

import { SlotTable } from "./SlotTable";
import type { PoolSnapshot } from "@tuxpool/protocol";
import { computeTotals } from "./totals";

export interface SlotsDestinationProps {
  snapshot: PoolSnapshot;
  /** The stale-feed banner the shell owns; the page frame places it. */
  staleBanner?: ReactNode;
  onOpenConfig: () => void;
  onOpenExits: (slot: string) => void;
}

export function SlotsDestination({
  snapshot,
  staleBanner,
  onOpenConfig,
  onOpenExits,
}: SlotsDestinationProps) {
  return (
    <SlotTable
      slots={snapshot.slots}
      configSlots={snapshot.config.slots}
      repo={snapshot.repo}
      now={snapshot.now}
      defaults={snapshot.config.defaults}
      commands={snapshot.commands}
      totals={computeTotals(snapshot)}
      staleBanner={staleBanner}
      onOpenConfig={onOpenConfig}
      onOpenExits={onOpenExits}
    />
  );
}
