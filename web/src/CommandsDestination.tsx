// Copyright (c) Meta Platforms, Inc. and affiliates.

import { Section } from "@astryxdesign/core/Section";

import { CommandLog } from "./CommandLog";
import type { PoolSnapshot } from "./protocol";

export function CommandsDestination({ snapshot }: { snapshot: PoolSnapshot }) {
  return (
    <Section
      role="tabpanel"
      id="panel-commands"
      aria-labelledby="tab-commands"
      padding={0}
      variant="transparent"
      dividers={["top"]}>
      <CommandLog snapshot={snapshot} />
    </Section>
  );
}
