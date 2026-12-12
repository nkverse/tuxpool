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
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { saveConfig } from "./config-api.ts";
import type {
  ConfigWrite,
  DefaultsDraft,
  SpawnCapField,
} from "./config-editor-model.ts";
import {
  MAX_SLOTS,
  addSlot,
  configWrite,
  defaultsDraft,
  defaultsError,
  removeSlot,
  spawnCapBoundsText,
  spawnCapFieldError,
} from "./config-editor-model.ts";
import type { PoolConfig } from "@tuxpool/protocol";
import { requestErrorText } from "./request-model.ts";
import { useRequest, type RequestController } from "./use-request.ts";
import type { BoundsField } from "./validation-bounds.ts";
import { boundsError, boundsText } from "./validation-bounds.ts";

interface ConfigEditorProps {
  /** The authoritative document from the snapshot; `updatedAt` 0 is the default. */
  config: PoolConfig;
}

const SECTIONS = [
  { label: "Inventory", icon: ServerStackIcon },
  { label: "Defaults", icon: AdjustmentsHorizontalIcon },
] as const;

type SectionLabel = (typeof SECTIONS)[number]["label"];

/** The four numeric defaults rendered from the shared bounds. */
const DEFAULT_BOUND_FIELDS: ReadonlyArray<{
  field: BoundsField;
  label: string;
  testId: string;
  units?: string;
}> = [
  { field: "roots", label: "Roots", testId: "config-default-roots" },
  { field: "branch", label: "Branch", testId: "config-default-branch" },
  {
    field: "holdMinutes",
    label: "Hold minutes",
    testId: "config-default-hold-minutes",
    units: "min",
  },
  { field: "maxCycles", label: "Max cycles", testId: "config-default-max-cycles" },
];

/** The spawn-policy caps rendered below the start defaults. */
const SPAWN_CAP_ROWS: ReadonlyArray<{
  field: SpawnCapField;
  label: string;
  testId: string;
  units?: string;
}> = [
  {
    field: "maxConcurrentRunners",
    label: "Max concurrent runners",
    testId: "config-default-max-concurrent-runners",
  },
  {
    field: "runnerMinutesCeilingMinutes",
    label: "Runner-minutes ceiling",
    testId: "config-default-runner-minutes-ceiling",
    units: "min",
  },
  {
    field: "runnerMinutesReserveMinutes",
    label: "Runner-minutes reserve",
    testId: "config-default-runner-minutes-reserve",
    units: "min",
  },
  { field: "refillBudget", label: "Refill budget", testId: "config-default-refill-budget" },
];

/**
 * The inventory and start defaults, edited as one complete replacement.
 *
 * The frame, section navigator and edit-in-place rows come from the shipped
 * settings-panels template: each row saves itself, so there is no page-level
 * footer. Nothing here is optimistic: a save only reports success, while the
 * slots and values on screen keep coming from `snapshot.config` and change on
 * the next broadcast. That is also what makes a second open cockpit follow
 * edits made in this one.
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
  const [validationError, setValidationError] = useState<string | null>(null);
  const addRequest = useRequest();
  const saveRequest = useRequest();
  const removeRequest = useRequest();
  const dirty = useRef(false);

  // A new stored config replaces the draft only when the operator has not typed
  // into it. An unchanged snapshot leaves unsaved typing alone.
  const configKey = `${config.updatedAt}|${JSON.stringify(config.slots)}|${JSON.stringify(
    config.defaults,
  )}`;
  useEffect(() => {
    if (dirty.current) return;
    setDraft(defaultsDraft(config));
    setValidationError(null);
  }, [configKey]);

  function selectSection(section: SectionLabel) {
    setActiveSection(section);
    setMobileView("detail");
  }

  function updateDraft(patch: Partial<DefaultsDraft>) {
    dirty.current = true;
    setDraft(current => ({ ...current, ...patch }));
  }

  function fieldStatus(field: BoundsField) {
    const message = boundsError("defaults", { [field]: draft[field] });
    return message === null ? undefined : { type: "error" as const, message };
  }

  function updateDefault(field: BoundsField, value: number | null) {
    dirty.current = true;
    setDraft(current => ({ ...current, [field]: value }));
  }

  function capFieldStatus(field: SpawnCapField) {
    const message = spawnCapFieldError(field, draft[field]);
    return message === null ? undefined : { type: "error" as const, message };
  }

  function updateCap(field: SpawnCapField, value: number | null) {
    dirty.current = true;
    setDraft(current => ({ ...current, [field]: value }));
  }

  async function persist(request: RequestController, write: ConfigWrite): Promise<boolean> {
    if (request.isPending) return false;
    setValidationError(null);

    const outcome = await request.submit({
      awaitsSnapshot: false,
      run: async () => {
        const result = await saveConfig(write);
        return result.ok
          ? { ok: true }
          : { ok: false, reason: result.error };
      },
    });

    if (outcome.status === "accepted") {
      dirty.current = false;
      return true;
    }
    const reason =
      outcome.status === "rejected"
        ? outcome.reason
        : "The pool did not answer the save; try again.";
    announce(reason, "assertive");
    return false;
  }

  async function handleSave() {
    const invalid = defaultsError(draft);
    if (invalid !== null) {
      setValidationError(invalid);
      announce(invalid, "assertive");
      return;
    }

    const saved = await persist(saveRequest, configWrite(config, draft));
    if (!saved) return;

    setExpandedRow(null);
    showToast({
      body: "Configuration saved",
      uniqueID: "config-row-save",
      renderContent: ({ body }) => (
        <Text data-testid="config-saved">{body}</Text>
      ),
    });
  }

  function handleCancel() {
    dirty.current = false;
    setDraft(defaultsDraft(config));
    setExpandedRow(null);
    setValidationError(null);
  }

  async function handleAdd() {
    const change = addSlot(config, draft, slotName);
    if (!change.ok) {
      setValidationError(change.message);
      announce(change.message, "assertive");
      return;
    }

    const name = slotName.trim();
    const saved = await persist(addRequest, change.write);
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
    const saved = await persist(removeRequest, removeSlot(config, draft, slot));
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

  function errorBanner(message: string | null) {
    return message === null ? null : (
      <Banner
        status="error"
        title={message}
        container="card"
        data-testid="config-error"
      />
    );
  }

  const inventoryPanel = (
    <VStack gap={6}>
      {!isNarrow && <Heading level={2}>Inventory</Heading>}
      <VStack gap={4}>
        <Text type="supporting" color="secondary">
          The supervisor fills exactly these slots. Adding one spends no change;
          it waits for the next supervisor cycle, or start it now.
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
            label={addRequest.isPending ? "Adding…" : "Add slot"}
            variant="secondary"
            isLoading={addRequest.isPending}
            onClick={() => void handleAdd()}
            data-testid="config-add-slot"
          />
        </HStack>
        {errorBanner(
          validationError ??
            requestErrorText(addRequest.state) ??
            requestErrorText(removeRequest.state),
        )}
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
          {config.slots.map(slot => {
            const isRemoving = removeRequest.isPending && removeTarget === slot;
            return (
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
                    label={isRemoving ? "Removing…" : "Remove"}
                    aria-label={`Remove ${slot}`}
                    size="sm"
                    variant="ghost"
                    isDisabled={removeRequest.isPending}
                    isLoading={isRemoving}
                    onClick={() => {
                      removeRequest.reset();
                      setRemoveTarget(slot);
                    }}
                    data-testid={`config-remove-${slot}`}
                  />
                }
              />
            );
          })}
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
        {errorBanner(validationError ?? requestErrorText(saveRequest.state))}
        <VStack gap={0}>
          <SettingsRow
            label="Country"
            editTestId="config-default-country"
            value={draft.country === "" ? "—" : draft.country}
            isExpanded={expandedRow === "country"}
            onEdit={() => setExpandedRow("country")}
            onSave={() => void handleSave()}
            onCancel={handleCancel}
            isSaving={saveRequest.isPending}>
            <TextInput
              label="Country"
              value={draft.country}
              onChange={country => updateDraft({ country })}
              description='ISO-2 code, or "any".'
              isRequired
              data-testid="config-default-country"
            />
          </SettingsRow>

          {DEFAULT_BOUND_FIELDS.map(({ field, label, testId, units }) => (
            <SettingsRow
              key={field}
              label={label}
              editTestId={testId}
              value={draft[field] === null ? "—" : String(draft[field])}
              isExpanded={expandedRow === field}
              onEdit={() => setExpandedRow(field)}
              onSave={() => void handleSave()}
              onCancel={handleCancel}
              isSaving={saveRequest.isPending}>
              <NumberInput
                label={label}
                value={draft[field]}
                onChange={value => updateDefault(field, value)}
                description={boundsText(field)}
                status={fieldStatus(field)}
                units={units}
                isIntegerOnly
                isRequired
                data-testid={testId}
              />
            </SettingsRow>
          ))}

          {SPAWN_CAP_ROWS.map(({ field, label, testId, units }) => (
            <SettingsRow
              key={field}
              label={label}
              editTestId={testId}
              value={draft[field] === null ? "—" : String(draft[field])}
              isExpanded={expandedRow === field}
              onEdit={() => setExpandedRow(field)}
              onSave={() => void handleSave()}
              onCancel={handleCancel}
              isSaving={saveRequest.isPending}>
              <NumberInput
                label={label}
                value={draft[field]}
                onChange={value => updateCap(field, value)}
                description={
                  field === "maxConcurrentRunners"
                    ? `${spawnCapBoundsText(field)} (hard maximum)`
                    : spawnCapBoundsText(field)
                }
                status={capFieldStatus(field)}
                units={units}
                isIntegerOnly
                isRequired
                data-testid={testId}
              />
            </SettingsRow>
          ))}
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

  if (isNarrow && mobileView === "nav") {
    return (
      <>
        <Layout
          height="fill"
          content={
            <LayoutContent role="main" padding={2}>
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
        contentWidth={1200}
        start={
          isNarrow ? undefined : (
            <LayoutPanel
              hasDivider
              padding={0}
              width={220}
              label="Configuration sections">
              {navList}
            </LayoutPanel>
          )
        }
        content={
          <LayoutContent role="main" padding={4}>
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
          if (!next) {
            setRemoveTarget(null);
            removeRequest.reset();
          }
        }}
        title={`Remove ${removeTarget}?`}
        description={
          requestErrorText(removeRequest.state) ??
          "The slot leaves the inventory and stays stopped across supervisor cycles. A connected runner is stopped now. Add it back and start it to bring it up again."
        }
        actionLabel="Remove slot"
        actionVariant="destructive"
        isActionLoading={removeRequest.isPending}
        onAction={() => void handleRemove()}
        data-testid="confirm-remove-slot"
      />
    );
  }
}

/** One row in the defaults panel: value first, field editor while expanded. */
function SettingsRow({
  label,
  editTestId,
  value,
  isExpanded,
  onEdit,
  onSave,
  onCancel,
  isSaving,
  children,
}: {
  label: string;
  editTestId: string;
  value: string;
  isExpanded: boolean;
  onEdit: () => void;
  onSave: () => void;
  onCancel: () => void;
  isSaving: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {isExpanded ? (
        <VStack gap={4} paddingBlock={4}>
          {children}
          <HStack gap={2}>
            <Button
              label="Save"
              variant="primary"
              isLoading={isSaving}
              onClick={onSave}
              data-testid={`${editTestId}-save`}
            />
            <Button
              label="Cancel"
              variant="ghost"
              isDisabled={isSaving}
              onClick={onCancel}
              data-testid={`${editTestId}-cancel`}
            />
          </HStack>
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
            data-testid={`${editTestId}-edit`}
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
