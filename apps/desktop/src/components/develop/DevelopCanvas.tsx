import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { croppedSize, DevelopRenderer, type Histogram } from '../../develop/renderer';
import { loadMaskBitmaps } from '../../develop/maskAssets';
import { bitmapAssets, type Bitmap } from '../../develop/masks';
import { activeVariants, loadPatches, type LoadedPatch } from '../../develop/retouch';
import type { EditSettings } from '../../develop/settings';
import type { DevelopSource } from '../../develop/source';

export type Zoom = 'fit' | number; // number: device pixels per full-resolution pixel (1 = 100%)
export type Tool = 'hand' | 'eyedropper';
/** What an overlay needs to map the screen to the photo: the visible crop region (0..1),
 * the canvas's css size, and css px per full-resolution pixel. */
export interface CanvasView { tile: [number, number, number, number]; display: { width: number; height: number }; scale: number }

interface Props {
  source: DevelopSource | null;
  fullSize: { width: number; height: number }; // full-resolution photo dimensions
  settings: EditSettings;
  before: EditSettings | null;     // shown instead of the edit (toggle) or beside it (split)
  split: boolean;
  cropMode: boolean;
  clipWarning: boolean;
  zoom: Zoom;
  tool: Tool;
  onZoom: (zoom: Zoom) => void;
  onNeedFullResolution: () => void;
  onPick: (point: { x: number; y: number }) => void; // eyedropper, crop-space 0..1
  onRenderer: (renderer: DevelopRenderer | null) => void;
  onHistogram: (histogram: Histogram) => void;
  onError: (message: string) => void;
  busy?: boolean; // an export is using the GPU: skip histogram readbacks (they stall on the GPU)
  showMask?: string | null;  // mask layer id to show as a red overlay
  maskInteractive?: boolean; // a mask is being dragged: compose at lower resolution
  children?: ReactNode | ((view: CanvasView) => ReactNode);
}

export function DevelopCanvas(props: Props) {
  const { source, fullSize, settings, before, split, cropMode, clipWarning, zoom, tool, onZoom, onNeedFullResolution, onPick, onRenderer, onHistogram, onError, busy, showMask, maskInteractive, children } = props;
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<DevelopRenderer | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [loaded, setLoaded] = useState(0);
  const [centre, setCentre] = useState({ x: 0.5, y: 0.5 });
  const lastHistogram = useRef(0);
  const [bitmaps, setBitmaps] = useState<Map<string, Bitmap>>(new Map());
  const [patches, setPatches] = useState<LoadedPatch[]>([]);
  const pan = useRef<{ x: number; y: number; start: { x: number; y: number }; moved: boolean } | null>(null);

  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!canvas.current) return;
    try { renderer.current = new DevelopRenderer(canvas.current, { preserveDrawingBuffer: true }); onRenderer(renderer.current); }
    catch (e) { onError(e instanceof Error ? e.message : 'GPU editing is unavailable.'); }
    return () => { renderer.current?.dispose(); renderer.current = null; onRenderer(null); };
  }, [onError, onRenderer]);

  useEffect(() => {
    if (!source || !renderer.current) return;
    try { renderer.current.setSource(source); setLoaded(n => n + 1); }
    catch (e) { onError(e instanceof Error ? e.message : 'Could not load the photo onto the GPU.'); }
  }, [source, onError]);

  // AI selections are stored as mask images; fetch them once they are referenced.
  const assetKey = bitmapAssets(settings.masks).join(',');
  useEffect(() => {
    if (!assetKey) return;
    let live = true;
    loadMaskBitmaps(settings.masks).then(map => { if (live) setBitmaps(map); }).catch(e => onError(e instanceof Error ? e.message : 'A mask could not be loaded.'));
    return () => { live = false; };
  }, [assetKey]);

  // AI removals: decoded patches, composited into the source on the GPU.
  const retouchKey = JSON.stringify(activeVariants(settings.retouch));
  useEffect(() => {
    let live = true;
    loadPatches(settings.retouch).then(list => { if (live) setPatches(list); }).catch(e => onError(e instanceof Error ? e.message : 'A removal could not be loaded.'));
    return () => { live = false; };
  }, [retouchKey]);

  const shown = before && !split ? before : settings;
  const effectiveZoom: Zoom = cropMode ? 'fit' : zoom;
  const frame = cropMode ? croppedSize({ ...shown, crop: { ...shown.crop, left: 0, top: 0, right: 1, bottom: 1 } }, fullSize.width, fullSize.height)
    : croppedSize(shown, fullSize.width, fullSize.height);
  const ratio = window.devicePixelRatio || 1;
  const fitScale = box.width && box.height ? Math.min(box.width / frame.width, box.height / frame.height) : 0; // css px per full px

  // Visible region of the crop (0..1) and the canvas's css size.
  let tile: [number, number, number, number] = [0, 0, 1, 1];
  let display = { width: Math.floor(frame.width * fitScale), height: Math.floor(frame.height * fitScale) };
  if (effectiveZoom !== 'fit') {
    const scale = effectiveZoom / ratio;
    const vw = box.width / (frame.width * scale), vh = box.height / (frame.height * scale);
    const cx = vw >= 1 ? 0.5 : Math.min(1 - vw / 2, Math.max(vw / 2, centre.x));
    const cy = vh >= 1 ? 0.5 : Math.min(1 - vh / 2, Math.max(vh / 2, centre.y));
    tile = [cx - vw / 2, cy - vh / 2, cx + vw / 2, cy + vh / 2];
    display = { width: Math.floor(box.width), height: Math.floor(box.height) };
  }

  // Ask for full resolution when the view needs more detail than the loaded source has.
  useEffect(() => {
    if (effectiveZoom === 'fit' || !source) return;
    if (source.width < fullSize.width && effectiveZoom > source.width / fullSize.width * 1.05) onNeedFullResolution();
  }, [effectiveZoom, source, fullSize.width, onNeedFullResolution]);

  useEffect(() => {
    const active = renderer.current;
    if (!active || !source || display.width < 2 || display.height < 2 || !loaded) return;
    const id = requestAnimationFrame(() => {
      // Device pixels, but never more than the loaded source can supply when fitted.
      const loadedScale = source.width / fullSize.width;
      let width: number, height: number;
      if (effectiveZoom === 'fit') {
        // Height follows width at the image's exact aspect, so the preview is never stretched.
        width = Math.max(1, Math.round(Math.min(display.width * ratio, frame.width * loadedScale)));
        height = Math.max(1, Math.round(width * frame.height / frame.width));
      } else {
        width = Math.max(1, Math.round(display.width * ratio)); height = Math.max(1, Math.round(display.height * ratio));
      }
      // Masks belong to the edit; "before" draws without them (matched by layer id in the renderer).
      active.setRetouch(before && !split ? [] : patches); // "before" shows the photo without removals
      active.setMasks(settings.masks, bitmaps, maskInteractive ? 1024 : 2048);
      const maskIndex = showMask && shown === settings ? active.maskIndex(showMask) : -1;
      // One draw: the edit, the "before" (toggle), or both halves (split).
      active.render(shown, width, height,
        { ignoreCrop: cropMode, clipWarning: clipWarning && shown === settings, tile, before: split && before ? before : undefined, showMask: maskIndex });
      const now = performance.now();
      if (!busy && now - lastHistogram.current > 120) { lastHistogram.current = now; onHistogram(active.histogram(shown)); }
    });
    return () => cancelAnimationFrame(id);
  });

  const toCrop = (event: React.PointerEvent | React.MouseEvent) => {
    const rect = canvas.current!.getBoundingClientRect();
    return { x: tile[0] + (event.clientX - rect.left) / rect.width * (tile[2] - tile[0]), y: tile[1] + (event.clientY - rect.top) / rect.height * (tile[3] - tile[1]) };
  };

  function pointerDown(event: React.PointerEvent) {
    if (cropMode) return;
    if (tool === 'eyedropper') { onPick(toCrop(event)); return; }
    (event.target as Element).setPointerCapture(event.pointerId);
    pan.current = { x: event.clientX, y: event.clientY, start: { x: (tile[0] + tile[2]) / 2, y: (tile[1] + tile[3]) / 2 }, moved: false };
  }
  function pointerMove(event: React.PointerEvent) {
    const state = pan.current;
    if (!state || effectiveZoom === 'fit') return;
    const dx = event.clientX - state.x, dy = event.clientY - state.y;
    if (Math.hypot(dx, dy) > 3) state.moved = true;
    const scale = effectiveZoom / ratio;
    setCentre({ x: state.start.x - dx / (frame.width * scale), y: state.start.y - dy / (frame.height * scale) });
  }
  function pointerUp(event: React.PointerEvent) {
    const state = pan.current;
    pan.current = null;
    if (!state || state.moved || cropMode) return;
    // Click without dragging: fit ⇄ 100% at the clicked point.
    if (effectiveZoom === 'fit') { setCentre(toCrop(event)); onZoom(1); } else onZoom('fit');
  }
  function wheel(event: React.WheelEvent) {
    if (cropMode) return;
    if (event.ctrlKey || event.metaKey) {
      const current = effectiveZoom === 'fit' ? fitScale * ratio : effectiveZoom;
      const next = Math.min(8, Math.max(fitScale * ratio, current * Math.exp(-event.deltaY * 0.01)));
      setCentre(toCrop(event));
      onZoom(next <= fitScale * ratio * 1.01 ? 'fit' : next);
    } else if (effectiveZoom !== 'fit') {
      const scale = effectiveZoom / ratio;
      setCentre(c => ({ x: c.x + event.deltaX / (frame.width * scale), y: c.y + event.deltaY / (frame.height * scale) }));
    }
  }

  const cursor = cropMode ? 'default' : tool === 'eyedropper' ? 'crosshair' : effectiveZoom === 'fit' ? 'zoom-in' : pan.current ? 'grabbing' : 'grab';
  return <div ref={container} className="develop-canvas" onWheel={wheel}>
    <div className="develop-frame" style={source ? { width: display.width, height: display.height } : { visibility: 'hidden' }}>
      <canvas ref={canvas} data-testid="develop-canvas" role="img" aria-label={before && !split ? 'Photo before edits' : 'Edited photo'}
        style={{ width: display.width, height: display.height, cursor }} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} />
      {split && before && <div className="split-labels" aria-hidden="true"><span>Before</span><span>After</span></div>}
      {typeof children === 'function' ? children({ tile, display, scale: display.width / (frame.width * (tile[2] - tile[0])) }) : children}
    </div>
    {!source && <p className="muted develop-loading" role="status">Loading photo…</p>}
  </div>;
}
