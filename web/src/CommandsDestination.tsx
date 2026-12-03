// Copyright (c) Meta Platforms, Inc. and affiliates.

import { CommandLog } from "./CommandLog";
import type { PoolSnapshot } from "./protocol";

export function CommandsDestination({ snapshot }: { snapshot: PoolSnapshot }) {
  return <CommandLog snapshot={snapshot} />;
}
