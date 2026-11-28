// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Note } from '@shared/contract';

import { flushBeforeClose } from '@/lib/close-flush';

const { callMock } = vi.hoisted(() => ({
  callMock: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock('@/lib/ipc', () => {
  class IpcError extends Error {
    constructor(
      public readonly code: string,
      message: string,
      public readonly issues: string[] = [],
    ) {
      super(message);
      this.name = 'IpcError';
    }
  }
  return {
    IpcError,
    call: callMock,
    subscribe: () => () => undefined,
    platform: 'linux',
    isMac: false,
    modKey: 'Ctrl',
  };
});

import { NoteEditor } from './note-editor';
import { noteKeys } from './queries';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('NoteEditor auto-save error handling', () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;

  const baseNote: Note = {
    id: '00000000-0000-4000-8000-000000000001',
    title: 'Initial title',
    body: 'Initial body',
    pinned: false,
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: '2026-01-01T10:00:00.000Z',
  };

  beforeEach(() => {
    vi.useFakeTimers();
    callMock.mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: Infinity },
        mutations: { retry: false },
      },
    });
    queryClient.setQueryData(noteKeys.detail(baseNote.id), baseNote);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  function renderEditor(): void {
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Suspense fallback={null}>
            <NoteEditor noteId={baseNote.id} />
          </Suspense>
        </QueryClientProvider>,
      );
    });
  }

  it('keeps pending edits and shows "Error saving" on failed save, then succeeds on retry', async () => {
    callMock.mockRejectedValueOnce(new Error('disk full'));
    renderEditor();

    const titleInput = container.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
    const bodyInput = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note"]')!;
    const status = () => container.querySelector('[role="status"]')?.textContent ?? '';

    act(() => {
      setInputValue(titleInput, 'Updated title');
      setInputValue(bodyInput, 'Updated body');
    });
    expect(status()).toBe('Saving…');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(callMock).toHaveBeenCalledWith('notes.update', {
      id: baseNote.id,
      title: 'Updated title',
      body: 'Updated body',
    });
    expect(status()).toContain('Error saving');
    expect(status()).not.toContain('Saved');
    expect(titleInput.value).toBe('Updated title');
    expect(bodyInput.value).toBe('Updated body');

    const savedNote: Note = {
      ...baseNote,
      title: 'Updated title',
      body: 'Updated body',
      updatedAt: '2026-01-01T10:05:00.000Z',
    };
    callMock.mockResolvedValueOnce(savedNote);

    const retryButton = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Retry');
    expect(retryButton).toBeDefined();

    await act(async () => {
      retryButton?.click();
      await Promise.resolve();
    });

    expect(callMock).toHaveBeenCalledTimes(2);
    expect(callMock).toHaveBeenLastCalledWith('notes.update', {
      id: baseNote.id,
      title: 'Updated title',
      body: 'Updated body',
    });
    expect(status()).toContain('Saved');
  });

  it('preserves newer edits typed while a failing save is in flight and does not mark Saved on close flush', async () => {
    const firstSave = deferred<Note>();
    callMock.mockReturnValueOnce(firstSave.promise);
    renderEditor();

    const titleInput = container.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
    const bodyInput = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note"]')!;
    const status = () => container.querySelector('[role="status"]')?.textContent ?? '';

    act(() => {
      setInputValue(titleInput, 'First');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(callMock).toHaveBeenCalledWith('notes.update', { id: baseNote.id, title: 'First' });

    // User keeps editing while the first save is in flight.
    act(() => {
      setInputValue(titleInput, 'Second');
      setInputValue(bodyInput, 'New body');
    });

    // Reject the in-flight first save, then run close flush while second save rejects too.
    callMock.mockRejectedValueOnce(new Error('still failing'));
    await act(async () => {
      firstSave.reject(new Error('save 1 failed'));
      await Promise.resolve();
    });

    await act(async () => {
      await flushBeforeClose();
    });

    expect(callMock).toHaveBeenLastCalledWith('notes.update', {
      id: baseNote.id,
      title: 'Second',
      body: 'New body',
    });
    expect(status()).toContain('Error saving');
    expect(status()).not.toContain('Saved');
  });

  it('does not re-populate deleted note cache when an in-flight save resolves after delete', async () => {
    const inFlightSave = deferred<Note>();
    const removeDeferred = deferred<{ id: string }>();
    callMock.mockImplementation((channel: string) => {
      if (channel === 'notes.update') return inFlightSave.promise;
      if (channel === 'notes.remove') return removeDeferred.promise;
      return Promise.resolve(baseNote);
    });
    renderEditor();

    const titleInput = container.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
    act(() => {
      setInputValue(titleInput, 'Edited before delete');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    const deleteButton = container.querySelector<HTMLButtonElement>('button[aria-label="Delete note"]')!;
    act(() => {
      deleteButton.click();
    });
    const confirmDelete = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === 'Delete');
    expect(confirmDelete).toBeDefined();
    await act(async () => {
      confirmDelete?.click();
      await Promise.resolve();
    });

    await act(async () => {
      removeDeferred.resolve({ id: baseNote.id });
      await Promise.resolve();
    });
    expect(queryClient.getQueryData(noteKeys.detail(baseNote.id))).toBeUndefined();

    await act(async () => {
      inFlightSave.resolve({ ...baseNote, title: 'Edited before delete' });
      await Promise.resolve();
    });
    expect(queryClient.getQueryData(noteKeys.detail(baseNote.id))).toBeUndefined();
  });

  it('sets maxLength=100000 on note body and does not steal focus to title on pin', async () => {
    const emptyNote: Note = { ...baseNote, title: '', body: '' };
    queryClient.setQueryData(noteKeys.detail(baseNote.id), emptyNote);
    callMock.mockResolvedValue({ ...emptyNote, pinned: true });
    renderEditor();

    const titleInput = container.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
    const bodyInput = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note"]')!;
    const pinButton = container.querySelector<HTMLButtonElement>('button[aria-label="Pin note"]')!;

    expect(bodyInput.maxLength).toBe(100_000);
    expect(document.activeElement).toBe(titleInput);

    act(() => {
      bodyInput.focus();
    });
    expect(document.activeElement).toBe(bodyInput);

    await act(async () => {
      pinButton.click();
      await Promise.resolve();
    });

    expect(document.activeElement).toBe(bodyInput);
  });
});
