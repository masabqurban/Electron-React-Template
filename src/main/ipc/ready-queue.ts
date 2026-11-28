import type { EventChannel } from '@shared/channels';
import type { EventPayloads } from '@shared/contract';

export type QueuedEvent = {
  [E in EventChannel]: { channel: E; payload: EventPayloads[E] };
}[EventChannel];

/**
 * Buffers main-to-renderer events while the renderer is loading or reloading,
 * then flushes them in FIFO order once the renderer invokes `app.ready`.
 */
export function createReadyQueue() {
  let ready = false;
  const queue: QueuedEvent[] = [];

  return {
    isReady: (): boolean => ready,

    /** Marks the renderer as not ready while preserving already-queued events. */
    setUnready: (): void => {
      ready = false;
    },

    /** Clears unconsumed events and marks the renderer unready (e.g. window closed). */
    reset: (): void => {
      ready = false;
      queue.length = 0;
    },

    /** Delivers immediately when ready, otherwise queues for later flush. */
    send: <E extends EventChannel>(
      channel: E,
      payload: EventPayloads[E],
      deliver: <K extends EventChannel>(ch: K, data: EventPayloads[K]) => void,
    ): void => {
      if (ready) {
        deliver(channel, payload);
      } else {
        queue.push({ channel, payload } as QueuedEvent);
      }
    },

    /** Marks the renderer ready and flushes queued events in FIFO order. */
    markReadyAndFlush: (deliver: <E extends EventChannel>(channel: E, payload: EventPayloads[E]) => void): void => {
      ready = true;
      while (queue.length > 0) {
        const next = queue.shift()!;
        deliver(next.channel, next.payload);
      }
    },
  };
}
