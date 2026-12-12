export {};

declare global {
  interface Window {
    shotcheck: {
      selectFolder(): Promise<string | null>;
      revealPhoto(photoId: string): Promise<void>;
      saveExport(sessionId: string, suggestedName: string): Promise<string | null>;
      chooseExportFolder(): Promise<{ token: string; folder: string } | null>;
      saveExportInFolder(token: string, name: string, sessionId: string): Promise<string>;
      getBackendConfig(): Promise<{ baseUrl: string; token: string }>;
    };
  }
}
