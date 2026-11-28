import { describe, expect, it, vi } from 'vitest';

import { createReadyQueue } from './ready-queue';

describe('createReadyQueue', () => {
  it('queues events until markReadyAndFlush and delivers them in FIFO order', () => {
    const queue = createReadyQueue();
    const deliver = vi.fn();

    queue.send('menu.newNote', undefined, deliver);
    queue.send('navigate', { to: '/settings' }, deliver);
    queue.send('navigate', { to: '/notes/abc' }, deliver);

    expect(deliver).not.toHaveBeenCalled();
    expect(queue.isReady()).toBe(false);

    queue.markReadyAndFlush(deliver);

    expect(queue.isReady()).toBe(true);
    expect(deliver.mock.calls).toEqual([
      ['menu.newNote', undefined],
      ['navigate', { to: '/settings' }],
      ['navigate', { to: '/notes/abc' }],
    ]);

    queue.send('navigate', { to: '/about' }, deliver);
    expect(deliver).toHaveBeenCalledTimes(4);
    expect(deliver).toHaveBeenLastCalledWith('navigate', { to: '/about' });
  });

  it('preserves queued events across setUnready (e.g. reload) and clears them on reset (window closed)', () => {
    const queue = createReadyQueue();
    const deliver = vi.fn();

    queue.markReadyAndFlush(deliver);
    queue.setUnready();
    queue.send('menu.newNote', undefined, deliver);
    expect(deliver).not.toHaveBeenCalled();

    // Another navigation/reload starts before app.ready arrives; queued events stay buffered.
    queue.setUnready();
    queue.markReadyAndFlush(deliver);
    expect(deliver).toHaveBeenCalledOnce();
    expect(deliver).toHaveBeenCalledWith('menu.newNote', undefined);

    // Closing the window discards unconsumed events.
    queue.setUnready();
    queue.send('navigate', { to: '/settings' }, deliver);
    queue.reset();
    queue.markReadyAndFlush(deliver);
    expect(deliver).toHaveBeenCalledOnce();
  });
});
