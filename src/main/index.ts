import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { app, type BrowserWindow, Menu, nativeTheme, type Tray } from 'electron';

import type { EventChannel } from '@shared/channels';
import type { AppPath, EventPayloads } from '@shared/contract';
import { findDeepLinkArg, parseDeepLink, PROTOCOL } from '@shared/deep-link';

import { closeDatabase, openDatabase } from './db/database';
import { createNotesRepository } from './db/notes-repository';
import { seedWelcomeNotes } from './db/seed';
import { createSettingsRepository } from './db/settings-repository';
import { createDispatcher } from './ipc/dispatcher';
import { createHandlers } from './ipc/handlers';
import { createReadyQueue } from './ipc/ready-queue';
import { registerIpcHandlers } from './ipc/register';
import { setUpLogging } from './logger';
import { buildMenu } from './menu';
import { applyDevCsp, createTrustedUrlCheck, denyAllPermissions, registerAppScheme, serveRenderer } from './security';
import { createTray } from './tray';
import { createUpdater } from './updater';
import { createMainWindow } from './window';

/*
 * Composition root: creates every service once and wires them together.
 * Everything else receives its dependencies, which keeps modules testable.
 */

const devServerUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
const log = setUpLogging(devServerUrl !== undefined);

// Tests (and multiple dev profiles) can run against an isolated data folder.
const userDataOverride = process.env.ACME_NOTES_USER_DATA;
if (userDataOverride) {
  app.setPath('userData', resolve(userDataOverride));
}

registerAppScheme();

// One instance only: a second launch (or a deep link) focuses the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void start();
}

async function start(): Promise<void> {
  // In development on Windows/Linux, Electron must be told how to relaunch this project.
  if (process.defaultApp && process.argv[1]) {
    app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient(PROTOCOL);
  }

  let mainWindow: BrowserWindow | undefined;
  let tray: Tray | undefined;
  let isQuitting = false;
  const initialLink = findDeepLinkArg(process.argv);
  const pendingLinks: string[] = initialLink ? [initialLink] : [];
  let readyToHandleLinks = false;
  const readyQueue = createReadyQueue();
  let closeState: 'open' | 'flushing' | 'confirmed' = 'open';
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  // macOS delivers links through this event, possibly before the app is ready.
  app.on('open-url', (event, url) => {
    event.preventDefault();
    if (readyToHandleLinks) {
      handleDeepLink(url);
    } else {
      pendingLinks.push(url);
    }
  });

  await app.whenReady();

  const dataDir = app.getPath('userData');
  mkdirSync(dataDir, { recursive: true });
  const db = openDatabase(join(dataDir, 'acme-notes.sqlite'));
  const notes = createNotesRepository(db);
  const settings = createSettingsRepository(db);
  seedWelcomeNotes(notes, settings);

  const iconPath = join(import.meta.dirname, '../../resources/icon.png');
  const trayIconPath =
    process.platform === 'darwin' ? join(import.meta.dirname, '../../resources/trayTemplate.png') : iconPath;
  const isTrustedUrl = createTrustedUrlCheck(devServerUrl);

  if (devServerUrl) {
    applyDevCsp(devServerUrl);
  } else {
    serveRenderer(join(import.meta.dirname, '../renderer'));
  }
  denyAllPermissions();

  const deliver = <E extends EventChannel>(channel: E, payload: EventPayloads[E]): void => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, payload);
    }
  };

  const send = <E extends EventChannel>(channel: E, payload: EventPayloads[E]): void => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      readyQueue.setUnready();
    }
    readyQueue.send(channel, payload, deliver);
  };

  const showWindow = (): BrowserWindow => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      mainWindow = openWindow();
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return mainWindow;
  };

  const navigate = (to: AppPath): void => {
    showWindow();
    send('navigate', { to });
  };

  const newNote = (): void => {
    showWindow();
    send('menu.newNote', undefined);
  };

  function handleDeepLink(raw: string): void {
    const link = parseDeepLink(raw);
    if (!link) {
      log.warn('Ignored an invalid deep link');
      return;
    }
    if (link.action === 'new-note') {
      const note = notes.create({ title: link.title, body: '' });
      send('notes.changed', undefined);
      navigate(`/notes/${note.id}`);
    } else {
      navigate(link.to);
    }
  }

  const applySettings = (): void => {
    const current = settings.get();
    nativeTheme.themeSource = current.theme;

    if (current.closeToTray && !tray) {
      tray = createTray(trayIconPath, { show: showWindow, newNote, quit: () => app.quit() });
    } else if (!current.closeToTray && tray) {
      tray.destroy();
      tray = undefined;
    }
  };

  const updater = createUpdater({
    enabled: app.isPackaged && process.env.ACME_NOTES_DISABLE_UPDATES !== '1',
    disabledReason: app.isPackaged
      ? 'Updates are turned off for this build.'
      : 'Updates are only checked in installed builds.',
    onStatus: (status) => send('update.status', status),
  });

  const completeClose = (): void => {
    if (closeState !== 'flushing') return;
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
    closeState = 'confirmed';
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.close();
    }
    if (isQuitting) {
      app.quit();
    }
  };

  const flushPendingLinks = (): void => {
    while (pendingLinks.length > 0) {
      handleDeepLink(pendingLinks.shift()!);
    }
  };

  const onRendererReady = (): void => {
    flushPendingLinks();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    readyQueue.markReadyAndFlush(deliver);
  };

  const dispatch = createDispatcher(
    createHandlers({
      notes,
      settings,
      updater,
      onSettingsChanged: applySettings,
      onRendererReady,
      onConfirmClose: completeClose,
    }),
    log,
  );
  registerIpcHandlers(dispatch, isTrustedUrl);

  function openWindow(): BrowserWindow {
    closeState = 'open';
    readyQueue.setUnready();
    const window = createMainWindow({ settings, devServerUrl, isTrustedUrl, iconPath });

    window.on('close', (event) => {
      if (!isQuitting && settings.get().closeToTray) {
        event.preventDefault();
        window.hide();
        return;
      }
      if (closeState === 'open' && !window.webContents.isDestroyed() && !window.webContents.isCrashed()) {
        event.preventDefault();
        closeState = 'flushing';
        closeTimer = setTimeout(() => {
          completeClose();
        }, 1500);
        closeTimer.unref();
        window.webContents.send('app.beforeClose', undefined);
      } else if (closeState === 'flushing') {
        event.preventDefault();
      }
    });

    window.on('closed', () => {
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = undefined;
      }
      closeState = 'open';
      readyQueue.reset();
      if (mainWindow === window) {
        mainWindow = undefined;
      }
    });

    // Only full main-frame document navigations/reloads unmount AppShell; same-document hash changes keep it mounted.
    window.webContents.on('did-start-navigation', (details) => {
      if (!details.isSameDocument && details.isMainFrame) {
        readyQueue.setUnready();
      }
    });

    window.webContents.on('did-finish-load', () => {
      flushPendingLinks();
    });

    return window;
  }

  Menu.setApplicationMenu(buildMenu({ newNote, navigate }));
  applySettings();
  readyToHandleLinks = true;
  mainWindow = openWindow();

  // Windows and Linux deliver deep links to the running instance this way.
  app.on('second-instance', (_event, argv) => {
    const link = findDeepLinkArg(argv);
    if (link) {
      handleDeepLink(link);
    } else {
      showWindow();
    }
  });

  app.on('activate', () => showWindow());
  app.on('before-quit', () => {
    isQuitting = true;
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
  app.on('will-quit', () => closeDatabase(db));

  if (updater.status().state === 'idle') {
    // Check shortly after launch, without delaying startup.
    setTimeout(() => void updater.check(), 10_000);
  }

  log.info(`${app.getName()} ${app.getVersion()} started`);
}
