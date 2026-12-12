// Copyright (c) Meta Platforms, Inc. and affiliates.

import { CommandLog } from "./CommandLog.tsx";
import type { PoolSnapshot } from "@tuxpool/protocol";

export interface CommandsDestinationProps {
  snapshot: PoolSnapshot;
  /** Takes the operator to Slots from the empty command log. */
  onOpenSlots?: () => void;
}

export function CommandsDestination({
  snapshot,
  onOpenSlots,
}: CommandsDestinationProps) {
  return <CommandLog snapshot={snapshot} onOpenSlots={onOpenSlots} />;
}
