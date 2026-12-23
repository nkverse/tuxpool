import { HStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { Token } from "@astryxdesign/core/Token";
import type { ExitRecord } from "@tuxpool/protocol";

import { exitSourceDisplay } from "./exit-source-model.ts";

/**
 * The one read-only Exit source tag: the tuxler, p2p-residential or vpngate
 * label plus the P2P feed name as secondary text. Shared by the Exits table,
 * the Exits Inspector and the Slot Inspector.
 */
export function ExitSourceTag({
  exit,
  testId,
  feedTestId,
}: {
  exit: Pick<ExitRecord, "source" | "feed"> | { source?: unknown; feed?: unknown };
  testId: string;
  feedTestId?: string;
}) {
  const view = exitSourceDisplay(exit);
  return (
    <HStack gap={1} vAlign="center" wrap="wrap" data-testid={testId}>
      <Token
        label={view.label}
        size="sm"
        color={
          view.source === "p2p-residential"
            ? "blue"
            : view.source === "vpngate"
              ? "purple"
              : "gray"
        }
      />
      {view.secondary === null ? null : (
        <Text
          type="supporting"
          color="secondary"
          {...(feedTestId === undefined ? {} : { "data-testid": feedTestId })}>
          {view.secondary}
        </Text>
      )}
    </HStack>
  );
}
