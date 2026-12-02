import { app, dialog, shell } from 'electron';
import updater from 'electron-updater';
import { releasePage } from './backend';

const { autoUpdater } = updater;

export function setupUpdates(log: (message: string) => void, onInstall: () => void): () => Promise<void> {
  let busy = false;
  let downloaded = false;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  // This research distribution intentionally has no paid signing certificate.
  // macOS installs manually; Windows still verifies the release SHA-512 hash.
  autoUpdater.logger = {
    info: (...args: unknown[]) => log(args.join(' ') + '\n'),
    warn: (...args: unknown[]) => log(args.join(' ') + '\n'),
    error: (...args: unknown[]) => log(args.join(' ') + '\n'),
    debug: (...args: unknown[]) => log(args.join(' ') + '\n'),
  };
  autoUpdater.on('error', (error) => log(`Update error: ${error.message}\n`));

  async function install(): Promise<void> {
    const { response } = await dialog.showMessageBox({
      type: 'info', title: 'SpatialBridge',
      message: '更新已下载 / Update downloaded',
      detail: '请等待当前分析完成后重启安装。\nWait for active analysis to finish before restarting.',
      buttons: ['稍后 / Later', '重启安装 / Restart and install'], defaultId: 0, cancelId: 0,
    });
    if (response === 1) {
      onInstall();
    }
  }

  const check = async (manual = true): Promise<void> => {
    if (!app.isPackaged || busy) return;
    if (downloaded) { if (manual) await install(); return; }
    busy = true;
    try {
      const result = await autoUpdater.checkForUpdates();
      if (!result?.isUpdateAvailable) {
        if (manual) await dialog.showMessageBox({ message: '已是最新版本 / You are up to date', title: 'SpatialBridge' });
        return;
      }
      const version = result.updateInfo.version;
      const manualInstall = process.platform !== 'win32';
      const { response } = await dialog.showMessageBox({
        type: 'info', title: 'SpatialBridge', message: `发现新版本 / New version: ${version}`,
        detail: manualInstall
          ? 'macOS 未签名版请从 GitHub 下载并替换应用，项目数据会保留。\nDownload and replace the unsigned macOS app from GitHub. Project data is retained.'
          : '下载期间可继续使用，下载完成后可选择重启安装。\nContinue working while downloading, then choose when to restart.',
        buttons: ['稍后 / Later', manualInstall ? '打开下载页 / Open downloads' : '下载更新 / Download update'],
        defaultId: 1, cancelId: 0,
      });
      if (response !== 1) return;
      if (manualInstall) { await shell.openExternal(releasePage(version)); return; }
      await autoUpdater.downloadUpdate();
      downloaded = true;
      await install();
    } catch (error) {
      log(`Update check failed: ${String(error)}\n`);
      if (manual) await dialog.showMessageBox({
        type: 'error', title: 'SpatialBridge', message: '更新检查失败 / Update check failed',
        detail: '请检查网络，或到 GitHub Releases 下载。\nCheck your connection or download from GitHub Releases.',
      });
    } finally { busy = false; }
  };
  const timer = setTimeout(() => { void check(false); }, 15_000);
  timer.unref();
  const interval = setInterval(() => { void check(false); }, 24 * 60 * 60 * 1000);
  interval.unref();
  return check;
}

export function installDownloadedUpdate(): void {
  autoUpdater.quitAndInstall(false, true);
}
