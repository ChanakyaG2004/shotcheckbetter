import { FRAGMENT, VERTEX } from './shaders';
import type { DevelopSource } from './source';
import { whiteBalance, type EditSettings } from './settings';

type Uniforms = Record<string, WebGLUniformLocation | null>;
const UNIFORMS = ['uSource', 'uSourceSize', 'uCrop', 'uAngle', 'uTile', 'uWhiteBalance', 'uExposure',
  'uContrast', 'uHighlights', 'uShadows', 'uWhites', 'uBlacks', 'uVibrance', 'uSaturation'];

export interface Histogram { red: Uint32Array; green: Uint32Array; blue: Uint32Array; luma: Uint32Array; clippedHighlights: number; clippedShadows: number }

function compile(gl: WebGL2RenderingContext, type: number, text: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Could not create a GPU shader.');
  gl.shaderSource(shader, text);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`Shader error: ${gl.getShaderInfoLog(shader)}`);
  return shader;
}

/** Output size in pixels of the cropped, straightened image at source resolution. */
export function croppedSize(settings: EditSettings, width: number, height: number): { width: number; height: number } {
  const { left, top, right, bottom } = settings.crop;
  return { width: Math.max(1, Math.round((right - left) * width)), height: Math.max(1, Math.round((bottom - top) * height)) };
}

export class DevelopRenderer {
  readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly uniforms: Uniforms = {};
  private texture: WebGLTexture | null = null;
  private target: { framebuffer: WebGLFramebuffer; texture: WebGLTexture; size: number } | null = null;
  source: { width: number; height: number } | null = null;

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas, options: { preserveDrawingBuffer?: boolean } = {}) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: options.preserveDrawingBuffer ?? false }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('This Mac does not support the GPU features ShotCheck needs for editing.');
    this.gl = gl;
    const program = gl.createProgram();
    if (!program) throw new Error('Could not create the GPU program.');
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`GPU program error: ${gl.getProgramInfoLog(program)}`);
    this.program = program;
    gl.useProgram(program);
    for (const name of UNIFORMS) this.uniforms[name] = gl.getUniformLocation(program, name);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); // one covering triangle
    const position = gl.getAttribLocation(program, 'aPosition');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  }

  get maxTextureSize(): number { return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number; }

  setSource(source: DevelopSource): void {
    const { gl } = this;
    if (source.width > this.maxTextureSize || source.height > this.maxTextureSize) {
      throw new Error(`This photo (${source.width} × ${source.height}) is larger than the GPU can edit (${this.maxTextureSize} px).`);
    }
    if (this.texture) gl.deleteTexture(this.texture);
    this.texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB16F, source.width, source.height, 0, gl.RGB, gl.HALF_FLOAT, source.halfs);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.source = { width: source.width, height: source.height };
  }

  private draw(settings: EditSettings, viewport: [number, number], tile: [number, number, number, number], ignoreCrop: boolean): void {
    const { gl, uniforms: u } = this;
    if (!this.source || !this.texture) throw new Error('No photo loaded.');
    const b = settings.basic, crop = ignoreCrop ? { left: 0, top: 0, right: 1, bottom: 1, angle: settings.crop.angle } : settings.crop;
    gl.useProgram(this.program);
    gl.viewport(0, 0, viewport[0], viewport[1]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(u.uSource, 0);
    gl.uniform2f(u.uSourceSize, this.source.width, this.source.height);
    gl.uniform4f(u.uCrop, crop.left, crop.top, crop.right, crop.bottom);
    gl.uniform1f(u.uAngle, (crop.angle * Math.PI) / 180);
    gl.uniform4f(u.uTile, ...tile);
    gl.uniform3f(u.uWhiteBalance, ...whiteBalance(b.temperature, b.tint));
    gl.uniform1f(u.uExposure, b.exposure);
    gl.uniform1f(u.uContrast, b.contrast / 100);
    gl.uniform1f(u.uHighlights, b.highlights / 100);
    gl.uniform1f(u.uShadows, b.shadows / 100);
    gl.uniform1f(u.uWhites, b.whites / 100);
    gl.uniform1f(u.uBlacks, b.blacks / 100);
    gl.uniform1f(u.uVibrance, b.vibrance / 100);
    gl.uniform1f(u.uSaturation, b.saturation / 100);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Draw to the canvas itself (the on-screen preview). */
  render(settings: EditSettings, width: number, height: number, options: { ignoreCrop?: boolean } = {}): void {
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    this.draw(settings, [width, height], [0, 0, 1, 1], options.ignoreCrop ?? false);
  }

  private bindTarget(size: number): void {
    const { gl } = this;
    if (!this.target || this.target.size < size) {
      if (this.target) { gl.deleteFramebuffer(this.target.framebuffer); gl.deleteTexture(this.target.texture); }
      const texture = gl.createTexture()!;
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
        this.draw(settings, [w, h], [x0 / width, y0 / height, (x0 + w) / width, (y0 + h) / height], false);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, tile);
        for (let row = 0; row < h; row++) {
          // Framebuffer rows are bottom-up; output rows are top-down.
          const from = (h - 1 - row) * w * 4;
          output.set(tile.subarray(from, from + w * 4), ((y0 + row) * width + x0) * 4);
        }
        onProgress?.(++done / tiles);
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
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
    gl.deleteProgram(this.program);
    this.texture = null; this.target = null; this.source = null;
  }
}
