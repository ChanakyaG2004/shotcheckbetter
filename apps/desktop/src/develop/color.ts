// Colour science for the develop pipeline (linear Rec.709/sRGB primaries, D65).
type Vec3 = [number, number, number];
export type Mat3 = [number, number, number, number, number, number, number, number, number]; // row-major

const RGB_TO_XYZ: Mat3 = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.0721750, 0.0193339, 0.1191920, 0.9503041];
const XYZ_TO_RGB: Mat3 = [3.2404542, -1.5371385, -0.4985314, -0.9692660, 1.8760108, 0.0415560, 0.0556434, -0.2040259, 1.0572252];
const BRADFORD: Mat3 = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
const BRADFORD_INV: Mat3 = [0.9869929, -0.1470543, 0.1599627, 0.4323053, 0.5183603, 0.0492912, -0.0085287, 0.0400428, 0.9684867];
export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function multiply(a: Mat3, b: Mat3): Mat3 {
  const out = new Array(9).fill(0) as Mat3;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) out[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
  return out;
}
export function apply(m: Mat3, v: Vec3): Vec3 {
  return [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
}

/** CIE 1931 xy of a Planckian radiator (Kim et al. cubic approximation, 1667–25000 K). */
export function planckianXy(kelvin: number): [number, number] {
  const t = Math.min(25000, Math.max(1667, kelvin));
  const x = t <= 4000
    ? -0.2661239e9 / t ** 3 - 0.2343589e6 / t ** 2 + 0.8776956e3 / t + 0.179910
    : -3.0258469e9 / t ** 3 + 2.1070379e6 / t ** 2 + 0.2226347e3 / t + 0.240390;
  const y = t <= 2222 ? -1.1063814 * x ** 3 - 1.34811020 * x ** 2 + 2.18555832 * x - 0.20219683
    : t <= 4000 ? -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867
      : 3.0817580 * x ** 3 - 5.87338670 * x ** 2 + 3.75112997 * x - 0.37001483;
  return [x, y];
}

const xyToUv = ([x, y]: [number, number]): [number, number] => { const d = -2 * x + 12 * y + 3; return [4 * x / d, 6 * y / d]; };
const uvToXy = ([u, v]: [number, number]): [number, number] => { const d = 2 * u - 8 * v + 4; return [3 * u / d, 2 * v / d]; };

/** Scene white for the sliders: temperature moves along the Planckian locus (in mired),
 * tint moves perpendicular to it in CIE 1960 uv (positive tint = magenta correction). */
export const REFERENCE_KELVIN = 6500;
export function sceneKelvin(temperature: number): number {
  return 1e6 / (1e6 / REFERENCE_KELVIN - temperature * 1.1);
}
function sceneWhite(temperature: number, tint: number): Vec3 {
  const kelvin = sceneKelvin(temperature);
  const uv = xyToUv(planckianXy(kelvin));
  const ahead = xyToUv(planckianXy(kelvin * 1.01));
  const tangent = [ahead[0] - uv[0], ahead[1] - uv[1]];
  const length = Math.hypot(tangent[0], tangent[1]) || 1;
  // Normal pointing toward green (+v side of the locus); assuming a greener scene white
  // makes the correction magenta, so positive tint moves the assumed white toward green.
  let normal: [number, number] = [-tangent[1] / length, tangent[0] / length];
  if (normal[1] < 0) normal = [-normal[0], -normal[1]];
  const shifted: [number, number] = [uv[0] + normal[0] * tint / 100 * 0.02, uv[1] + normal[1] * tint / 100 * 0.02];
  const [x, y] = uvToXy(shifted);
  return [x / y, 1, (1 - x - y) / y];
}

/** Bradford chromatic adaptation from the slider's scene white to the reference white, in linear RGB. */
export function whiteBalanceMatrix(temperature: number, tint: number): Mat3 {
  if (temperature === 0 && tint === 0) return IDENTITY;
  const from = apply(BRADFORD, sceneWhite(temperature, tint));
  const to = apply(BRADFORD, sceneWhite(0, 0));
  const scale: Mat3 = [to[0] / from[0], 0, 0, 0, to[1] / from[1], 0, 0, 0, to[2] / from[2]];
  const cat = multiply(BRADFORD_INV, multiply(scale, BRADFORD));
  const matrix = multiply(XYZ_TO_RGB, multiply(cat, RGB_TO_XYZ));
  // Keep neutral grey at the same brightness, so white balance never acts like exposure.
  const [r, g, b] = apply(matrix, [1, 1, 1]);
  const gain = 1 / (0.2126 * r + 0.7152 * g + 0.0722 * b);
  return matrix.map(v => v * gain) as Mat3;
}

/** Eyedropper: temperature and tint that make the clicked linear colour neutral. */
export function neutralise(rgb: Vec3): { temperature: number; tint: number } {
  const chroma = (t: number, m: number) => {
    const [r, g, b] = apply(whiteBalanceMatrix(t, m), rgb);
    const total = r + g + b || 1;
    return (r / total - 1 / 3) ** 2 + (g / total - 1 / 3) ** 2 + (b / total - 1 / 3) ** 2;
  };
  let best = { temperature: 0, tint: 0, error: chroma(0, 0) };
  for (let step = 20; step >= 0.25; step /= 2) {
    let improved = true;
    while (improved) {
      improved = false;
      for (const [dt, dm] of [[step, 0], [-step, 0], [0, step], [0, -step]]) {
        const t = Math.max(-100, Math.min(100, best.temperature + dt)), m = Math.max(-100, Math.min(100, best.tint + dm));
        const error = chroma(t, m);
        if (error < best.error - 1e-12) { best = { temperature: t, tint: m, error }; improved = true; }
      }
    }
  }
  return { temperature: Math.round(best.temperature), tint: Math.round(best.tint) };
}

/** IEEE 754 half-precision to float. */
export function halfToFloat(h: number): number {
  const sign = h & 0x8000 ? -1 : 1, exponent = (h >> 10) & 0x1f, fraction = h & 0x3ff;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

/** CSS colour for an Oklab lightness/chroma/hue (used to paint wheels and slider tracks). */
export function oklchCss(lightness: number, chroma: number, hueDegrees: number): string {
  const h = hueDegrees * Math.PI / 180, a = Math.cos(h) * chroma, b = Math.sin(h) * chroma;
  const l_ = lightness + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = lightness - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = lightness - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  const linear = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s];
  const encode = (x: number) => Math.round(255 * Math.min(1, Math.max(0, x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055)));
  return `rgb(${linear.map(encode).join(' ')})`;
}
