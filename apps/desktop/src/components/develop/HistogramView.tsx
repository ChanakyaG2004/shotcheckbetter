import type { Histogram } from '../../develop/renderer';

function path(bins: Uint32Array, peak: number): string {
  const width = 256, height = 80, step = width / bins.length;
  let d = `M0 ${height}`;
  bins.forEach((value, i) => { d += ` L${(i * step).toFixed(1)} ${(height - (Math.sqrt(value / peak) * height)).toFixed(1)}`; });
  return `${d} L${width} ${height} Z`;
}

export function HistogramView({ histogram }: { histogram: Histogram | null }) {
  if (!histogram) return <div className="histogram" aria-hidden="true" />;
  const peak = Math.max(1, ...histogram.red, ...histogram.green, ...histogram.blue);
  const total = histogram.luma.reduce((sum, value) => sum + value, 0) || 1;
  const percent = (n: number) => (n / total * 100).toFixed(1);
  return <figure className="histogram" aria-label="Histogram of the edited photo">
    <svg viewBox="0 0 256 80" preserveAspectRatio="none" aria-hidden="true">
      <path d={path(histogram.red, peak)} fill="rgb(220 70 70 / .55)" />
      <path d={path(histogram.green, peak)} fill="rgb(80 190 90 / .55)" />
      <path d={path(histogram.blue, peak)} fill="rgb(80 120 230 / .55)" />
    </svg>
    <figcaption className="muted">Shadows clipped {percent(histogram.clippedShadows)}% · Highlights clipped {percent(histogram.clippedHighlights)}%</figcaption>
  </figure>;
}
