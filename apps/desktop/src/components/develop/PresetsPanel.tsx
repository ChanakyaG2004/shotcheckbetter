import type { Preset } from '../../develop/presets';

interface Props {
  builtIn: Preset[]; user: Preset[];
  onHover: (preset: Preset | null) => void; onApply: (preset: Preset) => void;
  onSave: () => void; onDelete: (preset: Preset) => void;
}

/** Hover to preview on the photo; click to apply (one history step). */
export function PresetsPanel({ builtIn, user, onHover, onApply, onSave, onDelete }: Props) {
  const item = (preset: Preset) => <li key={preset.id} className="preset">
    <button onMouseEnter={() => onHover(preset)} onMouseLeave={() => onHover(null)} onFocus={() => onHover(preset)} onBlur={() => onHover(null)}
      onClick={() => onApply(preset)}>{preset.name}</button>
    {!preset.builtIn && <button className="preset-delete" aria-label={`Delete preset ${preset.name}`} onClick={() => onDelete(preset)}>×</button>}
  </li>;
  return <div className="presets">
    <h4>Your presets</h4>
    {user.length ? <ul>{user.map(item)}</ul> : <p className="muted hint">Save the current look to reuse it on other photos.</p>}
    <button className="link-button" onClick={onSave}>+ Save current settings as preset…</button>
    <h4>Built-in</h4>
    <ul>{builtIn.map(item)}</ul>
  </div>;
}
