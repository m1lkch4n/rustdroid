// GLSL sources for the Horizon 2.5D scene: one scene pass (FBO) + one post pass.
// No text is rasterized in GLSL: engineering callouts live in the DOM overlay.

export const VERT = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 pos = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = pos;
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
}
`;

export const SCENE_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform vec2 uRes;
uniform float uTime;
uniform float uAmbient;
uniform float uFx;
uniform vec2 uAnchor;
uniform vec2 uBlockPos;
uniform vec2 uGearPos;
uniform float uBlockScale;
uniform float uGearScale;
uniform vec4 uBlockStretch;
uniform vec4 uGearStretch;
uniform float uBlockBlur;
uniform float uGearBlur;
uniform float uSplit;
uniform float uCool;
uniform float uData;
uniform float uGearAngle;
uniform float uRGlow;
uniform float uGearFront;
uniform float uHold;
uniform float uFxActive;
uniform float uGearLod;
uniform float uRLod;
uniform vec2 uPtr;
uniform float uBootArc;
uniform float uBootMode;
uniform float uBootPulse;
uniform vec3 uEngSel;
uniform float uInstSel;
uniform float uVoxSel;
uniform vec2 uRouteNode;
uniform float uPacketSpeed;
uniform float uSpinFx;
uniform vec4 uVoxels[4];
uniform vec4 uImpulses[4];
uniform sampler2D uAtlas;
uniform sampler2D uVoxelAtlas;
uniform sampler2D uRustGear;
uniform sampler2D uRustR;

const vec3 C_BG_DEEP = vec3(0.043, 0.051, 0.067); // #0b0d11
const vec3 C_BG_MID = vec3(0.071, 0.082, 0.106);  // #12151b
const vec3 C_FOG = vec3(0.056, 0.067, 0.088);
const vec3 C_ORANGE = vec3(1.0, 0.353, 0.122);    // #ff5a1f
const vec3 C_ORANGE_HOT = vec3(1.0, 0.69, 0.46);
const vec3 C_STEEL = vec3(0.58, 0.68, 0.78);      // #94adc7
const vec3 C_STEEL_COLD = vec3(0.66, 0.80, 0.96);
const float R_SCALE = 0.72;
const float HUB_R = 0.665;
const float TAU = 6.2831853;
const float HALF_PI = 1.5707963;

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + vec2(13.7, 7.1);
    a *= 0.5;
  }
  return s * 1.142857;
}

mat2 rot(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, s, -s, c);
}

vec2 unStretch(vec2 d, vec4 st) {
  d = rot(-st.z) * d;
  d /= st.xy;
  return rot(st.z) * d;
}

vec4 over(vec4 top, vec4 bot) {
  float a = top.a + bot.a * (1.0 - top.a);
  vec3 c = (top.rgb * top.a + bot.rgb * bot.a * (1.0 - top.a)) / max(a, 1e-4);
  return vec4(c, a);
}

// Screen-space pixel helpers: qpx / px = world units per render pixel.
float pxLine(float d, float halfPx, float unit) {
  return 1.0 - smoothstep(halfPx * unit, (halfPx + 1.0) * unit, d);
}

float pxBand(float x, float a, float b, float unit) {
  return smoothstep(a - unit, a + unit, x) * (1.0 - smoothstep(b - unit, b + unit, x));
}

float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}

vec2 bezPt(vec2 a, vec2 b, vec2 c, float t) {
  float u = 1.0 - t;
  return u * u * a + 2.0 * u * t * b + t * t * c;
}

vec3 sampleAtlas(float u, float v, float layer) {
  vec2 uv = vec2((layer + fract(u)) / 3.0, fract(v));
  return texture(uAtlas, uv).rgb;
}

// 24x8 simplified voxel atlas (8x8 per face): stable at 12-24 px, NEAREST.
vec3 sampleVoxelAtlas(float u, float v, float layer) {
  vec2 uv = vec2((layer + fract(u)) / 3.0, fract(v));
  return texture(uVoxelAtlas, uv).rgb;
}

// ---------------------------------------------------------------- background

vec3 background(vec2 pw) {
  float g = smoothstep(-0.46, 0.50, pw.y);
  vec3 col = mix(C_BG_DEEP, C_BG_MID, g);

  vec2 wd = (pw - (uAnchor + uPtr * 0.035)) * vec2(0.92, 1.65);
  float warm = exp(-dot(wd, wd) * 2.2);
  col += vec3(0.070, 0.027, 0.010) * warm * (0.78 + 0.28 * uHold + 0.10 * uRGlow);

  vec2 cd = (pw - (uAnchor + vec2(-0.48, 0.36) + uPtr * 0.03)) * vec2(1.0, 1.5);
  col += vec3(0.020, 0.031, 0.049) * exp(-dot(cd, cd) * 2.6);

  float tt = uTime;
  float f1 = fbm(pw * 1.55 + vec2(tt * 0.020, -tt * 0.012));
  float f2 = fbm(pw * 0.85 - vec2(tt * 0.016, tt * 0.008) + vec2(5.2, 1.3));
  float fog = smoothstep(0.36, 0.80, f1 * 0.6 + f2 * 0.5);
  col = mix(col, C_FOG + vec3(0.010, 0.009, 0.009), fog * 0.21);

  float wisp = smoothstep(0.62, 0.78, f2) * smoothstep(0.30, 0.70, pw.y + 0.25 * sin(pw.x * 2.0 + tt * 0.1));
  col += vec3(0.024, 0.016, 0.011) * wisp * 0.30;

  // far parallax horizon: coarse isometric lattice, slowly drifting, fading to edges
  vec2 fg = pw + uPtr * 0.014 + vec2(uTime * 0.0045, -uTime * 0.003);
  float fs = 0.46;
  float fu = (fg.y / (fs * 0.5) + fg.x / fs) * 0.5;
  float fv = (fg.y / (fs * 0.5) - fg.x / fs) * 0.5;
  float fdl = min(abs(fract(fu + 0.5) - 0.5), abs(fract(fv + 0.5) - 0.5)) * 0.894 * fs;
  float farLine = pxLine(fdl, 0.55, 1.0 / uRes.y);
  float farFade = 0.55 + 0.45 * smoothstep(0.08, 0.44, abs(pw.y - 0.02));
  col += vec3(0.36, 0.45, 0.58) * farLine * 0.058 * farFade;
  float hz = exp(-pow((pw.y - 0.255 - 0.022 * sin(pw.x * 1.25 + tt * 0.04)) / 0.0045, 2.0));
  col += vec3(0.32, 0.40, 0.52) * hz * 0.040;

  vec2 sp = (pw - (uAnchor + vec2(0.02, -0.235))) * vec2(0.85, 2.7);
  float pool = exp(-dot(sp, sp) * 2.4);
  col = mix(col, col * 0.46, pool * 0.60);
  col += vec3(0.022, 0.013, 0.008) * pool * 0.52;

  // striped CRT scanline filter baked into the background only
  float scan = smoothstep(0.70, 0.98, 0.5 + 0.5 * cos(vUv.y * 612.61));
  col *= 1.0 - 0.04 * scan;
  return col;
}

// ------------------------------------------------- isometric drafting platform

vec3 platformLayer(vec2 pw, vec3 col) {
  vec2 c = uAnchor + vec2(0.01, -0.185) + uPtr * 0.018;
  vec2 g = pw - c;
  if (abs(g.x) > 0.60 || abs(g.y) > 0.36) return col;
  float tx = 0.075;
  float ty = 0.0375;
  float u = (g.y / ty + g.x / tx) * 0.5;
  float v = (g.y / ty - g.x / tx) * 0.5;
  float N = 3.0; // 6x6 iso cells
  float inside = 1.0 - smoothstep(N - 0.035, N + 0.035, max(abs(u), abs(v)));
  if (inside <= 0.002) return col;

  float unit = 0.894 * tx; // world units per grid unit
  float du = abs(fract(u + 0.5) - 0.5);
  float dv = abs(fract(v + 0.5) - 0.5);
  float ld = min(du, dv) * unit;
  float px = 1.0 / uRes.y;
  float line = pxLine(ld, 0.55, px);
  float axisU = pxLine(abs(u) * unit, 0.65, px);
  float axisV = pxLine(abs(v) * unit, 0.65, px);
  float border = pxLine(abs(max(abs(u), abs(v)) - N) * unit, 0.75, px);

  col *= 1.0 - inside * 0.16;
  col += vec3(0.44, 0.54, 0.68) * line * inside * 0.15;
  col += C_ORANGE * (axisU + axisV) * inside * 0.20;
  col += mix(C_STEEL, C_ORANGE, 0.35) * border * 0.44;

  // registration ticks at the four diamond vertices
  vec2 av = abs(g);
  float ticks = pxLine(av.x, 0.7, px) * pxBand(av.y, 0.198, 0.252, px);
  ticks += pxLine(av.y, 0.7, px) * pxBand(av.x, 0.423, 0.477, px);
  col += C_ORANGE_HOT * clamp(ticks, 0.0, 1.0) * 0.55;

  // contact shadows under block and gear (move with the totems)
  vec2 sb = (pw - vec2(uBlockPos.x, uBlockPos.y - 0.150 * uBlockScale)) / vec2(0.190 * uBlockScale, 0.070 * uBlockScale);
  float shB = exp(-dot(sb, sb) * 1.6);
  vec2 sg = (pw - vec2(uGearPos.x, uGearPos.y - 0.150 * uGearScale)) / vec2(0.170 * uGearScale, 0.062 * uGearScale);
  float shG = exp(-dot(sg, sg) * 1.6);
  col *= 1.0 - clamp((shB * 0.52 + shG * 0.44) * inside, 0.0, 0.62);
  return col;
}

// ------------------------------------------------------- orbit motion graphics

vec3 orbitLayer(vec2 pw) {
  float aspect = uRes.x / uRes.y;
  float avail = max(0.20, aspect * 0.5 - uAnchor.x - 0.075);
  vec2 c = uAnchor + vec2(0.0, 0.02) + uPtr * 0.018;
  vec2 e = rot(-0.36) * (pw - c);
  vec3 oc = mix(C_STEEL, C_ORANGE, clamp(0.55 + 0.35 * uData - 0.40 * uCool, 0.0, 1.0));
  float dim = 1.0 - 0.45 * uData; // quieter orbits in SERVERS so the single relay route reads
  vec3 col = vec3(0.0);
  for (int i = 0; i < 2; i++) {
    float fi = float(i);
    float rx = i == 0 ? min(0.36, avail * 0.80) : min(0.50, avail * 1.00);
    float ry = rx * (i == 0 ? 0.52 : 0.56);
    vec2 R = vec2(rx, ry);
    vec2 d = e / R;
    float l = length(d);
    float dist = abs(l - 1.0) * ry;
    float th = atan(e.y / ry, e.x / rx);
    float dir = i == 0 ? 1.0 : -1.0;
    float dashCount = i == 0 ? 9.0 : 13.0;
    float spin = uTime * (0.10 + 0.16 * uData + 0.04 * uCool);
    float seg = fract(th * dashCount / TAU + dir * spin * 1.4 + fi * 0.37);
    float dash = smoothstep(0.16, 0.27, seg) * (1.0 - smoothstep(0.65, 0.76, seg));
    float hair = pxLine(dist, 0.55, 1.0 / uRes.y);
    col += oc * hair * (0.14 + 0.42 * dash) * dim;
    float phi = uTime * (0.55 + 0.30 * (1.0 - fi) + 0.35 * uData) * dir + 0.9 + fi * 2.6;
    for (int k = 0; k < 3; k++) {
      float fk = float(k);
      float a = phi - fk * 0.075 * dir;
      vec2 bead = c + rot(0.36) * (R * vec2(cos(a), sin(a)));
      vec2 bd = pw - bead;
      float sz = i == 0 ? 0.0086 : 0.0070;
      float b = exp(-dot(bd, bd) / (sz * sz * (1.0 + fk * fk * 2.2))) * (0.95 - fk * 0.32);
      col += mix(C_ORANGE_HOT, oc, 0.35 + 0.35 * uCool) * b * 0.95 * dim;
    }
  }
  return col;
}

// --------------------------------------------- 32-tick limb + boot/engine arc

vec3 limbLayer(vec2 pw) {
  float rs = 0.185 * uGearScale;
  vec2 q = (pw - uGearPos) / rs;
  float r = length(q);
  if (r < 1.015 || r > 1.345) return vec3(0.0);
  float qpx = max(fwidth(r), 1e-5);
  float ang = atan(q.y, q.x);
  vec3 accent = mix(C_ORANGE, C_STEEL, smoothstep(0.25, 0.85, uCool));

  // 32 radial ticks (one per tooth), 4 major marks every 8 ticks
  float step32 = TAU / 32.0;
  float a32 = ang / step32;
  float idx = floor(a32 + 0.5);
  float da = (a32 - idx) * step32;
  float aDist = abs(da) * r;
  float mi = mod(idx, 8.0);
  float isMajor = step(mi, 0.5) + step(7.5, mi);
  float minorBand = pxBand(r, 1.083, 1.127, qpx);
  float majorBand = pxBand(r, 1.060, 1.204, qpx);
  float tickMinor = pxLine(aDist, 0.55, qpx) * minorBand * (1.0 - clamp(isMajor, 0.0, 1.0));
  float tickMajor = pxLine(aDist, 0.95, qpx) * majorBand * clamp(isMajor, 0.0, 1.0);
  vec3 col = accent * (tickMinor * 0.34 + tickMajor * 0.80);

  // progress / wind-up / engine-select arc
  float rArc = 1.146;
  float onArc = pxLine(abs(r - rArc), 0.85, qpx);
  col += accent * onArc * 0.18; // track

  if (uBootMode > 0.5) {
    float daArc = mod(HALF_PI - ang, TAU);
    float sweep = clamp(uBootArc, 0.0, 1.0) * TAU;
    float aaAng = qpx * 1.4 / max(1.0, r);
    float filled = 1.0 - smoothstep(sweep - aaAng, sweep + aaAng, daArc);
    filled *= smoothstep(0.0, 0.012, uBootArc) * (1.0 - step(0.999, uBootArc));
    // closed full ring when done
    float closed = step(0.999, uBootArc);
    vec3 fillC = mix(C_ORANGE, C_ORANGE_HOT, clamp(uBootPulse, 0.0, 1.0));
    col += fillC * onArc * clamp(filled + closed, 0.0, 1.0) * (1.15 + 0.75 * uBootPulse);
    float head = exp(-pow((daArc - sweep) / 0.07, 2.0)) * onArc * step(0.004, uBootArc) * (1.0 - closed);
    col += C_ORANGE_HOT * head * (0.8 + 0.6 * uBootPulse);
    col += C_ORANGE_HOT * onArc * closed * 0.35 * uBootPulse;
  } else if (uEngSel.x >= -0.5) {
    // ENGINE: 3 arc segments (BACKEND / PRESENT / MSAA), each split into two option halves
    float daArc = mod(HALF_PI - ang, TAU);
    float third = TAU / 3.0;
    float segIdx = floor(daArc / third);
    float local = daArc - segIdx * third;
    float gap = 0.13;
    float aa = 0.032;
    float segMask = smoothstep(gap - aa, gap + aa, local) * (1.0 - smoothstep(third - gap - aa, third - gap + aa, local));
    float halfMask = smoothstep(third * 0.5 - aa, third * 0.5 + aa, local);
    float sel0 = 0.0;
    float sel1 = 0.0;
    if (segIdx < 0.5) { sel0 = 1.0 - uEngSel.x; sel1 = uEngSel.x; }
    else if (segIdx < 1.5) { sel0 = 1.0 - uEngSel.y; sel1 = uEngSel.y; }
    else { sel0 = 1.0 - uEngSel.z; sel1 = uEngSel.z; }
    float chosen = clamp((1.0 - halfMask) * sel0 + halfMask * sel1, 0.0, 1.0);
    vec3 segC = mix(mix(C_STEEL, accent, 0.45), C_ORANGE_HOT, chosen * 0.75);
    col += onArc * segMask * (0.13 + 0.87 * chosen) * segC * 0.95;
  }
  return col;
}

// ------------------------- thin core <-> world link with crisp steel packets

vec3 guideCurve(vec2 pw, vec2 a, vec2 b, vec2 c, float px) {
  float d = 1e5;
  vec2 prev = a;
  for (int i = 1; i <= 10; i++) {
    vec2 cur = bezPt(a, b, c, float(i) / 10.0);
    d = min(d, segDist(pw, prev, cur));
    prev = cur;
  }
  return vec3(0.46, 0.58, 0.76) * pxLine(d, 0.42, px) * 0.22;
}

vec3 linkPackets(vec2 pw, vec2 a, vec2 b, vec2 c, float speed, float phase, float px) {
  vec3 col = vec3(0.0);
  for (int j = 0; j < 2; j++) {
    float t = fract(uTime * speed + phase + float(j) * 0.5);
    float env = smoothstep(0.02, 0.10, t) * (1.0 - smoothstep(0.90, 1.0, t));
    vec2 pos = bezPt(a, b, c, t);
    vec2 tng = normalize(bezPt(a, b, c, t + 0.008) - bezPt(a, b, c, t - 0.008) + vec2(1e-5));
    vec2 tail = pos - tng * 0.019;
    float d = segDist(pw, tail, pos);
    float core = pxLine(d, 1.05, px);
    float soft = exp(-(d * d) / (3.2 * px * 3.2 * px));
    col += C_STEEL_COLD * (core * 1.05 + soft * 0.20) * env;
  }
  return col;
}

vec3 linkLayer(vec2 pw) {
  float px = 1.0 / uRes.y;
  vec2 b = uBlockPos;
  vec2 g = uGearPos;
  vec3 col = vec3(0.0);
  if (uData > 0.01) {
    vec2 n = uRouteNode;
    vec2 c1 = mix(b, n, 0.5) + vec2(-0.015, 0.055);
    vec2 c2 = mix(n, g, 0.5) + vec2(0.015, 0.055);
    col += guideCurve(pw, b, c1, n, px) + guideCurve(pw, n, c2, g, px);
    col += linkPackets(pw, b, c1, n, uPacketSpeed, 0.0, px);
    col += linkPackets(pw, n, c2, g, uPacketSpeed, 0.0, px);
    // pulsing ring marks the selected relay node
    float pulseN = 0.5 + 0.5 * sin(uTime * 5.5);
    float ringN = pxLine(abs(length(pw - n) - (0.052 + 0.007 * pulseN)), 0.75, px);
    col += C_ORANGE_HOT * ringN * (0.55 + 0.35 * pulseN);
    return col * uData;
  }
  vec2 c0 = mix(b, g, 0.5) + vec2(0.0, 0.36);
  col += guideCurve(pw, b, c0, g, px) * 0.75 + linkPackets(pw, b, c0, g, 0.24, 0.15, px) * 0.85;
  return col * (1.0 - smoothstep(0.01, 0.35, uData));
}

// ------------------------------------------------------------- grass block

vec4 blockSample(vec2 v, float soft) {
  float rimColK = uCool * 0.75;
  vec3 rimCol = mix(C_ORANGE, C_STEEL, rimColK);

  float dTop = min(1.0 - 0.5 * abs(v.x) - v.y, v.y - 0.5 * abs(v.x));
  float dLeft = min(min(v.x + 1.0, -v.x), min(-0.5 * v.x - v.y, v.y + 1.0 + 0.5 * v.x));
  float dRight = min(min(1.0 - v.x, v.x), min(0.5 * v.x - v.y, v.y + 1.0 - 0.5 * v.x));
  float aT = smoothstep(-soft, soft, dTop);
  float aL = smoothstep(-soft, soft, dLeft);
  float aR = smoothstep(-soft, soft, dRight);
  float cov = max(aT, max(aL, aR));

  float uIso = 0.5 * v.x + (v.y - 0.5);
  float vIso = (v.y - 0.5) - 0.5 * v.x;
  vec3 cTop = sampleAtlas(uIso + 0.5, vIso + 0.5, 0.0);
  cTop *= 0.94 + 0.30 * smoothstep(-0.9, 0.9, v.x * 0.42 + (v.y - 0.5) * 1.15);
  cTop *= 0.96 + 0.12 * smoothstep(0.0, 0.55, v.y);
  float edgeTop = 1.0 - smoothstep(0.0, 0.13, dTop);
  float rimWT = smoothstep(0.0, 0.22, v.x * 0.50 + (v.y - 0.5) * 0.95 + 0.42);
  cTop += rimCol * edgeTop * rimWT * 0.55;
  cTop += vec3(0.95, 0.88, 0.76) * edgeTop * (1.0 - rimWT) * 0.10;

  float belowL = -0.5 * v.x - v.y;
  vec3 cLeft = sampleAtlas(v.x + 1.0, belowL, 1.0);
  cLeft *= vec3(0.54, 0.60, 0.72) * (1.06 - 0.20 * belowL);
  cLeft *= 1.0 - 0.34 * (1.0 - smoothstep(0.0, 0.06, -v.x));
  float topEdgeL = 1.0 - smoothstep(0.0, 0.08, belowL);
  cLeft += vec3(0.058, 0.066, 0.080) * topEdgeL;
  float outerL = 1.0 - smoothstep(0.0, 0.07, v.x + 1.0);
  cLeft += C_STEEL * outerL * 0.10;

  float belowR = 0.5 * v.x - v.y;
  vec3 cRight = sampleAtlas(v.x, belowR, 1.0);
  cRight *= vec3(1.14, 1.07, 0.99) * (1.05 - 0.15 * belowR);
  cRight *= 0.90 + 0.18 * smoothstep(-0.2, 1.0, v.x);
  cRight += vec3(0.058, 0.063, 0.070) * (1.0 - smoothstep(0.0, 0.055, v.x));
  float topEdgeR = 1.0 - smoothstep(0.0, 0.08, belowR);
  cRight += vec3(0.070, 0.075, 0.080) * topEdgeR;
  float outerR = 1.0 - smoothstep(0.0, 0.11, 1.0 - v.x);
  cRight += rimCol * outerR * (0.40 + 0.28 * smoothstep(0.9, 0.1, belowR));

  vec3 c = (cTop * aT + cLeft * aL + cRight * aR) / max(aT + aL + aR, 1e-4);
  c *= 1.0 - 0.36 * uGearFront; // ENGINE: the world recedes as a darkened backdrop, no blur

  float dSil = max(dTop, max(dLeft, dRight));
  float rimOut = smoothstep(-0.040, -0.026, dSil) * (1.0 - smoothstep(-0.006, 0.0, dSil));
  rimOut *= 0.50 * (1.0 - 0.30 * uCool);
  float aOut = max(cov, clamp(rimOut, 0.0, 1.0));
  vec3 cOut = (c * cov + rimCol * rimOut * (1.0 - cov)) / max(aOut, 1e-4);
  return vec4(cOut, aOut);
}

// Solid slab of the split cube: slab 0 = grass cap + top third of sides,
// slab 1/2 = full dirt cap (internal cut face) + lower thirds of sides.
vec4 slabSample(vec2 vi, float soft, float slab, float act) {
  float H = 0.333333;
  float dTop = min(1.0 - 0.5 * abs(vi.x) - vi.y, vi.y - 0.5 * abs(vi.x));
  float dLeft = min(min(vi.x + 1.0, -vi.x), min(-0.5 * vi.x - vi.y, vi.y + H + 0.5 * vi.x));
  float dRight = min(min(1.0 - vi.x, vi.x), min(0.5 * vi.x - vi.y, vi.y + H - 0.5 * vi.x));
  float aT = smoothstep(-soft, soft, dTop);
  float aL = smoothstep(-soft, soft, dLeft);
  float aR = smoothstep(-soft, soft, dRight);
  float cov = max(aT, max(aL, aR));

  bool isTop = slab < 0.5;
  vec3 rimCol = mix(C_ORANGE, C_STEEL, uCool * 0.30);
  rimCol = mix(rimCol, C_ORANGE_HOT, 0.50 * act);

  float uIso = 0.5 * vi.x + (vi.y - 0.5);
  float vIso = (vi.y - 0.5) - 0.5 * vi.x;
  vec3 cTop = sampleAtlas(uIso + 0.5, vIso + 0.5, isTop ? 0.0 : 2.0);
  if (isTop) {
    cTop *= 0.94 + 0.30 * smoothstep(-0.9, 0.9, vi.x * 0.42 + (vi.y - 0.5) * 1.15);
    cTop *= 0.96 + 0.12 * smoothstep(0.0, 0.55, vi.y);
  } else {
    // internal earth cap: dirt tile recolored to the side tile's dirt rows by build_atlas.py
    cTop *= 0.90 + 0.24 * smoothstep(-0.9, 0.9, vi.x * 0.42 + (vi.y - 0.5) * 1.15);
    cTop *= 0.94 + 0.06 * act;
  }
  float edgeTop = 1.0 - smoothstep(0.0, 0.14, dTop);
  float rimWT = smoothstep(0.0, 0.22, vi.x * 0.50 + (vi.y - 0.5) * 0.95 + 0.42);
  float rimK = isTop ? (0.42 + 0.38 * act) : (0.22 + 0.22 * act);
  cTop += rimCol * edgeTop * rimWT * rimK;

  // Global cube-height UVs: each slab samples its own third of the side tile and
  // reuses the full cube's shading gradients (luminance is continuous across cuts).
  // Local slab coords span one third of the cube height (H=1/3); map them to the
  // slab's third of the full side tile without compressing the local span again.
  float vL = slab / 3.0 + (-0.5 * vi.x - vi.y);
  float vR = slab / 3.0 + (0.5 * vi.x - vi.y);
  vec3 cLeft = sampleAtlas(vi.x + 1.0, vL, 1.0);
  cLeft *= vec3(0.54, 0.60, 0.72) * (1.06 - 0.20 * vL);
  cLeft *= 1.0 - 0.34 * (1.0 - smoothstep(0.0, 0.06, -vi.x));
  cLeft += vec3(0.058, 0.066, 0.080) * (1.0 - smoothstep(0.0, 0.08, vL)) * 0.8;
  float outerL = 1.0 - smoothstep(0.0, 0.07, vi.x + 1.0);
  cLeft += C_STEEL * outerL * 0.10;

  vec3 cRight = sampleAtlas(vi.x, vR, 1.0);
  cRight *= vec3(1.14, 1.07, 0.99) * (1.05 - 0.15 * vR);
  cRight *= 0.90 + 0.18 * smoothstep(-0.2, 1.0, vi.x);
  cRight += vec3(0.058, 0.063, 0.070) * (1.0 - smoothstep(0.0, 0.055, vi.x));
  cRight += vec3(0.070, 0.075, 0.080) * (1.0 - smoothstep(0.0, 0.08, vR)) * 0.8;
  float outerR = 1.0 - smoothstep(0.0, 0.11, 1.0 - vi.x);
  cRight += rimCol * outerR * (0.30 + 0.22 * smoothstep(0.9, 0.1, vR) + 0.16 * act);

  vec3 c = (cTop * aT + cLeft * aL + cRight * aR) / max(aT + aL + aR, 1e-4);
  c *= mix(0.86, 1.04, act);

  float dSil = max(dTop, max(dLeft, dRight));
  float rimOut = smoothstep(-0.040, -0.026, dSil) * (1.0 - smoothstep(-0.006, 0.0, dSil));
  rimOut *= 0.16 + 0.52 * act;
  float aOut = max(cov, clamp(rimOut, 0.0, 1.0));
  vec3 rimC = mix(rimCol, C_ORANGE_HOT, 0.5);
  vec3 cOut = (c * cov + rimC * rimOut * (1.0 - cov)) / max(aOut, 1e-4);
  return vec4(cOut, aOut);
}

vec4 blockLayer(vec2 pw) {
  vec2 d = unStretch(pw - uBlockPos, uBlockStretch);
  vec2 v = d / (uBlockScale * 0.155);
  float soft = 0.008 + uBlockBlur * 0.05;

  if (uSplit < 0.004) {
    if (abs(v.x) > 1.09 + soft || abs(v.y) > 1.09 + soft) return vec4(0.0);
    return blockSample(v, soft);
  }
  float gap = 0.24 * uSplit;
  float reachY = 1.10 + gap + 0.090 * uSplit + soft;
  if (abs(v.x) > 1.08 + soft || abs(v.y) > reachY) return vec4(0.0);

  vec4 acc = vec4(0.0);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float act = clamp(1.0 - abs(fi - uInstSel), 0.0, 1.0);
    float shift = -fi / 3.0 + (1.0 - fi) * gap + (0.085 * uSplit) * act;
    float slide = sin(uTime * 0.75 + fi * 1.7) * 0.020 * uSplit * (1.0 - 0.55 * act);
    vec2 vi = vec2(v.x - slide, v.y - shift);
    vec4 lay = slabSample(vi, soft, fi, act);
    acc = over(acc, lay);
  }
  return acc;
}

vec4 voxelSample(vec2 pw, vec4 vx, float idx) {
  float size = 0.032 * vx.z;
  vec2 v = (pw - vx.xy) / size;
  float soft = 0.022 + uBlockBlur * 0.10;
  if (abs(v.x) > 1.05 + soft || abs(v.y) > 1.05 + soft) return vec4(0.0);
  float act = 0.0;
  if (uVoxSel > -0.5 && idx < 2.5) act = clamp(1.0 - abs(idx - uVoxSel), 0.0, 1.0);
  float dTop = min(1.0 - 0.5 * abs(v.x) - v.y, v.y - 0.5 * abs(v.x));
  float dL = min(min(v.x + 1.0, -v.x), min(-0.5 * v.x - v.y, v.y + 1.0 + 0.5 * v.x));
  float dR = min(min(1.0 - v.x, v.x), min(0.5 * v.x - v.y, v.y + 1.0 - 0.5 * v.x));
  float aT = smoothstep(-soft, soft, dTop);
  float aL = smoothstep(-soft, soft, dL);
  float aR = smoothstep(-soft, soft, dR);
  float cov = max(aT, max(aL, aR));
  vec3 rimCol = mix(C_ORANGE, C_STEEL, uCool * 0.35);
  rimCol = mix(rimCol, C_ORANGE_HOT, 0.5 * act);
  float uIso = 0.5 * v.x + (v.y - 0.5);
  float vIso = (v.y - 0.5) - 0.5 * v.x;
  vec3 cTop = sampleVoxelAtlas(uIso + 0.5, vIso + 0.5, 0.0);
  cTop *= 0.98 + 0.22 * smoothstep(-1.0, 1.0, v.x + (v.y - 0.5));
  cTop += rimCol * (1.0 - smoothstep(0.0, 0.22, dTop)) * 0.24;
  vec3 sideL = sampleVoxelAtlas(v.x + 1.0, clamp(-0.5 * v.x - v.y, 0.0, 1.0), 1.0) * vec3(0.56, 0.61, 0.73);
  vec3 sideR = sampleVoxelAtlas(v.x, clamp(0.5 * v.x - v.y, 0.0, 1.0), 1.0) * vec3(1.08, 1.03, 0.96) + rimCol * 0.14;
  vec3 colV = (cTop * aT + sideL * aL + sideR * aR) / max(aT + aL + aR, 1e-4);
  float dimK = 1.0;
  if (uVoxSel > -0.5 && idx < 2.5) {
    float pulse = 0.5 + 0.5 * sin(uTime * 5.5);
    if (uData > 0.5) dimK = mix(0.60, 1.18 + 0.10 * pulse, act);
    else dimK = mix(0.68, 1.06, act);
  }
  colV *= dimK;
  return vec4(colV, cov);
}

// --------------------------------------------------------------- Rust gear

vec4 gearLayer(vec2 pw) {
  vec2 d0 = unStretch(pw - uGearPos, uGearStretch);
  float rs = 0.185 * uGearScale;
  vec2 q = d0 / rs;
  float r = length(q);
  if (r > 1.10) return vec4(0.0);
  vec2 lightDir = normalize(vec2(0.62, 0.78));
  vec3 rimAccent = mix(C_ORANGE, C_STEEL, uCool);
  vec3 steelDark = vec3(0.052, 0.064, 0.090);
  vec3 steelMid = vec3(0.210, 0.248, 0.318);
  vec3 steelHi = vec3(0.600, 0.690, 0.820);
  vec2 qn = q / max(r, 1e-4);
  float dirWarm = dot(qn, lightDir) * 0.5 + 0.5;
  float lodG = max(0.0, uGearLod);
  float lodR = max(0.0, uRLod);
  vec2 texel = vec2(1.4 / 512.0);

  // ---- rotating cog ring (32 cogs, 5 holes)
  float throb = uData * (0.5 + 0.5 * sin(uTime * 7.5));
  float ang = atan(q.y, q.x);
  float rPulse = 1.0 - 0.020 * throb * smoothstep(0.72, 0.93, r) * (0.5 + 0.5 * cos(32.0 * (ang - uGearAngle)));
  vec2 qm = rot(-uGearAngle) * (q * rPulse);
  vec2 uvG = vec2(0.5 + qm.x * 0.5, 0.5 - qm.y * 0.5);
  float maskG = textureLod(uRustGear, uvG, lodG).a;
  float gR1 = textureLod(uRustGear, uvG + vec2(texel.x, 0.0), lodG).a;
  float gL1 = textureLod(uRustGear, uvG - vec2(texel.x, 0.0), lodG).a;
  float gD1 = textureLod(uRustGear, uvG + vec2(0.0, texel.y), lodG).a;
  float gU1 = textureLod(uRustGear, uvG - vec2(0.0, texel.y), lodG).a;
  vec2 gradG = vec2(gR1 - gL1, gU1 - gD1);
  float glG = length(gradG);
  float embG = dot(gradG / max(glG, 1e-4), lightDir) * smoothstep(0.03, 0.30, glG);
  vec2 uvOut = uvG + normalize(qm + vec2(1e-4)) * 0.014;
  float mOut = textureLod(uRustGear, uvOut, lodG).a;
  float rimEdge = clamp(maskG - mOut, 0.0, 1.0) * 2.0;

  float rr = smoothstep(0.66, 1.02, r);
  vec3 rimC = mix(steelDark, steelMid, 0.28 + 0.56 * rr);
  rimC = mix(rimC, steelHi, clamp(rr * (0.34 + 0.44 * dirWarm), 0.0, 1.0));
  rimC *= 0.96 + 0.05 * sin(rr * 44.0 + 0.6);
  rimC += steelHi * clamp(embG, 0.0, 1.0) * 0.85;
  rimC *= 1.0 - 0.46 * clamp(-embG, 0.0, 1.0);
  rimC += rimAccent * rimEdge * smoothstep(0.25, 0.95, dirWarm) * 1.25;
  rimC += rimAccent * smoothstep(0.86, 1.0, r) * smoothstep(0.55, 0.95, dirWarm) * 0.34;
  rimC += rimAccent * smoothstep(0.80, 0.90, r) * smoothstep(1.0, 0.92, r) * throb * 0.45;
  float aRim = clamp(maskG, 0.0, 1.0);

  // ---- static machined hub plate
  float soft = 0.008;
  float aHub = 1.0 - smoothstep(HUB_R - soft * 0.6, HUB_R + soft * 0.6, r);
  vec3 hubC = mix(vec3(0.046, 0.057, 0.078), vec3(0.150, 0.178, 0.226), smoothstep(0.20, 0.62, r));
  hubC *= 0.82 + 0.34 * (0.5 + 0.5 * dirWarm);
  hubC *= 0.93 + 0.12 * smoothstep(0.610, 0.632, r) * smoothstep(0.662, 0.640, r);
  hubC += steelHi * exp(-pow((r - 0.628) / 0.008, 2.0)) * (0.38 + 0.62 * dirWarm);
  hubC += steelHi * exp(-pow((r - 0.565) / 0.013, 2.0)) * (0.46 + 0.68 * dirWarm) * 0.95;
  hubC *= 1.0 - 0.52 * exp(-pow((r - 0.540) / 0.011, 2.0));
  float hubLip = 1.0 - smoothstep(0.0, 0.028, HUB_R - r);
  hubC += steelHi * hubLip * (0.38 + 0.74 * dirWarm);

  // ---- upright embossed R (static, never rotated)
  vec2 qr = q / R_SCALE;
  vec2 uvR = vec2(0.5 + qr.x * 0.5, 0.5 - qr.y * 0.5);
  float aR = clamp(textureLod(uRustR, uvR, lodR).a, 0.0, 1.0);
  float rR1 = textureLod(uRustR, uvR + vec2(texel.x, 0.0), lodR).a;
  float rL1 = textureLod(uRustR, uvR - vec2(texel.x, 0.0), lodR).a;
  float rD1 = textureLod(uRustR, uvR + vec2(0.0, texel.y), lodR).a;
  float rU1 = textureLod(uRustR, uvR - vec2(0.0, texel.y), lodR).a;
  vec2 gradR = vec2(rR1 - rL1, rU1 - rD1);
  float glR = length(gradR);
  float embR = dot(gradR / max(glR, 1e-4), lightDir) * smoothstep(0.03, 0.30, glR);
  vec3 rDeep = vec3(0.46, 0.085, 0.012);
  vec3 rMid = vec3(1.0, 0.40, 0.10);
  vec3 rHot = vec3(1.0, 0.88, 0.66);
  vec3 rCol = mix(rDeep, rMid, smoothstep(-0.90, 0.35, embR));
  rCol = mix(rCol, rHot, smoothstep(0.26, 1.0, embR) * 0.88);
  rCol *= 1.0 - 0.26 * smoothstep(0.10, 0.55, glR) * smoothstep(0.1, -0.6, embR);

  float gi = 0.26 + 0.60 * uRGlow + 0.20 * uHold + 0.22 * uCool + 0.30 * uBootPulse;
  float gNear = textureLod(uRustR, uvR, lodR + 1.5).a;
  float gWide = textureLod(uRustR, uvR, lodR + 2.8).a;
  hubC *= 1.0 - 0.42 * clamp(gWide * 1.7 - aR * 0.4, 0.0, 1.0);
  hubC += C_ORANGE_HOT * (gNear * 0.58 + gWide * 0.30) * gi * aHub;
  hubC = mix(hubC, rCol, aR);
  hubC += C_ORANGE_HOT * aR * smoothstep(0.55, 1.35, uRGlow) * 0.28 + rHot * aR * smoothstep(0.15, 0.9, embR) * 0.36;

  vec3 cOut = mix(rimC, hubC, aHub);
  float aOut = max(aRim, aHub);
  // depth by scale + slight darkening (no blur, logo stays sharp in every section)
  float depthDim = clamp((1.0 - uGearScale) * 2.0, 0.0, 1.0);
  cOut *= 1.0 - 0.16 * depthDim;

  // thin outer rim-light just outside the silhouette
  float grow = 1.0 / 1.012;
  vec2 uvGrow = vec2(0.5 + qm.x * grow * 0.5, 0.5 - qm.y * grow * 0.5);
  float mGrow = textureLod(uRustGear, uvGrow, lodG).a;
  float rimOut = clamp(clamp(mGrow - maskG, 0.0, 1.0) * 2.4, 0.0, 1.0) * 0.56;
  float aFinal = max(aOut, rimOut);
  vec3 cFinal = (cOut * aOut + rimAccent * (0.90 + 0.15 * uBootPulse) * rimOut * (1.0 - aOut)) / max(aFinal, 1e-4);
  return vec4(cFinal, aFinal);
}

// ------------------------------------------------- particles: sparse & crisp

// 2 opaque 3px grass/dirt bits falling from the block to the platform (no glow)
vec4 blockBits(vec2 pw) {
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 2; i++) {
    float fi = float(i);
    float speed = i == 0 ? 0.15 : 0.10;
    float t = fract(uTime * speed + fi * 0.47);
    if (t < 0.42) {
      float k = t / 0.42;
      float x0 = uBlockPos.x + (i == 0 ? -0.085 : 0.062) * uBlockScale + 0.012 * sin(k * 9.0 + fi);
      float y0 = uBlockPos.y + 0.01 * uBlockScale;
      float yEnd = uBlockPos.y - 0.242 * uBlockScale;
      vec2 pos = vec2(x0, mix(y0, yEnd, k * k));
      vec2 rp = (pw - pos) * uRes.y;
      float box = 1.0 - step(1.7, max(abs(rp.x), abs(rp.y)));
      float fade = 1.0 - smoothstep(0.36, 0.42, t);
      vec3 bitC = i == 0 ? vec3(0.36, 0.64, 0.32) : vec3(0.52, 0.39, 0.28);
      float a = box * fade;
      acc = over(vec4(bitC, a), acc);
    }
  }
  return acc;
}

// short tangential sparks from the cog teeth only during spin-up (max 4)
vec3 toothSparks(vec2 pw) {
  if (uSpinFx < 0.03) return vec3(0.0);
  float px = 1.0 / uRes.y;
  float rs = 0.185 * uGearScale;
  vec3 col = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float cyc = fract(uTime * (1.35 + 0.22 * fi) + hash11(fi * 3.1 + 0.7));
    if (cyc < 0.55) {
      float life = cyc / 0.55;
      float a = hash11(fi * 7.7 + 1.3) * TAU + 0.45 * sin(uTime * 0.3 + fi);
      vec2 rad = vec2(cos(a), sin(a));
      vec2 tan = vec2(-rad.y, rad.x);
      vec2 start = uGearPos + rad * (rs * 1.015);
      vec2 head = start + tan * (0.010 + 0.050 * life) * (0.55 + 0.45 * uSpinFx) + rad * (0.010 * life);
      vec2 tail = head - tan * (0.010 + 0.014 * uSpinFx);
      float d = segDist(pw, tail, head);
      float b = (1.0 - life) * (1.0 - life) * uSpinFx;
      col += mix(C_ORANGE_HOT, C_ORANGE, 0.35) * pxLine(d, 0.70, px) * b * 1.15;
    }
  }
  return col;
}

vec3 embers(vec2 pw) {
  float aspect = uRes.x / uRes.y;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float sp = 0.030 + 0.040 * hash11(fi * 3.7 + 1.0);
    float cyc = fract(hash11(fi * 1.9 + 5.0) + uTime * sp);
    float bx = (hash11(fi * 7.3 + 2.0) - 0.5) * aspect * 0.92 + aspect * 0.14;
    float wob = sin(uTime * 0.45 + fi * 2.1 + cyc * 5.0);
    float x = bx + wob * 0.032 + sin(uTime * 0.2 + fi) * 0.018;
    float y = cyc * 1.14 - 0.57;
    vec2 head = vec2(x, y);
    vec2 vdir = normalize(vec2(cos(uTime * 0.45 + fi * 2.1 + cyc * 5.0) * 0.18, 1.0));
    vec2 tail = head - vdir * (0.016 + 0.42 * sp);
    float d = segDist(pw, tail, head);
    float px = 1.0 / uRes.y;
    float tw = 0.55 + 0.45 * sin(uTime * 2.1 + fi * 1.7);
    float fade = smoothstep(0.0, 0.16, cyc) * (1.0 - smoothstep(0.78, 1.0, cyc));
    float dHead = length(pw - head);
    float headGlow = exp(-(dHead * dHead) / 0.000075);
    float streak = pxLine(d, 0.70, px) * 0.70;
    acc += mix(C_ORANGE, C_ORANGE_HOT, 0.55) * (headGlow * 0.9 + streak) * tw * fade * 0.78;
  }
  return acc;
}

// ---------------------------------------------------------------------- main

void main() {
  vec2 p = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0);

  // viscous click waves: refraction + ring highlight (skipped at rest / reduced)
  vec2 distort = vec2(0.0);
  float ring = 0.0;
  if (uFxActive > 0.5) {
    for (int i = 0; i < 4; i++) {
      vec4 im = uImpulses[i];
      float age = im.z;
      float str = im.w;
      if (str > 0.001 && age < 2.4) {
        vec2 dv = p - im.xy;
        float dist = length(dv);
        float R = age * 1.18 + 0.025;
        float w = 0.078 + age * 0.090;
        float env = exp(-age * 1.70) * str * uFx;
        float band = exp(-((dist - R) * (dist - R)) / (w * w)) * env;
        vec2 dir = dv / max(dist, 1e-4);
        float guard = smoothstep(0.0, 0.07, dist);
        distort += dir * band * guard * 0.036 * sin((dist - R) * 46.0);
        ring += band * guard;
      }
    }
  }
  vec2 pw = p + distort;

  vec3 col = background(pw);
  col = platformLayer(pw, col);
  if (abs(pw.y - uAnchor.y) < 0.52 && abs(pw.x - uAnchor.x) < 0.64) {
    col += orbitLayer(pw);
  }
  if (abs(pw.x - uAnchor.x) < 0.66 && abs(pw.y - uAnchor.y) < 0.52) {
    col += linkLayer(pw);
  }

  // totems + micro-voxels (painter order: gear front only in ENGINE)
  vec4 bL = blockLayer(pw);
  vec4 gL = gearLayer(pw);
  vec4 vAcc = vec4(0.0);
  for (int i = 0; i < 4; i++) {
    vAcc = over(voxelSample(pw, uVoxels[i], float(i)), vAcc);
  }
  if (uGearFront < 0.5) {
    col += limbLayer(pw);
    col = mix(col, gL.rgb, gL.a);
    col = mix(col, bL.rgb, bL.a);
    col = mix(col, vAcc.rgb, vAcc.a);
  } else {
    col = mix(col, bL.rgb, bL.a);
    col = mix(col, vAcc.rgb, vAcc.a);
    col += limbLayer(pw);
    col = mix(col, gL.rgb, gL.a);
  }

  // live particles: crisp block bits + tangential tooth sparks + sparse embers
  if (uAmbient > 0.5) {
    vec4 bits = blockBits(pw);
    col = mix(col, bits.rgb, bits.a);
    col += toothSparks(pw);
    col += embers(pw);
  }

  vec3 ringCol = mix(C_ORANGE_HOT, C_STEEL, uCool * 0.8);
  col += ringCol * ring * 0.22;

  // click sparks (comet capsules, skipped at rest)
  if (uFxActive > 0.5) {
    for (int i = 0; i < 4; i++) {
      vec4 im = uImpulses[i];
      float age = im.z;
      float str = im.w;
      if (str > 0.001 && age < 1.05) {
        for (int k = 0; k < 6; k++) {
          float fk = float(k);
          float a = TAU * hash11(fk * 1.73 + float(i) * 9.1 + 0.5) + 0.35 * sin(age * 3.2 + fk * 1.7);
          float spd = 0.42 + 0.80 * hash11(fk * 3.31 + float(i) * 4.7 + 2.0);
          float life = 0.52 + 0.46 * hash11(fk * 5.13 + float(i) * 2.3 + 7.0);
          float tt = age / life;
          if (tt < 1.0) {
            vec2 dir = vec2(cos(a), sin(a));
            vec2 pos = im.xy + dir * (spd * age * (1.0 - 0.30 * age)) + vec2(0.0, -0.05 * age * age + 0.04 * age);
            float sz = mix(0.012, 0.0035, tt);
            vec2 tail = pos - dir * mix(0.034, 0.008, tt) + vec2(0.0, 0.018 * age);
            float d = segDist(p, tail, pos);
            float d2 = d * d;
            float b = (1.0 - tt) * (1.0 - tt) * str * uFx;
            float taper = 0.70 + 0.30 * clamp((p.y - tail.y) / max(pos.y - tail.y, 1e-4), 0.0, 1.0);
            col += C_ORANGE_HOT * exp(-d2 / (sz * sz)) * b * 2.1 * taper;
            col += C_ORANGE * exp(-d2 / (sz * sz * 9.0)) * b * 0.55;
          }
        }
      }
    }
  }

  outColor = vec4(max(col, 0.0), 1.0);
}
`;

export const POST_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uScene;
uniform vec2 uRes;
uniform float uTime;
uniform float uGrain;

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  // soft tilt-shift blur only toward the extreme top / bottom edges
  float ty = abs(vUv.y - 0.5) * 2.0;
  float blur = smoothstep(0.52, 1.0, ty);
  vec3 col = texture(uScene, vUv).rgb;
  if (blur > 0.002) {
    vec2 px = vec2(blur * 3.4 / uRes.x, blur * 3.4 / uRes.y);
    col *= 0.20;
    col += texture(uScene, vUv + vec2(px.x, 0.0)).rgb * 0.10;
    col += texture(uScene, vUv - vec2(px.x, 0.0)).rgb * 0.10;
    col += texture(uScene, vUv + vec2(0.0, px.y)).rgb * 0.10;
    col += texture(uScene, vUv - vec2(0.0, px.y)).rgb * 0.10;
    col += texture(uScene, vUv + vec2(px.x, px.y) * 0.72).rgb * 0.10;
    col += texture(uScene, vUv + vec2(-px.x, px.y) * 0.72).rgb * 0.10;
    col += texture(uScene, vUv + vec2(px.x, -px.y) * 0.72).rgb * 0.10;
    col += texture(uScene, vUv + vec2(-px.x, -px.y) * 0.72).rgb * 0.10;
  }

  // gentle saturation + S-curve contrast for the scene canvas only (HUD is DOM)
  float lumC = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(lumC), col, 1.10);
  col = clamp(col, 0.0, 1.0);
  col = mix(col, col * col * (3.0 - 2.0 * col), 0.16);

  vec2 q = (vUv - 0.5) * vec2(1.15, 1.0);
  float vig = smoothstep(0.95, 0.30, length(q));
  col *= mix(0.80, 1.0, vig);

  float n = hash21(vUv * uRes + floor(uTime * 24.0) * 7.31) - 0.5;
  col += n * uGrain;
  outColor = vec4(col, 1.0);
}
`;
