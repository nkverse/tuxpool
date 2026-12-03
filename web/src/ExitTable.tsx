import { EmptyState } from "@astryxdesign/core/EmptyState";

/** Placeholder panel; the exit inventory arrives in its own ticket. */
export function ExitTable() {
  return (
    <EmptyState
      isCompact
      title="Exits arrive next"
      description="The exit inventory and its filters land in a later change."
    />
  );
}
