import { expect, mock, test } from 'bun:test';
import { EventEmitter } from 'node:events';

const messages: Array<{ message?: string }> = [];
const opened: string[] = [];
let answers: number[] = [];
let downloads = 0;
const autoUpdater = Object.assign(new EventEmitter(), {
  autoDownload: true,
  autoInstallOnAppQuit: true,
  logger: undefined as unknown,
  checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: { version: '0.2.0' } }),
  downloadUpdate: async () => { downloads++; },
  quitAndInstall: () => {},
});
mock.module('electron', () => ({
  app: { isPackaged: true },
  dialog: { showMessageBox: async (options: { message?: string }) => {
    messages.push(options);
    return { response: answers.shift() ?? 0 };
  } },
  shell: { openExternal: async (url: string) => { opened.push(url); } },
}));
mock.module('electron-updater', () => ({ default: { autoUpdater } }));
const { setupUpdates } = await import('../updates');

test('unsigned macOS opens the versioned release without downloading an updater', async () => {
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  try {
    answers = [1];
    downloads = 0;
    const check = setupUpdates(() => {}, () => { throw new Error('macOS must install manually'); });
    await check();
    expect(downloads).toBe(0);
    expect(opened.at(-1)).toBe('https://github.com/SmartisanNaive/SpatialBridge/releases/tag/v0.2.0');
    expect(autoUpdater.autoDownload).toBe(false);
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false);
  } finally { Object.defineProperty(process, 'platform', { value: platform, configurable: true }); }
});

test('Windows downloads with consent and defers installation until selected', async () => {
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    answers = [1, 0];
    downloads = 0;
    let installs = 0;
    const check = setupUpdates(() => {}, () => { installs++; });
    await check();
    expect(downloads).toBe(1);
    expect(installs).toBe(0);
    answers = [1];
    await check();
    expect(downloads).toBe(1);
    expect(installs).toBe(1);
    expect(messages.at(-1)?.message).toContain('Update downloaded');
  } finally { Object.defineProperty(process, 'platform', { value: platform, configurable: true }); }
});
