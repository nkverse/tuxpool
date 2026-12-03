import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { List, ListItem } from "@astryxdesign/core/List";
import { NumberInput } from "@astryxdesign/core/NumberInput";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useAnnounce } from "@astryxdesign/core/hooks";
import type { FormEvent } from "react";
import { useEffect, useState } from "react";

import { saveConfig } from "./config-api.ts";
import type { ConfigWrite, DefaultsDraft } from "./config-editor-model.ts";
import {
  MAX_SLOTS,
  addSlot,
  configWrite,
  defaultsDraft,
  defaultsError,
  removeSlot,
} from "./config-editor-model.ts";
import type { PoolConfig } from "./protocol.ts";
import { boundsText } from "./validation-bounds.ts";

interface ConfigEditorProps {
  /** The authoritative document from the snapshot; `updatedAt` 0 is the default. */
  config: PoolConfig;
}

type Feedback =
  | { tone: "error"; message: string }
  | { tone: "saved"; message: string };

/**
 * The inventory and start defaults, edited as one complete replacement.
 *
 * Nothing here is optimistic: a save only clears the form and reports success,
 * while the slots and values on screen keep coming from `snapshot.config` and
 * change on the next broadcast. That is also what makes a second open cockpit
 * follow edits made in this one.
 */
export function ConfigEditor({ config }: ConfigEditorProps) {
  const [draft, setDraft] = useState<DefaultsDraft>(() => defaultsDraft(config));
  const [slotName, setSlotName] = useState("");
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const announce = useAnnounce();

  // A new stored config replaces the draft, including one saved by another
  // open cockpit. An unchanged snapshot leaves unsaved typing alone.
  const configKey = `${config.updatedAt}|${JSON.stringify(config.slots)}|${JSON.stringify(
    config.defaults,
  )}`;
  useEffect(() => {
    setDraft(defaultsDraft(config));
    setFeedback(null);
  }, [configKey]);

  function updateDraft(patch: Partial<DefaultsDraft>) {
    setDraft(current => ({ ...current, ...patch }));
  }

  async function persist(write: ConfigWrite, saved: string): Promise<boolean> {
    if (isSaving) return false;
    setIsSaving(true);
    setFeedback(null);

    const result = await saveConfig(write);
    setIsSaving(false);

    if (!result.ok) {
      setFeedback({ tone: "error", message: result.error });
      announce(result.error, "assertive");
      return false;
    }

    setFeedback({ tone: "saved", message: saved });
    announce(saved);
    return true;
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const invalid = defaultsError(draft);
    if (invalid !== null) {
      setFeedback({ tone: "error", message: invalid });
      announce(invalid, "assertive");
      return;
    }
    await persist(configWrite(config, draft), "Config saved.");
  }

  async function handleAdd() {
    const change = addSlot(config, draft, slotName);
    if (!change.ok) {
      setFeedback({ tone: "error", message: change.message });
      announce(change.message, "assertive");
      return;
    }

    const name = slotName.trim();
    const saved = await persist(
      change.write,
      `Slot ${name} saved. It appears as waiting for supervisor.`,
    );
    if (saved) setSlotName("");
  }

  async function handleRemove() {
    if (removeTarget === null) return;
    const slot = removeTarget;
    const saved = await persist(
      removeSlot(config, draft, slot),
      `${slot} removed. It stays stopped until you add it back.`,
    );
    if (saved) setRemoveTarget(null);
  }

  return (
    <VStack gap={6} maxWidth={720}>
      <VStack gap={2}>
        <Heading level={3}>Slot inventory</Heading>
        <Text type="supporting" color="secondary">
          The supervisor fills exactly these slots. Adding one spends no change;
          it waits for the next supervisor cycle, or use Start now.
        </Text>

        <HStack gap={2} vAlign="end" wrap="wrap">
          <TextInput
            label="New slot name"
            value={slotName}
            onChange={setSlotName}
            description="Lowercase, for example slot-10."
            placeholder="slot-10"
            onEnter={() => void handleAdd()}
            data-testid="config-slot-input"
          />
          <Button
            label="Add slot"
            variant="secondary"
            isLoading={isSaving}
            onClick={() => void handleAdd()}
            data-testid="config-add-slot"
          />
        </HStack>

        {feedback?.tone === "error" && (
          <Banner
            status="error"
            title={feedback.message}
            container="card"
            data-testid="config-error"
          />
        )}
        {feedback?.tone === "saved" && (
          <Text type="supporting" data-testid="config-saved">
            {feedback.message}
          </Text>
        )}

        {config.slots.length === 0 ? (
          <EmptyState
            isCompact
            title="No slots configured"
            description="Add a slot above so the supervisor knows what to fill."
          />
        ) : (
          <List
            density="compact"
            hasDividers
            edge="padded"
            header={
              <Text type="label" color="secondary">
                {`Current slots (${config.slots.length} of ${MAX_SLOTS})`}
              </Text>
            }>
            {config.slots.map(slot => (
              <ListItem
                key={slot}
                itemKey={slot}
                label={
                  <Text weight="semibold" hasTabularNumbers>
                    {slot}
                  </Text>
                }
                endContent={
                  <Button
                    label="Remove"
                    aria-label={`Remove ${slot}`}
                    size="sm"
                    variant="ghost"
                    isDisabled={isSaving}
                    onClick={() => setRemoveTarget(slot)}
                    data-testid={`config-remove-${slot}`}
                  />
                }
              />
            ))}
          </List>
        )}
      </VStack>

      <VStack gap={2}>
        <Heading level={3}>Start defaults</Heading>
        <Text type="supporting" color="secondary">
          Every start and supervisor fill uses these values unless the start
          popover overrides them.
        </Text>

        <form onSubmit={event => void handleSave(event)}>
          <VStack gap={3}>
            <TextInput
              label="Country"
              value={draft.country}
              onChange={country => updateDraft({ country })}
              description='ISO-2 code, or "any".'
              isRequired
              data-testid="config-default-country"
            />

            <HStack gap={3} wrap="wrap">
              <NumberInput
                label="Roots"
                value={draft.roots}
                onChange={roots => updateDraft({ roots })}
                description={boundsText("roots")}
                isIntegerOnly
                isRequired
                data-testid="config-default-roots"
              />
              <NumberInput
                label="Branch"
                value={draft.branch}
                onChange={branch => updateDraft({ branch })}
                description={boundsText("branch")}
                isIntegerOnly
                isRequired
                data-testid="config-default-branch"
              />
              <NumberInput
                label="Hold minutes"
                value={draft.holdMinutes}
                onChange={holdMinutes => updateDraft({ holdMinutes })}
                description={boundsText("holdMinutes")}
                units="min"
                isIntegerOnly
                isRequired
                data-testid="config-default-hold-minutes"
              />
              <NumberInput
                label="Max cycles"
                value={draft.maxCycles}
                onChange={maxCycles => updateDraft({ maxCycles })}
                description={boundsText("maxCycles")}
                isIntegerOnly
                isRequired
                data-testid="config-default-max-cycles"
              />
            </HStack>

            <HStack gap={2} hAlign="end">
              <Button
                label="Save config"
                type="submit"
                variant="primary"
                isLoading={isSaving}
                data-testid="config-save"
              />
            </HStack>
          </VStack>
        </form>

        {config.updatedAt === 0 ? (
          <Text type="supporting" color="secondary" data-testid="config-updated-at">
            Not saved yet; showing the built-in defaults.
          </Text>
        ) : (
          <Text type="supporting" color="secondary" data-testid="config-updated-at">
            {`Last saved ${new Date(config.updatedAt).toLocaleString()}.`}
          </Text>
        )}
      </VStack>

      {removeTarget !== null && (
        <AlertDialog
          isOpen
          onOpenChange={next => {
            if (!next) setRemoveTarget(null);
          }}
          title={`Remove ${removeTarget}?`}
          description="The slot leaves the inventory and stays stopped across supervisor cycles. A connected runner is stopped now. Add it back and start it to bring it up again."
          actionLabel="Remove slot"
          actionVariant="destructive"
          isActionLoading={isSaving}
          onAction={() => void handleRemove()}
          data-testid="confirm-remove-slot"
        />
      )}
    </VStack>
  );
}
