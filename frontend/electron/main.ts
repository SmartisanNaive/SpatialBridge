import { app, BrowserWindow, dialog, Menu, shell } from 'electron';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { Backend, isAppUrl } from './backend';
import { installDownloadedUpdate, setupUpdates } from './updates';
import { buildDesktopUserAgent, createMainWindowOptions, fullscreenAttributeScript } from './window';

app.setName('SpatialBridge');
if (process.env.SPATIALBRIDGE_USER_DATA_DIR) {
  const userData = path.resolve(process.env.SPATIALBRIDGE_USER_DATA_DIR);
  mkdirSync(userData, { recursive: true });
  app.setPath('userData', userData);
  app.setAppLogsPath(path.join(userData, 'logs'));
}
const singleInstance = app.requestSingleInstanceLock();
let window: BrowserWindow | undefined;
let backend: Backend | undefined;
let quitting = false;
let stopped = false;
let installing = false;
let started = false;
let log: (message: string) => void = console.error;

if (!singleInstance) app.quit();
else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.show();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (stopped) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    void (async () => {
      await backend?.stop();
      stopped = true;
      if (installing) installDownloadedUpdate();
      else app.quit();
    })();
  });

  void app.whenReady().then(async () => {
    const logs = app.getPath('logs');
    mkdirSync(logs, { recursive: true });
    const logfile = path.join(logs, 'desktop.log');
    if (existsSync(logfile) && statSync(logfile).size > 5 * 1024 * 1024) {
      renameSync(logfile, logfile + '.old');
    }
    log = (message) => { try { appendFileSync(logfile, message); } catch { console.error(message); } };
    log(`\nSpatialBridge ${app.getVersion()} ${process.platform}/${process.arch} ${new Date().toISOString()}\n`);
    const data = path.join(app.getPath('userData'), 'data');
    mkdirSync(data, { recursive: true });
    const root = path.resolve(app.getAppPath(), '..');
    const frontend = app.isPackaged ? path.join(process.resourcesPath, 'frontend') : path.join(root, 'frontend', 'dist');
    const executable = process.platform === 'win32' ? 'spatialbridge-backend.exe' : 'spatialbridge-backend';
    const command = app.isPackaged
      ? path.join(process.resourcesPath, 'backend', executable)
      : path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const args = app.isPackaged ? [] : ['-m', 'spatialbridge.desktop'];
    args.push('--data-dir', data, '--frontend-dir', frontend);
    backend = new Backend(log);
    const origin = await backend.start(command, args, app.isPackaged ? data : root, () => {
      if (!started || quitting) return;
      dialog.showErrorBox('SpatialBridge', `本地服务已停止，请重新启动应用。\nThe local backend stopped. Please restart.\n\n${logfile}`);
      app.quit();
    });
    if (quitting) return;
    started = true;
    window = new BrowserWindow(createMainWindowOptions(process.platform));
    window.webContents.setUserAgent(buildDesktopUserAgent(window.webContents.getUserAgent(), process.platform));
    if (process.platform === 'darwin') {
      const syncFullscreen = () => {
        const current = window;
        if (!current || current.isDestroyed()) return;
        void current.webContents.executeJavaScript(fullscreenAttributeScript(current.isFullScreen())).catch(() => {});
      };
      window.webContents.on('dom-ready', syncFullscreen);
      window.on('enter-full-screen', syncFullscreen);
      window.on('leave-full-screen', syncFullscreen);
    }
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, target) => {
      if (!isAppUrl(target, origin)) event.preventDefault();
    });
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    window.webContents.session.on('will-download', (_event, item) => {
      item.setSaveDialogOptions({ title: '保存文件 / Save file' });
    });
    const checkUpdates = setupUpdates(log, () => { installing = true; app.quit(); });
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      {
        label: 'SpatialBridge', submenu: [
          { label: '检查更新… / Check for updates…', click: () => { void checkUpdates(); } },
          { label: '打开数据目录 / Open data folder', click: () => { void shell.openPath(data); } },
          { label: '打开日志目录 / Open logs', click: () => { void shell.openPath(logs); } },
          { type: 'separator' }, { role: 'quit' },
        ],
      },
      { role: 'editMenu' },
      { label: '视图 / View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
    ]));
    window.once('ready-to-show', () => window?.show());
    await window.loadURL(origin);
  }).catch((error: unknown) => {
    log(`${String(error)}\n`);
    if (!quitting) dialog.showErrorBox('SpatialBridge', `启动失败 / Startup failed\n\n${String(error)}\n\n日志 / Logs: ${app.getPath('logs')}`);
    app.quit();
  });
}
