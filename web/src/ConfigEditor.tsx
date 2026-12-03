import { EmptyState } from "@astryxdesign/core/EmptyState";

/** Placeholder panel; the config editor arrives in its own ticket. */
export function ConfigEditor() {
  return (
    <EmptyState
      isCompact
      title="Config editor arrives next"
      description="Slot inventory and start defaults will be edited here."
    />
  );
}
