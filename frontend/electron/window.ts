import type { BrowserWindowConstructorOptions } from 'electron';

export const DESKTOP_USER_AGENT_MARKER = 'SpatialBridgeDesktop';

/** Append a deterministic desktop platform marker to the Electron user agent. */
export function buildDesktopUserAgent(baseUserAgent: string, platform: NodeJS.Platform): string {
  const token = `${DESKTOP_USER_AGENT_MARKER}/${platform}`;
  if (baseUserAgent.includes(token)) return baseUserAgent;
  return baseUserAgent ? `${baseUserAgent} ${token}` : token;
}

/** Build BrowserWindow options with an integrated titlebar on macOS. */
export function createMainWindowOptions(platform: NodeJS.Platform): BrowserWindowConstructorOptions {
  return {
    width: 1440,
    height: 960,
    minWidth: 1000,
    minHeight: 700,
    show: false,
    backgroundColor: '#f8faf9',
    title: 'SpatialBridge',
    ...(platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 18, y: 21 },
        }
      : {}),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  };
}

/** Generate a safe DOM attribute assignment syncing native macOS fullscreen state. */
export function fullscreenAttributeScript(fullscreen: boolean): string {
  return `document.documentElement.dataset.desktopFullscreen = ${fullscreen ? "'true'" : "'false'"};`;
}
