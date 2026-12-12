/**
 * The hand-off between the runner's socket and its slot loop.
 *
 * A command arrives on a WebSocket owned by the channel, but only the slot loop
 * may act on it (it is the thing holding the tree and the budget). The inbox parks
 * the command and its ack together: the cockpit sees `acked` when the pool actually
 * changed, not when the message merely landed. If the slot ends first, `failAll`
 * settles whatever is left so no command is silently swallowed.
 */
import type { CommandRecord } from "./protocol.ts";

export interface PendingCommand {
  command: CommandRecord;
  /** Resolve the command's ack with the one line the cockpit should show. */
  settle(result: string): void;
}

export class CommandInbox {
  private readonly pending: PendingCommand[] = [];
  private pushListener: (() => void) | null = null;

  /**
   * Called the moment a command lands, so a sleeping slot loop can wake and
   * apply it instead of waiting out its tick. The slot loop registers itself;
   * `null` unregisters. Parked commands are unaffected.
   */
  setPushListener(listener: (() => void) | null): void {
    this.pushListener = listener;
  }

  /** Pass straight to `SlotChannel.onCommand`. */
  push = (command: CommandRecord): Promise<string> => {
    const ack = new Promise<string>((resolve) => {
      this.pending.push({ command, settle: (result) => resolve(result) });
    });
    this.pushListener?.();
    return ack;
  };

  /** Everything received since the last call, in arrival order. */
  take(): PendingCommand[] {
    return this.pending.splice(0, this.pending.length);
  }

  get size(): number {
    return this.pending.length;
  }

  /** Settle leftovers when the slot ends, so every ack is answered. */
  failAll(result: string): void {
    for (const entry of this.take()) entry.settle(result);
  }
}
