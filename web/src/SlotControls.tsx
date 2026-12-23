import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { NumberInput } from "@astryxdesign/core/NumberInput";
import { Popover } from "@astryxdesign/core/Popover";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useAnnounce, useMediaQuery } from "@astryxdesign/core/hooks";
import { useEffect, useRef, useState } from "react";

import type { CommandRequest, CommandSendResult } from "./commands.ts";
import { sendCommand, submitCommandRequest } from "./commands.ts";
import type {
  CommandRecord,
  PoolDefaults,
  SlotActionView,
} from "@tuxpool/protocol";
import {
  actionProgressLabel,
  actionWord,
  commandStatusText,
  latestSlotCommand,
} from "./slot-controls-model.ts";
import { requestErrorText, requestProgressText } from "./request-model.ts";
import { COMPACT_SURFACE_QUERY } from "./table-view.ts";
import { useRequest } from "./use-request.ts";
import type { RequestController } from "./use-request.ts";
import { FIELD_BOUNDS, boundsText } from "./validation-bounds.ts";

interface SlotControlsProps {
  slot: string;
  /** True for an ephemeral auto slot; stop removes it and suppresses auto-spawn. */
  auto?: boolean;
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
  auto = false,
  actions,
  defaults,
  commands,
}: SlotControlsProps) {
  const startRequest = useRequest(commands);
  const stopRequest = useRequest(commands);
  const drainRequest = useRequest(commands);
  const announce = useAnnounce();
  const announced = useRef(new Map<string, string>());
  const recordlessAnnounced = useRef(new Set<string>());
  const suppressedRecords = useRef(new Set<string>());

  const start = actions.find(action => action.action === "start") ?? null;
  const stop = actions.find(action => action.action === "stop") ?? null;
  const drain = actions.find(action => action.action === "drain") ?? null;

  const requests = [
    { action: "start" as const, request: startRequest },
    { action: "stop" as const, request: stopRequest },
    { action: "drain" as const, request: drainRequest },
  ] as const;

  const latest = latestSlotCommand(commands, slot);
  // Every rejected request gets the same visible error treatment. On a wide
  // surface the start banner is a sibling below StartControl, like stop and
  // drain, so the popover keeps its clean-open height on refusal; on a compact
  // surface it stays inside the sheet beside the values.
  const stopError = requestErrorText(stopRequest.state);
  const drainError = requestErrorText(drainRequest.state);

  useEffect(() => {
    if (latest === null) return;
    const key = `${latest.status}|${latest.result ?? ""}`;
    if (suppressedRecords.current.has(latest.id)) {
      // A timeout already announced this outcome; a late-arriving snapshot
      // record for it must not announce it a second time.
      announced.current.set(latest.id, key);
      return;
    }
    if (announced.current.get(latest.id) === key) return;
    announced.current.set(latest.id, key);
    announce(`${actionWord(latest.action)} ${slot} ${commandStatusText(latest)}`);
  }, [latest, slot, announce]);

  // A refusal or timeout that never produced a snapshot record has no
  // `latest` to announce from, and a Banner is not a live region, so announce
  // it here exactly once per settlement. The dedupe entry clears when the
  // request next goes pending, so a repeat refusal re-announces.
  useEffect(() => {
    for (const entry of requests) {
      const { state, serverId } = entry.request;
      const prefix = `${entry.action}|`;
      if (state.status === "submitting" || state.status === "idle") {
        for (const key of [...recordlessAnnounced.current]) {
          if (key.startsWith(prefix)) recordlessAnnounced.current.delete(key);
        }
        continue;
      }
      const recordless =
        (state.status === "rejected" && serverId === null) ||
        state.status === "timed-out";
      if (!recordless) continue;
      const text = requestErrorText(state);
      if (text === null) continue;
      const key = `${entry.action}|${state.status}|${text}`;
      if (recordlessAnnounced.current.has(key)) continue;
      recordlessAnnounced.current.add(key);
      if (state.status === "timed-out" && serverId !== null) {
        suppressedRecords.current.add(serverId);
      }
      announce(text, "assertive");
    }
  }, [requests, announce]);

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
              auto={auto}
              action={stop}
              request={stopRequest}
              onSend={sendCommand}
            />
            {stopError !== null ? (
              <Banner
                status="error"
                title={stopError}
                container="card"
                data-testid={`stop-error-${slot}`}
              />
            ) : null}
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
            {drainError !== null ? (
              <Banner
                status="error"
                title={drainError}
                container="card"
                data-testid={`drain-error-${slot}`}
              />
            ) : null}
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
  const isCompactSurface = useMediaQuery(COMPACT_SURFACE_QUERY);

  // NumberInput only calls onChange when it commits (blur or Enter), and it
  // commits synchronously before any submit handling runs, but the parent
  // state those calls set has not re-rendered yet at that point. Mirroring
  // each committed value into a ref as onChange fires lets submit() read the
  // committed values even when Enter is the keystroke that committed them.
  const countryRef = useRef(defaults.country);
  const rootsRef = useRef(defaults.roots);
  const branchRef = useRef(defaults.branch);
  const holdMinutesRef = useRef(defaults.holdMinutes);
  const maxCyclesRef = useRef(defaults.maxCycles);

  function setCountryCommitted(value: string) {
    countryRef.current = value;
    setCountry(value);
  }

  function setRootsCommitted(value: number) {
    rootsRef.current = value;
    setRoots(value);
  }

  function setBranchCommitted(value: number) {
    branchRef.current = value;
    setBranch(value);
  }

  function setHoldMinutesCommitted(value: number) {
    holdMinutesRef.current = value;
    setHoldMinutes(value);
  }

  function setMaxCyclesCommitted(value: number) {
    maxCyclesRef.current = value;
    setMaxCycles(value);
  }

  const error = requestErrorText(request.state);

  async function submit() {
    if (request.isPending) return;
    const outcome = await request.submit({
      awaitsSnapshot: true,
      run: () =>
        submitCommandRequest(
          {
            action: "start",
            slot,
            arg: countryRef.current.trim(),
            params: {
              roots: rootsRef.current,
              branch: branchRef.current,
              holdMinutes: holdMinutesRef.current,
              maxCycles: maxCyclesRef.current,
            },
          },
          onSend,
        ),
    });
    // A refused or unanswered start keeps the popover open so the server's
    // exact reason stays with the values that caused it.
    if (outcome.status === "accepted") setOpen(false);
  }

  return (
    <VStack gap={1}>
      <Popover
        label={`Start ${slot}`}
        width={320}
        padding={3}
        placement="below"
        alignment="start"
        presentation="adaptive"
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
              onChange={setCountryCommitted}
              onEnter={() => void submit()}
              description='ISO-2 code, or "any".'
              isRequired
              data-testid={`start-country-${slot}`}
            />
            <HStack gap={2} wrap="wrap">
              <NumberInput
                label="Roots"
                value={roots}
                onChange={setRootsCommitted}
                onEnter={() => void submit()}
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
                onChange={setBranchCommitted}
                onEnter={() => void submit()}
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
                onChange={setHoldMinutesCommitted}
                onEnter={() => void submit()}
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
                onChange={setMaxCyclesCommitted}
                onEnter={() => void submit()}
                description={boundsText("maxCycles")}
                min={FIELD_BOUNDS.maxCycles.min}
                max={FIELD_BOUNDS.maxCycles.max}
                isIntegerOnly
                isRequired
                data-testid={`start-max-cycles-${slot}`}
              />
            </HStack>
            {error !== null && isCompactSurface ? (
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
                type="button"
                variant="secondary"
                isDisabled={request.isPending}
                onClick={() => {
                  setOpen(false);
                  request.reset();
                }}
              />
              <Button
                label="Start slot"
                type="button"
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
          label={request.isPending ? actionProgressLabel("start") : action.label}
          size="sm"
          variant="primary"
          isLoading={request.isPending}
          isDisabled={!action.enabled}
          tooltip={action.reason ?? undefined}
          data-testid={`start-${slot}`}
        />
      </Popover>
      {error !== null && !isCompactSurface ? (
        <Banner
          status="error"
          title={error}
          container="card"
          data-testid={`start-error-${slot}`}
        />
      ) : null}
    </VStack>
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
      run: () => submitCommandRequest({ action: "drain", slot }, onSend),
    });
  }

  return (
    <Button
      label={request.isPending ? actionProgressLabel("drain") : action.label}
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
  auto: boolean;
  action: SlotActionView;
  request: RequestController;
  onSend: (body: CommandRequest) => Promise<CommandSendResult>;
}

function StopControl({
  slot,
  auto,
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
      run: () => submitCommandRequest({ action: "stop", slot }, onSend),
    });
    if (outcome.status === "accepted") setIsOpen(false);
  }

  return (
    <>
      <Button
        label={request.isPending ? actionProgressLabel("stop") : action.label}
        size="sm"
        variant="secondary"
        isLoading={request.isPending}
        isDisabled={!action.enabled}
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
            (auto
              ? "The auto slot is removed and auto-spawn is suppressed until you toggle auto-spawn off and on or change Max total slots."
              : "The runner stops serving this slot, and it stays stopped across supervisor cycles until you start it again.")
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
