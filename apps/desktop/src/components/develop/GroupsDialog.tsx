import { useEffect, useRef, useState } from 'react';
import { GROUPS, type SettingsGroup } from '../../develop/presets';

interface Props {
  title: string; confirmLabel: string; withName?: boolean;
  initial?: SettingsGroup[];
  onConfirm: (groups: SettingsGroup[], name: string) => void; onClose: () => void;
}

/** Choose which settings groups to copy or save as a preset. */
export function GroupsDialog({ title, confirmLabel, withName, initial, onConfirm, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [groups, setGroups] = useState<Set<SettingsGroup>>(new Set(initial ?? GROUPS.filter(g => g.key !== 'crop' && g.key !== 'transform').map(g => g.key)));
  const [name, setName] = useState('');
  useEffect(() => { const d = dialog.current; d?.showModal(); return () => d?.close(); }, []);
  const toggle = (key: SettingsGroup) => setGroups(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const valid = groups.size > 0 && (!withName || name.trim().length > 0);
  return <dialog ref={dialog} className="groups-dialog" onCancel={onClose} aria-labelledby="groups-title">
    <form method="dialog" onSubmit={e => { e.preventDefault(); if (valid) onConfirm([...groups], name.trim()); }}>
      <h2 id="groups-title">{title}</h2>
      {withName && <label className="field"><span>Preset name</span><input autoFocus value={name} maxLength={200} onChange={e => setName(e.target.value)} /></label>}
      <fieldset>
        <legend className="sr-only">Settings to include</legend>
        {GROUPS.map(group => <label key={group.key} className="check"><input type="checkbox" checked={groups.has(group.key)} onChange={() => toggle(group.key)} />{group.label}</label>)}
      </fieldset>
      <div className="row dialog-actions">
        <button type="button" className="link-button" onClick={() => setGroups(new Set(GROUPS.map(g => g.key)))}>Select all</button>
        <span className="spacer" />
        <button type="button" onClick={onClose}>Cancel</button>
        <button type="submit" className="primary" disabled={!valid}>{confirmLabel}</button>
      </div>
    </form>
  </dialog>;
}
