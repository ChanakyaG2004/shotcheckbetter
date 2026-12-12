import { useState } from 'react';
import { oklchCss } from '../../develop/color';
import { BANDS, type Band, type ColorMixer as Mixer, type HslBand } from '../../develop/settings';
import { Slider } from './Slider';

// Oklab hue of each band's centre (matches BAND_HUES in the shader).
const HUES: Record<Band, number> = { red: 20, orange: 55, yellow: 100, green: 140, aqua: 195, blue: 255, purple: 300, magenta: 340 };
const NAMES: Record<Band, string> = { red: 'Red', orange: 'Orange', yellow: 'Yellow', green: 'Green', aqua: 'Aqua', blue: 'Blue', purple: 'Purple', magenta: 'Magenta' };
type Tab = 'hue' | 'saturation' | 'luminance' | 'all';
const PROPERTY_LABEL: Record<keyof HslBand, string> = { hue: 'hue', saturation: 'saturation', luminance: 'luminance' };

function track(band: Band, property: keyof HslBand): string {
  const h = HUES[band];
  if (property === 'hue') return `linear-gradient(90deg, ${oklchCss(0.7, 0.15, h - 30)}, ${oklchCss(0.7, 0.15, h)}, ${oklchCss(0.7, 0.15, h + 30)})`;
  if (property === 'saturation') return `linear-gradient(90deg, ${oklchCss(0.7, 0, h)}, ${oklchCss(0.7, 0.17, h)})`;
  return `linear-gradient(90deg, ${oklchCss(0.3, 0.1, h)}, ${oklchCss(0.9, 0.08, h)})`;
}

export function ColorMixer({ mixer, onChange, onCommit }: { mixer: Mixer; onChange: (m: Mixer) => void; onCommit: (m: Mixer, label: string) => void }) {
  const [tab, setTab] = useState<Tab>('hue');
  const properties: (keyof HslBand)[] = tab === 'all' ? ['hue', 'saturation', 'luminance'] : [tab];
  const set = (band: Band, property: keyof HslBand, value: number): Mixer => ({ ...mixer, [band]: { ...mixer[band], [property]: value } });
  return <div className="color-mixer">
    <div className="segmented" role="tablist" aria-label="Colour mixer property">
      {(['hue', 'saturation', 'luminance', 'all'] as Tab[]).map(t => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)}</button>)}
    </div>
    {properties.map(property => <div key={property} className="mixer-group">
      {tab === 'all' && <h4>{property[0].toUpperCase() + property.slice(1)}</h4>}
      {BANDS.map(band => <Slider key={band} id={`mixer-${band}-${property}`} label={NAMES[band]} value={mixer[band][property]} min={-100} max={100} step={1}
        gradient={track(band, property)} onInput={v => onChange(set(band, property, v))}
        onCommit={v => onCommit(set(band, property, v), `${NAMES[band]} ${PROPERTY_LABEL[property]} ${v > 0 ? '+' : ''}${v}`)} />)}
    </div>)}
  </div>;
}
