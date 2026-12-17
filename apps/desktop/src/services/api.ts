export interface BackendConfig { baseUrl: string; token: string }

let configPromise: Promise<BackendConfig> | undefined;
export function getConfig(): Promise<BackendConfig> {
  configPromise ??= window.shotcheck.getBackendConfig();
  return configPromise;
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const { baseUrl, token } = await getConfig();
  const headers = new Headers(init?.headers);
  if (init?.body) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, { ...init, headers, signal: init?.signal ?? AbortSignal.timeout(30000) });
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new Error('The local engine is unavailable or took too long to respond. Try again.');
  }
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const detail = body && typeof body === 'object' && 'detail' in body ? body.detail : null;
    throw new Error(typeof detail === 'string' ? detail : `Request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
