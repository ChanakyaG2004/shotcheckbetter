import type { ExportOptions } from '../develop/exportImage';

const SIZES: { label: string; value: number | null }[] = [
  { label: 'Full size', value: null }, { label: 'Long edge 4096 px', value: 4096 }, { label: 'Long edge 2560 px', value: 2560 },
  { label: 'Long edge 2048 px', value: 2048 }, { label: 'Long edge 1080 px', value: 1080 },
];

export function ExportOptionsForm({ options, onChange }: { options: ExportOptions; onChange: (o: ExportOptions) => void }) {
  return <div className="export-form">
    <label className="field inline"><span>Format</span>
      <select value={options.format} onChange={e => onChange({ ...options, format: e.target.value as ExportOptions['format'] })}>
        <option value="jpeg">JPEG</option><option value="tiff16">TIFF (16-bit)</option><option value="png">PNG</option>
      </select></label>
    {options.format === 'jpeg' && <label className="field inline"><span>Quality</span>
      <input type="range" min={40} max={100} value={options.quality} onChange={e => onChange({ ...options, quality: Number(e.target.value) })} aria-label="JPEG quality" />
      <output>{options.quality}</output></label>}
    <label className="field inline"><span>Size</span>
      <select value={options.longEdge ?? ''} onChange={e => onChange({ ...options, longEdge: e.target.value ? Number(e.target.value) : null })}>
        {SIZES.map(size => <option key={size.label} value={size.value ?? ''}>{size.label}</option>)}
      </select></label>
    {options.format !== 'tiff16' && <label className="check"><input type="checkbox" checked={!options.keepLocation} onChange={e => onChange({ ...options, keepLocation: !e.target.checked })} />Remove location information</label>}
    <p className="muted hint">sRGB colour profile embedded{options.format !== 'tiff16' ? ' · camera details kept' : ''}.</p>
  </div>;
}
