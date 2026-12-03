import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Divider } from "@astryxdesign/core/Divider";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import {
  HStack,
  Layout,
  LayoutContent,
  LayoutFooter,
  LayoutPanel,
  StackItem,
  VStack,
} from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import { List, ListItem } from "@astryxdesign/core/List";
import { NumberInput } from "@astryxdesign/core/NumberInput";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useToast } from "@astryxdesign/core/Toast";
import { Toolbar } from "@astryxdesign/core/Toolbar";
import { useAnnounce, useMediaQuery } from "@astryxdesign/core/hooks";
import {
  AdjustmentsHorizontalIcon,
  ArrowLeftIcon,
  ChevronRightIcon,
  ServerStackIcon,
} from "@heroicons/react/24/outline";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";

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
import type { BoundsField } from "./validation-bounds.ts";
import { boundsError, boundsText } from "./validation-bounds.ts";

interface ConfigEditorProps {
  /** The authoritative document from the snapshot; `updatedAt` 0 is the default. */
  config: PoolConfig;
}

type Feedback = { tone: "error"; message: string } | null;

const SECTIONS = [
  { label: "Inventory", icon: ServerStackIcon },
  { label: "Defaults", icon: AdjustmentsHorizontalIcon },
] as const;

type SectionLabel = (typeof SECTIONS)[number]["label"];

/**
 * The inventory and start defaults, edited as one complete replacement.
 *
 * The frame, section navigator, edit-in-place rows and footer toolbar come
 * from the shipped settings-panels template. Nothing here is optimistic: a
 * save only reports success, while the slots and values on screen keep coming
 * from `snapshot.config` and change on the next broadcast. That is also what
 * makes a second open cockpit follow edits made in this one.
 */
export function ConfigEditor({ config }: ConfigEditorProps) {
  const showToast = useToast();
  const announce = useAnnounce();
  const isNarrow = useMediaQuery("(max-width: 768px)");

  const [mobileView, setMobileView] = useState<"nav" | "detail">("nav");
  const [activeSection, setActiveSection] = useState<SectionLabel>("Inventory");
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [draft, setDraft] = useState<DefaultsDraft>(() => defaultsDraft(config));
  const [slotName, setSlotName] = useState("");
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [isSaving, setIsSaving] = useState(false);

  // A new stored config replaces the draft, including one saved by another
  // open cockpit. An unchanged snapshot leaves unsaved typing alone.
  const configKey = `${config.updatedAt}|${JSON.stringify(config.slots)}|${JSON.stringify(
    config.defaults,
  )}`;
  useEffect(() => {
    setDraft(defaultsDraft(config));
    setFeedback(null);
  }, [configKey]);

  function selectSection(section: SectionLabel) {
    setActiveSection(section);
    setMobileView("detail");
  }

  function updateDraft(patch: Partial<DefaultsDraft>) {
    setDraft(current => ({ ...current, ...patch }));
  }

  function fieldStatus(field: BoundsField) {
    const message = boundsError("defaults", {
      [field]: draft[field],
    } as Partial<Record<BoundsField, number | null>>);
    return message === null ? undefined : { type: "error" as const, message };
  }

  const isDirty = JSON.stringify(draft) !== JSON.stringify(defaultsDraft(config));

  async function persist(write: ConfigWrite): Promise<boolean> {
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

    return true;
  }

  async function handleSave() {
    const invalid = defaultsError(draft);
    if (invalid !== null) {
      setFeedback({ tone: "error", message: invalid });
      announce(invalid, "assertive");
      return;
    }

    const saved = await persist(configWrite(config, draft));
    if (!saved) return;

    setExpandedRow(null);
    showToast({
      body: "Configuration saved",
      uniqueID: "config-save",
      renderContent: ({ body }) => (
        <Text data-testid="config-saved">{body}</Text>
      ),
    });
  }

  function handleCancel() {
    setDraft(defaultsDraft(config));
    setExpandedRow(null);
    setFeedback(null);
  }

  async function handleAdd() {
    const change = addSlot(config, draft, slotName);
    if (!change.ok) {
      setFeedback({ tone: "error", message: change.message });
      announce(change.message, "assertive");
      return;
    }

    const name = slotName.trim();
    const saved = await persist(change.write);
    if (!saved) return;

    setSlotName("");
    showToast({
      body: `Slot ${name} saved. It appears as waiting for supervisor.`,
      uniqueID: `config-add-${name}`,
    });
  }

  async function handleRemove() {
    if (removeTarget === null) return;
    const slot = removeTarget;
    const saved = await persist(removeSlot(config, draft, slot));
    if (!saved) return;

    setRemoveTarget(null);
    showToast({
      body: `${slot} removed. It stays stopped until you add it back.`,
      uniqueID: `config-remove-${slot}`,
    });
  }

  const navList = (
    <VStack gap={4} paddingBlock={4} paddingInline={3}>
      <Heading level={2} accessibilityLevel={1}>
        Configuration
      </Heading>
      <List density="spacious">
        {SECTIONS.map(section => (
          <ListItem
            key={section.label}
            label={section.label}
            startContent={<Icon icon={section.icon} />}
            endContent={
              isNarrow ? <Icon icon={ChevronRightIcon} size="sm" color="secondary" /> : undefined
            }
            isSelected={!isNarrow && activeSection === section.label}
            aria-current={!isNarrow && activeSection === section.label ? "page" : undefined}
            onClick={() => selectSection(section.label)}
          />
        ))}
      </List>
      <Divider />
    </VStack>
  );

  const errorBanner = feedback === null ? null : (
    <Banner
      status="error"
      title={feedback.message}
      container="card"
      data-testid="config-error"
    />
  );

  const inventoryPanel = (
    <VStack gap={6}>
      {!isNarrow && <Heading level={2}>Inventory</Heading>}
      <VStack gap={4}>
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
        {errorBanner}
      </VStack>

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
  );

  const defaultsPanel = (
    <VStack gap={6}>
      {!isNarrow && <Heading level={2}>Defaults</Heading>}
      <VStack gap={4}>
        <Text type="supporting" color="secondary">
          Every start and supervisor fill uses these values unless the start
          popover overrides them.
        </Text>
        {errorBanner}
        <VStack gap={0}>
          <SettingsRow
            label="Country"
            testId="config-default-country"
            value={draft.country === "" ? "—" : draft.country}
            isExpanded={expandedRow === "country"}
            onEdit={() => setExpandedRow("country")}>
            <TextInput
              label="Country"
              value={draft.country}
              onChange={country => updateDraft({ country })}
              description='ISO-2 code, or "any".'
              isRequired
              data-testid="config-default-country"
            />
          </SettingsRow>

          <SettingsRow
            label="Roots"
            testId="config-default-roots"
            value={draft.roots === null ? "—" : String(draft.roots)}
            isExpanded={expandedRow === "roots"}
            onEdit={() => setExpandedRow("roots")}>
            <NumberInput
              label="Roots"
              value={draft.roots}
              onChange={roots => updateDraft({ roots })}
              description={boundsText("roots")}
              status={fieldStatus("roots")}
              isIntegerOnly
              isRequired
              data-testid="config-default-roots"
            />
          </SettingsRow>

          <SettingsRow
            label="Branch"
            testId="config-default-branch"
            value={draft.branch === null ? "—" : String(draft.branch)}
            isExpanded={expandedRow === "branch"}
            onEdit={() => setExpandedRow("branch")}>
            <NumberInput
              label="Branch"
              value={draft.branch}
              onChange={branch => updateDraft({ branch })}
              description={boundsText("branch")}
              status={fieldStatus("branch")}
              isIntegerOnly
              isRequired
              data-testid="config-default-branch"
            />
          </SettingsRow>

          <SettingsRow
            label="Hold minutes"
            testId="config-default-hold-minutes"
            value={draft.holdMinutes === null ? "—" : String(draft.holdMinutes)}
            isExpanded={expandedRow === "holdMinutes"}
            onEdit={() => setExpandedRow("holdMinutes")}>
            <NumberInput
              label="Hold minutes"
              value={draft.holdMinutes}
              onChange={holdMinutes => updateDraft({ holdMinutes })}
              description={boundsText("holdMinutes")}
              status={fieldStatus("holdMinutes")}
              units="min"
              isIntegerOnly
              isRequired
              data-testid="config-default-hold-minutes"
            />
          </SettingsRow>

          <SettingsRow
            label="Max cycles"
            testId="config-default-max-cycles"
            value={draft.maxCycles === null ? "—" : String(draft.maxCycles)}
            isExpanded={expandedRow === "maxCycles"}
            onEdit={() => setExpandedRow("maxCycles")}>
            <NumberInput
              label="Max cycles"
              value={draft.maxCycles}
              onChange={maxCycles => updateDraft({ maxCycles })}
              description={boundsText("maxCycles")}
              status={fieldStatus("maxCycles")}
              isIntegerOnly
              isRequired
              data-testid="config-default-max-cycles"
            />
          </SettingsRow>
        </VStack>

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
    </VStack>
  );

  const footer = (
    <LayoutFooter hasDivider>
      <HStack gap={2} hAlign="end">
        <Button
          label="Cancel"
          variant="ghost"
          isDisabled={!isDirty && expandedRow === null}
          onClick={handleCancel}
        />
        <Button
          label="Save config"
          variant="primary"
          isDisabled={!isDirty}
          isLoading={isSaving}
          onClick={() => void handleSave()}
          data-testid="config-save"
        />
      </HStack>
    </LayoutFooter>
  );

  if (isNarrow && mobileView === "nav") {
    return (
      <>
        <Layout
          height="fill"
          content={
            <LayoutContent padding={2}>
              {navList}
            </LayoutContent>
          }
        />
        {renderRemoveDialog()}
      </>
    );
  }

  return (
    <>
      <Layout
        height="fill"
        start={
          isNarrow ? undefined : (
            <LayoutPanel hasDivider padding={0} label="Configuration sections">
              {navList}
            </LayoutPanel>
          )
        }
        footer={footer}
        content={
          <LayoutContent padding={4}>
            <VStack gap={0}>
              {isNarrow && (
                <Toolbar
                  label={`Back to Configuration — ${activeSection}`}
                  gap={2}
                  startContent={
                    <>
                      <Button
                        label="Back to Configuration"
                        variant="ghost"
                        size="sm"
                        isIconOnly
                        icon={<Icon icon={ArrowLeftIcon} size="sm" />}
                        onClick={() => setMobileView("nav")}
                      />
                      <Heading level={2} accessibilityLevel={1}>
                        {activeSection}
                      </Heading>
                    </>
                  }
                />
              )}
              {activeSection === "Inventory" && inventoryPanel}
              {activeSection === "Defaults" && defaultsPanel}
            </VStack>
          </LayoutContent>
        }
      />
      {renderRemoveDialog()}
    </>
  );

  function renderRemoveDialog() {
    return removeTarget === null ? null : (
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
    );
  }
}

/** One row in the defaults panel: value first, field editor while expanded. */
function SettingsRow({
  label,
  testId,
  value,
  isExpanded,
  onEdit,
  children,
}: {
  label: string;
  testId: string;
  value: string;
  isExpanded: boolean;
  onEdit: () => void;
  children: ReactNode;
}) {
  return (
    <>
      {isExpanded ? (
        <VStack gap={4} paddingBlock={4}>
          <Text type="body" weight="semibold" display="block">
            {label}
          </Text>
          {children}
        </VStack>
      ) : (
        <HStack hAlign="between" vAlign="start" paddingBlock={4}>
          <StackItem size="fill">
            <VStack gap={0}>
              <Text type="body" weight="semibold" display="block">
                {label}
              </Text>
              <Text type="supporting" color="secondary" display="block">
                {value}
              </Text>
            </VStack>
          </StackItem>
          <Link
            href="#"
            data-testid={`${testId}-edit`}
            onClick={(event: MouseEvent) => {
              event.preventDefault();
              onEdit();
            }}>
            Edit
          </Link>
        </HStack>
      )}
      <Divider />
    </>
  );
}
