// Copyright (c) Meta Platforms, Inc. and affiliates.

import { Section } from "@astryxdesign/core/Section";

import { ConfigEditor } from "./ConfigEditor";
import type { PoolSnapshot } from "./protocol";

export function ConfigDestination({ snapshot }: { snapshot: PoolSnapshot }) {
  return (
    <Section
      role="tabpanel"
      id="panel-config"
      aria-labelledby="tab-config"
      padding={0}
      variant="transparent"
      dividers={["top"]}>
      <ConfigEditor config={snapshot.config} />
    </Section>
  );
}
