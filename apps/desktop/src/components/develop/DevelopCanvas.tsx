import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { croppedSize, DevelopRenderer, type Histogram } from '../../develop/renderer';
import { DEFAULT_BASIC, type EditSettings } from '../../develop/settings';
import type { DevelopSource } from '../../develop/source';

interface Props {
  source: DevelopSource | null;
  settings: EditSettings;
  before: boolean;
  cropMode: boolean;
  onHistogram: (histogram: Histogram) => void;
  onError: (message: string) => void;
  children?: ReactNode; // overlays positioned over the rendered image (crop handles)
}

/** GPU preview: re-renders on every settings change, sized to fit its container. */
export function DevelopCanvas({ source, settings, before, cropMode, onHistogram, onError, children }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<DevelopRenderer | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [loaded, setLoaded] = useState(0);
  const lastHistogram = useRef(0);

  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!canvas.current) return;
    try { renderer.current = new DevelopRenderer(canvas.current, { preserveDrawingBuffer: true }); }
    catch (e) { onError(e instanceof Error ? e.message : 'GPU editing is unavailable.'); }
    return () => { renderer.current?.dispose(); renderer.current = null; };
  }, [onError]);

  useEffect(() => {
    if (!source || !renderer.current) return;
    try { renderer.current.setSource(source); setLoaded(n => n + 1); }
    catch (e) { onError(e instanceof Error ? e.message : 'Could not load the photo onto the GPU.'); }
  }, [source, onError]);

  const shown: EditSettings = before ? { ...settings, basic: DEFAULT_BASIC } : settings;
  const frame = source ? (cropMode ? { width: source.width, height: source.height } : croppedSize(shown, source.width, source.height)) : null;
  const scale = frame && box.width && box.height ? Math.min(box.width / frame.width, box.height / frame.height) : 0;
  const display = frame ? { width: Math.floor(frame.width * scale), height: Math.floor(frame.height * scale) } : null;

  useEffect(() => {
    const active = renderer.current;
    if (!active || !source || !display || display.width < 2 || display.height < 2 || !loaded) return;
    const id = requestAnimationFrame(() => {
      // Device pixels, but never more than the source has: upscaling adds GPU work and blur.
      const ratio = Math.min(window.devicePixelRatio || 1, frame!.width / display.width);
      active.render(shown, Math.round(display.width * ratio), Math.round(display.height * ratio), { ignoreCrop: cropMode });
      const now = performance.now();
      if (now - lastHistogram.current > 120) { lastHistogram.current = now; onHistogram(active.histogram(shown)); }
    });
    return () => cancelAnimationFrame(id);
  });

  return <div ref={container} className="develop-canvas">
    <div className="develop-frame" style={display ? { width: display.width, height: display.height } : { visibility: 'hidden' }}>
      <canvas ref={canvas} data-testid="develop-canvas" aria-label={before ? 'Photo before edits' : 'Edited photo'} role="img" style={display ?? undefined} />
      {children}
    </div>
    {!source && <p className="muted develop-loading" role="status">Loading photo…</p>}
  </div>;
}
