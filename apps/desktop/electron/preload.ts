import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('shotcheck', {
  selectFolder: (): Promise<string | null> => ipcRenderer.invoke('desktop:select-folder'),
  revealPhoto: (photoId: string): Promise<void> => ipcRenderer.invoke('desktop:reveal-photo', photoId),
  exportImage: (bytes: Uint8Array, suggestedName: string): Promise<string | null> => ipcRenderer.invoke('desktop:save-export', bytes, suggestedName),
  chooseExportFolder: (): Promise<{ token: string; folder: string } | null> => ipcRenderer.invoke('desktop:choose-export-folder'),
  saveExportInFolder: (token: string, name: string, bytes: Uint8Array): Promise<string> => ipcRenderer.invoke('desktop:save-export-in-folder', token, name, bytes),
  getBackendConfig: (): Promise<{ baseUrl: string; token: string }> => ipcRenderer.invoke('desktop:config'),
});
