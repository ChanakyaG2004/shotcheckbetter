import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { randomBytes } from 'node:crypto';
import { access, rename, rm, writeFile } from 'node:fs/promises';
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
  const MAGIC: Record<string, (b: Uint8Array) => boolean> = {
    jpg: b => b[0] === 0xff && b[1] === 0xd8,
    png: b => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
    tif: b => b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00,
  };
  const FILTERS: Record<string, Electron.FileFilter> = { jpg: { name: 'JPEG image', extensions: ['jpg', 'jpeg'] }, png: { name: 'PNG image', extensions: ['png'] }, tif: { name: 'TIFF image', extensions: ['tif', 'tiff'] } };
  const exportFolders = new Map<string, string>(); // opaque token → folder chosen by the user
  const validBytes = (bytes: unknown, extension: string): Uint8Array => {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8 || bytes.byteLength > 1_500_000_000) throw new Error('Invalid export data');
    if (!MAGIC[extension]?.(bytes)) throw new Error('Export data does not match its format');
    return bytes;
  };
  const cleanName = (name: unknown) => typeof name === 'string' ? path.basename(name).replace(/[^\w .()-]/g, '_').slice(0, 120) : '';
  async function isOriginal(target: string): Promise<boolean> {
    const check = await fetch(`${config.baseUrl}/api/originals/check`, {
      method: 'POST', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}) },
      body: JSON.stringify({ path: target }),
    });
    const verdict: unknown = check.ok ? await check.json() : null;
    return !verdict || typeof verdict !== 'object' || !('is_original' in verdict) || verdict.is_original !== false;
  }
  // Write a new file and rename it into place, so an existing link is replaced rather than written through.
  async function writeAtomically(target: string, bytes: Uint8Array): Promise<void> {
    const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
    try { await writeFile(temporary, bytes, { flag: 'wx' }); await rename(temporary, target); }
    finally { await rm(temporary, { force: true }); }
  }
  const NEVER_ORIGINAL = 'That file is an original photo in your library. Choose a different name — ShotCheck never overwrites originals.';

  ipcMain.handle('desktop:save-export', async (event, bytes: unknown, suggestedName: unknown) => {
    trusted(event);
    const base = cleanName(suggestedName);
    const extension = (path.extname(base).slice(1).toLowerCase() || 'jpg').replace('jpeg', 'jpg').replace('tiff', 'tif');
    const data = validBytes(bytes, extension);
    const result = await dialog.showSaveDialog(window, {
      title: 'Export photo', buttonLabel: 'Export',
      defaultPath: path.join(app.getPath('pictures'), base || `photo.${extension}`),
      filters: [FILTERS[extension] ?? FILTERS.jpg], properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (result.canceled || !result.filePath) return null;
    if (await isOriginal(result.filePath)) throw new Error(NEVER_ORIGINAL);
    await writeAtomically(result.filePath, data);
    return result.filePath;
  });
  ipcMain.handle('desktop:choose-export-folder', async event => {
    trusted(event);
    const result = await dialog.showOpenDialog(window, { title: 'Export photos to…', buttonLabel: 'Choose folder', properties: ['openDirectory', 'createDirectory'] });
    if (result.canceled || !result.filePaths[0]) return null;
    const token = randomBytes(16).toString('hex');
    exportFolders.set(token, result.filePaths[0]);
    return { token, folder: result.filePaths[0] };
  });
  ipcMain.handle('desktop:save-export-in-folder', async (event, token: unknown, name: unknown, bytes: unknown) => {
    trusted(event);
    const folder = typeof token === 'string' ? exportFolders.get(token) : undefined;
    if (!folder) throw new Error('Choose an export folder first');
    const base = cleanName(name);
    const extension = path.extname(base).slice(1).toLowerCase();
    const data = validBytes(bytes, extension);
    const stem = base.slice(0, base.length - extension.length - 1) || 'photo';
    // Never overwrite anything in a batch: pick the first free name.
    for (let n = 1; n < 10000; n++) {
      const target = path.join(folder, n === 1 ? base : `${stem}-${n}.${extension}`);
      try { await access(target); continue; } catch { /* free */ }
      if (await isOriginal(target)) continue;
      await writeAtomically(target, data);
      return target;
    }
    throw new Error('Could not find a free file name');
  });
}
