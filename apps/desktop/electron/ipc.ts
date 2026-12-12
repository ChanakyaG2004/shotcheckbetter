import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { randomBytes } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { BackendConfig } from './backend';

export function registerNativeApi(window: BrowserWindow, config: BackendConfig): void {
  function trusted(event: IpcMainInvokeEvent): void {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('Untrusted caller');
  }
  ipcMain.handle('desktop:config', event => { trusted(event); return config; });
  ipcMain.handle('desktop:select-folder', async event => {
    trusted(event);
    const result = await dialog.showOpenDialog(window, { title: 'Add a photo library', buttonLabel: 'Add Library', properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle('desktop:reveal-photo', async (event, photoId: unknown) => {
    trusted(event);
    if (typeof photoId !== 'string' || !/^[0-9a-f-]{36}$/i.test(photoId)) throw new Error('Invalid photo ID');
    const response = await fetch(`${config.baseUrl}/api/photos/${photoId}/original-location`, {
      headers: config.token ? { Authorization: `Bearer ${config.token}` } : {}, signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('The original photo is unavailable. Check its folder.');
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object' || !('path' in data) || typeof data.path !== 'string' || !path.isAbsolute(data.path)) throw new Error('Invalid original photo path');
    shell.showItemInFolder(data.path);
  });
  ipcMain.handle('desktop:save-export', async (event, bytes: unknown, suggestedName: unknown) => {
    trusted(event);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 4 || bytes.byteLength > 1_500_000_000) throw new Error('Invalid export data');
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('Export must be a JPEG image');
    const base = typeof suggestedName === 'string' ? path.basename(suggestedName).replace(/[^\w .()-]/g, '_').slice(0, 120) : '';
    const result = await dialog.showSaveDialog(window, {
      title: 'Export photo', buttonLabel: 'Export',
      defaultPath: path.join(app.getPath('pictures'), base.toLowerCase().endsWith('.jpg') ? base : `${base || 'photo'}.jpg`),
      filters: [{ name: 'JPEG image', extensions: ['jpg', 'jpeg'] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (result.canceled || !result.filePath) return null;
    const target = result.filePath;
    // Originals are never written (PLAN.md I2): the backend checks paths, links, and case variants.
    const check = await fetch(`${config.baseUrl}/api/originals/check`, {
      method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}) },
      body: JSON.stringify({ path: target }),
    });
    const verdict: unknown = check.ok ? await check.json() : null;
    if (!verdict || typeof verdict !== 'object' || !('is_original' in verdict) || verdict.is_original !== false) {
      throw new Error('That file is an original photo in your library. Choose a different name — ShotCheck never overwrites originals.');
    }
    // Write a new file and rename it into place, so an existing link is replaced rather than written through.
    const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
    try {
      await writeFile(temporary, bytes, { flag: 'wx' });
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true });
    }
    return target;
  });
}
