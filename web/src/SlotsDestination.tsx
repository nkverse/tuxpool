// Copyright (c) Meta Platforms, Inc. and affiliates.

import { SlotTable } from "./SlotTable";
import type { PoolSnapshot } from "./protocol";

export interface SlotsDestinationProps {
  snapshot: PoolSnapshot;
  isFeedDown: boolean;
  onOpenConfig: () => void;
}

export function SlotsDestination({
  snapshot,
  isFeedDown,
  onOpenConfig,
}: SlotsDestinationProps) {
  return (
    <SlotTable
      slots={snapshot.slots}
      configSlots={snapshot.config.slots}
      repo={snapshot.repo}
      now={snapshot.now}
      defaults={snapshot.config.defaults}
      commands={snapshot.commands}
      isFeedDown={isFeedDown}
      onOpenConfig={onOpenConfig}
    />
  );
}
