// Copyright (c) Meta Platforms, Inc. and affiliates.

import { ConfigEditor } from "./ConfigEditor";
import type { PoolSnapshot } from "./protocol";

export function ConfigDestination({ snapshot }: { snapshot: PoolSnapshot }) {
  return <ConfigEditor config={snapshot.config} />;
}
