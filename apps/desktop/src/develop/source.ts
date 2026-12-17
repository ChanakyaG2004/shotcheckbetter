import { getConfig } from '../services/api';

/** Scene-linear float16 RGB pixels from the backend (see develop_source.py). */
export interface DevelopSource { width: number; height: number; halfs: Uint16Array }

export async function loadSource(photoId: string, size: 'proxy' | 'full', signal?: AbortSignal): Promise<DevelopSource> {
  const { baseUrl, token } = await getConfig();
  const response = await fetch(`${baseUrl}/api/photos/${photoId}/develop-source?size=${size}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}, signal,
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const detail = body && typeof body === 'object' && 'detail' in body && typeof body.detail === 'string' ? body.detail : null;
    throw new Error(detail ?? `Could not load the photo for editing (${response.status}).`);
  }
  const buffer = await response.arrayBuffer();
  const header = new DataView(buffer, 0, 12);
  const magic = String.fromCharCode(header.getUint8(0), header.getUint8(1), header.getUint8(2), header.getUint8(3));
  if (magic !== 'SCF1') throw new Error('Unexpected photo data from the local engine.');
  const width = header.getUint32(4, true), height = header.getUint32(8, true);
  const halfs = new Uint16Array(buffer, 12, width * height * 3);
  return { width, height, halfs };
}
