import type { EditSettings } from './settings';
import type { SettingsGroup } from './presets';

/** In-app settings clipboard shared by Develop and Library (copy once, paste anywhere). */
let copied: { settings: EditSettings; groups: SettingsGroup[] } | null = null;
const listeners = new Set<() => void>();
export const settingsClipboard = {
  get: () => copied,
  set(value: { settings: EditSettings; groups: SettingsGroup[] }) { copied = value; listeners.forEach(l => l()); },
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
};
