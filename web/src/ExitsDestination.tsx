// Copyright (c) Meta Platforms, Inc. and affiliates.

import { Section } from "@astryxdesign/core/Section";

import { ExitTable } from "./ExitTable";
import type { PoolSnapshot } from "./protocol";

export function ExitsDestination({ snapshot }: { snapshot: PoolSnapshot }) {
  return (
    <Section
      role="tabpanel"
      id="panel-exits"
      aria-labelledby="tab-exits"
      padding={0}
      variant="transparent"
      dividers={["top"]}>
      <ExitTable snapshot={snapshot} />
    </Section>
  );
}
