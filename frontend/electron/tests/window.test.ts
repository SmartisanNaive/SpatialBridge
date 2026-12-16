import { describe, expect, test } from 'bun:test';
import { buildDesktopUserAgent, createMainWindowOptions, fullscreenAttributeScript } from '../window';

describe('desktop window configuration', () => {
  test('uses hiddenInset titlebar and centered traffic lights on macOS', () => {
    const mac = createMainWindowOptions('darwin');
    expect(mac.titleBarStyle).toBe('hiddenInset');
    expect(mac.trafficLightPosition).toEqual({ x: 18, y: 21 });
    expect(mac.backgroundColor).toBe('#f8faf9');
    expect(mac.webPreferences).toEqual({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    });

    const win = createMainWindowOptions('win32');
    expect(win.titleBarStyle).toBeUndefined();
    expect(win.trafficLightPosition).toBeUndefined();
  });

  test('appends the desktop platform marker once to user agent', () => {
    const first = buildDesktopUserAgent('Mozilla/5.0 Electron/45.6.0', 'darwin');
    expect(first).toBe('Mozilla/5.0 Electron/45.6.0 SpatialBridgeDesktop/darwin');
    expect(buildDesktopUserAgent(first, 'darwin')).toBe(first);
    expect(buildDesktopUserAgent('', 'win32')).toBe('SpatialBridgeDesktop/win32');
  });

  test('generates fullscreen attribute sync script', () => {
    expect(fullscreenAttributeScript(true)).toBe("document.documentElement.dataset.desktopFullscreen = 'true';");
    expect(fullscreenAttributeScript(false)).toBe("document.documentElement.dataset.desktopFullscreen = 'false';");
  });
});
