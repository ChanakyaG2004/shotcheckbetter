// One pipeline for preview, histogram, and export. Scene-linear light (Rec.709 primaries,
// extended range). Every stage is exactly identity at its defaults and is skipped when off.
//
// Order: geometry → noise reduction → dehaze → white balance → exposure → texture/clarity →
// basic tone (luminance only) → tone curve (per channel, encoded) → colour mixer, grading,
// vibrance/saturation (Oklab) → sharpening → vignette → grain → output.
export const VERTEX = `#version 300 es
in vec2 aPosition;
out vec2 vUV;
void main() {
  vUV = vec2(aPosition.x * 0.5 + 0.5, 0.5 - aPosition.y * 0.5); // y = 0 at the top
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

export const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 outColor;

uniform sampler2D uSource;     // RGBA16F, mipmapped
uniform sampler2D uCurve;      // RGBA16F 1024x1: r,g,b channel curves, a = composite curve
uniform vec2 uSourceSize;
uniform float uLodScale;       // log2(longest source edge / 2048): keeps large effects size-relative
uniform vec4 uCrop;            // left, top, right, bottom (0..1 of the oriented, straightened frame)
uniform float uAngle;          // straighten, radians
uniform int uRotation;         // 0, 90, 180, 270 (clockwise)
uniform bool uFlip;
uniform bool uTransformOn;
uniform vec4 uTransformA;      // kv, kh, rotate (rad), aspect   (see geometry.ts)
uniform vec3 uTransformB;      // scale, offset x, offset y
uniform vec4 uLens;            // distortion k, vignetting, vignette exponent, unused
uniform vec2 uCA;              // red, blue radial scale − 1
uniform vec4 uTile;            // output region (0..1 of the crop)
uniform mat3 uWhiteBalance;
uniform float uExposure;
uniform float uContrast, uHighlights, uShadows, uWhites, uBlacks;
uniform float uTexture, uClarity, uDehaze, uVibrance, uSaturation;
uniform bool uCurveOn;
uniform bool uColorOn;
uniform vec3 uHsl[8];          // hue, saturation, luminance per band (-1..1)
uniform vec4 uGrade[4];        // shadows, midtones, highlights, global: (a, b tint, luminance, unused)
uniform float uGradeBlending, uGradeBalance;
uniform float uSharpenAmount, uSharpenRadius, uSharpenDetail, uSharpenMasking;
uniform float uLumaNoise, uColorNoise;
uniform float uVignetteAmount, uVignetteMidpoint, uVignetteRoundness, uVignetteFeather, uVignetteHighlights;
uniform float uGrainAmount, uGrainSize, uGrainRoughness;
uniform bool uClipWarning;
// Masks: up to 8 layers in a texture array, in source space. Local settings per layer.
uniform highp sampler2DArray uMasks;
uniform int uMaskCount;
uniform int uShowMask;      // layer index to tint red, or -1
uniform vec4 uLocalA[8];    // exposure (stops), contrast, highlights, shadows   (-1..1 except exposure)
uniform vec4 uLocalB[8];    // whites, blacks, saturation, clarity
uniform vec4 uLocalC[8];    // texture, dehaze, sharpness, unused
uniform vec4 uLocalWB[8];   // white-balance gains (rgb)

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
const float PIVOT = 0.4613; // encoded 18% grey
const float BAND_HUES[8] = float[8](20.0, 55.0, 100.0, 140.0, 195.0, 255.0, 300.0, 340.0);

float encode(float x) { return x <= 0.0031308 ? x * 12.92 : 1.055 * pow(x, 1.0 / 2.4) - 0.055; }
float decode(float x) { return x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4); }
vec3 encode3(vec3 c) { return vec3(encode(c.r), encode(c.g), encode(c.b)); }
vec3 decode3(vec3 c) { return vec3(decode(c.r), decode(c.g), decode(c.b)); }
float luma(vec3 c) { return dot(c, LUMA); }

vec3 toOklab(vec3 c) {
  vec3 lms = mat3(0.4122214708, 0.2119034982, 0.0883024619,
                  0.5363325363, 0.6806995451, 0.2817188376,
                  0.0514459929, 0.1073969566, 0.6299787005) * c;
  lms = sign(lms) * pow(abs(lms), vec3(1.0 / 3.0));
  return mat3(0.2104542553, 1.9779984951, 0.0259040371,
              0.7936177850, -2.4285922050, 0.7827717662,
              -0.0040720468, 0.4505937099, -0.8086757660) * lms;
}
vec3 fromOklab(vec3 lab) {
  vec3 lms = mat3(1.0, 1.0, 1.0,
                  0.3963377774, -0.1055613458, -0.0894841775,
                  0.2158037573, -0.0638541728, -1.2914855480) * lab;
  lms = lms * lms * lms;
  return mat3(4.0767416621, -1.2684380046, -0.0041960863,
              -3.3077115913, 2.6097574011, -0.7034186147,
              0.2309699292, -0.3413193965, 1.7076147010) * lms;
}

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float valueNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}

// Transform (perspective, rotate, aspect, scale, offset), inverse: output → before transform.
vec2 transformInverse(vec2 p, vec2 frame) {
  if (!uTransformOn) return p;
  float L = max(frame.x, frame.y);
  vec2 c = (p - 0.5) * frame / L;
  c -= uTransformB.yz * 0.25;
  c /= uTransformB.x;
  float cr = cos(uTransformA.z), sr = sin(uTransformA.z);
  c = vec2(cr * c.x + sr * c.y, -sr * c.x + cr * c.y);
  c.y *= exp(-0.4 * uTransformA.w);
  float w = 1.0 + uTransformA.x * c.y + uTransformA.y * c.x;
  if (w < 0.05) return vec2(-1.0);
  return (c / w) * L / frame + 0.5;
}

// Lens distortion correction: corrected source position → where to sample the source.
vec2 lensDistort(vec2 uv) {
  if (uLens.x == 0.0) return uv;
  float radius = length(uSourceSize) * 0.5;
  vec2 d = (uv - 0.5) * uSourceSize / radius;
  return 0.5 + d * (1.0 + uLens.x * dot(d, d)) * radius / uSourceSize;
}

// Output position → source texture coordinate (crop, straighten, transform, flip, quarter
// turns, lens). Mirrors sourceCoordinate() in geometry.ts.
vec2 orientedCoord(vec2 o, out vec2 orientedNorm) {
  bool swapAxes = uRotation == 90 || uRotation == 270;
  vec2 frame = swapAxes ? uSourceSize.yx : uSourceSize;
  vec2 q = vec2(mix(uCrop.x, uCrop.z, o.x), mix(uCrop.y, uCrop.w, o.y)) * frame;
  vec2 d = q - 0.5 * frame;
  float c = cos(uAngle), s = sin(uAngle);
  vec2 p = (0.5 * frame + vec2(c * d.x + s * d.y, -s * d.x + c * d.y)) / frame;
  orientedNorm = p;
  p = transformInverse(p, frame);
  if (uFlip) p.x = 1.0 - p.x;
  if (uRotation == 90) return vec2(p.y, 1.0 - p.x);
  if (uRotation == 180) return vec2(1.0 - p.x, 1.0 - p.y);
  if (uRotation == 270) return vec2(1.0 - p.y, p.x);
  return p;
}
vec2 sourceCoord(vec2 o, out vec2 orientedNorm) {
  vec2 uv = orientedCoord(o, orientedNorm);
  return lensDistort(uv);
}

vec3 develop(vec3 rgb, vec3 gains, float exposure) { return gains * (uWhiteBalance * rgb) * exp2(exposure); }

// t: contrast, highlights, shadows, whites; b: blacks (effective, i.e. global + masks).
float tone(float x, vec4 t, float blacks) {
  x += blacks * 0.12 * (1.0 - smoothstep(0.0, 0.35, x));
  x += t.z * 0.22 * smoothstep(0.0, 0.25, x) * (1.0 - smoothstep(0.25, 0.65, x));
  x += t.y * 0.3 * smoothstep(0.45, 0.8, x) * (x - 0.45);
  x += t.w * 0.2 * smoothstep(0.6, 1.05, x);
  x += t.x * 0.6 * (x - PIVOT) * (1.0 - clamp(abs(x - PIVOT) / 0.55, 0.0, 1.0));
  return x;
}

float curve(float x, int channel) {
  float u = clamp(x, 0.0, 1.0) * (1023.0 / 1024.0) + 0.5 / 1024.0;
  vec4 v = texture(uCurve, vec2(u, 0.5));
  return channel == 0 ? v.r : channel == 1 ? v.g : channel == 2 ? v.b : v.a;
}

void main() {
  vec2 o = mix(uTile.xy, uTile.zw, vUV);
  if (any(lessThan(o, vec2(0.0))) || any(greaterThan(o, vec2(1.0)))) { // outside the crop (zoomed view)
    outColor = vec4(0.16, 0.16, 0.16, 1.0);
    return;
  }
  vec2 oriented;
  vec2 uv = sourceCoord(o, oriented);
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) {
    outColor = vec4(0.16, 0.16, 0.16, 1.0);
    return;
  }
  vec2 texel = 1.0 / uSourceSize;
  vec3 rgb = texture(uSource, uv).rgb;
  // Lens: lateral chromatic aberration (red and blue sampled at slightly scaled radii) and
  // vignetting correction (a radial gain in the photo's own geometry).
  if (uCA != vec2(0.0)) {
    rgb.r = texture(uSource, 0.5 + (uv - 0.5) * (1.0 + uCA.x)).r;
    rgb.b = texture(uSource, 0.5 + (uv - 0.5) * (1.0 + uCA.y)).b;
  }
  if (uLens.y != 0.0) {
    vec2 d = (uv - 0.5) * uSourceSize / (length(uSourceSize) * 0.5);
    rgb *= exp2(uLens.y * 1.5 * pow(dot(d, d), uLens.z * 0.5));
  }

  // Effective settings at this pixel: global + sum of (mask weight × local adjustment).
  float exposure = uExposure;
  vec4 toneP = vec4(uContrast, uHighlights, uShadows, uWhites);
  float blacks = uBlacks, saturation = uSaturation, clarity = uClarity, textureAmt = uTexture, dehaze = uDehaze;
  float sharpness = 0.0;
  vec3 gains = vec3(1.0);
  float shown = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= uMaskCount) break;
    float m = texture(uMasks, vec3(uv, float(i))).r;
    if (i == uShowMask) shown = m;
    if (m <= 0.0) continue;
    exposure += m * uLocalA[i].x;
    toneP += m * vec4(uLocalA[i].yzw, uLocalB[i].x);
    blacks += m * uLocalB[i].y;
    saturation += m * uLocalB[i].z;
    clarity += m * uLocalB[i].w;
    textureAmt += m * uLocalC[i].x;
    dehaze += m * uLocalC[i].y;
    sharpness += m * uLocalC[i].z;
    gains *= mix(vec3(1.0), uLocalWB[i].rgb, m);
  }
  float sharpenAmount = max(0.0, uSharpenAmount + sharpness);
  float soften = max(0.0, -(uSharpenAmount + sharpness)); // negative local sharpness softens

  // ---- Noise reduction and sharpening detail (pixel scale, from source neighbours).
  float detail = 0.0, edge = 1.0;
  if (uLumaNoise > 0.0 || sharpenAmount > 0.0 || soften > 0.0) {
    float centre = encode(max(luma(rgb), 0.0));
    float sigmaR = mix(0.02, 0.12, uLumaNoise);
    float spacing = max(1.0, uSharpenRadius * 0.6);
    vec3 bilateral = vec3(0.0); float bw = 0.0; float blur = 0.0; float gw = 0.0;
    for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
      vec2 offset = vec2(x, y);
      vec3 n = texture(uSource, uv + offset * texel * spacing).rgb;
      float e = encode(max(luma(n), 0.0));
      float spatial = exp(-dot(offset, offset) / (2.0 * 1.4 * 1.4));
      float w = spatial * exp(-pow(e - centre, 2.0) / (2.0 * sigmaR * sigmaR));
      bilateral += n * w; bw += w; blur += e * spatial; gw += spatial;
    }
    if (uLumaNoise > 0.0) rgb = mix(rgb, bilateral / bw, smoothstep(0.0, 0.6, uLumaNoise));
    if (soften > 0.0) rgb = mix(rgb, bilateral / bw, min(1.0, soften));
    if (sharpenAmount > 0.0) {
      float limit = mix(0.015, 0.25, uSharpenDetail);
      detail = clamp(centre - blur / gw, -limit, limit);
      if (uSharpenMasking > 0.0) {
        float gx = encode(max(luma(texture(uSource, uv + vec2(texel.x, 0.0)).rgb), 0.0)) - encode(max(luma(texture(uSource, uv - vec2(texel.x, 0.0)).rgb), 0.0));
        float gy = encode(max(luma(texture(uSource, uv + vec2(0.0, texel.y)).rgb), 0.0)) - encode(max(luma(texture(uSource, uv - vec2(0.0, texel.y)).rgb), 0.0));
        edge = smoothstep(uSharpenMasking * 0.06, uSharpenMasking * 0.06 + 0.04, length(vec2(gx, gy)));
      }
    }
  }
  if (uColorNoise > 0.0) {
    vec3 soft = textureLod(uSource, uv, 1.0 + uColorNoise * 2.0).rgb;
    float l = luma(rgb), ls = max(luma(soft), 1e-5);
    rgb = mix(rgb, soft * (l / ls), smoothstep(0.0, 0.5, uColorNoise));
  }

  // ---- Dehaze (large-scale dark channel estimate).
  if (dehaze != 0.0) {
    vec3 hazeSample = textureLod(uSource, uv, 6.0 + uLodScale).rgb;
    float haze = clamp(min(min(hazeSample.r, hazeSample.g), hazeSample.b), 0.0, 0.95);
    if (dehaze > 0.0) {
      float a = dehaze * 0.9 * haze;
      rgb = max((rgb - vec3(a)) / (1.0 - a), vec3(0.0));
    } else {
      rgb = mix(rgb, vec3(max(luma(hazeSample), 0.2) * 1.2), -dehaze * 0.6);
    }
  }

  rgb = develop(rgb, gains, exposure);

  // ---- Texture (fine) and clarity (mid-scale, midtones) as local contrast in log luminance.
  if (textureAmt != 0.0 || clarity != 0.0) {
    float l = max(luma(rgb), 1e-5);
    float logL = log2(l + 1e-4), adjusted = logL;
    if (textureAmt != 0.0) {
      float b = max(luma(develop(textureLod(uSource, uv, 1.5 + uLodScale).rgb, gains, exposure)), 1e-5);
      adjusted += textureAmt * 0.45 * (logL - log2(b + 1e-4));
    }
    if (clarity != 0.0) {
      float b = max(luma(develop(textureLod(uSource, uv, 4.5 + uLodScale).rgb, gains, exposure)), 1e-5);
      float e = encode(min(l, 1.0));
      float midtones = 1.0 - pow(abs(2.0 * e - 1.0), 2.0);
      adjusted += clarity * 0.35 * midtones * clamp(logL - log2(b + 1e-4), -2.0, 2.0);
    }
    rgb *= exp2(adjusted - logL);
  }

  // ---- Basic tone on luminance only (hue preserving).
  float lum = max(luma(rgb), 0.0);
  float toned = decode(max(tone(encode(lum), toneP, blacks), 0.0));
  rgb = lum > 1e-6 ? rgb * (toned / lum) : vec3(toned);

  // ---- Tone curve: composite then per channel, in encoded space.
  if (uCurveOn) {
    vec3 e = encode3(clamp(rgb, 0.0, 1.0));
    e = vec3(curve(curve(e.r, 3), 0), curve(curve(e.g, 3), 1), curve(curve(e.b, 3), 2));
    rgb = decode3(e);
  }

  // ---- Colour: mixer (HSL), grading, vibrance and saturation in Oklab.
  if (uColorOn || saturation != uSaturation) {
    vec3 lab = toOklab(rgb);
    float chroma = length(lab.yz);
    float hue = degrees(atan(lab.z, lab.y));
    if (hue < 0.0) hue += 360.0;
    float hueShift = 0.0, satScale = 0.0, lumShift = 0.0;
    for (int i = 0; i < 8; i++) {
      float prev = BAND_HUES[(i + 7) % 8], centre = BAND_HUES[i], next = BAND_HUES[(i + 1) % 8];
      float d = mod(hue - centre + 540.0, 360.0) - 180.0;
      float span = d >= 0.0 ? mod(next - centre + 360.0, 360.0) : mod(centre - prev + 360.0, 360.0);
      float w = smoothstep(0.0, 1.0, 1.0 - clamp(abs(d) / span, 0.0, 1.0));
      hueShift += w * uHsl[i].x; satScale += w * uHsl[i].y; lumShift += w * uHsl[i].z;
    }
    float colourful = smoothstep(0.0, 0.06, chroma);
    hue += hueShift * 30.0 * colourful;
    chroma *= max(0.0, 1.0 + satScale);
    lab.x *= exp2(lumShift * 0.6 * colourful);

    float t = clamp(lab.x + uGradeBalance * -0.25, 0.0, 1.0);
    float sigma = mix(0.14, 0.38, uGradeBlending);
    vec3 weights = vec3(exp(-t * t / (2.0 * sigma * sigma)), exp(-pow(t - 0.5, 2.0) / (2.0 * sigma * sigma)), exp(-pow(t - 1.0, 2.0) / (2.0 * sigma * sigma)));
    vec2 ab = vec2(cos(radians(hue)), sin(radians(hue))) * chroma;
    ab += weights.x * uGrade[0].xy + weights.y * uGrade[1].xy + weights.z * uGrade[2].xy + uGrade[3].xy;
    lab.x *= exp2(weights.x * uGrade[0].z + weights.y * uGrade[1].z + weights.z * uGrade[2].z + uGrade[3].z);

    float c2 = length(ab);
    float skin = 1.0 - 0.6 * smoothstep(25.0, 45.0, hue) * (1.0 - smoothstep(70.0, 90.0, hue));
    float vib = uVibrance > 0.0 ? uVibrance * skin : uVibrance;
    float scale = (1.0 + saturation) * (1.0 + vib * (1.0 - smoothstep(0.0, 0.2, c2)));
    lab.yz = ab * max(scale, 0.0);
    rgb = fromOklab(lab);
  }

  vec3 e = encode3(clamp(rgb, 0.0, 1.0));

  // ---- Sharpening: add the source's local luminance detail to the result.
  if (sharpenAmount > 0.0) e += detail * sharpenAmount * 1.6 * edge;

  // ---- Post-crop vignette (in the crop's own coordinates).
  if (uVignetteAmount != 0.0) {
    vec2 frame = (uRotation == 90 || uRotation == 270) ? uSourceSize.yx : uSourceSize;
    float aspect = (uCrop.z - uCrop.x) * frame.x / max((uCrop.w - uCrop.y) * frame.y, 1.0);
    vec2 c = (o - 0.5) * 2.0;
    if (uVignetteRoundness > 0.0) c.x *= mix(1.0, aspect, uVignetteRoundness);
    float p = uVignetteRoundness < 0.0 ? mix(2.0, 8.0, -uVignetteRoundness) : 2.0;
    float dist = pow(pow(abs(c.x), p) + pow(abs(c.y), p), 1.0 / p) / pow(2.0, 1.0 / p);
    float start = mix(0.05, 0.85, uVignetteMidpoint), width = mix(0.02, 0.7, uVignetteFeather);
    float mask = smoothstep(start, start + width, dist);
    if (uVignetteAmount < 0.0) {
      float protect = uVignetteHighlights * smoothstep(0.6, 1.0, luma(e));
      e *= mix(1.0 + uVignetteAmount * mask, 1.0, protect);
    } else {
      e += (vec3(1.0) - e) * uVignetteAmount * mask * 0.85;
    }
  }

  // ---- Grain: tied to the photo (not the screen), so preview and export match.
  if (uGrainAmount > 0.0) {
    float cells = mix(1600.0, 300.0, uGrainSize);
    vec2 g = oriented * vec2(cells * uSourceSize.x / max(uSourceSize.x, uSourceSize.y), cells * uSourceSize.y / max(uSourceSize.x, uSourceSize.y));
    float n = mix(valueNoise(g), valueNoise(g * 2.7 + 13.1), uGrainRoughness * 0.6) - 0.5;
    float y = luma(e);
    e += vec3(n * uGrainAmount * 0.16 * (1.0 - pow(abs(2.0 * y - 1.0), 2.0) * 0.6));
  }

  e = clamp(e, 0.0, 1.0);
  if (uShowMask >= 0) e = mix(e, vec3(0.95, 0.15, 0.2), shown * 0.55); // mask overlay
  if (uClipWarning) {
    if (all(greaterThanEqual(e, vec3(0.999)))) e = vec3(1.0, 0.1, 0.1);
    else if (all(lessThanEqual(e, vec3(0.001)))) e = vec3(0.1, 0.35, 1.0);
  }
  outColor = vec4(e, 1.0);
}`;

// Copies an RGB16F upload into the RGBA16F working texture, texel for texel (no JS-side
// RGBA expansion: that would double the CPU memory of a 45-megapixel photo).
/** Upload pass: RGB16F source → RGBA16F working texture, with AI removals composited in
 * (PLAN.md Phase 3). A pixel is written only where a patch's weight is non-zero, so every
 * other pixel is the source value exactly (I1). At full resolution patch pixels are read
 * exactly (texelFetch); on the smaller proxy they are filtered. Mirrors applyPatches(). */
export const COPY_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform highp sampler2D uRgb;
uniform sampler2DArray uPatches;
uniform int uPatchCount;
uniform vec4 uPatchBox[16];  // x0, y0, x1, y1 in this source's pixels
uniform vec4 uPatchInfo[16]; // patch width, height, scale, exact (1) or filtered (0)
uniform vec2 uLayerSize;
out vec4 outColor;
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }
void main() {
  vec3 color = texelFetch(uRgb, ivec2(gl_FragCoord.xy), 0).rgb;
  vec2 q = gl_FragCoord.xy; // pixel centre
  for (int i = 0; i < 16; i++) {
    if (i >= uPatchCount) break;
    vec4 box = uPatchBox[i], info = uPatchInfo[i];
    if (q.x < box.x || q.y < box.y || q.x >= box.z || q.y >= box.w) continue;
    vec2 t = (q - box.xy) / (box.zw - box.xy);
    vec4 fill = info.w > 0.5
      ? texelFetch(uPatches, ivec3(min(ivec2(floor(t * info.xy)), ivec2(info.xy) - 1), i), 0)
      : texture(uPatches, vec3(t * info.xy / uLayerSize, float(i)));
    if (fill.a > 0.0) color = mix(color, toLinear(fill.rgb) * info.z, fill.a);
  }
  outColor = vec4(color, 1.0);
}`;
