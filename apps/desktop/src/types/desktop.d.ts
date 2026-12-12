export {};

declare global {
  interface Window {
    shotcheck: {
      selectFolder(): Promise<string | null>;
      revealPhoto(photoId: string): Promise<void>;
      exportImage(bytes: Uint8Array, suggestedName: string): Promise<string | null>;
      getBackendConfig(): Promise<{ baseUrl: string; token: string }>;
    };
  }
}
