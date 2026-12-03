import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { NumberInput } from "@astryxdesign/core/NumberInput";
import { Popover } from "@astryxdesign/core/Popover";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useAnnounce } from "@astryxdesign/core/hooks";
import { useEffect, useRef, useState } from "react";

import type { CommandRequest, CommandSendResult } from "./commands.ts";
import { sendCommand } from "./commands.ts";
import type { CommandRecord, PoolDefaults } from "./protocol.ts";
import {
  actionWord,
  commandStatusText,
  latestSlotCommand,
} from "./slot-controls-model.ts";
import type { ActionResult } from "./slot-controls-model.ts";
import { FIELD_BOUNDS, boundsText } from "./validation-bounds.ts";

export interface SlotCommandIntent {
  action: "start" | "stop" | "drain";
  /** A new key per request, so the same action can be armed twice. */
  key: number;
}

interface SlotControlsProps {
  slot: string;
  start: ActionResult;
  stop: ActionResult;
  drain: ActionResult;
  defaults: PoolDefaults;
  /** The snapshot's authoritative command log. */
  commands: CommandRecord[];
  /** A row shortcut opened the inspector with this action armed. */
  pendingIntent?: SlotCommandIntent | null;
  onIntentHandled?: () => void;
}

/**
 * Per-slot start, stop and drain. All POST over HTTP with the session cookie,
 * so a reconnecting feed never disables them; the response is shown as
 * returned and the snapshot later replaces it by command id.
 */
export function SlotControls({
  slot,
  start,
  stop,
  drain,
  defaults,
  commands,
  pendingIntent = null,
  onIntentHandled,
}: SlotControlsProps) {
  const [issued, setIssued] = useState<CommandRecord[]>([]);
  const [transportError, setTransportError] = useState<string | null>(null);
  const [isDraining, setIsDraining] = useState(false);
  const announce = useAnnounce();
  const announced = useRef(new Map<string, string>());
  const handledIntent = useRef<number | null>(null);

  const latest = latestSlotCommand(commands, issued, slot);

  // Announce only this tab's commands, and only when their reported status
  // actually changes: delivered first, then the snapshot's acked/failed.
  useEffect(() => {
    if (latest === null) return;
    if (!issued.some(command => command.id === latest.id)) return;
    const key = `${latest.status}|${latest.result ?? ""}`;
    if (announced.current.get(latest.id) === key) return;
    announced.current.set(latest.id, key);
    announce(`${actionWord(latest.action)} ${slot} ${commandStatusText(latest)}`);
  }, [latest, issued, slot, announce]);

  async function send(body: CommandRequest): Promise<CommandSendResult> {
    setTransportError(null);
    const result = await sendCommand(body);
    if (result.record !== null) {
      setIssued(current => [...current, result.record]);
      return result;
    }
    setTransportError(result.error);
    return result;
  }

  // A row shortcut lands here already armed. Drain is immediate; start and
  // stop open their own controls below.
  useEffect(() => {
    if (pendingIntent === null) return;
    if (handledIntent.current === pendingIntent.key) return;
    handledIntent.current = pendingIntent.key;
    if (pendingIntent.action === "drain" && drain.enabled && !isDraining) {
      void runDrain();
    }
    onIntentHandled?.();
  }, [pendingIntent, drain.enabled, isDraining, onIntentHandled]);

  async function runDrain() {
    if (!drain.enabled || isDraining) return;
    setIsDraining(true);
    await send({ action: "drain", slot });
    setIsDraining(false);
  }

  return (
    <VStack gap={3}>
      <HStack gap={3} vAlign="start" wrap="wrap">
        <VStack gap={1}>
          <StartControl
            key={slot}
            slot={slot}
            action={start}
            defaults={defaults}
            onSend={send}
            openRequestKey={
              pendingIntent?.action === "start" ? pendingIntent.key : undefined
            }
          />
          {!start.enabled && start.reason !== null ? (
            <Text type="supporting" color="secondary">
              {`${start.label}: ${start.reason}`}
            </Text>
          ) : null}
        </VStack>

        <VStack gap={1}>
          <StopControl
            slot={slot}
            action={stop}
            onSend={send}
            openRequestKey={
              pendingIntent?.action === "stop" ? pendingIntent.key : undefined
            }
          />
          {!stop.enabled && stop.reason !== null ? (
            <Text type="supporting" color="secondary">
              {`${stop.label}: ${stop.reason}`}
            </Text>
          ) : null}
        </VStack>

        <VStack gap={1}>
          <DrainControl
            slot={slot}
            action={drain}
            isDraining={isDraining}
            onDrain={() => void runDrain()}
          />
          {!drain.enabled && drain.reason !== null ? (
            <Text type="supporting" color="secondary">
              {`${drain.label}: ${drain.reason}`}
            </Text>
          ) : null}
        </VStack>
      </HStack>

      {transportError !== null ? (
        <Text type="supporting" data-testid={`command-status-${slot}`}>
          {transportError}
        </Text>
      ) : latest !== null ? (
        <Text
          type="supporting"
          color="secondary"
          data-testid={`command-status-${slot}`}>
          {commandStatusText(latest)}
        </Text>
      ) : null}
    </VStack>
  );
}

interface StartControlProps {
  slot: string;
  action: ActionResult;
  defaults: PoolDefaults;
  onSend: (body: CommandRequest) => Promise<CommandSendResult>;
  openRequestKey?: number;
}

function StartControl({
  slot,
  action,
  defaults,
  onSend,
  openRequestKey,
}: StartControlProps) {
  const [open, setOpen] = useState(false);
  const [country, setCountry] = useState(defaults.country);
  const [roots, setRoots] = useState(defaults.roots);
  const [branch, setBranch] = useState(defaults.branch);
  const [holdMinutes, setHoldMinutes] = useState(defaults.holdMinutes);
  const [maxCycles, setMaxCycles] = useState(defaults.maxCycles);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (openRequestKey !== undefined && action.enabled) setOpen(true);
  }, [openRequestKey, action.enabled]);

  async function submit() {
    setIsSubmitting(true);
    setError(null);
    const result = await onSend({
      action: "start",
      slot,
      arg: country.trim(),
      params: { roots, branch, holdMinutes, maxCycles },
    });
    setIsSubmitting(false);

    // A refused start keeps the popover open so the server's exact reason is
    // next to the values that caused it.
    if (result.record !== null && result.record.status !== "failed") {
      setOpen(false);
      return;
    }
    setError(
      result.record === null
        ? result.error
        : commandStatusText(result.record),
    );
  }

  return (
    <Popover
      label={`Start ${slot}`}
      width={320}
      padding={3}
      placement="below"
      alignment="start"
      isEnabled={action.enabled}
      isOpen={open}
      onOpenChange={isOpen => {
        setOpen(isOpen);
        if (!isOpen) setError(null);
      }}
      content={
        <VStack gap={3}>
          <TextInput
            label="Country"
            value={country}
            onChange={setCountry}
            description='ISO-2 code, or "any".'
            isRequired
            data-testid={`start-country-${slot}`}
          />
          <HStack gap={2} wrap="wrap">
            <NumberInput
              label="Roots"
              value={roots}
              onChange={setRoots}
              description={boundsText("roots")}
              min={FIELD_BOUNDS.roots.min}
              max={FIELD_BOUNDS.roots.max}
              isIntegerOnly
              isRequired
              data-testid={`start-roots-${slot}`}
            />
            <NumberInput
              label="Branch"
              value={branch}
              onChange={setBranch}
              description={boundsText("branch")}
              min={FIELD_BOUNDS.branch.min}
              max={FIELD_BOUNDS.branch.max}
              isIntegerOnly
              isRequired
              data-testid={`start-branch-${slot}`}
            />
          </HStack>
          <HStack gap={2} wrap="wrap">
            <NumberInput
              label="Hold minutes"
              value={holdMinutes}
              onChange={setHoldMinutes}
              description={boundsText("holdMinutes")}
              min={FIELD_BOUNDS.holdMinutes.min}
              max={FIELD_BOUNDS.holdMinutes.max}
              units="min"
              isIntegerOnly
              isRequired
              data-testid={`start-hold-${slot}`}
            />
            <NumberInput
              label="Max cycles"
              value={maxCycles}
              onChange={setMaxCycles}
              description={boundsText("maxCycles")}
              min={FIELD_BOUNDS.maxCycles.min}
              max={FIELD_BOUNDS.maxCycles.max}
              isIntegerOnly
              isRequired
              data-testid={`start-max-cycles-${slot}`}
            />
          </HStack>
          {error !== null ? (
            <Banner
              status="error"
              title={error}
              container="card"
              data-testid={`start-error-${slot}`}
            />
          ) : null}
          <HStack gap={2} hAlign="end">
            <Button label="Cancel" variant="secondary" onClick={() => setOpen(false)} />
            <Button
              label="Start slot"
              variant="primary"
              isLoading={isSubmitting}
              onClick={() => void submit()}
              data-testid={open ? "confirm-start" : undefined}
            />
          </HStack>
        </VStack>
      }>
      <Button
        label={action.label}
        size="sm"
        variant="primary"
        isDisabled={!action.enabled}
        tooltip={action.reason ?? undefined}
        data-testid={`start-${slot}`}
      />
    </Popover>
  );
}

interface DrainControlProps {
  slot: string;
  action: ActionResult;
  isDraining: boolean;
  onDrain: () => void;
}

/**
 * Drain is immediate, unlike stop: it needs no intent record and no
 * confirmation beyond its disabled reason, because it spends nothing.
 */
function DrainControl({
  slot,
  action,
  isDraining,
  onDrain,
}: DrainControlProps) {
  return (
    <Button
      label={action.label}
      size="sm"
      variant="secondary"
      isDisabled={!action.enabled}
      isLoading={isDraining}
      tooltip={action.reason ?? undefined}
      onClick={onDrain}
      data-testid={`drain-${slot}`}
    />
  );
}

interface StopControlProps {
  slot: string;
  action: ActionResult;
  onSend: (body: CommandRequest) => Promise<CommandSendResult>;
  openRequestKey?: number;
}

function StopControl({
  slot,
  action,
  onSend,
  openRequestKey,
}: StopControlProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isStopping, setIsStopping] = useState(false);

  useEffect(() => {
    if (openRequestKey !== undefined && action.enabled) setIsOpen(true);
  }, [openRequestKey, action.enabled]);

  async function confirmStop() {
    setIsStopping(true);
    setError(null);
    const result = await onSend({ action: "stop", slot });
    setIsStopping(false);

    if (result.record !== null && result.record.status !== "failed") {
      setIsOpen(false);
      return;
    }
    setError(
      result.record === null
        ? result.error
        : commandStatusText(result.record),
    );
  }

  return (
    <>
      <Button
        label={action.label}
        size="sm"
        variant="secondary"
        isDisabled={!action.enabled}
        tooltip={action.reason ?? undefined}
        onClick={() => {
          if (action.enabled) setIsOpen(true);
        }}
        data-testid={`stop-${slot}`}
      />
      {isOpen && (
        <AlertDialog
          isOpen
          onOpenChange={next => {
            setIsOpen(next);
            if (!next) setError(null);
          }}
          title={`Stop ${slot}?`}
          description={
            error ??
            "The runner stops serving this slot, and it stays stopped across supervisor cycles until you start it again."
          }
          actionLabel="Stop slot"
          actionVariant="destructive"
          isActionLoading={isStopping}
          onAction={() => void confirmStop()}
          data-testid="confirm-stop"
        />
      )}
    </>
  );
}
