// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { callMock, platformState } = vi.hoisted(() => ({
  callMock: vi.fn(),
  platformState: { isMac: false },
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, ...props }: { children: ReactNode } & Record<string, unknown>) => <a {...props}>{children}</a>,
  useNavigate: () => vi.fn(),
  useParams: () => ({}),
}));

vi.mock('@/lib/ipc', () => ({
  call: callMock,
  get isMac() {
    return platformState.isMac;
  },
  get modKey() {
    return platformState.isMac ? '⌘' : 'Ctrl';
  },
}));

import { NotesSidebar } from './notes-sidebar';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('NotesSidebar find shortcut', () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;

  beforeEach(() => {
    platformState.isMac = false;
    callMock.mockResolvedValue([]);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  function renderSidebar(): HTMLInputElement {
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NotesSidebar />
        </QueryClientProvider>,
      );
    });
    return container.querySelector<HTMLInputElement>('input[aria-label="Search notes"]')!;
  }

  function pressFind(init: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true, ...init });
    act(() => {
      window.dispatchEvent(event);
    });
    return event;
  }

  it('focuses search on Ctrl+F on Windows/Linux and ignores Meta/Shift/Alt variants', () => {
    platformState.isMac = false;
    const searchInput = renderSidebar();

    const metaEvent = pressFind({ metaKey: true });
    expect(metaEvent.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(searchInput);

    const shiftEvent = pressFind({ ctrlKey: true, shiftKey: true });
    expect(shiftEvent.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(searchInput);

    const altEvent = pressFind({ ctrlKey: true, altKey: true });
    expect(altEvent.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(searchInput);

    const ctrlEvent = pressFind({ ctrlKey: true });
    expect(ctrlEvent.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(searchInput);
  });

  it('focuses search on Cmd+F on macOS without hijacking Ctrl+F cursor movement', () => {
    platformState.isMac = true;
    const searchInput = renderSidebar();

    const ctrlEvent = pressFind({ ctrlKey: true });
    expect(ctrlEvent.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(searchInput);

    const shiftEvent = pressFind({ metaKey: true, shiftKey: true });
    expect(shiftEvent.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(searchInput);

    const altEvent = pressFind({ metaKey: true, altKey: true });
    expect(altEvent.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(searchInput);

    const cmdEvent = pressFind({ metaKey: true });
    expect(cmdEvent.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(searchInput);
  });
});
