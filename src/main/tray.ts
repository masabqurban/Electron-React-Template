import { app, Menu, nativeImage, Tray } from 'electron';

interface TrayActions {
  show: () => void;
  newNote: () => void;
  quit: () => void;
}

const isTemplatePath = (iconPath: string): boolean => /Template(?:@\dx)?\.png$/i.test(iconPath);

/**
 * Builds a tray image from `iconPath`. Template assets (`*Template.png`) keep
 * their `@2x` representations and use macOS template tinting; full-color icons
 * preserve `@2x` sharpness without applying template tinting.
 */
export function createTrayImage(iconPath: string): Electron.NativeImage {
  if (isTemplatePath(iconPath)) {
    const image = nativeImage.createFromPath(iconPath);
    if (process.platform === 'darwin') {
      image.setTemplateImage(true);
    }
    return image;
  }

  const source = nativeImage.createFromPath(iconPath);
  const { width, height } = source.getSize();
  if (width <= 32 && height <= 32) {
    return source;
  }

  const image = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) {
    const size = 16 * scaleFactor;
    image.addRepresentation({
      scaleFactor,
      width: size,
      height: size,
      buffer: source.resize({ width: size, height: size }).toPNG(),
    });
  }
  return image;
}

/**
 * A tray (Windows, Linux) or menu bar (macOS) icon. macOS uses a template
 * image so the system tints it for light and dark menu bars.
 */
export function createTray(iconPath: string, actions: TrayActions): Tray {
  const tray = new Tray(createTrayImage(iconPath));
  tray.setToolTip(app.getName());
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Open ${app.getName()}`, click: actions.show },
      { label: 'New Note', click: actions.newNote },
      { type: 'separator' },
      { label: 'Quit', click: actions.quit },
    ]),
  );
  // Windows and Linux users expect a click to open the window.
  tray.on('click', actions.show);

  return tray;
}
