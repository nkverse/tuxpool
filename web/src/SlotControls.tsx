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
import type {
  CommandRecord,
  PoolDefaults,
  SlotActionView,
} from "@tuxpool/protocol";
import {
  actionWord,
  commandStatusText,
  latestSlotCommand,
} from "./slot-controls-model.ts";
import {
  failureReason,
  requestErrorText,
  requestProgressText,
} from "./request-model.ts";
import { useRequest } from "./use-request.ts";
import type { RequestController } from "./use-request.ts";
import { FIELD_BOUNDS, boundsText } from "./validation-bounds.ts";

interface SlotControlsProps {
  slot: string;
  /** The snapshot's accepted-actions list; the server owns every decision. */
  actions: readonly SlotActionView[];
  defaults: PoolDefaults;
  /** The snapshot's authoritative command log. */
  commands: CommandRecord[];
}

/**
 * Per-slot start, stop and drain. Each control has its own request actor: the
 * button shows progress the moment it is clicked, and nothing here changes the
 * row. The snapshot is the only source of the command's outcome.
 *
 * Labels, enablement and disabled reasons are rendered from the snapshot. An
 * action the server did not publish gets no control at all.
 */
export function SlotControls({
  slot,
  actions,
  defaults,
  commands,
}: SlotControlsProps) {
  const startRequest = useRequest(commands);
  const stopRequest = useRequest(commands);
  const drainRequest = useRequest(commands);
  const announce = useAnnounce();
  const announced = useRef(new Map<string, string>());

  const start = actions.find(action => action.action === "start") ?? null;
  const stop = actions.find(action => action.action === "stop") ?? null;
  const drain = actions.find(action => action.action === "drain") ?? null;

  const requests = [
    { action: "start" as const, request: startRequest },
    { action: "stop" as const, request: stopRequest },
    { action: "drain" as const, request: drainRequest },
  ] as const;

  const latest = latestSlotCommand(commands, slot);

  useEffect(() => {
    if (latest === null) return;
    const key = `${latest.status}|${latest.result ?? ""}`;
    if (announced.current.get(latest.id) === key) return;
    announced.current.set(latest.id, key);
    announce(`${actionWord(latest.action)} ${slot} ${commandStatusText(latest)}`);
  }, [latest, slot, announce]);

  const pending = requests.find(entry => entry.request.isPending) ?? null;
  const failedWithoutRecord =
    requests.find(
      entry =>
        entry.request.state.status === "rejected" &&
        entry.request.serverId === null,
    ) ?? null;

  let status: string | null = null;
  if (pending !== null) {
    const record =
      pending.request.serverId === null
        ? undefined
        : commands.find(command => command.id === pending.request.serverId);
    status =
      record === undefined
        ? requestProgressText(pending.action)
        : commandStatusText(record);
  } else if (failedWithoutRecord !== null) {
    status = requestErrorText(failedWithoutRecord.request.state);
  } else if (latest !== null) {
    status = commandStatusText(latest);
  }

  return (
    <VStack gap={3}>
      <HStack gap={3} vAlign="start" wrap="wrap">
        {start === null ? null : (
          <VStack gap={1}>
            <StartControl
              key={slot}
              slot={slot}
              action={start}
              defaults={defaults}
              request={startRequest}
              onSend={sendCommand}
            />
            {!start.enabled && start.reason !== null ? (
              <Text type="supporting" color="secondary">
                {`${start.label}: ${start.reason}`}
              </Text>
            ) : null}
          </VStack>
        )}

        {stop === null ? null : (
          <VStack gap={1}>
            <StopControl
              slot={slot}
              action={stop}
              request={stopRequest}
              onSend={sendCommand}
            />
            {!stop.enabled && stop.reason !== null ? (
              <Text type="supporting" color="secondary">
                {`${stop.label}: ${stop.reason}`}
              </Text>
            ) : null}
          </VStack>
        )}

        {drain === null ? null : (
          <VStack gap={1}>
            <DrainControl
              slot={slot}
              action={drain}
              request={drainRequest}
              onSend={sendCommand}
            />
            {!drain.enabled && drain.reason !== null ? (
              <Text type="supporting" color="secondary">
                {`${drain.label}: ${drain.reason}`}
              </Text>
            ) : null}
          </VStack>
        )}
      </HStack>

      {status === null ? null : (
        <Text
          type="supporting"
          color="secondary"
          data-testid={`command-status-${slot}`}>
          {status}
        </Text>
      )}
    </VStack>
  );
}

interface StartControlProps {
  slot: string;
  action: SlotActionView;
  defaults: PoolDefaults;
  request: RequestController;
  onSend: (body: CommandRequest) => Promise<CommandSendResult>;
}

function StartControl({
  slot,
  action,
  defaults,
  request,
  onSend,
}: StartControlProps) {
  const [open, setOpen] = useState(false);
  const [country, setCountry] = useState(defaults.country);
  const [roots, setRoots] = useState(defaults.roots);
  const [branch, setBranch] = useState(defaults.branch);
  const [holdMinutes, setHoldMinutes] = useState(defaults.holdMinutes);
  const [maxCycles, setMaxCycles] = useState(defaults.maxCycles);

  const error = requestErrorText(request.state);

  async function submit() {
    if (request.isPending) return;
    const outcome = await request.submit({
      awaitsSnapshot: true,
      run: async () => {
        const result = await onSend({
          action: "start",
          slot,
          arg: country.trim(),
          params: { roots, branch, holdMinutes, maxCycles },
        });
        if (result.record === null) {
          return { ok: false, reason: result.error };
        }
        if (result.record.status === "failed") {
          // A refusal is the answer; do not wait for the snapshot copy.
          return { ok: false, reason: failureReason(result.record) };
        }
        return { ok: true, commandId: result.record.id };
      },
    });
    // A refused or unanswered start keeps the popover open so the server's
    // exact reason sits next to the values that caused it.
    if (outcome.status === "accepted") setOpen(false);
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
        // A request in flight owns the dialog until it resolves.
        if (!isOpen && request.isPending) return;
        setOpen(isOpen);
        if (!isOpen) request.reset();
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
            <Button
              label="Cancel"
              variant="secondary"
              isDisabled={request.isPending}
              onClick={() => {
                setOpen(false);
                request.reset();
              }}
            />
            <Button
              label="Start slot"
              variant="primary"
              isLoading={request.isPending}
              isDisabled={request.isPending}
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
  action: SlotActionView;
  request: RequestController;
  onSend: (body: CommandRequest) => Promise<CommandSendResult>;
}

/**
 * Drain is immediate, unlike stop: it needs no intent record and no
 * confirmation beyond its disabled reason, because it spends nothing. Its
 * request still gets the same progress and refusal handling.
 */
function DrainControl({
  slot,
  action,
  request,
  onSend,
}: DrainControlProps) {
  async function drain() {
    if (request.isPending) return;
    await request.submit({
      awaitsSnapshot: true,
      run: async () => {
        const result = await onSend({ action: "drain", slot });
        if (result.record === null) {
          return { ok: false, reason: result.error };
        }
        if (result.record.status === "failed") {
          // A refusal is the answer; do not wait for the snapshot copy.
          return { ok: false, reason: failureReason(result.record) };
        }
        return { ok: true, commandId: result.record.id };
      },
    });
  }

  return (
    <Button
      label={action.label}
      size="sm"
      variant="secondary"
      isDisabled={!action.enabled || request.isPending}
      isLoading={request.isPending}
      tooltip={action.reason ?? undefined}
      onClick={() => void drain()}
      data-testid={`drain-${slot}`}
    />
  );
}

interface StopControlProps {
  slot: string;
  action: SlotActionView;
  request: RequestController;
  onSend: (body: CommandRequest) => Promise<CommandSendResult>;
}

function StopControl({
  slot,
  action,
  request,
  onSend,
}: StopControlProps) {
  const [isOpen, setIsOpen] = useState(false);
  const error = requestErrorText(request.state);

  async function confirmStop() {
    if (request.isPending) return;
    const outcome = await request.submit({
      awaitsSnapshot: true,
      run: async () => {
        const result = await onSend({ action: "stop", slot });
        if (result.record === null) {
          return { ok: false, reason: result.error };
        }
        if (result.record.status === "failed") {
          // A refusal is the answer; do not wait for the snapshot copy.
          return { ok: false, reason: failureReason(result.record) };
        }
        return { ok: true, commandId: result.record.id };
      },
    });
    if (outcome.status === "accepted") setIsOpen(false);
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
            if (!next && request.isPending) return;
            setIsOpen(next);
            if (!next) request.reset();
          }}
          title={`Stop ${slot}?`}
          description={
            error ??
            "The runner stops serving this slot, and it stays stopped across supervisor cycles until you start it again."
          }
          actionLabel="Stop slot"
          actionVariant="destructive"
          isActionLoading={request.isPending}
          onAction={() => void confirmStop()}
          data-testid="confirm-stop"
        />
      )}
    </>
  );
}
