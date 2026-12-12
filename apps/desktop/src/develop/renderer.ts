import { halfToFloat, whiteBalanceMatrix, type Mat3 } from './color';
import { buildCurveLut, curveIsIdentity, LUT_SIZE } from './curve';
import { FRAGMENT, VERTEX } from './shaders';
import type { DevelopSource } from './source';
import { BANDS, DEFAULT_BASIC, DEFAULT_COLOR_GRADING, DEFAULT_COLOR_MIXER, orientedSize, type EditSettings, type GradeWheel } from './settings';

export interface Histogram { red: Uint32Array; green: Uint32Array; blue: Uint32Array; luma: Uint32Array; clippedHighlights: number; clippedShadows: number }
export interface RenderOptions { ignoreCrop?: boolean; clipWarning?: boolean; tile?: [number, number, number, number]; before?: EditSettings }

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
const colorActive = (s: EditSettings) => s.basic.vibrance !== 0 || s.basic.saturation !== 0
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
  private pixels: Uint16Array | null = null; // RGBA halfs, kept for the eyedropper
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

  setSource(source: DevelopSource): void {
    const { gl } = this;
    if (source.width > this.maxTextureSize || source.height > this.maxTextureSize) {
      throw new Error(`This photo (${source.width} × ${source.height}) is larger than the GPU can edit (${this.maxTextureSize} px).`);
    }
    const count = source.width * source.height;
    const rgba = new Uint16Array(count * 4);
    for (let i = 0, j = 0; i < count; i++, j += 3) {
      rgba[i * 4] = source.halfs[j]; rgba[i * 4 + 1] = source.halfs[j + 1]; rgba[i * 4 + 2] = source.halfs[j + 2]; rgba[i * 4 + 3] = 0x3c00;
    }
    if (this.texture) gl.deleteTexture(this.texture);
    this.texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, source.width, source.height, 0, gl.RGBA, gl.HALF_FLOAT, rgba);
    if (this.mipmaps) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, this.mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.source = { width: source.width, height: source.height };
    this.pixels = rgba;
  }

  /** Linear RGB of the source at a normalised source position (eyedropper), averaged over 5×5. */
  sampleSource(u: number, v: number): [number, number, number] | null {
    if (!this.pixels || !this.source) return null;
    const { width, height } = this.source;
    const cx = Math.round(u * (width - 1)), cy = Math.round(v * (height - 1));
    const sum = [0, 0, 0]; let n = 0;
    for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) {
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const i = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) sum[c] += halfToFloat(this.pixels[i + c]);
      n++;
    }
    return n ? [sum[0] / n, sum[1] / n, sum[2] / n] : null;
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
    gl.uniform4f(this.u('uTile'), ...tile);
    gl.uniformMatrix3fv(this.u('uWhiteBalance'), false, columnMajor(whiteBalanceMatrix(b.temperature, b.tint)));
    gl.uniform1f(this.u('uExposure'), b.exposure);
    for (const key of ['contrast', 'highlights', 'shadows', 'whites', 'blacks', 'texture', 'clarity', 'dehaze', 'vibrance', 'saturation'] as const) {
      gl.uniform1f(this.u(`u${key[0].toUpperCase()}${key.slice(1)}`), b[key] / 100);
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

  /** Like renderPixels, but in 32-bit float (for 16-bit TIFF): top-down RGB, 0..1 encoded sRGB. */
  renderFloat(settings: EditSettings, width: number, height: number, tileSize = 2048, onProgress?: (done: number) => void): Float32Array {
    const { gl } = this;
    if (!this.mipmaps) throw new Error('16-bit export needs GPU float render targets, which this Mac does not provide.');
    const output = new Float32Array(width * height * 3);
    const size = Math.min(tileSize, Math.max(width, height));
    const texture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, size, size);
    const framebuffer = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const tile = new Float32Array(size * size * 4);
    const tiles = Math.ceil(width / size) * Math.ceil(height / size);
    let done = 0;
    try {
      for (let y0 = 0; y0 < height; y0 += size) {
        for (let x0 = 0; x0 < width; x0 += size) {
          const w = Math.min(size, width - x0), h = Math.min(size, height - y0);
          this.draw(settings, [w, h], [x0 / width, y0 / height, (x0 + w) / width, (y0 + h) / height], {});
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, tile);
          for (let row = 0; row < h; row++) {
            const from = (h - 1 - row) * w * 4, to = ((y0 + row) * width + x0) * 3;
            for (let x = 0; x < w; x++) {
              output[to + x * 3] = tile[from + x * 4]; output[to + x * 3 + 1] = tile[from + x * 4 + 1]; output[to + x * 3 + 2] = tile[from + x * 4 + 2];
            }
          }
          onProgress?.(++done / tiles);
        }
      }
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(texture);
    }
    return output;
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
    this.texture = null; this.target = null; this.source = null; this.pixels = null;
  }
}
