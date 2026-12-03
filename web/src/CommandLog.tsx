import { EmptyState } from "@astryxdesign/core/EmptyState";

/** Placeholder panel; the command log arrives in its own ticket. */
export function CommandLog() {
  return (
    <EmptyState
      isCompact
      title="Commands arrive next"
      description="Delivered and acked commands will be listed here."
    />
  );
}
