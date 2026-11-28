import { join } from 'node:path';

import { app, BrowserWindow, screen, type Rectangle } from 'electron';
import { z } from 'zod';

import type { SettingsRepository } from './db/settings-repository';
import { APP_ORIGIN, lockNavigation } from './security';

interface WindowOptions {
  settings: SettingsRepository;
  devServerUrl: string | undefined;
  isTrustedUrl: (url: string) => boolean;
  iconPath: string;
}

const BOUNDS_KEY = 'window.bounds';
const BOUNDS_SAVE_DELAY_MS = 250;

// Stored bounds are validated: a corrupt value must never stop the app from starting.
const savedBoundsSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().min(300).max(20_000),
  height: z.number().int().min(200).max(20_000),
  maximized: z.boolean().default(false),
});
export type SavedBounds = z.infer<typeof savedBoundsSchema>;

const readBounds = (settings: SettingsRepository): SavedBounds | undefined => {
  const parsed = savedBoundsSchema.safeParse(settings.readValue(BOUNDS_KEY));
  return parsed.success ? parsed.data : undefined;
};
const DEFAULT_SIZE = { width: 1100, height: 720 };

/** Restores the last size and position, clamped to a connected display's work area. */
export function restoreBounds(
  saved: SavedBounds | undefined,
  displays: { workArea: Rectangle }[] = screen.getAllDisplays(),
): Partial<Rectangle> {
  if (!saved) {
    return DEFAULT_SIZE;
  }

  const workAreas = displays.map((display) => display.workArea);
  const match = workAreas.find(
    (workArea) =>
      saved.x >= workArea.x - 50 &&
      saved.y >= workArea.y &&
      saved.x + 100 <= workArea.x + workArea.width &&
      saved.y + 100 <= workArea.y + workArea.height,
  );

  if (!match) {
    const fallback = workAreas[0];
    return fallback
      ? { width: Math.min(saved.width, fallback.width), height: Math.min(saved.height, fallback.height) }
      : { width: saved.width, height: saved.height };
  }

  return {
    x: saved.x,
    y: Math.max(match.y, saved.y),
    width: Math.min(saved.width, match.width),
    height: Math.min(saved.height, match.height),
  };
}

export function createMainWindow({ settings, devServerUrl, isTrustedUrl, iconPath }: WindowOptions): BrowserWindow {
  const saved = readBounds(settings);

  const window = new BrowserWindow({
    ...restoreBounds(saved),
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: app.getName(),
    icon: iconPath,
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      // The renderer is untrusted: no Node.js, isolated from the preload,
      // and sandboxed like a normal web page.
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: true,
    },
  });

  if (saved?.maximized) {
    window.maximize();
  }

  // Show once painted, avoiding a white flash.
  window.once('ready-to-show', () => window.show());

  const persist = (): void => {
    if (window.isDestroyed() || window.isMinimized()) return;
    settings.writeValue(BOUNDS_KEY, { ...window.getNormalBounds(), maximized: window.isMaximized() });
  };
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const schedulePersist = (): void => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, BOUNDS_SAVE_DELAY_MS);
    saveTimer.unref();
  };
  const flushPersist = (): void => {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    persist();
  };
  window.on('resized', schedulePersist);
  window.on('moved', schedulePersist);
  window.on('close', flushPersist);
  window.on('closed', () => {
    clearTimeout(saveTimer);
    saveTimer = undefined;
  });

  lockNavigation(window.webContents, isTrustedUrl);

  void window.loadURL(devServerUrl ?? `${APP_ORIGIN}/index.html`);

  return window;
}
