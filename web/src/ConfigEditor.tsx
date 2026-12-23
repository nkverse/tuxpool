import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Divider } from "@astryxdesign/core/Divider";
import { EmptyState } from "@astryxdesign/core/EmptyState";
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
import { Switch } from "@astryxdesign/core/Switch";
import { Heading, Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useToast } from "@astryxdesign/core/Toast";
import { Toolbar } from "@astryxdesign/core/Toolbar";
import { useAnnounce, useMediaQuery } from "@astryxdesign/core/hooks";
import { rtlStyles } from "@astryxdesign/core/utils";
import {
  AdjustmentsHorizontalIcon,
  ArrowLeftIcon,
  ChevronRightIcon,
  ServerStackIcon,
  ShieldCheckIcon,
} from "@heroicons/react/24/outline";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { saveConfig } from "./config-api.ts";
import type {
  ConfigWrite,
  DefaultsDraft,
  ProxyField,
  ProxySettingsDraft,
  SpawnCapField,
} from "./config-editor-model.ts";
import {
  MAX_SLOTS,
  PROXY_FIELD_BOUNDS,
  addSlot,
  configWrite,
  defaultsDraft,
  defaultsError,
  proxyBoundsText,
  proxyFieldError,
  proxySettingsDraft,
  proxySettingsError,
  removeSlot,
  removeSlotConfirmation,
  removeSlotToast,
  spawnCapBoundsText,
  spawnCapFieldError,
} from "./config-editor-model.ts";
import type { PoolConfig, ProxyHealthSummary } from "@tuxpool/protocol";
import { REQUEST_TIMED_OUT_REASON, requestErrorText } from "./request-model.ts";
import { CONFIG_NARROW_QUERY } from "./table-view.ts";
import { useRequest, type RequestController } from "./use-request.ts";
import type { BoundsField } from "./validation-bounds.ts";
import { FIELD_BOUNDS, boundsError, boundsText } from "./validation-bounds.ts";

interface ConfigEditorProps {
  /** The authoritative document from the snapshot; `updatedAt` 0 is the default. */
  config: PoolConfig;
  /** Credential-free proxy health summary from the same snapshot. */
  proxyHealth: ProxyHealthSummary;
}

const SECTIONS = [
  { label: "Inventory", icon: ServerStackIcon },
  { label: "Defaults", icon: AdjustmentsHorizontalIcon },
  { label: "Proxy health", icon: ShieldCheckIcon },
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
const PROXY_HEALTH_ROWS: ReadonlyArray<{
  field: ProxyField;
  label: string;
  testId: string;
  units?: string;
}> = [
  {
    field: "knownGoodTtlMs",
    label: "Known-good TTL",
    testId: "config-proxy-known-good-ttl-ms",
    units: "ms",
  },
  {
    field: "hardCooldownMs",
    label: "Hard cooldown",
    testId: "config-proxy-hard-cooldown-ms",
    units: "ms",
  },
  {
    field: "softCooldownMs",
    label: "Soft cooldown",
    testId: "config-proxy-soft-cooldown-ms",
    units: "ms",
  },
  {
    field: "runnerFailureCooldownMs",
    label: "Runner failure cooldown",
    testId: "config-proxy-runner-failure-cooldown-ms",
    units: "ms",
  },
  {
    field: "retentionMs",
    label: "Retention",
    testId: "config-proxy-retention-ms",
    units: "ms",
  },
  { field: "maxRecords", label: "Max records", testId: "config-proxy-max-records" },
];

const SPAWN_CAP_ROWS: ReadonlyArray<{
  field: SpawnCapField;
  label: string;
  testId: string;
  units?: string;
}> = [
  {
    field: "maxTotalSlots",
    label: "Max total slots",
    testId: "config-default-max-total-slots",
  },
  {
    field: "vpnTunnelCap",
    label: "VPN tunnel cap",
    testId: "config-default-vpn-tunnel-cap",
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

/** Whether a defaults field is one of the spawn-policy caps. */
function isSpawnCapField(
  field: "country" | BoundsField | SpawnCapField,
): field is SpawnCapField {
  return SPAWN_CAP_ROWS.some(row => row.field === field);
}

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
export function ConfigEditor({ config, proxyHealth }: ConfigEditorProps) {
  const showToast = useToast();
  const announce = useAnnounce();
  const isNarrow = useMediaQuery(CONFIG_NARROW_QUERY);

  const [mobileView, setMobileView] = useState<"nav" | "detail">("nav");
  const [activeSection, setActiveSection] = useState<SectionLabel>("Inventory");
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [draft, setDraft] = useState<DefaultsDraft>(() => defaultsDraft(config));
  const [proxyDraft, setProxyDraft] = useState<ProxySettingsDraft>(() => proxySettingsDraft(config));
  const [slotName, setSlotName] = useState("");
  const [slotError, setSlotError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<{
    section: SectionLabel;
    message: string;
  } | null>(null);
  const addRequest = useRequest();
  const saveRequest = useRequest();
  const removeRequest = useRequest();
  const dirty = useRef(false);

  // A new stored config replaces the draft only when the operator has not typed
  // into it. An unchanged snapshot leaves unsaved typing alone.
  const configKey = `${config.updatedAt}|${JSON.stringify(config.slots)}|${JSON.stringify(
    config.defaults,
  )}|${JSON.stringify(config.proxies ?? null)}`;
  useEffect(() => {
    if (dirty.current) return;
    setDraft(defaultsDraft(config));
    setProxyDraft(proxySettingsDraft(config));
    setValidationError(null);
  }, [configKey]);

  function selectSection(section: SectionLabel) {
    setActiveSection(section);
    setMobileView("detail");
    setValidationError(null);
    setSlotError(null);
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

  function proxyFieldStatus(field: ProxyField) {
    const message = proxyFieldError(field, proxyDraft[field]);
    return message === null ? undefined : { type: "error" as const, message };
  }

  function updateProxyField(field: ProxyField, value: number | null) {
    dirty.current = true;
    setProxyDraft(current => ({ ...current, [field]: value }));
  }

  async function persist(
    request: RequestController,
    write: ConfigWrite,
    options?: { announceRefusal?: boolean },
  ): Promise<{ saved: boolean; reason: string | null }> {
    if (request.isPending) return { saved: false, reason: null };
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
      return { saved: true, reason: null };
    }
    const reason =
      outcome.status === "rejected" ? outcome.reason : REQUEST_TIMED_OUT_REASON;
    if (options?.announceRefusal !== false) {
      announce(reason, "assertive");
    }
    return { saved: false, reason };
  }

  async function handleSave(
    field: "country" | "autoSpawnEnabled" | BoundsField | SpawnCapField,
  ) {
    const invalid =
      field === "country"
        ? null
        : field === "autoSpawnEnabled"
          ? typeof draft.autoSpawnEnabled === "boolean"
            ? null
            : "defaults.autoSpawnEnabled must be a boolean"
          : isSpawnCapField(field)
            ? spawnCapFieldError(field, draft[field])
            : boundsError("defaults", { [field]: draft[field] });
    if (invalid !== null) {
      setValidationError({ section: "Defaults", message: invalid });
      announce(invalid, "assertive");
      return;
    }

    const written = { ...defaultsDraft(config) };
    if (field === "country") {
      written.country = draft.country;
    } else if (field === "autoSpawnEnabled") {
      written.autoSpawnEnabled = draft.autoSpawnEnabled;
    } else {
      written[field] = draft[field];
    }
    const result = await persist(saveRequest, configWrite(config, written));
    if (!result.saved) return;

    dirty.current = JSON.stringify(draft) !== JSON.stringify(written);
    setExpandedRow(null);
    showToast({
      body: <Text data-testid="config-saved">Configuration saved</Text>,
      uniqueID: "config-row-save",
    });
  }

  async function handleSaveProxy(field: ProxyField) {
    const invalid = proxyFieldError(field, proxyDraft[field]);
    if (invalid !== null) {
      setValidationError({ section: "Proxy health", message: invalid });
      announce(invalid, "assertive");
      return;
    }
    const written = { ...proxySettingsDraft(config), [field]: proxyDraft[field] };
    if (proxySettingsError(written) !== null) return;
    const result = await persist(
      saveRequest,
      configWrite(config, defaultsDraft(config), written),
    );
    if (!result.saved) return;

    dirty.current = JSON.stringify(proxyDraft) !== JSON.stringify(written);
    setExpandedRow(null);
    showToast({
      body: <Text data-testid="config-saved">Configuration saved</Text>,
      uniqueID: "config-row-save",
    });
  }

  function handleCancel() {
    dirty.current = false;
    setDraft(defaultsDraft(config));
    setProxyDraft(proxySettingsDraft(config));
    setExpandedRow(null);
    setValidationError(null);
  }

  async function handleAdd() {
    setSlotError(null);
    // The add writes the stored defaults, so guard those before the round
    // trip with the same check a row Save runs. Typed values are clamped by
    // the NumberInputs, so this covers a server-offered stored draft that is
    // already out of range; the refusal names its defaults field and rides
    // the add field's error status instead of a backend reply.
    const invalidDefaults = defaultsError(defaultsDraft(config));
    if (invalidDefaults !== null) {
      setSlotError(invalidDefaults);
      announce(invalidDefaults, "assertive");
      return;
    }
    const change = addSlot(config, defaultsDraft(config), slotName);
    if (!change.ok) {
      setSlotError(change.message);
      announce(change.message, "assertive");
      return;
    }

    const name = slotName.trim();
    const result = await persist(addRequest, change.write);
    if (!result.saved) return;

    setSlotName("");
    setSlotError(null);
    showToast({
      body: `Slot ${name} saved. It appears as waiting for supervisor.`,
      uniqueID: `config-add-${name}`,
    });
  }

  async function handleRemove() {
    if (removeTarget === null) return;
    const slot = removeTarget;
    const result = await persist(
      removeRequest,
      removeSlot(config, defaultsDraft(config), slot),
      { announceRefusal: false },
    );
    if (!result.saved) {
      if (result.reason === null) return;
      // Close first, keeping the request state for the Inventory banner, so
      // the announcement lands in the exposed page region, not behind the modal.
      setRemoveTarget(null);
      announce(result.reason, "assertive");
      return;
    }

    setRemoveTarget(null);
    showToast({
      body: removeSlotToast(slot),
      uniqueID: `config-remove-${slot}`,
    });
  }

  const navList = (
    <VStack gap={4} paddingBlock={4} paddingInline={3}>
      <VStack paddingInlineStart={4}>
        <Heading level={2} accessibilityLevel={1}>
          Configuration
        </Heading>
      </VStack>
      <List density="spacious">
        {SECTIONS.map(section => (
          <ListItem
            key={section.label}
            label={section.label}
            startContent={<Icon icon={section.icon} />}
            endContent={
              isNarrow ? (
                <Icon
                  icon={ChevronRightIcon}
                  size="sm"
                  color="secondary"
                  xstyle={rtlStyles.mirror}
                />
              ) : undefined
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

  const slotInputStatus =
    slotError !== null
      ? { type: "error" as const, message: slotError }
      : addRequest.state.status === "rejected"
        ? { type: "error" as const }
        : undefined;

  const inventoryPanel = (
    <VStack gap={6}>
      {!isNarrow && <Heading level={2}>Inventory</Heading>}
      <VStack gap={4}>
        <Text type="supporting" color="secondary">
          The supervisor fills exactly these slots. Adding one spends no change;
          it waits for the next supervisor cycle, or start it now.
        </Text>
        <HStack gap={2} vAlign="end" wrap="wrap">
          <StackItem size="fill">
            <TextInput
              label="New slot name"
              value={slotName}
              onChange={value => {
                setSlotName(value);
                setSlotError(null);
              }}
              description="Lowercase, for example slot-10. Must match slot-[a-z0-9-]{1,24}."
              placeholder="slot-10"
              status={slotInputStatus}
              onEnter={() => void handleAdd()}
              data-testid="config-slot-input"
            />
          </StackItem>
          <Button
            label={addRequest.isPending ? "Adding…" : "Add slot"}
            variant="secondary"
            isLoading={addRequest.isPending}
            onClick={() => void handleAdd()}
            data-testid="config-add-slot"
          />
        </HStack>
        {errorBanner(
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
        <VStack gap={0}>
          <List
            density="compact"
            hasDividers
            edge="flush"
            header={
              <VStack gap={0}>
                <Heading level={3}>
                  {`Current slots (${config.slots.length} of ${MAX_SLOTS})`}
                </Heading>
                <Divider />
              </VStack>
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
          <Divider />
        </VStack>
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
        {errorBanner(
          (validationError?.section === "Defaults" ? validationError.message : null) ??
            requestErrorText(saveRequest.state),
        )}
        <VStack gap={0}>
          <SettingsRow
            label="Country"
            editTestId="config-default-country"
            value={draft.country === "" ? "—" : draft.country}
            isExpanded={expandedRow === "country"}
            onEdit={() => setExpandedRow("country")}
            onSave={() => void handleSave("country")}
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
              onSave={() => void handleSave(field)}
              onCancel={handleCancel}
              isSaving={saveRequest.isPending}>
              <NumberInput
                label={label}
                value={draft[field]}
                onChange={value => updateDefault(field, value)}
                description={boundsText(field)}
                status={fieldStatus(field)}
                min={FIELD_BOUNDS[field].min}
                max={FIELD_BOUNDS[field].max}
                units={units}
                isIntegerOnly
                isRequired
                data-testid={testId}
              />
            </SettingsRow>
          ))}

          <SettingsRow
            label="Auto-spawn enabled"
            editTestId="config-default-auto-spawn-enabled"
            value={draft.autoSpawnEnabled ? "On" : "Off"}
            isExpanded={expandedRow === "autoSpawnEnabled"}
            onEdit={() => setExpandedRow("autoSpawnEnabled")}
            onSave={() => void handleSave("autoSpawnEnabled")}
            onCancel={handleCancel}
            isSaving={saveRequest.isPending}>
            <Switch
              label="Auto-spawn enabled"
              value={draft.autoSpawnEnabled}
              onChange={checked => updateDraft({ autoSpawnEnabled: checked })}
              description="Create auto slots for VPN Gate capacity beyond declared slots."
              data-testid="config-default-auto-spawn-enabled"
            />
          </SettingsRow>

          {SPAWN_CAP_ROWS.map(({ field, label, testId, units }) => (
            <SettingsRow
              key={field}
              label={label}
              editTestId={testId}
              value={draft[field] === null ? "—" : String(draft[field])}
              isExpanded={expandedRow === field}
              onEdit={() => setExpandedRow(field)}
              onSave={() => void handleSave(field)}
              onCancel={handleCancel}
              isSaving={saveRequest.isPending}>
              <NumberInput
                label={label}
                value={draft[field]}
                onChange={value => updateCap(field, value)}
                description={spawnCapBoundsText(field)}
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

  const proxyHealthPanel = (
    <VStack gap={6} data-testid="config-proxy-health">
      {!isNarrow && <Heading level={2}>Proxy health</Heading>}
      <VStack gap={4}>
        <Text type="supporting" color="secondary">
          The Pool remembers credential-free proxy health, prioritizes known-good
          proxies, and cools down failing ones. Times are in milliseconds.
        </Text>
        {errorBanner(
          (validationError?.section === "Proxy health" ? validationError.message : null) ??
            requestErrorText(saveRequest.state),
        )}
        <VStack gap={0}>
          {PROXY_HEALTH_ROWS.map(({ field, label, testId, units }) => (
            <SettingsRow
              key={field}
              label={label}
              editTestId={testId}
              value={proxyDraft[field] === null ? "—" : String(proxyDraft[field])}
              isExpanded={expandedRow === field}
              onEdit={() => setExpandedRow(field)}
              onSave={() => void handleSaveProxy(field)}
              onCancel={handleCancel}
              isSaving={saveRequest.isPending}>
              <NumberInput
                label={label}
                value={proxyDraft[field]}
                onChange={value => updateProxyField(field, value)}
                description={proxyBoundsText(field)}
                status={proxyFieldStatus(field)}
                min={PROXY_FIELD_BOUNDS[field].min}
                max={PROXY_FIELD_BOUNDS[field].max}
                units={units}
                isIntegerOnly
                isRequired
                data-testid={testId}
              />
            </SettingsRow>
          ))}
        </VStack>
        <VStack gap={2} data-testid="config-proxy-health-summary">
          <Heading level={3}>Proxy health summary</Heading>
          <Text>
            {`Known-good: ${proxyHealth.counts.knownGood} · Cooling: ${proxyHealth.counts.cooling} · Total: ${proxyHealth.total}`}
          </Text>
          {proxyHealth.records.map(record => (
            <Text key={record.key} type="supporting" color="secondary">
              {`${record.key} · ${record.status}` +
                (record.cooldownUntil === null
                  ? ""
                  : ` · cooldown until ${new Date(record.cooldownUntil).toLocaleTimeString()}`)}
            </Text>
          ))}
        </VStack>
      </VStack>
    </VStack>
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
          removeSlotConfirmation(removeTarget)
        }
        actionLabel="Remove slot"
        actionVariant="destructive"
        isActionLoading={removeRequest.isPending}
        onAction={() => void handleRemove()}
        data-testid="confirm-remove-slot"
      />
    );
  }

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
              role="navigation"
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
                        icon={
                          <Icon icon={ArrowLeftIcon} size="sm" xstyle={rtlStyles.mirror} />
                        }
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
              {activeSection === "Proxy health" && proxyHealthPanel}
            </VStack>
          </LayoutContent>
        }
      />
      {renderRemoveDialog()}
    </>
  );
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
