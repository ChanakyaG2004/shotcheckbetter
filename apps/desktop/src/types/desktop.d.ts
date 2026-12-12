export {};

declare global {
  interface Window {
    shotcheck: {
      selectFolder(): Promise<string | null>;
      revealPhoto(photoId: string): Promise<void>;
      exportImage(bytes: Uint8Array, suggestedName: string): Promise<string | null>;
      chooseExportFolder(): Promise<{ token: string; folder: string } | null>;
      saveExportInFolder(token: string, name: string, bytes: Uint8Array): Promise<string>;
      getBackendConfig(): Promise<{ baseUrl: string; token: string }>;
    };
  }
}
