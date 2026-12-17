import { apply, halfToFloat, whiteBalanceMatrix, type Mat3 } from './color';
import { buildCurveLut, curveIsIdentity, LUT_SIZE } from './curve';
import { COPY_FRAGMENT, FRAGMENT, VERTEX } from './shaders';
import type { DevelopSource } from './source';
import { composeLayer, gridSize, type Bitmap } from './masks';
import { lensK, transformParams } from './geometry';
import { applyPatches, MAX_PATCH_UNIFORMS, patchesKey, placement, type LoadedPatch } from './retouch';
import { BANDS, PROFILE_OFFSETS, DEFAULT_BASIC, DEFAULT_LENS, DEFAULT_TRANSFORM, MAX_MASKS, type MaskLayer, DEFAULT_COLOR_GRADING, DEFAULT_COLOR_MIXER, orientedSize, type EditSettings, type GradeWheel } from './settings';

export interface Histogram { red: Uint32Array; green: Uint32Array; blue: Uint32Array; luma: Uint32Array; clippedHighlights: number; clippedShadows: number }
export interface RenderOptions { ignoreCrop?: boolean; clipWarning?: boolean; tile?: [number, number, number, number]; before?: EditSettings; showMask?: number }

function compile(gl: WebGL2RenderingContext, type: number, text: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Could not create a GPU shader.');
  gl.shaderSource(shader, text);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`Shader error: ${gl.getShaderInfoLog(shader)}`);
  return shader;
}

/** Output size in source pixels of the oriented, straightened, cropped image. */
export function croppedSize(settings: EditSettings, width: number, height: number): { width: number; height: number } {
  const frame = orientedSize(settings.crop, width, height);
  const { left, top, right, bottom } = settings.crop;
  return { width: Math.max(1, Math.round((right - left) * frame.width)), height: Math.max(1, Math.round((bottom - top) * frame.height)) };
}

const columnMajor = (m: Mat3) => new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
const gradeTint = (w: GradeWheel) => {
  const r = w.saturation / 100 * 0.09, a = w.hue * Math.PI / 180;
  return [Math.cos(a) * r, Math.sin(a) * r, w.luminance / 100 * 0.6, 0];
};
const colorActive = (s: EditSettings) => (s.profile ?? 'neutral') !== 'neutral' || s.basic.vibrance !== 0 || s.basic.saturation !== 0
  || JSON.stringify(s.color_mixer) !== JSON.stringify(DEFAULT_COLOR_MIXER)
  || ['shadows', 'midtones', 'highlights', 'global'].some(k => { const w = s.color_grading[k as 'global']; return w.saturation !== 0 || w.luminance !== 0; });

export class DevelopRenderer {
  readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly uniforms = new Map<string, WebGLUniformLocation | null>();
  private texture: WebGLTexture | null = null;
  private curveTexture: WebGLTexture;
  private curveKey = '';
  private target: { framebuffer: WebGLFramebuffer; texture: WebGLTexture; size: number } | null = null;
  private samples: { width: number; height: number; rgb: Float32Array } | null = null; // small grid for the eyedropper
  private copyProgram: WebGLProgram | null = null;
  private loaded: DevelopSource | null = null;
  private maskTexture: WebGLTexture | null = null;
  private maskShape = '';
  private patches: LoadedPatch[] = [];
  private uploadedPatches = '';
  private maskSlots: string[] = [];
  private maskCache = new Map<string, Uint8Array>();
  private maskLayers: MaskLayer[] = [];
  source: { width: number; height: number } | null = null;
  readonly mipmaps: boolean;

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas, options: { preserveDrawingBuffer?: boolean } = {}) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: options.preserveDrawingBuffer ?? false }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('This Mac does not support the GPU features ShotCheck needs for editing.');
    this.gl = gl;
    // Half-float render targets are needed to build mipmaps (clarity, texture, dehaze, colour noise).
    this.mipmaps = !!gl.getExtension('EXT_color_buffer_float');
    const program = gl.createProgram();
    if (!program) throw new Error('Could not create the GPU program.');
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`GPU program error: ${gl.getProgramInfoLog(program)}`);
    this.program = program;
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'aPosition');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    this.curveTexture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.curveTexture);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  }

  private u(name: string): WebGLUniformLocation | null {
    if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.program, name));
    return this.uniforms.get(name)!;
  }

  get maxTextureSize(): number { return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number; }

  /** AI removals to composite into the source (applied before every adjustment). */
  setRetouch(patches: LoadedPatch[]): void {
    this.patches = patches.slice(0, MAX_PATCH_UNIFORMS);
    if (this.loaded && patchesKey(this.patches) !== this.uploadedPatches) this.upload(this.loaded);
  }

  setSource(source: DevelopSource): void {
    if (source === this.loaded && patchesKey(this.patches) === this.uploadedPatches) return; // already on the GPU
    this.upload(source);
  }

  private upload(source: DevelopSource): void {
    const { gl } = this;
    if (source.width > this.maxTextureSize || source.height > this.maxTextureSize) {
      throw new Error(`This photo (${source.width} × ${source.height}) is larger than the GPU can edit (${this.maxTextureSize} px).`);
    }
    if (this.texture) gl.deleteTexture(this.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (this.mipmaps) {
      // Upload RGB, then copy into a mipmapped RGBA16F texture on the GPU.
      const upload = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, upload);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB16F, source.width, source.height, 0, gl.RGB, gl.HALF_FLOAT, source.halfs);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this.texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      const levels = Math.floor(Math.log2(Math.max(source.width, source.height))) + 1;
      gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA16F, source.width, source.height);
      const framebuffer = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);
      const copy = this.copyProgram ??= (() => {
        const program = gl.createProgram()!;
        gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
        gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, COPY_FRAGMENT));
        gl.bindAttribLocation(program, gl.getAttribLocation(this.program, 'aPosition'), 'aPosition');
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`GPU copy error: ${gl.getProgramInfoLog(program)}`);
        return program;
      })();
      gl.useProgram(copy);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, upload);
      gl.uniform1i(gl.getUniformLocation(copy, 'uRgb'), 4);
      const patchTexture = this.bindPatches(copy, source.width, source.height);
      gl.viewport(0, 0, source.width, source.height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (patchTexture) gl.deleteTexture(patchTexture);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(upload);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.useProgram(this.program);
    } else {
      this.texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      const patched = applyPatches(source, this.patches); // no float targets: composite on the CPU
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB16F, source.width, source.height, 0, gl.RGB, gl.HALF_FLOAT, patched.halfs);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.source = { width: source.width, height: source.height };
    this.loaded = source;
    this.uploadedPatches = patchesKey(this.patches);
    // Eyedropper grid: at most 1024 px on the long edge, each cell a 2×2 average.
    const step = Math.max(1, Math.ceil(Math.max(source.width, source.height) / 1024));
    const gw = Math.ceil(source.width / step), gh = Math.ceil(source.height / step);
    const rgb = new Float32Array(gw * gh * 3);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0, n = 0;
        for (let dy = 0; dy < Math.min(2, step); dy++) for (let dx = 0; dx < Math.min(2, step); dx++) {
          const sx = Math.min(source.width - 1, x * step + dx), sy = Math.min(source.height - 1, y * step + dy);
          sum += halfToFloat(source.halfs[(sy * source.width + sx) * 3 + c]); n++;
        }
        rgb[(y * gw + x) * 3 + c] = sum / n;
      }
    }
    this.samples = { width: gw, height: gh, rgb };
  }

  /** Linear RGB of the source at a normalised position (eyedropper), averaged over a small area. */
  sampleSource(u: number, v: number): [number, number, number] | null {
    if (!this.samples) return null;
    const { width, height, rgb } = this.samples;
    const cx = Math.round(u * (width - 1)), cy = Math.round(v * (height - 1));
    const sum = [0, 0, 0]; let n = 0;
    for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) {
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const i = (y * width + x) * 3;
      sum[0] += rgb[i]; sum[1] += rgb[i + 1]; sum[2] += rgb[i + 2]; n++;
    }
    return n ? [sum[0] / n, sum[1] / n, sum[2] / n] : null;
  }

  /** Upload the active patches as one RGBA8 texture array (unit 6) and set the copy pass's
   * uniforms. Returns the texture so the caller can free it after the pass. */
  private bindPatches(program: WebGLProgram, width: number, height: number): WebGLTexture | null {
    const { gl } = this;
    const patches = this.patches;
    gl.uniform1i(gl.getUniformLocation(program, 'uPatchCount'), patches.length);
    if (!patches.length) return null;
    const layerWidth = Math.max(...patches.map(p => p.width)), layerHeight = Math.max(...patches.map(p => p.height));
    const texture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, layerWidth, layerHeight, patches.length);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const boxes: number[] = [], info: number[] = [];
    patches.forEach((patch, index) => {
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, index, patch.width, patch.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, patch.rgba);
      const { box, exact } = placement(patch.variant, patch.width, patch.height, width, height);
      boxes.push(...box); info.push(patch.width, patch.height, patch.variant.scale, exact ? 1 : 0);
    });
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, v);
    gl.uniform1i(gl.getUniformLocation(program, 'uPatches'), 6);
    gl.uniform4fv(gl.getUniformLocation(program, 'uPatchBox'), boxes);
    gl.uniform4fv(gl.getUniformLocation(program, 'uPatchInfo'), info);
    gl.uniform2f(gl.getUniformLocation(program, 'uLayerSize'), layerWidth, layerHeight);
    return texture;
  }

  /** Compose enabled mask layers (source space) and upload them. Each layer is composed only
   * when it changes (cached by content), so editing one mask leaves the others alone.
   * `maxEdge` lowers the grid while dragging, for responsiveness; release re-renders at 2048. */
  setMasks(layers: MaskLayer[], bitmaps: Map<string, Bitmap>, maxEdge = 2048): void {
    if (!this.source) return;
    const enabled = layers.filter(l => l.enabled && l.components.length).slice(0, MAX_MASKS);
    this.maskLayers = enabled;
    const { gl } = this;
    const { width, height } = gridSize(this.source.width, this.source.height, maxEdge);
    const depth = Math.max(1, enabled.length);
    const shape = `${width}x${height}x${depth}`;
    if (!this.maskTexture || shape !== this.maskShape) {
      if (this.maskTexture) gl.deleteTexture(this.maskTexture);
      this.maskTexture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.maskTexture);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, width, height, depth);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, v);
      this.maskShape = shape;
      this.maskSlots = [];
    }
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.maskTexture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    enabled.forEach((layer, index) => {
      const loaded = layer.components.filter(c => c.kind === 'bitmap' && c.asset && bitmaps.has(c.asset)).map(c => c.asset);
      const key = JSON.stringify([width, height, layer.components, layer.invert, layer.amount, loaded]);
      if (this.maskSlots[index] === key) return;
      let bytes = this.maskCache.get(key);
      if (bytes) this.maskCache.delete(key); // refresh its place in the LRU order
      else {
        const grid = composeLayer(layer, width, height, bitmaps);
        bytes = new Uint8Array(grid.data.length);
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.round(Math.min(1, Math.max(0, grid.data[i])) * 255);
      }
      this.maskCache.set(key, bytes);
      while (this.maskCache.size > 24) this.maskCache.delete(this.maskCache.keys().next().value!);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, index, width, height, 1, gl.RED, gl.UNSIGNED_BYTE, bytes);
      this.maskSlots[index] = key;
    });
  }

  /** Index of a layer among the uploaded (enabled) masks, for the overlay. */
  maskIndex(id: string): number { return this.maskLayers.findIndex(l => l.id === id); }

  private bindMasks(settings: EditSettings, showMask: number | undefined): void {
    const { gl } = this;
    if (!this.maskTexture) {
      this.maskTexture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.maskTexture);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, 1, 1, 1);
    }
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.maskTexture);
    gl.uniform1i(this.u('uMasks'), 5);
    // Layers come from the settings being drawn (e.g. "before" has none), matched by id.
    const active = (settings.masks ?? []).filter(l => l.enabled && l.components.length);
    const layers = this.maskLayers.map(l => active.find(a => a.id === l.id));
    gl.uniform1i(this.u('uMaskCount'), layers.some(Boolean) ? layers.length : 0);
    gl.uniform1i(this.u('uShowMask'), showMask ?? -1);
    const A: number[] = [], B: number[] = [], C: number[] = [], W: number[] = [];
    for (let i = 0; i < MAX_MASKS; i++) {
      const a = layers[i]?.adjustments;
      if (!a) { A.push(0, 0, 0, 0); B.push(0, 0, 0, 0); C.push(0, 0, 0, 0); W.push(1, 1, 1, 0); continue; }
      A.push(a.exposure, a.contrast / 100, a.highlights / 100, a.shadows / 100);
      B.push(a.whites / 100, a.blacks / 100, a.saturation / 100, a.clarity / 100);
      C.push(a.texture / 100, a.dehaze / 100, a.sharpness / 100, 0);
      const [r, g, b] = apply(whiteBalanceMatrix(a.temperature, a.tint), [1, 1, 1]);
      W.push(r, g, b, 0);
    }
    gl.uniform4fv(this.u('uLocalA'), new Float32Array(A));
    gl.uniform4fv(this.u('uLocalB'), new Float32Array(B));
    gl.uniform4fv(this.u('uLocalC'), new Float32Array(C));
    gl.uniform4fv(this.u('uLocalWB'), new Float32Array(W));
  }

  private uploadCurve(settings: EditSettings): boolean {
    if (curveIsIdentity(settings.tone_curve)) return false;
    const key = JSON.stringify(settings.tone_curve);
    if (key !== this.curveKey) {
      const { gl } = this;
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.curveTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, LUT_SIZE, 1, 0, gl.RGBA, gl.FLOAT, buildCurveLut(settings.tone_curve));
      this.curveKey = key;
    }
    return true;
  }

  private draw(settings: EditSettings, viewport: [number, number] | [number, number, number, number], tile: [number, number, number, number], options: RenderOptions): void {
    const { gl } = this;
    if (!this.source || !this.texture) throw new Error('No photo loaded.');
    const b = { ...DEFAULT_BASIC, ...settings.basic }, d = settings.detail, fx = settings.effects;
    const grading = { ...DEFAULT_COLOR_GRADING, ...settings.color_grading };
    const crop = options.ignoreCrop ? { ...settings.crop, left: 0, top: 0, right: 1, bottom: 1 } : settings.crop;
    gl.useProgram(this.program);
    if (viewport.length === 4) gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]); else gl.viewport(0, 0, viewport[0], viewport[1]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(this.u('uSource'), 0);
    const curveOn = this.uploadCurve(settings);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.curveTexture);
    gl.uniform1i(this.u('uCurve'), 1);
    gl.uniform1i(this.u('uCurveOn'), curveOn ? 1 : 0);
    gl.uniform2f(this.u('uSourceSize'), this.source.width, this.source.height);
    gl.uniform1f(this.u('uLodScale'), Math.max(0, Math.log2(Math.max(this.source.width, this.source.height) / 2048)));
    gl.uniform4f(this.u('uCrop'), crop.left, crop.top, crop.right, crop.bottom);
    gl.uniform1f(this.u('uAngle'), (crop.angle * Math.PI) / 180);
    gl.uniform1i(this.u('uRotation'), crop.rotation);
    gl.uniform1i(this.u('uFlip'), crop.flip_horizontal ? 1 : 0);
    const transform = transformParams(settings.transform ?? DEFAULT_TRANSFORM), lens = settings.lens ?? DEFAULT_LENS;
    gl.uniform1i(this.u('uTransformOn'), transform.active ? 1 : 0);
    gl.uniform4f(this.u('uTransformA'), ...transform.a);
    gl.uniform3f(this.u('uTransformB'), ...transform.b);
    gl.uniform4f(this.u('uLens'), lensK(lens), lens.vignetting / 100, 1.5 + (lens.vignette_midpoint / 100) * 2.5, 0);
    gl.uniform2f(this.u('uCA'), lens.ca_red / 100 * 0.003, lens.ca_blue / 100 * 0.003);
    gl.uniform4f(this.u('uTile'), ...tile);
    gl.uniformMatrix3fv(this.u('uWhiteBalance'), false, columnMajor(whiteBalanceMatrix(b.temperature, b.tint)));
    gl.uniform1f(this.u('uExposure'), b.exposure);
    for (const key of ['contrast', 'highlights', 'shadows', 'whites', 'blacks', 'texture', 'clarity', 'dehaze', 'vibrance', 'saturation'] as const) {
      const offset = (PROFILE_OFFSETS[settings.profile ?? 'neutral'] as Record<string, number | undefined>)[key] ?? 0;
      gl.uniform1f(this.u(`u${key[0].toUpperCase()}${key.slice(1)}`), (b[key] + offset) / 100);
    }
    gl.uniform1i(this.u('uColorOn'), colorActive(settings) ? 1 : 0);
    gl.uniform3fv(this.u('uHsl'), new Float32Array(BANDS.flatMap(band => {
      const v = settings.color_mixer[band] ?? { hue: 0, saturation: 0, luminance: 0 };
      return [v.hue / 100, v.saturation / 100, v.luminance / 100];
    })));
    gl.uniform4fv(this.u('uGrade'), new Float32Array([grading.shadows, grading.midtones, grading.highlights, grading.global].flatMap(gradeTint)));
    gl.uniform1f(this.u('uGradeBlending'), grading.blending / 100);
    gl.uniform1f(this.u('uGradeBalance'), grading.balance / 100);
    gl.uniform1f(this.u('uSharpenAmount'), d.sharpen_amount / 100);
    gl.uniform1f(this.u('uSharpenRadius'), d.sharpen_radius);
    gl.uniform1f(this.u('uSharpenDetail'), d.sharpen_detail / 100);
    gl.uniform1f(this.u('uSharpenMasking'), d.sharpen_masking / 100);
    gl.uniform1f(this.u('uLumaNoise'), d.luminance_noise / 100);
    gl.uniform1f(this.u('uColorNoise'), this.mipmaps ? d.color_noise / 100 : 0);
    gl.uniform1f(this.u('uVignetteAmount'), fx.vignette_amount / 100);
    gl.uniform1f(this.u('uVignetteMidpoint'), fx.vignette_midpoint / 100);
    gl.uniform1f(this.u('uVignetteRoundness'), fx.vignette_roundness / 100);
    gl.uniform1f(this.u('uVignetteFeather'), fx.vignette_feather / 100);
    gl.uniform1f(this.u('uVignetteHighlights'), fx.vignette_highlights / 100);
    gl.uniform1f(this.u('uGrainAmount'), fx.grain_amount / 100);
    gl.uniform1f(this.u('uGrainSize'), fx.grain_size / 100);
    gl.uniform1f(this.u('uGrainRoughness'), fx.grain_roughness / 100);
    gl.uniform1i(this.u('uClipWarning'), options.clipWarning ? 1 : 0);
    this.bindMasks(settings, options.showMask);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Draw to the canvas itself (the on-screen preview). `tile` selects the visible region when zoomed. */
  render(settings: EditSettings, width: number, height: number, options: RenderOptions = {}): void {
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    const tile = options.tile ?? [0, 0, 1, 1];
    if (!options.before) { this.draw(settings, [width, height], tile, options); return; }
    // Split before/after: left half shows the "before" settings, right half the edit.
    const half = Math.floor(width / 2), middle = tile[0] + (tile[2] - tile[0]) * (half / width);
    this.draw(options.before, [0, 0, half, height], [tile[0], tile[1], middle, tile[3]], options);
    this.draw(settings, [half, 0, width - half, height], [middle, tile[1], tile[2], tile[3]], options);
  }

  private bindTarget(size: number): void {
    const { gl } = this;
    if (!this.target || this.target.size < size) {
      if (this.target) { gl.deleteFramebuffer(this.target.framebuffer); gl.deleteTexture(this.target.texture); }
      const texture = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, size, size);
      const framebuffer = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      this.target = { framebuffer, texture, size };
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target.framebuffer);
  }

  /** Render `width` x `height` output offscreen in tiles; returns top-down RGBA rows. */
  renderPixels(settings: EditSettings, width: number, height: number, tileSize = 2048, onProgress?: (done: number) => void): Uint8ClampedArray<ArrayBuffer> {
    const { gl } = this;
    const output = new Uint8ClampedArray(new ArrayBuffer(width * height * 4));
    const size = Math.min(tileSize, Math.max(width, height));
    this.bindTarget(size);
    const tile = new Uint8Array(size * size * 4);
    const tiles = Math.ceil(width / size) * Math.ceil(height / size);
    let done = 0;
    for (let y0 = 0; y0 < height; y0 += size) {
      for (let x0 = 0; x0 < width; x0 += size) {
        const w = Math.min(size, width - x0), h = Math.min(size, height - y0);
        this.draw(settings, [w, h], [x0 / width, y0 / height, (x0 + w) / width, (y0 + h) / height], {});
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, tile);
        for (let row = 0; row < h; row++) {
          const from = (h - 1 - row) * w * 4; // framebuffer rows are bottom-up
          output.set(tile.subarray(from, from + w * 4), ((y0 + row) * width + x0) * 4);
        }
        onProgress?.(++done / tiles);
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return output;
  }

  /** Full-resolution export: render in horizontal bands (tiles of up to 2048 px) and hand
   * each finished band to \`onBand\` (top-down rows; RGBA 8-bit, or RGB 16-bit when \`sixteenBit\`).
   * Only one band is ever held in memory, and the event loop runs between tiles. */
  async streamBands(
    settings: EditSettings, width: number, height: number, sixteenBit: boolean,
    onBand: (band: Uint8Array<ArrayBuffer> | Uint16Array<ArrayBuffer>, y: number, rows: number) => Promise<void>,
    onProgress?: (done: number) => void,
  ): Promise<void> {
    const { gl } = this;
    if (sixteenBit && !this.mipmaps) throw new Error('16-bit export needs GPU float render targets, which this Mac does not provide.');
    const size = Math.min(2048, Math.max(width, height));
    const texture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, sixteenBit ? gl.RGBA32F : gl.RGBA8, size, size);
    const framebuffer = gl.createFramebuffer()!;
    const tile8 = sixteenBit ? null : new Uint8Array(size * size * 4);
    const tile32 = sixteenBit ? new Float32Array(size * size * 4) : null;
    const tiles = Math.ceil(width / size) * Math.ceil(height / size);
    let done = 0;
    try {
      for (let y0 = 0; y0 < height; y0 += size) {
        const rows = Math.min(size, height - y0);
        const band = sixteenBit ? new Uint16Array(new ArrayBuffer(width * rows * 6)) : new Uint8Array(new ArrayBuffer(width * rows * 4));
        for (let x0 = 0; x0 < width; x0 += size) {
          const w = Math.min(size, width - x0);
          gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
          this.draw(settings, [w, rows], [x0 / width, y0 / height, (x0 + w) / width, (y0 + rows) / height], {});
          if (tile32) {
            gl.readPixels(0, 0, w, rows, gl.RGBA, gl.FLOAT, tile32);
            const out = band as Uint16Array;
            for (let row = 0; row < rows; row++) {
              const from = (rows - 1 - row) * w * 4, to = (row * width + x0) * 3; // framebuffer rows are bottom-up
              for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) out[to + x * 3 + c] = Math.round(Math.min(1, Math.max(0, tile32[from + x * 4 + c])) * 65535);
            }
          } else {
            gl.readPixels(0, 0, w, rows, gl.RGBA, gl.UNSIGNED_BYTE, tile8!);
            const out = band as Uint8Array;
            for (let row = 0; row < rows; row++) {
              const from = (rows - 1 - row) * w * 4;
              out.set(tile8!.subarray(from, from + w * 4), (row * width + x0) * 4);
            }
          }
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          onProgress?.(++done / tiles);
          await new Promise(resolve => setTimeout(resolve, 0)); // keep the interface responsive
        }
        await onBand(band, y0, rows);
      }
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(texture);
    }
  }

  histogram(settings: EditSettings, bins = 64): Histogram {
    if (!this.source) throw new Error('No photo loaded.');
    const full = croppedSize(settings, this.source.width, this.source.height);
    const scale = Math.min(1, 256 / Math.max(full.width, full.height));
    const width = Math.max(1, Math.round(full.width * scale)), height = Math.max(1, Math.round(full.height * scale));
    const pixels = this.renderPixels(settings, width, height, 256);
    const histogram: Histogram = { red: new Uint32Array(bins), green: new Uint32Array(bins), blue: new Uint32Array(bins), luma: new Uint32Array(bins), clippedHighlights: 0, clippedShadows: 0 };
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      histogram.red[(r * bins) >> 8]++; histogram.green[(g * bins) >> 8]++; histogram.blue[(b * bins) >> 8]++;
      histogram.luma[(Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b) * bins) >> 8]++;
      if (r >= 255 || g >= 255 || b >= 255) histogram.clippedHighlights++;
      if (r === 0 && g === 0 && b === 0) histogram.clippedShadows++;
    }
    return histogram;
  }

  dispose(): void {
    const { gl } = this;
    if (this.texture) gl.deleteTexture(this.texture);
    if (this.target) { gl.deleteFramebuffer(this.target.framebuffer); gl.deleteTexture(this.target.texture); }
    gl.deleteTexture(this.curveTexture);
    gl.deleteProgram(this.program);
    if (this.copyProgram) gl.deleteProgram(this.copyProgram);
    if (this.maskTexture) gl.deleteTexture(this.maskTexture);
    this.maskTexture = null; this.maskShape = ''; this.maskSlots = []; this.maskCache.clear();
    this.texture = null; this.target = null; this.source = null; this.samples = null; this.loaded = null; this.copyProgram = null;
  }
}
