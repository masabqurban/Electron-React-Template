import { afterEach, describe, expect, it, vi } from 'vitest';

const { createFromPathMock, createEmptyMock, trayMock } = vi.hoisted(() => ({
  createFromPathMock: vi.fn(),
  createEmptyMock: vi.fn(),
  trayMock: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getName: () => 'Acme Notes' },
  Menu: { buildFromTemplate: vi.fn(() => ({})) },
  Tray: trayMock,
  nativeImage: {
    createFromPath: createFromPathMock,
    createEmpty: createEmptyMock,
  },
}));

import { createTrayImage } from './tray';

describe('createTrayImage', () => {
  const originalPlatform = process.platform;

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    createFromPathMock.mockReset();
    createEmptyMock.mockReset();
  });

  it('enables template mode without resizing for *Template.png on macOS', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const mockImage = {
      setTemplateImage: vi.fn(),
      resize: vi.fn(),
      getSize: vi.fn(() => ({ width: 16, height: 16 })),
    };
    createFromPathMock.mockReturnValue(mockImage);

    const result = createTrayImage('/app/resources/trayTemplate.png');
    expect(result).toBe(mockImage);
    expect(mockImage.setTemplateImage).toHaveBeenCalledWith(true);
    expect(mockImage.resize).not.toHaveBeenCalled();
  });

  it('does not apply setTemplateImage to full-color icon.png and builds @1x/@2x representations', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const sourceImage = {
      setTemplateImage: vi.fn(),
      getSize: vi.fn(() => ({ width: 1024, height: 1024 })),
      resize: vi.fn(({ width }: { width: number }) => ({
        toPNG: () => Buffer.from(`png-${width}`),
      })),
    };
    const emptyImage = {
      addRepresentation: vi.fn(),
      setTemplateImage: vi.fn(),
    };
    createFromPathMock.mockReturnValue(sourceImage);
    createEmptyMock.mockReturnValue(emptyImage);

    const result = createTrayImage('/app/resources/icon.png');
    expect(result).toBe(emptyImage);
    expect(sourceImage.setTemplateImage).not.toHaveBeenCalled();
    expect(emptyImage.setTemplateImage).not.toHaveBeenCalled();
    expect(emptyImage.addRepresentation).toHaveBeenCalledTimes(2);
    expect(emptyImage.addRepresentation).toHaveBeenNthCalledWith(1, {
      scaleFactor: 1,
      width: 16,
      height: 16,
      buffer: Buffer.from('png-16'),
    });
    expect(emptyImage.addRepresentation).toHaveBeenNthCalledWith(2, {
      scaleFactor: 2,
      width: 32,
      height: 32,
      buffer: Buffer.from('png-32'),
    });
  });
});
