import { app, BrowserWindow, dialog, nativeTheme } from 'electron';
import path from 'node:path';
import { BackendProcess, type BackendConfig } from './backend';
import { registerNativeApi } from './ipc';

app.setName('ShotCheck');
let window: BrowserWindow | null = null;
let backend: BackendProcess | null = null;
let quitting = false;
const managed = app.isPackaged || process.env.SHOTCHECK_MANAGED_BACKEND === '1';
const builtRenderer = app.isPackaged || process.env.SHOTCHECK_BUILT_RENDERER === '1';

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (window?.isMinimized()) window.restore(); window?.focus(); });
  void app.whenReady().then(async () => {
    try {
      let config: BackendConfig = { baseUrl: 'http://127.0.0.1:8765', token: process.env.SHOTCHECK_API_TOKEN || '' };
      if (managed) {
        backend = new BackendProcess();
        config = await backend.start(() => {
          dialog.showErrorBox('ShotCheck engine stopped', 'The local engine exited unexpectedly. Restart ShotCheck. Your library is saved; interrupted indexing can be resumed with Reindex.');
        });
      }
      window = new BrowserWindow({
        width: 1220, height: 820, minWidth: 800, minHeight: 600, show: false,
        title: 'ShotCheck', backgroundColor: nativeTheme.shouldUseDarkColors ? '#151a18' : '#f6f5f2',
        webPreferences: {
          preload: path.join(__dirname, 'preload.js'),
          contextIsolation: true, nodeIntegration: false, sandbox: true,
        },
      });
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', event => event.preventDefault());
      window.webContents.on('will-attach-webview', event => event.preventDefault());
      window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      window.webContents.session.setPermissionCheckHandler(() => false);
      registerNativeApi(window, config);
      window.once('ready-to-show', () => window?.show());
      if (builtRenderer) await window.loadFile(path.join(__dirname, '../dist/index.html'));
      else await window.loadURL('http://127.0.0.1:5173');
    } catch (error) {
      dialog.showErrorBox('ShotCheck could not start', error instanceof Error ? error.message : String(error));
      app.quit();
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (!backend || quitting) return;
    event.preventDefault(); quitting = true;
    void backend.stop().finally(() => app.quit());
  });
}
