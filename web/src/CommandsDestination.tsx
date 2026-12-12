// Copyright (c) Meta Platforms, Inc. and affiliates.

import { CommandLog } from "./CommandLog.tsx";
import type { PoolSnapshot } from "@tuxpool/protocol";

export interface CommandsDestinationProps {
  snapshot: PoolSnapshot;
}

export function CommandsDestination({ snapshot }: CommandsDestinationProps) {
  return <CommandLog snapshot={snapshot} />;
}
