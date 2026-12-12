import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { randomBytes } from 'node:crypto';
import { access, open, rename, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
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
  const trace = (...parts: unknown[]) => { if (process.env.SHOTCHECK_DEBUG_EXPORT) console.log('[export]', ...parts); };
  const MAGIC: Record<string, (b: Uint8Array) => boolean> = {
    jpg: b => b[0] === 0xff && b[1] === 0xd8,
    png: b => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
    tif: b => b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00,
  };
  const FILTERS: Record<string, Electron.FileFilter> = { jpg: { name: 'JPEG image', extensions: ['jpg', 'jpeg'] }, png: { name: 'PNG image', extensions: ['png'] }, tif: { name: 'TIFF image', extensions: ['tif', 'tiff'] } };
  const exportFolders = new Map<string, string>(); // opaque token → folder chosen by the user
  const headers = () => (config.token ? { Authorization: `Bearer ${config.token}` } : {}) as Record<string, string>;
  const cleanName = (name: unknown) => typeof name === 'string' ? path.basename(name).replace(/[^\w .()-]/g, '_').slice(0, 120) : '';
  const validSession = (id: unknown): string => { if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) throw new Error('Invalid export'); return id; };
  const discard = (session: string) => fetch(`${config.baseUrl}/api/export/sessions/${session}`, { method: 'DELETE', headers: headers() }).catch(() => {});
  async function isOriginal(target: string): Promise<boolean> {
    const check = await fetch(`${config.baseUrl}/api/originals/check`, {
      method: 'POST', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json', ...headers() },
      body: JSON.stringify({ path: target }),
    });
    const verdict: unknown = check.ok ? await check.json() : null;
    return !verdict || typeof verdict !== 'object' || !('is_original' in verdict) || verdict.is_original !== false;
  }
  /** Stream the finished export from the engine into a new file, verify its format, then
   * rename it into place (an existing link is replaced, never written through). */
  async function download(session: string, target: string, extension: string): Promise<void> {
    trace('download start', session, target);
    const response = await fetch(`${config.baseUrl}/api/export/sessions/${session}/file`, { headers: headers() });
    trace('download response', response.status);
    if (!response.ok || !response.body) throw new Error('The export could not be read from the engine.');
    const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
    try {
      const handle = await open(temporary, 'wx');
      try {
        let first = true;
        for await (const chunk of Readable.fromWeb(response.body as never)) {
          const bytes = chunk as Uint8Array;
          if (first && !MAGIC[extension]?.(bytes)) throw new Error('Export data does not match its format');
          first = false;
          await handle.write(bytes);
        }
      } finally { await handle.close(); }
      await rename(temporary, target);
      trace('download saved', target);
    } finally { await rm(temporary, { force: true }); }
  }
  const NEVER_ORIGINAL = 'That file is an original photo in your library. Choose a different name — ShotCheck never overwrites originals.';

  ipcMain.handle('desktop:save-export', async (event, sessionId: unknown, suggestedName: unknown) => {
    trusted(event);
    trace('save requested', sessionId, suggestedName);
    const session = validSession(sessionId);
    const base = cleanName(suggestedName);
    const extension = (path.extname(base).slice(1).toLowerCase() || 'jpg').replace('jpeg', 'jpg').replace('tiff', 'tif');
    const result = await dialog.showSaveDialog(window, {
      title: 'Export photo', buttonLabel: 'Export',
      defaultPath: path.join(app.getPath('pictures'), base || `photo.${extension}`),
      filters: [FILTERS[extension] ?? FILTERS.jpg], properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    trace('dialog result', result);
    if (result.canceled || !result.filePath) { void discard(session); return null; }
    const original = await isOriginal(result.filePath);
    trace('original check', original);
    if (original) { void discard(session); throw new Error(NEVER_ORIGINAL); }
    await download(session, result.filePath, extension);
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
  ipcMain.handle('desktop:save-export-in-folder', async (event, token: unknown, name: unknown, sessionId: unknown) => {
    trusted(event);
    const session = validSession(sessionId);
    const folder = typeof token === 'string' ? exportFolders.get(token) : undefined;
    if (!folder) { void discard(session); throw new Error('Choose an export folder first'); }
    const base = cleanName(name);
    const extension = path.extname(base).slice(1).toLowerCase();
    if (!MAGIC[extension]) { void discard(session); throw new Error('Unsupported export format'); }
    const stem = base.slice(0, base.length - extension.length - 1) || 'photo';
    // Never overwrite anything in a batch: pick the first free name.
    for (let n = 1; n < 10000; n++) {
      const target = path.join(folder, n === 1 ? base : `${stem}-${n}.${extension}`);
      try { await access(target); continue; } catch { /* free */ }
      if (await isOriginal(target)) continue;
      await download(session, target, extension);
      return target;
    }
    void discard(session);
    throw new Error('Could not find a free file name');
  });
}
