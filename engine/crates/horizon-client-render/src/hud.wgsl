struct Hud {
    size: vec4<f32>,
    // Blend::EndPortal: atlas rects (u0, v0, width, height) of end_sky.png and
    // end_portal.png, then vanilla's GameTime in x.
    end_portal: array<vec4<f32>, 3>,
    // In-game 2.5D scene (fs_scene): see HudBatch::scene.
    // [0] time, open, gear_angle, spin_fx
    // [1] anchor_x, anchor_y, gear_scale, r_glow
    // [2] ptr_x, ptr_y, ambient, arc
    // [3] gear atlas rect u0,v0,u1,v1   [4] R atlas rect u0,v0,u1,v1
    // [5] pulse, data, cool, hold       [6] target res x,y,0,0
    scene: array<vec4<f32>, 8>,
}
@group(0) @binding(0) var<uniform> hud: Hud;
@group(0) @binding(1) var atlas: texture_2d<f32>;
@group(0) @binding(2) var atlas_sampler: sampler;
// enchanted_glint_item on its own repeating texture (vanilla's GlintSampler).
@group(0) @binding(3) var glint_tex: texture_2d<f32>;
@group(0) @binding(4) var glint_sampler: sampler;
// Linear atlas sampler for the in-game scene's Rust gear/R masks.
@group(0) @binding(5) var atlas_linear: sampler;
struct Out {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) color: vec4<f32>,
    // projection_from_position(gl_Position): the End portal's texProj0.
    @location(2) proj: vec4<f32>,
    @location(3) glint_uv: vec2<f32>,
}
@vertex fn vs_main(@location(0) pos: vec2<f32>, @location(1) uv: vec2<f32>, @location(2) color: vec4<f32>, @location(3) depth: f32, @location(4) glint_uv: vec2<f32>) -> Out {
    let pixels = pos * hud.size.z;
    var out: Out;
    out.clip = vec4(pixels.x / hud.size.x * 2.0 - 1.0, 1.0 - pixels.y / hud.size.y * 2.0, depth, 1.0);
    out.uv = uv;
    out.color = color;
    out.proj = vec4(out.clip.xy * 0.5 + 0.5, out.clip.zw);
    out.glint_uv = glint_uv;
    return out;
}
@fragment fn fs_main(in: Out) -> @location(0) vec4<f32> {
    // u >= 2: the GLINT_TEXTURING sample over the item, masked by the item's
    // texture alpha (item.fsh's ALPHA_CUTOUT and GLINT path).
    if in.uv.x >= 2.0 {
        let mask = textureSample(atlas, atlas_sampler, in.uv - vec2(2.0, 0.0)).a;
        if mask < 0.1 { discard; }
        let glint = hud.size.w * textureSample(glint_tex, glint_sampler, in.glint_uv);
        return vec4(glint.rgb * glint.rgb, mask);
    }
    let c = textureSample(atlas, atlas_sampler, in.uv) * in.color;
    if c.a < 0.004 { discard; }
    return c;
}
@fragment fn fs_crosshair(in: Out) -> @location(0) vec4<f32> {
    let c = textureSample(atlas, atlas_sampler, in.uv) * in.color;
    if c.a == 0.0 { discard; }
    return c;
}
// rendertype_end_portal.fsh (entity.wgsl has the same for portal blocks).
const PORTAL_COLORS = array<vec3<f32>, 16>(
    vec3(0.022087, 0.098399, 0.110818),
    vec3(0.011892, 0.095924, 0.089485),
    vec3(0.027636, 0.101689, 0.100326),
    vec3(0.046564, 0.109883, 0.114838),
    vec3(0.064901, 0.117696, 0.097189),
    vec3(0.063761, 0.086895, 0.123646),
    vec3(0.084817, 0.111994, 0.166380),
    vec3(0.097489, 0.154120, 0.091064),
    vec3(0.106152, 0.131144, 0.195191),
    vec3(0.097721, 0.110188, 0.187229),
    vec3(0.133516, 0.138278, 0.148582),
    vec3(0.070006, 0.243332, 0.235792),
    vec3(0.196766, 0.142899, 0.214696),
    vec3(0.047281, 0.315338, 0.321970),
    vec3(0.204675, 0.390010, 0.302066),
    vec3(0.080955, 0.314821, 0.661491),
);
fn portal_sample(rect: vec4<f32>, p: vec4<f32>) -> vec3<f32> {
    let st = fract(p.xy / p.w);
    return textureSampleLevel(atlas, atlas_sampler, rect.xy + st * rect.zw, 0.0).rgb;
}
fn portal_layer(p: vec4<f32>, layer: f32) -> vec4<f32> {
    let a = radians((layer * layer * 4321.0 + layer * 9.0) * 2.0);
    let c = cos(a);
    let s = sin(a);
    let k = (4.5 - layer / 4.0) * 2.0;
    var v = vec4(k * (c * p.x - s * p.y), k * (s * p.x + c * p.y), p.z, p.w);
    v = vec4(v.x + 17.0 / layer * v.w, v.y + (2.0 + layer / 1.5) * (hud.end_portal[2].x * 1.5) * v.w, v.z, v.w);
    return vec4(0.5 * v.x + 0.25 * v.w, 0.5 * v.y + 0.25 * v.w, v.z, v.w);
}
// RenderPipelines.END_PORTAL (WinScreen's poem background): end_sky and 15
// layers of end_portal.png.
@fragment fn fs_end_portal(in: Out) -> @location(0) vec4<f32> {
    var c = portal_sample(hud.end_portal[0], in.proj) * PORTAL_COLORS[0];
    for (var i = 0; i < 15; i++) {
        c += portal_sample(hud.end_portal[1], portal_layer(in.proj, f32(i + 1))) * PORTAL_COLORS[i];
    }
    return vec4(c, 1.0);
}

// ---------------------------------------------------------------------------
// RUSTDROID in-game 2.5D scene (Blend::IngameScene, full-screen quad).
// Ported/adapted from prototype/src/scene/shaders.js (LiquidScene): graphite
// background with warm/cool glows, fog and isometric lattice; drafting
// platform; dashed orbits with comets; 32-tick limb + progress arc; Rust gear
// with emboss, rim light and orange R glow (rust-lang/rust-artwork, CC-BY 4.0);
// micro voxels, embers, tooth sparks, scanlines, vignette and grain.
// Crisp: no blur anywhere.
// ---------------------------------------------------------------------------

const SC_BG_DEEP: vec3<f32> = vec3<f32>(0.043, 0.051, 0.067);
const SC_BG_MID: vec3<f32> = vec3<f32>(0.071, 0.082, 0.106);
const SC_FOG: vec3<f32> = vec3<f32>(0.050, 0.060, 0.080);
const SC_ORANGE: vec3<f32> = vec3<f32>(1.0, 0.353, 0.122);
const SC_ORANGE_HOT: vec3<f32> = vec3<f32>(1.0, 0.69, 0.46);
const SC_STEEL: vec3<f32> = vec3<f32>(0.58, 0.68, 0.78);
const SC_STEEL_COLD: vec3<f32> = vec3<f32>(0.66, 0.80, 0.96);
const SC_TAU: f32 = 6.2831853;
const SC_HALF_PI: f32 = 1.5707963;
const SC_R_SCALE: f32 = 0.72;
const SC_HUB_R: f32 = 0.665;

fn sc_hash11(p_in: f32) -> f32 {
    var p = fract(p_in * 0.1031);
    p = p * (p + 33.33);
    p = p * (p + p);
    return fract(p);
}
fn sc_hash21(p: vec2<f32>) -> f32 {
    var p3 = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
    p3 = p3 + vec3<f32>(dot(p3, vec3<f32>(p3.y, p3.z, p3.x) + vec3<f32>(33.33)));
    return fract((p3.x + p3.y) * p3.z);
}
fn sc_vnoise(p_in: vec2<f32>) -> f32 {
    let i = floor(p_in);
    var f = fract(p_in);
    f = f * f * (vec2<f32>(3.0) - 2.0 * f);
    let a = sc_hash21(i);
    let b = sc_hash21(i + vec2<f32>(1.0, 0.0));
    let c = sc_hash21(i + vec2<f32>(0.0, 1.0));
    let d = sc_hash21(i + vec2<f32>(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
fn sc_fbm(p_in: vec2<f32>) -> f32 {
    var s = 0.0;
    var a = 0.5;
    var p = p_in;
    for (var i = 0; i < 3; i += 1) {
        s += a * sc_vnoise(p);
        p = p * 2.03 + vec2<f32>(13.7, 7.1);
        a *= 0.5;
    }
    return s * 1.142857;
}
fn sc_rot(a: f32) -> mat2x2<f32> {
    let c = cos(a);
    let s = sin(a);
    return mat2x2<f32>(c, s, -s, c);
}
fn sc_px_line(d: f32, half_px: f32, unit: f32) -> f32 {
    return 1.0 - smoothstep(half_px * unit, (half_px + 1.0) * unit, d);
}
fn sc_px_band(x: f32, a: f32, b: f32, unit: f32) -> f32 {
    return smoothstep(a - unit, a + unit, x) * (1.0 - smoothstep(b - unit, b + unit, x));
}
fn sc_seg_dist(p: vec2<f32>, a: vec2<f32>, b: vec2<f32>) -> f32 {
    let pa = p - a;
    let ba = b - a;
    let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
    return length(pa - ba * h);
}
fn sc_bez(a: vec2<f32>, b: vec2<f32>, c: vec2<f32>, t: f32) -> vec2<f32> {
    let u = 1.0 - t;
    return u * u * a + 2.0 * u * t * b + t * t * c;
}
fn sc_over(top: vec4<f32>, bot: vec4<f32>) -> vec4<f32> {
    let a = top.a + bot.a * (1.0 - top.a);
    let c = (top.rgb * top.a + bot.rgb * bot.a * (1.0 - top.a)) / max(a, 1e-4);
    return vec4<f32>(c, a);
}
fn sc_mask(uv: vec2<f32>, rect: vec4<f32>) -> f32 {
    let inb = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
    let uvc = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0));
    let tuv = rect.xy + uvc * (rect.zw - rect.xy);
    return textureSampleLevel(atlas, atlas_linear, tuv, 0.0).a * inb;
}
fn sc_gear_pos() -> vec2<f32> {
    return hud.scene[1].xy + vec2<f32>(0.0, 0.04);
}
fn sc_planet_color(i: f32) -> vec3<f32> {
    if (i < 0.5) { return vec3<f32>(0.36, 0.64, 0.32); }
    if (i < 1.5) { return vec3<f32>(0.52, 0.39, 0.28); }
    if (i < 2.5) { return vec3<f32>(0.30, 0.38, 0.48); }
    return vec3<f32>(0.62, 0.30, 0.14);
}

fn sc_background(pw: vec2<f32>, vuv: vec2<f32>) -> vec3<f32> {
    let anchor = hud.scene[1].xy;
    let ptr = hud.scene[2].xy;
    let t = hud.scene[0].x;
    let hold = hud.scene[5].w;
    let rglow = hud.scene[1].w;
    let res = hud.scene[6].xy;
    let g = smoothstep(-0.46, 0.50, pw.y);
    var col = mix(SC_BG_DEEP, SC_BG_MID, g);
    let wd = (pw - (anchor + ptr * 0.035)) * vec2<f32>(0.92, 1.65);
    let warm = exp(-dot(wd, wd) * 2.2);
    col += vec3<f32>(0.070, 0.027, 0.010) * warm * (0.78 + 0.28 * hold + 0.10 * rglow);
    let cd = (pw - (anchor + vec2<f32>(-0.48, 0.36) + ptr * 0.03)) * vec2<f32>(1.0, 1.5);
    col += vec3<f32>(0.020, 0.031, 0.049) * exp(-dot(cd, cd) * 2.6);
    let f1 = sc_fbm(pw * 1.55 + vec2<f32>(t * 0.020, -t * 0.012));
    let f2 = sc_fbm(pw * 0.85 - vec2<f32>(t * 0.016, t * 0.008) + vec2<f32>(5.2, 1.3));
    let fog = smoothstep(0.36, 0.80, f1 * 0.6 + f2 * 0.5);
    col = mix(col, SC_FOG + vec3<f32>(0.010, 0.009, 0.009), fog * 0.21);
    let wisp = smoothstep(0.62, 0.78, f2) * smoothstep(0.30, 0.70, pw.y + 0.25 * sin(pw.x * 2.0 + t * 0.1));
    col += vec3<f32>(0.024, 0.016, 0.011) * wisp * 0.30;
    // Far parallax isometric lattice, slowly drifting.
    let fg = pw + ptr * 0.014 + vec2<f32>(t * 0.0045, -t * 0.003);
    let fs = 0.46;
    let fu = (fg.y / (fs * 0.5) + fg.x / fs) * 0.5;
    let fv = (fg.y / (fs * 0.5) - fg.x / fs) * 0.5;
    let fdl = min(abs(fract(fu + 0.5) - 0.5), abs(fract(fv + 0.5) - 0.5)) * 0.894 * fs;
    let far_line = sc_px_line(fdl, 0.55, 1.0 / res.y);
    let far_fade = 0.55 + 0.45 * smoothstep(0.08, 0.44, abs(pw.y - 0.02));
    col += vec3<f32>(0.36, 0.45, 0.58) * far_line * 0.075 * far_fade;
    let hz = exp(-pow((pw.y - 0.255 - 0.022 * sin(pw.x * 1.25 + t * 0.04)) / 0.0045, 2.0));
    col += vec3<f32>(0.32, 0.40, 0.52) * hz * 0.050;
    let sp = (pw - (anchor + vec2<f32>(0.02, -0.235))) * vec2<f32>(0.85, 2.7);
    let pool = exp(-dot(sp, sp) * 2.4);
    col = mix(col, col * 0.46, pool * 0.60);
    col += vec3<f32>(0.022, 0.013, 0.008) * pool * 0.52;
    // Striped CRT scanline filter baked into the background only.
    let scan = smoothstep(0.70, 0.98, 0.5 + 0.5 * cos(vuv.y * 520.0));
    col *= 1.0 - 0.045 * scan;
    return col;
}

fn sc_platform(pw: vec2<f32>, col_in: vec3<f32>) -> vec3<f32> {
    let anchor = hud.scene[1].xy;
    let ptr = hud.scene[2].xy;
    let gs = max(hud.scene[1].z, 0.35);
    let px = 1.0 / hud.scene[6].y;
    let k = 0.55 + 0.55 * gs;
    let c = anchor + vec2<f32>(0.0, -0.205 * k) + ptr * 0.018;
    let g = pw - c;
    if (abs(g.x) > 0.60 * k || abs(g.y) > 0.36 * k) { return col_in; }
    let tx = 0.075 * k;
    let ty = 0.0375 * k;
    let u = (g.y / ty + g.x / tx) * 0.5;
    let v = (g.y / ty - g.x / tx) * 0.5;
    let n = 3.0;
    let inside = 1.0 - smoothstep(n - 0.035, n + 0.035, max(abs(u), abs(v)));
    if (inside <= 0.002) { return col_in; }
    let unit = 0.894 * tx;
    let du = abs(fract(u + 0.5) - 0.5);
    let dv = abs(fract(v + 0.5) - 0.5);
    let ld = min(du, dv) * unit;
    let line = sc_px_line(ld, 0.55, px);
    let axis_u = sc_px_line(abs(u) * unit, 0.65, px);
    let axis_v = sc_px_line(abs(v) * unit, 0.65, px);
    let border = sc_px_line(abs(max(abs(u), abs(v)) - n) * unit, 0.75, px);
    var col = col_in;
    col *= 1.0 - inside * 0.20;
    col += vec3<f32>(0.44, 0.54, 0.68) * line * inside * 0.20;
    col += SC_ORANGE * (axis_u + axis_v) * inside * 0.26;
    col += mix(SC_STEEL, SC_ORANGE, 0.35) * border * 0.55;
    // Registration ticks at the four diamond vertices.
    let av = abs(g);
    let t1 = sc_px_line(av.x, 0.7, px) * sc_px_band(av.y, 0.198 * k, 0.252 * k, px);
    let t2 = sc_px_line(av.y, 0.7, px) * sc_px_band(av.x, 0.423 * k, 0.477 * k, px);
    col += SC_ORANGE_HOT * clamp(t1 + t2, 0.0, 1.0) * 0.65;
    // Contact shadow under the gear.
    let gp = sc_gear_pos();
    let sg = (pw - vec2<f32>(gp.x, gp.y - 0.150 * gs)) / vec2<f32>(0.170 * gs, 0.062 * gs);
    let sh_g = exp(-dot(sg, sg) * 1.6);
    col *= 1.0 - clamp(sh_g * 0.46 * inside, 0.0, 0.62);
    return col;
}

fn sc_orbit(pw: vec2<f32>) -> vec3<f32> {
    let aspect = hud.scene[6].x / hud.scene[6].y;
    let anchor = hud.scene[1].xy;
    let ptr = hud.scene[2].xy;
    let t = hud.scene[0].x;
    let data = hud.scene[5].y;
    let cool = hud.scene[5].z;
    let res_y = hud.scene[6].y;
    let avail = max(0.20, aspect * 0.5 - abs(anchor.x) - 0.06);
    let c = sc_gear_pos() + vec2<f32>(0.0, 0.01) + ptr * 0.018;
    let e = sc_rot(-0.36) * (pw - c);
    let oc = mix(SC_STEEL, SC_ORANGE, clamp(0.55 + 0.35 * data - 0.40 * cool, 0.0, 1.0));
    let dim = 1.0 - 0.35 * data;
    var col = vec3<f32>(0.0);
    for (var i = 0; i < 2; i += 1) {
        let fi = f32(i);
        let rx = select(min(0.50, avail * 1.0), min(0.36, avail * 0.80), i == 0);
        let ry = rx * select(0.56, 0.52, i == 0);
        let r_size = vec2<f32>(rx, ry);
        let d = e / r_size;
        let l = length(d);
        let dist = abs(l - 1.0) * ry;
        let th = atan2(e.y / ry, e.x / rx);
        let dir = select(-1.0, 1.0, i == 0);
        let dash_count = select(13.0, 9.0, i == 0);
        let spin = t * (0.10 + 0.16 * data + 0.04 * cool);
        let seg = fract(th * dash_count / SC_TAU + dir * spin * 1.4 + fi * 0.37);
        let dash = smoothstep(0.16, 0.27, seg) * (1.0 - smoothstep(0.65, 0.76, seg));
        let hair = sc_px_line(dist, 0.55, 1.0 / res_y);
        col += oc * hair * (0.18 + 0.46 * dash) * dim;
        let phi = t * (0.55 + 0.30 * (1.0 - fi) + 0.35 * data) * dir + 0.9 + fi * 2.6;
        for (var kk = 0; kk < 3; kk += 1) {
            let fk = f32(kk);
            let a = phi - fk * 0.075 * dir;
            let bead = c + sc_rot(0.36) * (r_size * vec2<f32>(cos(a), sin(a)));
            let bd = pw - bead;
            let sz = select(0.0070, 0.0086, i == 0);
            let b = exp(-dot(bd, bd) / (sz * sz * (1.0 + fk * fk * 2.2))) * (0.95 - fk * 0.32);
            col += mix(SC_ORANGE_HOT, oc, 0.35 + 0.35 * cool) * b * 1.15 * dim;
        }
    }
    return col;
}

fn sc_limb(pw: vec2<f32>) -> vec3<f32> {
    let gs = max(hud.scene[1].z, 0.35);
    let cool = hud.scene[5].z;
    let arc = clamp(hud.scene[2].w, 0.0, 1.0);
    let pulse = clamp(hud.scene[5].x, 0.0, 1.0);
    let rs = 0.185 * gs;
    let gp = sc_gear_pos();
    let q = (pw - gp) / rs;
    let r = length(q);
    if (r < 1.015 || r > 1.40) { return vec3<f32>(0.0); }
    let qpx = max(fwidth(r), 1e-5);
    let ang = atan2(q.y, q.x);
    let accent = mix(SC_ORANGE, SC_STEEL, smoothstep(0.25, 0.85, cool));
    // 32 radial ticks (one per tooth), 4 major marks every 8 ticks.
    let step32 = SC_TAU / 32.0;
    let a32 = ang / step32;
    let idx = floor(a32 + 0.5);
    let da = (a32 - idx) * step32;
    let a_dist = abs(da) * r;
    let mi = (idx % 8.0 + 8.0) % 8.0;
    let is_major = select(0.0, 1.0, mi <= 0.5 || mi >= 7.5);
    let minor_band = sc_px_band(r, 1.083, 1.127, qpx);
    let major_band = sc_px_band(r, 1.060, 1.204, qpx);
    let tick_minor = sc_px_line(a_dist, 0.55, qpx) * minor_band * (1.0 - is_major);
    let tick_major = sc_px_line(a_dist, 0.95, qpx) * major_band * is_major;
    var col = accent * (tick_minor * 0.42 + tick_major * 0.90);
    // Progress arc: fills as the menu opens, full ring when open.
    let r_arc = 1.146;
    let on_arc = sc_px_line(abs(r - r_arc), 0.85, qpx);
    col += accent * on_arc * 0.20;
    let da_arc = (SC_HALF_PI - ang) % SC_TAU;
    let sweep = arc * SC_TAU;
    let aa_ang = qpx * 1.4 / max(1.0, r);
    var filled = 1.0 - smoothstep(sweep - aa_ang, sweep + aa_ang, da_arc);
    filled *= smoothstep(0.0, 0.012, arc) * (1.0 - step(0.999, arc));
    let closed = step(0.999, arc);
    let fill_c = mix(SC_ORANGE, SC_ORANGE_HOT, pulse);
    col += fill_c * on_arc * clamp(filled + closed, 0.0, 1.0) * (1.20 + 0.75 * pulse);
    let head = exp(-pow((da_arc - sweep) / 0.07, 2.0)) * on_arc * step(0.004, arc) * (1.0 - closed);
    col += SC_ORANGE_HOT * head * (0.9 + 0.6 * pulse);
    col += SC_ORANGE_HOT * on_arc * closed * 0.35 * pulse;
    return col;
}

fn sc_gear(pw: vec2<f32>) -> vec4<f32> {
    let gs = max(hud.scene[1].z, 0.35);
    let angle = hud.scene[0].z;
    let r_glow = hud.scene[1].w;
    let cool = hud.scene[5].z;
    let hold = hud.scene[5].w;
    let pulse = clamp(hud.scene[5].x, 0.0, 1.0);
    let t = hud.scene[0].x;
    let gs_x = hud.scene[3];
    let r_rect = hud.scene[4];
    let gp = sc_gear_pos();
    let rs = 0.185 * gs;
    let d0 = pw - gp;
    let q = d0 / rs;
    let r = length(q);
    if (r > 1.12) { return vec4<f32>(0.0); }
    let light_dir = normalize(vec2<f32>(0.62, 0.78));
    let rim_accent = mix(SC_ORANGE, SC_STEEL, cool);
    let steel_dark = vec3<f32>(0.052, 0.064, 0.090);
    let steel_mid = vec3<f32>(0.210, 0.248, 0.318);
    let steel_hi = vec3<f32>(0.600, 0.690, 0.820);
    let qn = q / max(r, 1e-4);
    let dir_warm = dot(qn, light_dir) * 0.5 + 0.5;
    let texel = vec2<f32>(1.4 / 512.0);
    // Rotating cog ring (32 cogs, 5 holes) sampled from the atlas mask.
    let throb = pulse * (0.5 + 0.5 * sin(t * 7.5));
    let ang = atan2(q.y, q.x);
    let r_pulse = 1.0 - 0.020 * throb * smoothstep(0.72, 0.93, r) * (0.5 + 0.5 * cos(32.0 * (ang - angle)));
    let qm = sc_rot(-angle) * (q * r_pulse);
    let uv_g = vec2<f32>(0.5 + qm.x * 0.5, 0.5 - qm.y * 0.5);
    let mask_g = sc_mask(uv_g, gs_x);
    let g_r1 = sc_mask(uv_g + vec2<f32>(texel.x, 0.0), gs_x);
    let g_l1 = sc_mask(uv_g - vec2<f32>(texel.x, 0.0), gs_x);
    let g_d1 = sc_mask(uv_g + vec2<f32>(0.0, texel.y), gs_x);
    let g_u1 = sc_mask(uv_g - vec2<f32>(0.0, texel.y), gs_x);
    let grad_g = vec2<f32>(g_r1 - g_l1, g_u1 - g_d1);
    let gl_g = length(grad_g);
    let emb_g = dot(grad_g / max(gl_g, 1e-4), light_dir) * smoothstep(0.03, 0.30, gl_g);
    let uv_out = uv_g + normalize(qm + vec2<f32>(1e-4)) * 0.014;
    let m_out = sc_mask(uv_out, gs_x);
    let rim_edge = clamp(mask_g - m_out, 0.0, 1.0) * 2.0;
    let rr = smoothstep(0.66, 1.02, r);
    var rim_c = mix(steel_dark, steel_mid, 0.28 + 0.56 * rr);
    rim_c = mix(rim_c, steel_hi, clamp(rr * (0.34 + 0.44 * dir_warm), 0.0, 1.0));
    rim_c *= 0.96 + 0.05 * sin(rr * 44.0 + 0.6);
    rim_c += steel_hi * clamp(emb_g, 0.0, 1.0) * 0.85;
    rim_c *= 1.0 - 0.46 * clamp(-emb_g, 0.0, 1.0);
    rim_c += rim_accent * rim_edge * smoothstep(0.25, 0.95, dir_warm) * 1.35;
    rim_c += rim_accent * smoothstep(0.86, 1.0, r) * smoothstep(0.55, 0.95, dir_warm) * 0.40;
    rim_c += rim_accent * smoothstep(0.80, 0.88, r) * smoothstep(0.94, 0.86, r) * (0.45 + 0.45 * pulse);
    let a_rim = clamp(mask_g, 0.0, 1.0);
    // Static machined hub plate.
    let soft = 0.008;
    let a_hub = 1.0 - smoothstep(SC_HUB_R - soft * 0.6, SC_HUB_R + soft * 0.6, r);
    let hub_c0 = mix(vec3<f32>(0.046, 0.057, 0.078), vec3<f32>(0.150, 0.178, 0.226), smoothstep(0.20, 0.62, r));
    var hub_c = hub_c0 * (0.82 + 0.34 * (0.5 + 0.5 * dir_warm));
    hub_c *= 0.93 + 0.12 * smoothstep(0.610, 0.632, r) * smoothstep(0.662, 0.640, r);
    hub_c += steel_hi * exp(-pow((r - 0.628) / 0.008, 2.0)) * (0.38 + 0.62 * dir_warm);
    hub_c += steel_hi * exp(-pow((r - 0.565) / 0.013, 2.0)) * (0.46 + 0.68 * dir_warm) * 0.95;
    hub_c *= 1.0 - 0.52 * exp(-pow((r - 0.540) / 0.011, 2.0));
    let hub_lip = 1.0 - smoothstep(0.0, 0.028, SC_HUB_R - r);
    hub_c += steel_hi * hub_lip * (0.38 + 0.74 * dir_warm);
    // Upright embossed R (static, never rotated).
    let qr = q / SC_R_SCALE;
    let uv_r = vec2<f32>(0.5 + qr.x * 0.5, 0.5 - qr.y * 0.5);
    let a_r = clamp(sc_mask(uv_r, r_rect), 0.0, 1.0);
    let r_r1 = sc_mask(uv_r + vec2<f32>(texel.x, 0.0), r_rect);
    let r_l1 = sc_mask(uv_r - vec2<f32>(texel.x, 0.0), r_rect);
    let r_d1 = sc_mask(uv_r + vec2<f32>(0.0, texel.y), r_rect);
    let r_u1 = sc_mask(uv_r - vec2<f32>(0.0, texel.y), r_rect);
    let grad_r = vec2<f32>(r_r1 - r_l1, r_u1 - r_d1);
    let gl_r = length(grad_r);
    let emb_r = dot(grad_r / max(gl_r, 1e-4), light_dir) * smoothstep(0.03, 0.30, gl_r);
    let r_deep = vec3<f32>(0.46, 0.085, 0.012);
    let r_mid = vec3<f32>(1.0, 0.40, 0.10);
    let r_hot = vec3<f32>(1.0, 0.88, 0.66);
    var r_col = mix(r_deep, r_mid, smoothstep(-0.90, 0.35, emb_r));
    r_col = mix(r_col, r_hot, smoothstep(0.26, 1.0, emb_r) * 0.88);
    r_col *= 1.0 - 0.26 * smoothstep(0.10, 0.55, gl_r) * smoothstep(0.1, -0.6, emb_r);
    let gi = 0.26 + 0.60 * r_glow + 0.20 * hold + 0.22 * cool + 0.30 * pulse;
    let g_near = sc_mask(uv_r, r_rect);
    let g_wide = sc_mask(vec2<f32>(0.5 + qr.x * 0.82, 0.5 - qr.y * 0.82), r_rect);
    hub_c *= 1.0 - 0.42 * clamp(g_wide * 1.7 - a_r * 0.4, 0.0, 1.0);
    hub_c += SC_ORANGE_HOT * (g_near * 0.58 + g_wide * 0.30) * gi * a_hub;
    var hub_final = mix(hub_c, r_col, a_r);
    hub_final += SC_ORANGE_HOT * a_r * smoothstep(0.55, 1.35, r_glow) * 0.28;
    hub_final += r_hot * a_r * smoothstep(0.15, 0.9, emb_r) * 0.36;
    let c_out = mix(rim_c, hub_final, a_hub);
    let a_out = max(a_rim, a_hub);
    let depth_dim = clamp((1.0 - gs) * 2.0 + 1.0, 0.7, 1.0);
    let c_dim = c_out * depth_dim;
    // Thin outer rim-light just outside the silhouette.
    let grow = 1.0 / 1.012;
    let uv_grow = vec2<f32>(0.5 + qm.x * grow * 0.5, 0.5 - qm.y * grow * 0.5);
    let m_grow = sc_mask(uv_grow, gs_x);
    let rim_out = clamp(clamp(m_grow - mask_g, 0.0, 1.0) * 2.4, 0.0, 1.0) * 0.60;
    let a_final = max(a_out, rim_out);
    let c_final = (c_dim * a_out + rim_accent * (0.90 + 0.20 * pulse) * rim_out * (1.0 - a_out)) / max(a_final, 1e-4);
    return vec4<f32>(c_final, a_final);
}

fn sc_voxel_pos(i: f32) -> vec2<f32> {
    let t = hud.scene[0].x;
    let gs = max(hud.scene[1].z, 0.35);
    let gp = sc_gear_pos();
    let dir = select(-1.0, 1.0, i < 2.5);
    let a = i * 1.31 + 0.55 + t * 0.085 * dir;
    let rad = (0.27 + 0.045 * i / 2.0 + 0.035 * sin(t * 0.21 + i * 1.7)) * gs * 1.75;
    let bob = sin(t * 0.70 + i * 1.9) * 0.008 * gs * 1.4;
    return gp + vec2<f32>(cos(a) * rad, sin(a) * rad * 0.62 + 0.055 * gs + bob);
}

fn sc_voxel_cube(pw: vec2<f32>, c: vec2<f32>, size: f32, i: f32) -> vec4<f32> {
    let v = (pw - c) / size;
    if (max(abs(v.x), abs(v.y)) > 1.12) { return vec4<f32>(0.0); }
    let soft = 0.045;
    let d_top = min(1.0 - 0.5 * abs(v.x) - v.y, v.y - 0.5 * abs(v.x));
    let d_l = min(min(v.x + 1.0, -v.x), min(-0.5 * v.x - v.y, v.y + 1.0 + 0.5 * v.x));
    let d_r = min(min(1.0 - v.x, v.x), min(0.5 * v.x - v.y, v.y + 1.0 - 0.5 * v.x));
    let a_t = smoothstep(-soft, soft, d_top);
    let a_l = smoothstep(-soft, soft, d_l);
    let a_r = smoothstep(-soft, soft, d_r);
    let cov = max(a_t, max(a_l, a_r));
    let top_c = sc_planet_color(i);
    let side_c = mix(sc_planet_color(i), vec3<f32>(0.20, 0.14, 0.10), 0.65);
    let c_t = top_c * (0.88 + 0.28 * smoothstep(-1.0, 1.0, v.x * 0.5 + (v.y - 0.5)));
    let c_l = side_c * vec3<f32>(0.56, 0.62, 0.74);
    let c_r = side_c * vec3<f32>(1.12, 1.04, 0.94);
    var vox = (c_t * a_t + c_l * a_l + c_r * a_r) / max(a_t + a_l + a_r, 1e-4);
    let rim = mix(SC_ORANGE, SC_STEEL, 0.35);
    let edge = (1.0 - smoothstep(0.0, 0.16, d_top)) * 0.34
        + (1.0 - smoothstep(0.0, 0.12, d_l)) * 0.16
        + (1.0 - smoothstep(0.0, 0.12, d_r)) * 0.24;
    vox += rim * edge;
    return vec4<f32>(vox, cov);
}

fn sc_voxels(pw: vec2<f32>) -> vec4<f32> {
    let gs = max(hud.scene[1].z, 0.35);
    var acc = vec4<f32>(0.0);
    let base = 0.030 * gs * 1.45;
    for (var i = 0; i < 5; i += 1) {
        let fi = f32(i);
        let size = base * select(1.0, 0.72 + 0.14 * fi, i > 2);
        let lay = sc_voxel_cube(pw, sc_voxel_pos(fi), size, fi);
        acc = sc_over(lay, acc);
    }
    return acc;
}

fn sc_embers(pw: vec2<f32>) -> vec3<f32> {
    let t = hud.scene[0].x;
    let anchor = hud.scene[1].xy;
    let res_y = hud.scene[6].y;
    let px = 1.0 / res_y;
    var acc = vec3<f32>(0.0);
    for (var i = 0; i < 4; i += 1) {
        let fi = f32(i);
        let sp = 0.030 + 0.040 * sc_hash11(fi * 3.7 + 1.0);
        let cyc = fract(sc_hash11(fi * 1.9 + 5.0) + t * sp);
        let bx = anchor.x + (sc_hash11(fi * 7.3 + 2.0) - 0.5) * 0.85 + sin(anchor.x) * 0.0;
        let wob = sin(t * 0.45 + fi * 2.1 + cyc * 5.0);
        let x = bx + wob * 0.032 + sin(t * 0.2 + fi) * 0.018;
        let y = cyc * 1.14 - 0.57;
        let head = vec2<f32>(x, y);
        let vdir = normalize(vec2<f32>(cos(t * 0.45 + fi * 2.1 + cyc * 5.0) * 0.18, 1.0));
        let tail = head - vdir * (0.016 + 0.42 * sp);
        let d = sc_seg_dist(pw, tail, head);
        let tw = 0.55 + 0.45 * sin(t * 2.1 + fi * 1.7);
        let fade = smoothstep(0.0, 0.16, cyc) * (1.0 - smoothstep(0.78, 1.0, cyc));
        let d_head = length(pw - head);
        let head_glow = exp(-(d_head * d_head) / 0.000075);
        let streak = sc_px_line(d, 0.70, px) * 0.70;
        acc += mix(SC_ORANGE, SC_ORANGE_HOT, 0.55) * (head_glow * 0.9 + streak) * tw * fade * 0.95;
    }
    return acc;
}

fn sc_tooth_sparks(pw: vec2<f32>) -> vec3<f32> {
    let spin_fx = hud.scene[0].w;
    if (spin_fx < 0.03) { return vec3<f32>(0.0); }
    let t = hud.scene[0].x;
    let res_y = hud.scene[6].y;
    let px = 1.0 / res_y;
    let gs = max(hud.scene[1].z, 0.35);
    let rs = 0.185 * gs;
    let gp = sc_gear_pos();
    var col = vec3<f32>(0.0);
    for (var i = 0; i < 4; i += 1) {
        let fi = f32(i);
        let cyc = fract(t * (1.35 + 0.22 * fi) + sc_hash11(fi * 3.1 + 0.7));
        if (cyc < 0.55) {
            let life = cyc / 0.55;
            let a = sc_hash11(fi * 7.7 + 1.3) * SC_TAU + 0.45 * sin(t * 0.3 + fi);
            let rad = vec2<f32>(cos(a), sin(a));
            let tan = vec2<f32>(-rad.y, rad.x);
            let start = gp + rad * (rs * 1.015);
            let head = start + tan * (0.010 + 0.050 * life) * (0.55 + 0.45 * spin_fx) + rad * (0.010 * life);
            let tail = head - tan * (0.010 + 0.014 * spin_fx);
            let d = sc_seg_dist(pw, tail, head);
            let b = (1.0 - life) * (1.0 - life) * spin_fx;
            col += mix(SC_ORANGE_HOT, SC_ORANGE, 0.35) * sc_px_line(d, 0.70, px) * b * 1.25;
        }
    }
    return col;
}

@fragment fn fs_scene(in: Out) -> @location(0) vec4<f32> {
    let res = hud.scene[6].xy;
    let aspect = res.x / max(res.y, 1.0);
    let ptr = hud.scene[2].xy;
    let animated = hud.scene[2].z;
    let time = hud.scene[0].x;
    // y-up height-normalized scene coordinates (same as prototype LiquidScene).
    let p = vec2<f32>((in.uv.x - 0.5) * aspect, 0.5 - in.uv.y);
    let pw = p;
    var col = sc_background(pw, in.uv);
    col = sc_platform(pw, col);
    let gp = sc_gear_pos();
    if (length(pw - gp) < 0.95) {
        col += sc_orbit(pw);
    }
    if (length(pw - gp) < 0.55) {
        col += sc_limb(pw);
    }
    let g = sc_gear(pw);
    col = mix(col, g.rgb, g.a);
    let vx = sc_voxels(pw);
    col = mix(col, vx.rgb, vx.a);
    if (animated > 0.5) {
        col += sc_embers(pw);
    }
    col += sc_tooth_sparks(pw);
    // Post (folded into the same pass; crisp, no blur): saturation, gentle
    // S-curve contrast, vignette, film grain (static when reduced motion).
    let lum = dot(col, vec3<f32>(0.2126, 0.7152, 0.0722));
    col = mix(vec3<f32>(lum), col, 1.14);
    col = clamp(col, vec3<f32>(0.0), vec3<f32>(1.0));
    col = mix(col, col * col * (vec3<f32>(3.0) - 2.0 * col), 0.16);
    let q = (in.uv - vec2<f32>(0.5, 0.5)) * vec2<f32>(1.15, 1.0);
    let vig = smoothstep(0.95, 0.30, length(q));
    col *= mix(0.78, 1.0, vig);
    let n = sc_hash21(in.uv * res + floor(time * 24.0) * 7.31) - 0.5;
    col += vec3<f32>(n * 0.032);
    let alpha = clamp(hud.scene[0].y, 0.0, 1.0);
    return vec4<f32>(clamp(col, vec3<f32>(0.0), vec3<f32>(1.0)), alpha);
}
