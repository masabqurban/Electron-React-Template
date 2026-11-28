import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { browserWindowInstances, getAllDisplaysMock } = vi.hoisted(() => {
  const browserWindowInstances: {
    options: Record<string, unknown>;
    handlers: Map<string, (() => void)[]>;
    isDestroyed: ReturnType<typeof vi.fn>;
    isMinimized: ReturnType<typeof vi.fn>;
    isMaximized: ReturnType<typeof vi.fn>;
    getNormalBounds: ReturnType<typeof vi.fn>;
    maximize: ReturnType<typeof vi.fn>;
    show: ReturnType<typeof vi.fn>;
    loadURL: ReturnType<typeof vi.fn>;
    emit: (event: string) => void;
  }[] = [];

  return {
    browserWindowInstances,
    getAllDisplaysMock: vi.fn(() => [{ workArea: { x: 0, y: 25, width: 1440, height: 875 } }]),
  };
});

vi.mock('electron', () => {
  function MockBrowserWindow(this: Record<string, unknown>, options: Record<string, unknown>) {
    const handlers = new Map<string, (() => void)[]>();
    const instance = {
      options,
      handlers,
      isDestroyed: vi.fn(() => false),
      isMinimized: vi.fn(() => false),
      isMaximized: vi.fn(() => false),
      getNormalBounds: vi.fn(() => ({ x: 120, y: 120, width: 1000, height: 700 })),
      maximize: vi.fn(),
      show: vi.fn(),
      loadURL: vi.fn(),
      webContents: {
        on: vi.fn(),
        setWindowOpenHandler: vi.fn(),
      },
      on(event: string, listener: () => void) {
        const list = handlers.get(event) ?? [];
        list.push(listener);
        handlers.set(event, list);
        return this;
      },
      once(event: string, listener: () => void) {
        const list = handlers.get(event) ?? [];
        list.push(listener);
        handlers.set(event, list);
        return this;
      },
      emit(event: string) {
        for (const listener of handlers.get(event) ?? []) {
          listener();
        }
      },
    };
    browserWindowInstances.push(instance);
    return instance;
  }

  return {
    app: { getName: () => 'Acme Notes' },
    BrowserWindow: MockBrowserWindow,
    screen: { getAllDisplays: getAllDisplaysMock },
    shell: { openExternal: vi.fn() },
  };
});

import type { SettingsRepository } from './db/settings-repository';
import { createMainWindow, restoreBounds } from './window';

describe('restoreBounds', () => {
  const displays = [{ workArea: { x: 0, y: 25, width: 1280, height: 775 } }];

  it('returns default size when no saved bounds exist', () => {
    expect(restoreBounds(undefined, displays)).toEqual({ width: 1100, height: 720 });
  });

  it('rejects saved positions whose titlebar is above workArea.y', () => {
    expect(restoreBounds({ x: 100, y: 0, width: 1000, height: 700, maximized: false }, displays)).toEqual({
      width: 1000,
      height: 700,
    });
  });

  it('clamps oversized width and height to the matching workArea', () => {
    expect(restoreBounds({ x: 50, y: 40, width: 2000, height: 1200, maximized: false }, displays)).toEqual({
      x: 50,
      y: 40,
      width: 1280,
      height: 775,
    });
  });

  it('clamps fallback size when saved bounds are off-screen', () => {
    expect(restoreBounds({ x: 3000, y: 100, width: 1920, height: 1080, maximized: false }, displays)).toEqual({
      width: 1280,
      height: 775,
    });
  });
});

describe('createMainWindow bounds persistence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    browserWindowInstances.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('omits transparent backgroundColor, debounces move/resize writes, and flushes on close', () => {
    const writeValue = vi.fn();
    const settings = {
      readValue: vi.fn(() => undefined),
      writeValue,
    } as unknown as SettingsRepository;

    createMainWindow({
      settings,
      devServerUrl: undefined,
      isTrustedUrl: () => true,
      iconPath: '/tmp/icon.png',
    });

    const win = browserWindowInstances[0]!;
    expect(win.options).not.toHaveProperty('backgroundColor');

    win.emit('moved');
    win.emit('moved');
    win.emit('resized');
    expect(writeValue).not.toHaveBeenCalled();

    vi.advanceTimersByTime(250);
    expect(writeValue).toHaveBeenCalledTimes(1);
    expect(writeValue).toHaveBeenCalledWith('window.bounds', {
      x: 120,
      y: 120,
      width: 1000,
      height: 700,
      maximized: false,
    });

    win.emit('resized');
    expect(writeValue).toHaveBeenCalledTimes(1);
    win.emit('close');
    expect(writeValue).toHaveBeenCalledTimes(2);
  });
});
