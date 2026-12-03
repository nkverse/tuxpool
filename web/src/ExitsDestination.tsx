// Copyright (c) Meta Platforms, Inc. and affiliates.

import { ExitTable } from "./ExitTable";
import type { PoolSnapshot } from "./protocol";

export function ExitsDestination({ snapshot }: { snapshot: PoolSnapshot }) {
  return <ExitTable snapshot={snapshot} />;
}
