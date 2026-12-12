// Copyright (c) Meta Platforms, Inc. and affiliates.

import type { ReactNode } from "react";

import { CommandLog } from "./CommandLog";
import type { PoolSnapshot } from "@tuxpool/protocol";

export interface CommandsDestinationProps {
  snapshot: PoolSnapshot;
  /** Takes the operator to Slots from the empty command log. */
  onOpenSlots?: () => void;
  /** The stale-feed banner the shell owns; the page frame places it. */
  staleBanner?: ReactNode;
}

export function CommandsDestination({
  snapshot,
  onOpenSlots,
  staleBanner,
}: CommandsDestinationProps) {
  return (
    <CommandLog
      snapshot={snapshot}
      onOpenSlots={onOpenSlots}
      staleBanner={staleBanner}
    />
  );
}
