import type { ColorLabel, Flag } from '../types/api';
import { request } from './api';

export interface CullingPatch { rating?: number; flag?: Flag | 'none'; color_label?: ColorLabel | 'none' }

export const setCulling = (photoIds: string[], patch: CullingPatch) =>
  request<{ updated: number }>('/api/photos/culling', { method: 'PATCH', body: JSON.stringify({ photo_ids: photoIds, ...patch }) });

export const addToCollection = (collectionId: string, photoIds: string[]) =>
  request(`/api/collections/${collectionId}/photos`, { method: 'POST', body: JSON.stringify({ photo_ids: photoIds }) });
export const removeFromCollection = (collectionId: string, photoIds: string[]) =>
  request(`/api/collections/${collectionId}/photos/remove`, { method: 'POST', body: JSON.stringify({ photo_ids: photoIds }) });

/** Notifies photo lists that thumbnails or culling changed, so they refresh. */
const listeners = new Set<() => void>();
export const catalogEvents = {
  emit() { listeners.forEach(listener => listener()); },
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
};
