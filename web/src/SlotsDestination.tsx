// Copyright (c) Meta Platforms, Inc. and affiliates.

import { SlotTable } from "./SlotTable.tsx";
import type { PoolSnapshot } from "@tuxpool/protocol";
import { computeTotals } from "./totals.ts";

export interface SlotsDestinationProps {
  snapshot: PoolSnapshot;
  onOpenConfig: () => void;
  onOpenExits: (slot: string) => void;
}

export function SlotsDestination({
  snapshot,
  onOpenConfig,
  onOpenExits,
}: SlotsDestinationProps) {
  return (
    <SlotTable
      slots={snapshot.slots}
      exits={snapshot.exits}
      configSlots={snapshot.config.slots}
      repo={snapshot.repo}
      now={snapshot.now}
      defaults={snapshot.config.defaults}
      commands={snapshot.commands}
      totals={computeTotals(snapshot)}
      onOpenConfig={onOpenConfig}
      onOpenExits={onOpenExits}
    />
  );
}
