// One pipeline for preview and export. All maths runs in scene-linear light
// (Rec.709 primaries, extended range). Every control is exactly identity at 0.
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

uniform sampler2D uSource;
uniform vec2 uSourceSize;      // pixels
uniform vec4 uCrop;            // left, top, right, bottom (0..1 of the rotated frame)
uniform float uAngle;          // radians, straighten
uniform vec4 uTile;            // x0, y0, x1, y1 of the output region (0..1 of the crop)
uniform vec3 uWhiteBalance;    // linear multipliers
uniform float uExposure;       // stops
uniform float uContrast, uHighlights, uShadows, uWhites, uBlacks; // -1..1
uniform float uVibrance, uSaturation;                             // -1..1

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
const float PIVOT = 0.4613; // encoded 18% grey

float encode(float x) { return x <= 0.0031308 ? x * 12.92 : 1.055 * pow(x, 1.0 / 2.4) - 0.055; }
float decode(float x) { return x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4); }
vec3 encode3(vec3 c) { return vec3(encode(c.r), encode(c.g), encode(c.b)); }

float tone(float x) {
  x += uBlacks * 0.12 * (1.0 - smoothstep(0.0, 0.35, x));
  x += uShadows * 0.22 * smoothstep(0.0, 0.25, x) * (1.0 - smoothstep(0.25, 0.65, x));
  x += uHighlights * 0.3 * smoothstep(0.45, 0.8, x) * (x - 0.45);
  x += uWhites * 0.2 * smoothstep(0.6, 1.05, x);
  x += uContrast * 0.6 * (x - PIVOT) * (1.0 - clamp(abs(x - PIVOT) / 0.55, 0.0, 1.0));
  return x;
}

void main() {
  vec2 o = mix(uTile.xy, uTile.zw, vUV);                       // output position in crop
  vec2 q = vec2(mix(uCrop.x, uCrop.z, o.x), mix(uCrop.y, uCrop.w, o.y)) * uSourceSize;
  vec2 centre = 0.5 * uSourceSize;
  float c = cos(uAngle), s = sin(uAngle);
  vec2 d = q - centre;
  vec2 p = centre + vec2(c * d.x + s * d.y, -s * d.x + c * d.y); // rotate back into source
  vec2 uv = p / uSourceSize;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) {
    outColor = vec4(0.16, 0.16, 0.16, 1.0);
    return;
  }
  vec3 rgb = texture(uSource, uv).rgb * uWhiteBalance * exp2(uExposure);

  float lum = max(dot(rgb, LUMA), 0.0);
  float toned = decode(max(tone(encode(lum)), 0.0));
  rgb = lum > 1e-6 ? rgb * (toned / lum) : vec3(toned);

  float l2 = dot(rgb, LUMA);
  float hi = max(max(rgb.r, rgb.g), rgb.b), lo = min(min(rgb.r, rgb.g), rgb.b);
  float existing = hi > 1e-6 ? clamp((hi - lo) / hi, 0.0, 1.0) : 0.0;
  float scale = (1.0 + uSaturation) * (1.0 + uVibrance * (1.0 - existing));
  rgb = vec3(l2) + (rgb - vec3(l2)) * max(scale, 0.0);

  outColor = vec4(encode3(clamp(rgb, 0.0, 1.0)), 1.0);
}`;
