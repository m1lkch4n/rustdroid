// Horizon v21 M3 screen-space effects (original code, MIT): material-aware
// screen-space reflections (SSR) with temporal accumulation and depth-based
// ambient occlusion (AO), composed into the linear HDR frame before bloom and
// AgX tonemapping.
//
// Depth is the engine's reversed-Z Depth32Float world depth (1 = near plane,
// 0 = far/sky) with a perspective projection (near 0.05, far = frame.depth_far).
// There is no G-buffer. Material classes are an explicit heuristic on the
// linear scene colour (already in the HDR buffer), the reconstructed world
// normal and depth-derived smoothness:
//   - water: blue-dominant, darker, low local colour contrast;
//   - ice: cool low-saturation bright-ish surface, up-facing, low contrast;
//   - polished / wet blocks: gloss, low-saturation, up-facing;
//   - grass/dirt/snow and walls: low mask, only a weak grazing-angle sheen.
// Local contrast comes from 4 neighbouring scene samples at 2 effect texels:
// painted gloss surfaces (water/ice/polished blocks) are flat, textured
// natural ground is noisy. This avoids the v20 "plastic" look on plain blocks.
//
// Quality contract (knobs in `m3_post.rs`): effect buffers are half-res on
// desktop and quarter-res on Android; SSR uses 5 steps on Android / 7 on PC
// with early-out + bisection. A half/quarter-res temporal pass reprojects the
// previous SSR result with the previous camera matrices and accumulates with
// a depth-disocclusion test and neighbourhood colour clamp, reset on resize
// or a large camera jump.
//
// Bind layout (one layout for all passes; unused slots are bound to a valid
// view of the right type). src_tex is the 8-bit gamma frame; effect shaders
// decode it to linear light in place (`decode_src`), so there is no full-res
// decode target:
//   0 src_tex     (SSR/sky/compose: 8-bit frame; AO: unused; blur: raw AO)
//   1 depth_tex   (reversed-Z world depth snapshot)
//   2 extra_tex   (SSR: unused; temporal: raw SSR; compose: accumulated SSR)
//   3 lin_sampler
//   4 fx uniform
//   5 ao_tex      (compose: effect-res AO; others unused)
//   6 history_tex (temporal: previous frame SSR, alpha = previous linear depth)
//   7 sky_tex     (SSR: 4x1 sky probe LUT)

struct Effects {
    inv_view: mat4x4<f32>,
    prev_view_proj: mat4x4<f32>,
    prev_view: mat4x4<f32>,
    tan_half_fov: f32,
    aspect: f32,
    near: f32,
    far: f32,
    ssr_strength: f32,
    ao_strength: f32,
    _pad0: vec2<f32>,
    // x reflections on (0/1), y ao on (0/1), z ssr max steps,
    // w debug view (0 off, 1 SSR, 2 normals, 3 AO, 4 mask, 5 sky/reflection)
    flags: vec4<f32>,
    sun_dir: vec4<f32>,
    // xyz = current camera - previous camera (world), w = history valid
    prev_cam_delta: vec4<f32>,
    // x temporal blend, y SSR max distance (blocks), z/w reserved
    misc: vec4<f32>,
};

@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var depth_tex: texture_depth_2d;
@group(0) @binding(2) var extra_tex: texture_2d<f32>;
@group(0) @binding(3) var lin_sampler: sampler;
@group(0) @binding(4) var<uniform> fx: Effects;
@group(0) @binding(5) var ao_tex: texture_2d<f32>;
@group(0) @binding(6) var history_tex: texture_2d<f32>;
// Tiny 4x1 sky probe filled once per frame from the real frame's sky pixels:
// x = zenith, horizon, sun colour, average (rgb), alpha = sky visible (0/1).
@group(0) @binding(7) var sky_tex: texture_2d<f32>;

struct FullOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex fn vs_full(@builtin(vertex_index) i: u32) -> FullOut {
    let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    var out: FullOut;
    out.clip = vec4(p * 2.0 - 1.0, 0.0, 1.0);
    out.uv = vec2(p.x, 1.0 - p.y);
    return out;
}

fn depth_raw(uv: vec2<f32>) -> f32 {
    let dims = vec2<i32>(textureDimensions(depth_tex));
    let p = clamp(
        vec2<i32>(floor(uv * vec2<f32>(f32(dims.x), f32(dims.y)))),
        vec2<i32>(0),
        dims - vec2<i32>(1));
    return textureLoad(depth_tex, p, 0);
}

// Reversed-Z perspective depth to distance along the view ray.
fn linear_depth(raw: f32) -> f32 {
    return fx.near * fx.far / max(raw * (fx.far - fx.near) + fx.near, 1e-4);
}

fn view_pos(uv: vec2<f32>, d: f32) -> vec3<f32> {
    let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
    return vec3<f32>(
        ndc.x * fx.tan_half_fov * fx.aspect * d,
        ndc.y * fx.tan_half_fov * d,
        -d);
}

// The effects sample the frame's 8-bit gamma target directly and decode to
// linear light (v21c): there is no full-res linear decode target/pass.
fn decode_src(c: vec3<f32>) -> vec3<f32> {
    return pow(max(c, vec3<f32>(0.0)), vec3<f32>(2.2));
}

fn project_uv(p: vec3<f32>) -> vec2<f32> {
    let d = max(-p.z, 1e-4);
    let ndc = vec2<f32>(
        p.x / (d * fx.tan_half_fov * fx.aspect),
        p.y / (d * fx.tan_half_fov));
    return vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
}

struct NormalInfo {
    n: vec3<f32>,
    // 1 when both axes have a depth-consistent neighbour, 0 on silhouettes.
    valid: f32,
};

// Smooth weighted central-difference view-space normal. All four neighbours
// contribute if they belong to the same surface (depth jump below tol);
// neighbours across a silhouette get zero weight, and one-sided differences
// are only used when the other side is missing. Returns valid = 0 when an
// axis has no usable neighbour so SSR/AO drop that pixel instead of smearing
// across the depth edge.
fn surface_normal_info(uv: vec2<f32>, p: vec3<f32>, d: f32) -> NormalInfo {
    let texel = 1.0 / vec2<f32>(textureDimensions(depth_tex));
    let tol = max(d * 0.25, 0.35);
    let lraw = depth_raw(uv - vec2<f32>(texel.x, 0.0));
    let rraw = depth_raw(uv + vec2<f32>(texel.x, 0.0));
    let uraw = depth_raw(uv - vec2<f32>(0.0, texel.y));
    let draw = depth_raw(uv + vec2<f32>(0.0, texel.y));
    let lv = lraw > 1e-5;
    let rv = rraw > 1e-5;
    let uv_ok = uraw > 1e-5;
    let dv = draw > 1e-5;
    let dl = linear_depth(max(lraw, 1e-5));
    let dr = linear_depth(max(rraw, 1e-5));
    let du = linear_depth(max(uraw, 1e-5));
    let dd = linear_depth(max(draw, 1e-5));
    let el = abs(dl - d);
    let er = abs(dr - d);
    let eu = abs(du - d);
    let ed = abs(dd - d);
    let l_ok = lv && el < tol;
    let r_ok = rv && er < tol;
    let u_ok = uv_ok && eu < tol;
    let d_ok = dv && ed < tol;
    let wl = select(0.0, 1.0 / (0.15 + el / tol), l_ok);
    let wr = select(0.0, 1.0 / (0.15 + er / tol), r_ok);
    let wu = select(0.0, 1.0 / (0.15 + eu / tol), u_ok);
    let wd = select(0.0, 1.0 / (0.15 + ed / tol), d_ok);
    var out: NormalInfo;
    out.valid = 0.0;
    out.n = normalize(-p);
    if (wl + wr <= 0.0 || wu + wd <= 0.0) {
        return out;
    }
    let pl = view_pos(uv - vec2<f32>(texel.x, 0.0), dl);
    let pr = view_pos(uv + vec2<f32>(texel.x, 0.0), dr);
    let pu = view_pos(uv - vec2<f32>(0.0, texel.y), du);
    let pd = view_pos(uv + vec2<f32>(0.0, texel.y), dd);
    // Weighted linear fit with intercept p: symmetric weights give the central
    // difference (pr - pl) / 2, a one-sided weight gives that difference.
    let tx = (pr * wr - pl * wl + p * (wl - wr)) / (wr + wl);
    let ty = (pd * wd - pu * wu + p * (wu - wd)) / (wd + wu);
    var n = cross(tx, ty);
    let len = length(n);
    if (len < 1e-10) {
        return out;
    }
    n = n / len;
    if (dot(n, -normalize(p)) < 0.0) {
        n = -n;
    }
    out.n = n;
    out.valid = 1.0;
    return out;
}

fn surface_normal(uv: vec2<f32>, p: vec3<f32>, d: f32) -> vec3<f32> {
    return surface_normal_info(uv, p, d).n;
}

// Material reflectivity mask 0..1 (see header). Heuristic, no G-buffer.
fn material_mask(uv: vec2<f32>, wn: vec3<f32>, ndv: f32) -> f32 {
    let tex = 1.0 / vec2<f32>(textureDimensions(src_tex));
    let lw = vec3<f32>(0.2126, 0.7152, 0.0722);
    let c = decode_src(textureSampleLevel(src_tex, lin_sampler, uv, 0.0).rgb);
    let lum = dot(c, lw);
    let mx = max(c.r, max(c.g, c.b));
    let mn = min(c.r, min(c.g, c.b));
    let sat = (mx - mn) / max(mx, 1e-3);
    // Two diagonal neighbour taps (3 samples total instead of 5): enough to
    // tell flat painted water/ice/polished blocks from busy natural ground.
    let off = tex * 2.0;
    let c1 = decode_src(
        textureSampleLevel(src_tex, lin_sampler, uv + vec2<f32>(off.x, off.y), 0.0).rgb,
    );
    let c2 = decode_src(
        textureSampleLevel(src_tex, lin_sampler, uv - vec2<f32>(off.x, off.y), 0.0).rgb,
    );
    let contrast =
        (abs(lum - dot(c1, lw)) + abs(lum - dot(c2, lw))) * 2.0 / max(lum, 0.03);
    let gloss = 1.0 - smoothstep(0.12, 0.45, contrast);
    let up = smoothstep(0.35, 0.85, wn.y);
    let blue = clamp((c.b - c.r * 1.05) * 4.0, 0.0, 1.0);
    let water = blue * (1.0 - smoothstep(0.55, 0.9, lum)) * gloss;
    let cool = clamp(0.5 + (c.b - c.r) * 3.0, 0.0, 1.0);
    let ice = gloss
        * smoothstep(0.12, 0.32, lum)
        * (1.0 - smoothstep(0.50, 0.78, lum))
        * (1.0 - smoothstep(0.22, 0.45, sat))
        * cool;
    let natural = smoothstep(0.20, 0.45, sat) * (1.0 - smoothstep(0.55, 0.85, lum)) * (1.0 - blue);
    let snow = smoothstep(0.55, 0.85, lum) * (1.0 - smoothstep(0.15, 0.35, sat));
    let polished = up * gloss * (1.0 - natural) * (1.0 - snow * 0.65);
    let side_wet = (1.0 - up) * gloss * blue * 0.5;
    let m = max(up * max(water, max(ice, polished * 0.75)), side_wet);
    // Keep a small non-zero floor only for grazing sheen; the grazing gate is
    // applied by the caller. Water/ice/polished read as bright on debug view 4.
    return clamp(mix(0.10, 1.0, clamp(m, 0.0, 1.0)) * mix(gloss * 0.35, 1.0, up), 0.0, 1.0);
}

// Once per frame: average the real frame's sky pixels (depth == sky) into a
// 4x1 LUT: zenith colour, horizon colour, sun tint, average. Only pixels above
// the horizon are considered, so mountains/terrain never bleed into the sky
// gradient. Fallback constants are used only when no sky is visible.
@fragment fn fs_sky_probe(in: FullOut) -> @location(0) vec4<f32> {
    let idx = u32(clamp(floor(in.uv.x * 4.0), 0.0, 3.0));
    let lw = vec3<f32>(0.2126, 0.7152, 0.0722);
    var zen = vec3<f32>(0.0);
    var zen_w = 0.0;
    var hor = vec3<f32>(0.0);
    var hor_w = 0.0;
    var avg = vec3<f32>(0.0);
    var cnt = 0.0;
    var best = vec3<f32>(0.0);
    var best_lum = 0.0;
    let az = 8;
    let el = 4;
    for (var iy = 0; iy < el; iy++) {
        let v = 0.02 + 0.46 * (f32(iy) + 0.5) / f32(el);
        for (var ix = 0; ix < az; ix++) {
            let u = 0.02 + 0.96 * (f32(ix) + 0.5) / f32(az);
            let uv = vec2<f32>(u, v);
            if (depth_raw(uv) > 1e-5) {
                continue;
            }
            let c = decode_src(textureSampleLevel(src_tex, lin_sampler, uv, 0.0).rgb);
            let lum = dot(c, lw);
            avg += c;
            cnt += 1.0;
            if (v < 0.20) {
                let w = 1.0 - v / 0.20;
                zen += c * w;
                zen_w += w;
            } else if (v > 0.24) {
                let w = 0.2 + (v - 0.24) / 0.24;
                hor += c * w;
                hor_w += w;
            }
            if (lum > best_lum) {
                best_lum = lum;
                best = c;
            }
        }
    }
    let has_sky = select(0.0, 1.0, cnt > 0.0);
    var zc = vec3<f32>(0.28, 0.42, 0.62);
    var hc = vec3<f32>(0.12, 0.17, 0.25);
    if (zen_w > 0.0) {
        zc = zen / zen_w;
    }
    if (hor_w > 0.0) {
        hc = hor / hor_w;
    } else if (zen_w > 0.0) {
        hc = zc * 0.75;
    }
    var sc = vec3<f32>(1.0, 0.62, 0.28) * 0.6;
    if (best_lum > 0.02) {
        sc = best;
    }
    var out = vec3<f32>(0.0);
    if (idx == 0u) {
        out = zc;
    } else if (idx == 1u) {
        out = hc;
    } else if (idx == 2u) {
        out = sc;
    } else {
        out = select(vec3<f32>(0.0), avg / max(cnt, 1.0), cnt > 0.0);
    }
    return vec4<f32>(out, has_sky);
}

// Smooth directional sky from the probe: horizon->zenith gradient + analytic
// sun disk, no screen-space strip lookup. Used for reflection rays that leave
// the screen or miss all geometry.
fn sky_color(dir_in: vec3<f32>) -> vec3<f32> {
    let d = normalize(dir_in);
    let zen = textureLoad(sky_tex, vec2<i32>(0, 0), 0);
    let hor = textureLoad(sky_tex, vec2<i32>(1, 0), 0);
    let sun = textureLoad(sky_tex, vec2<i32>(2, 0), 0);
    var zc = zen.rgb;
    var hc = hor.rgb;
    var sc = sun.rgb;
    if (zen.a < 0.5) {
        zc = vec3<f32>(0.28, 0.42, 0.62);
        hc = vec3<f32>(0.12, 0.17, 0.25);
    }
    if (zen.a < 0.5 || sun.a < 0.5 || dot(sc, vec3<f32>(0.2126, 0.7152, 0.0722)) < 0.01) {
        sc = vec3<f32>(1.0, 0.62, 0.28) * 0.6;
    }
    let up = clamp(d.y, 0.0, 1.0);
    var c = mix(hc, zc, smoothstep(0.0, 0.65, up));
    if (d.y < 0.0) {
        c = mix(hc * 0.35, hc, smoothstep(-0.35, 0.0, d.y));
    }
    let s = max(dot(d, normalize(fx.sun_dir.xyz)), 0.0);
    c += sc * pow(s, 96.0) * 1.5;
    return c;
}

fn hash12(p: vec2<f32>) -> f32 {
    var p3 = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
    p3 += dot(p3, vec3<f32>(p3.y, p3.z, p3.x) + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// True when a hit pixel sits on a strong depth silhouette (sky or a much
// closer/farther surface on at least two sides); such hits are rejected so
// terrain edges do not smear across the reflection.
fn silhouette_hit(uv: vec2<f32>, hd: f32) -> bool {
    let texel = 1.0 / vec2<f32>(textureDimensions(depth_tex));
    var edges = 0;
    for (var i = 0; i < 4; i++) {
        var o = vec2<f32>(0.0);
        if (i == 0) { o = vec2<f32>(texel.x, 0.0); }
        if (i == 1) { o = vec2<f32>(-texel.x, 0.0); }
        if (i == 2) { o = vec2<f32>(0.0, texel.y); }
        if (i == 3) { o = vec2<f32>(0.0, -texel.y); }
        let raw = depth_raw(clamp(uv + o, vec2<f32>(0.0), vec2<f32>(1.0)));
        if (raw <= 1e-5 || abs(linear_depth(raw) - hd) > max(hd * 0.18, 0.35)) {
            edges += 1;
        }
    }
    return edges >= 2;
}

// Effect-resolution SSR: one reflected ray per pixel, marched in view space
// with an adaptive geometric step (small near, longer far) and first-crossing
// bisection against the reversed-Z depth snapshot. Hits sample the exact HDR
// floor/wall/mountain colour; misses leave the screen or hit sky and use the
// smooth per-frame sky probe gradient instead of a stretched screen strip.
// Output rgb is weighted reflected radiance, alpha = material mask (0 when
// this pixel has no reflection) so the temporal resolve does not recompute
// normals/material classification.
@fragment fn fs_ssr(in: FullOut) -> @location(0) vec4<f32> {
    if (fx.flags.x < 0.5) {
        return vec4<f32>(0.0);
    }
    let uv = in.uv;
    let raw = depth_raw(uv);
    if (raw <= 1e-5) {
        return vec4<f32>(0.0); // sky: nothing to reflect from
    }
    let d = linear_depth(raw);
    if (d < 0.25 || d > fx.far * 0.85) {
        return vec4<f32>(0.0);
    }
    let p = view_pos(uv, d);
    let info = surface_normal_info(uv, p, d);
    if (info.valid < 0.5) {
        return vec4<f32>(0.0); // silhouette: no smeared reflection
    }
    let n = info.n;
    let to_cam = normalize(-p);
    let ndv = clamp(dot(n, to_cam), 0.0, 1.0);
    let wn = normalize((fx.inv_view * vec4<f32>(n, 0.0)).xyz);
    let mat = material_mask(uv, wn, ndv);
    let up = smoothstep(0.35, 0.85, wn.y);
    let grazing = smoothstep(0.55, 0.94, 1.0 - ndv);
    // Walls / rough ground only reflect at grazing angles; horizontal
    // water/ice/polished surfaces reflect across the whole Fresnel range.
    let gate = mix(grazing * 0.5, 1.0, up);
    let f0 = mix(0.04, 0.09, mat);
    let fresnel = f0 + (1.0 - f0) * pow(1.0 - ndv, 5.0);
    let weight = min(fresnel * mix(0.22, 1.0, mat) * gate * 1.6, 1.0);
    if (weight < 0.004) {
        return vec4<f32>(0.0);
    }
    let incident = normalize(p);
    let rv = normalize(reflect(incident, n));
    let origin = p + n * 0.06;
    let max_dist = fx.misc.y;
    let steps = max(fx.flags.z, 1.0);
    // Geometric step distribution: starts sub-block and grows so near and far
    // targets are both sampled with the same step budget.
    let ratio = 1.5;
    let step0 = max_dist * (ratio - 1.0) / max(pow(ratio, steps) - 1.0, 1e-3);

    var hit = false;
    var hit_uv = uv;
    var hit_color = vec3<f32>(0.0);
    var hit_t = 0.0;
    var prev_t = 0.0;
    var prev_ray_d = d;
    var prev_scene_d = d;
    var prev_valid = false;
    var t = 0.0;

    for (var i = 0; i < 32; i++) {
        if (f32(i) >= steps) {
            break;
        }
        let dt = step0 * pow(ratio, f32(i));
        t += dt;
        let q = origin + rv * t;
        if (-q.z <= 0.1) {
            break;
        }
        let quv = project_uv(q);
        if (any(quv < vec2<f32>(0.0)) || any(quv > vec2<f32>(1.0))) {
            break;
        }
        let qraw = depth_raw(quv);
        let ray_d = -q.z;
        if (qraw <= 1e-5) {
            // Sky pixel on screen: a valid exact target when the ray rises.
            let wdir = normalize((fx.inv_view * vec4<f32>(rv, 0.0)).xyz);
            if (wdir.y > 0.02) {
                hit = true;
                hit_uv = quv;
                hit_color = decode_src(
                    textureSampleLevel(src_tex, lin_sampler, quv, 0.0).rgb,
                );
                hit_t = t;
                break;
            }
            prev_valid = false;
            continue;
        }
        let scene_d = linear_depth(qraw);
        let thickness = clamp(scene_d * 0.05, 0.15, 0.60);
        if (ray_d > scene_d && t > 0.05) {
            var accepted = (ray_d - scene_d) <= thickness;
            var refined_uv = quv;
            var refined_t = t;
            if (prev_valid && prev_ray_d <= prev_scene_d) {
                // First front-to-back crossing: refine between the two samples
                // so far steps cannot skip past mountains or blocks.
                var lo = prev_t;
                var hi = t;
                var found = false;
                for (var k = 0; k < 5; k++) {
                    let mid = 0.5 * (lo + hi);
                    let mq = origin + rv * mid;
                    let muv = project_uv(mq);
                    if (any(muv < vec2<f32>(0.0)) || any(muv > vec2<f32>(1.0))) {
                        break;
                    }
                    let mraw = depth_raw(muv);
                    if (mraw <= 1e-5) {
                        lo = mid; // sky is at infinity: ray still in front
                        continue;
                    }
                    let md = linear_depth(mraw);
                    if (-mq.z > md) {
                        hi = mid;
                        refined_uv = muv;
                        refined_t = mid;
                        found = true;
                    } else {
                        lo = mid;
                    }
                }
                if (found) {
                    let fuv = clamp(refined_uv, vec2<f32>(0.0), vec2<f32>(1.0));
                    let fraw = depth_raw(fuv);
                    if (fraw > 1e-5) {
                        let fd = linear_depth(fraw);
                        let fq = origin + rv * refined_t;
                        let fgap = -fq.z - fd;
                        let fth = clamp(fd * 0.05, 0.15, 0.60);
                        accepted = fgap >= -0.05 && fgap <= fth * 1.5;
                    }
                }
            }
            if (accepted) {
                let hd = linear_depth(depth_raw(clamp(refined_uv, vec2<f32>(0.0), vec2<f32>(1.0))));
                if (!silhouette_hit(refined_uv, hd)) {
                    hit = true;
                    hit_uv = clamp(refined_uv, vec2<f32>(0.0), vec2<f32>(1.0));
                    hit_color = decode_src(
                        textureSampleLevel(src_tex, lin_sampler, hit_uv, 0.0).rgb,
                    );
                    hit_t = refined_t;
                }
            }
            // Ray is behind the depth buffer (occluder or rejected silhouette):
            // stop instead of hitting unrelated geometry farther along.
            break;
        }
        prev_valid = true;
        prev_t = t;
        prev_ray_d = ray_d;
        prev_scene_d = scene_d;
    }

    var fade = 1.0;
    if (!hit) {
        let wdir = normalize((fx.inv_view * vec4<f32>(rv, 0.0)).xyz);
        if (wdir.y <= 0.0) {
            return vec4<f32>(0.0);
        }
        // Smooth analytic sky from the per-frame probe (zenith/horizon/sun):
        // no clamp-projection of a single screen strip, so the gradient varies
        // smoothly with the reflected ray direction.
        hit_color = sky_color(wdir);
        fade = mix(0.85, 1.0, clamp(wdir.y, 0.0, 1.0));
    } else {
        let edge = smoothstep(
            0.0,
            0.09,
            min(min(hit_uv.x, 1.0 - hit_uv.x), min(hit_uv.y, 1.0 - hit_uv.y)));
        let dist_fade = 1.0 - smoothstep(max_dist * 0.75, max_dist, hit_t);
        fade = edge * dist_fade;
    }
    return vec4<f32>(hit_color * weight * fade, mat);
}

// Effect-resolution SSR resolve: reads the material mask stored in the raw
// SSR alpha, applies a light depth-aware cross blur (water/ice stay sharp,
// rough ground widens slightly), then temporally accumulates with previous
// camera matrices, depth disocclusion, neighbourhood colour clamp and edge
// fade. Output alpha = current linear depth for next frame's history.
@fragment fn fs_ssr_temporal(in: FullOut) -> @location(0) vec4<f32> {
    if (fx.flags.x < 0.5) {
        return vec4<f32>(0.0);
    }
    let uv = in.uv;
    let raw = depth_raw(uv);
    if (raw <= 1e-5) {
        return vec4<f32>(0.0);
    }
    let d = linear_depth(raw);
    if (d < 0.25 || d > fx.far * 0.85) {
        return vec4<f32>(0.0);
    }
    let center_rgba = textureSampleLevel(extra_tex, lin_sampler, uv, 0.0);
    if (center_rgba.a < 0.01) {
        // Raw SSR pixel was rejected (silhouette / negligible Fresnel weight).
        return vec4<f32>(0.0, 0.0, 0.0, d);
    }
    let mat = center_rgba.a;
    let tex = 1.0 / vec2<f32>(textureDimensions(extra_tex));
    // Roughness blur is light: ice/water/polished surfaces stay sharp
    // (0.25 texel), only rough ground/snow widens to a full texel.
    let radius = mix(1.0, 0.25, mat);
    let center = center_rgba.rgb;
    var sum = center;
    var wsum = 1.0;
    var lo = center;
    var hi = center;
    for (var i = 0; i < 4; i++) {
        var o = vec2<f32>(0.0);
        if (i == 0) { o = vec2<f32>(radius, 0.0); }
        if (i == 1) { o = vec2<f32>(-radius, 0.0); }
        if (i == 2) { o = vec2<f32>(0.0, radius); }
        if (i == 3) { o = vec2<f32>(0.0, -radius); }
        let suv = clamp(uv + o * tex, vec2<f32>(0.0), vec2<f32>(1.0));
        let sc = textureSampleLevel(extra_tex, lin_sampler, suv, 0.0).rgb;
        let sd = linear_depth(depth_raw(suv));
        let edge = abs(sd - d) / max(d, 0.1);
        let w = 1.0 / (1.0 + edge * 40.0);
        sum += sc * w;
        wsum += w;
        lo = min(lo, sc);
        hi = max(hi, sc);
    }
    var col = sum / wsum;
    if (fx.prev_cam_delta.w > 0.5) {
        let p = view_pos(uv, d);
        let world_rel = (fx.inv_view * vec4<f32>(p, 1.0)).xyz;
        let prev_rel = world_rel + fx.prev_cam_delta.xyz;
        let pv = (fx.prev_view * vec4<f32>(prev_rel, 1.0)).xyz;
        let clip = fx.prev_view_proj * vec4<f32>(prev_rel, 1.0);
        if (clip.w > 0.001) {
            let ndc = clip.xy / clip.w;
            let puv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
            if (all(puv >= vec2<f32>(0.0)) && all(puv <= vec2<f32>(1.0))) {
                let h = textureSampleLevel(history_tex, lin_sampler, puv, 0.0);
                let expected = -pv.z;
                let rel = abs(h.a - expected) / max(expected, 0.1);
                if (h.a > 0.1 && rel < 0.06) {
                    let clamped = clamp(h.rgb, lo, hi);
                    let edge = smoothstep(
                        0.0,
                        0.06,
                        min(min(puv.x, 1.0 - puv.x), min(puv.y, 1.0 - puv.y)));
                    let blend = fx.misc.x * mix(0.7, 1.0, mat) * edge;
                    col = mix(col, clamped, clamp(blend, 0.0, 0.22));
                }
            }
        }
    }
    return vec4<f32>(max(col, vec3<f32>(0.0)), d);
}

// Depth-based ambient occlusion: 4 spiral taps in a view-space radius,
// occluders in front of the tangent plane.
@fragment fn fs_ao(in: FullOut) -> @location(0) vec4<f32> {
    if (fx.flags.y < 0.5) {
        return vec4<f32>(1.0);
    }
    let uv = in.uv;
    let raw = depth_raw(uv);
    if (raw <= 1e-5) {
        return vec4<f32>(1.0);
    }
    let d = linear_depth(raw);
    if (d > fx.far * 0.6) {
        return vec4<f32>(1.0);
    }
    let p = view_pos(uv, d);
    let info = surface_normal_info(uv, p, d);
    if (info.valid < 0.5) {
        return vec4<f32>(1.0); // silhouette pixels do not receive AO
    }
    let n = info.n;
    let radius = 1.0;
    let rx = min(radius / (d * fx.tan_half_fov * fx.aspect) * 0.5, 0.15);
    let ry = min(radius / (d * fx.tan_half_fov) * 0.5, 0.15);
    let rot = hash12(floor(uv * 257.0)) * 6.2831853;
    var occ = 0.0;
    let samples = 4;
    for (var i = 0; i < samples; i++) {
        let fi = f32(i);
        let ang = rot + fi * 2.39996323;
        let r = sqrt((fi + 0.5) / f32(samples));
        let suv = uv + vec2<f32>(cos(ang) * rx, sin(ang) * ry) * r;
        if (any(suv < vec2<f32>(0.0)) || any(suv > vec2<f32>(1.0))) {
            continue;
        }
        let sraw = depth_raw(suv);
        if (sraw <= 1e-5) {
            continue;
        }
        let sd = linear_depth(sraw);
        if (sd > d + 1.5) {
            continue; // a sample behind this surface must not occlude it
        }
        let sp = view_pos(suv, sd);
        let v = sp - p;
        let dist = length(v);
        if (dist < 0.02) {
            continue;
        }
        let nl = dot(v, n) / dist;
        let falloff = 1.0 - smoothstep(radius * 0.45, radius * 1.35, dist);
        occ += max(nl, 0.0) * falloff;
    }
    let ao = clamp(1.0 - (occ / f32(samples)) * 3.2, 0.0, 1.0);
    return vec4<f32>(ao, ao, ao, 1.0);
}

// Edge-aware 5-tap cross blur of the AO, weighted by depth similarity so
// silhouettes do not bleed dark halos onto the background.
@fragment fn fs_ao_blur(in: FullOut) -> @location(0) vec4<f32> {
    let uv = in.uv;
    let center_raw = depth_raw(uv);
    if (center_raw <= 1e-5) {
        return vec4<f32>(1.0);
    }
    let texel = 1.0 / vec2<f32>(textureDimensions(src_tex));
    let dc = linear_depth(center_raw);
    var sum = textureSampleLevel(src_tex, lin_sampler, uv, 0.0).r * 2.0;
    var weight_sum = 2.0;
    for (var i = 0; i < 4; i++) {
        var o = vec2<f32>(0.0);
        if (i == 0) { o = vec2<f32>(1.0, 0.0); }
        if (i == 1) { o = vec2<f32>(-1.0, 0.0); }
        if (i == 2) { o = vec2<f32>(0.0, 1.0); }
        if (i == 3) { o = vec2<f32>(0.0, -1.0); }
        let suv = uv + o * texel;
        let s = textureSampleLevel(src_tex, lin_sampler, suv, 0.0).r;
        let sraw = depth_raw(clamp(suv, vec2<f32>(0.0), vec2<f32>(1.0)));
        let sd = linear_depth(max(sraw, 1e-5));
        let w = 1.0 / (1.0 + abs(sd - dc) * 3.0);
        sum += s * w;
        weight_sum += w;
    }
    let ao = sum / weight_sum;
    return vec4<f32>(ao, ao, ao, 1.0);
}

// Compose AO and SSR into the linear HDR frame before bloom/exposure/AgX.
// Debug views (HORIZON_GAME_SSR_DEBUG): 1 = SSR only, 2 = world normals
// (RGB), 3 = AO, 4 = material reflectivity mask, 5 = analytic reflection sky
// colour before Fresnel/weight (sky probe gradient for the reflected ray).
@fragment fn fs_compose(in: FullOut) -> @location(0) vec4<f32> {
    let uv = in.uv;
    let mode = u32(fx.flags.w + 0.5);
    if (mode == 1u) {
        let ssr = textureSampleLevel(extra_tex, lin_sampler, uv, 0.0).rgb;
        return vec4<f32>(clamp(ssr * 2.5, vec3<f32>(0.0), vec3<f32>(8.0)), 1.0);
    }
    if (mode == 3u) {
        let ao_dbg = textureSampleLevel(ao_tex, lin_sampler, uv, 0.0).r;
        return vec4<f32>(vec3<f32>(ao_dbg), 1.0);
    }
    if (mode == 2u || mode == 4u || mode == 5u) {
        let raw = depth_raw(uv);
        if (raw <= 1e-5) {
            return vec4<f32>(0.0, 0.0, 0.0, 1.0);
        }
        let d = linear_depth(raw);
        let p = view_pos(uv, d);
        let info = surface_normal_info(uv, p, d);
        let n = info.n;
        let ndv = clamp(dot(n, normalize(-p)), 0.0, 1.0);
        let wn = normalize((fx.inv_view * vec4<f32>(n, 0.0)).xyz);
        if (mode == 2u) {
            if (info.valid < 0.5) {
                return vec4<f32>(0.0, 0.0, 0.0, 1.0);
            }
            return vec4<f32>(clamp(wn * 0.5 + 0.5, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
        }
        if (mode == 5u) {
            if (fx.flags.x < 0.5 || info.valid < 0.5) {
                return vec4<f32>(0.0, 0.0, 0.0, 1.0);
            }
            let rv = normalize(reflect(normalize(p), n));
            let wdir = normalize((fx.inv_view * vec4<f32>(rv, 0.0)).xyz);
            let sky = select(vec3<f32>(0.0), sky_color(wdir), wdir.y > 0.0);
            return vec4<f32>(clamp(sky * 2.5, vec3<f32>(0.0), vec3<f32>(8.0)), 1.0);
        }
        let m = select(0.0, material_mask(uv, wn, ndv), info.valid > 0.5);
        return vec4<f32>(vec3<f32>(m), 1.0);
    }
    var c = decode_src(textureSampleLevel(src_tex, lin_sampler, uv, 0.0).rgb);
    let ssr = textureSampleLevel(extra_tex, lin_sampler, uv, 0.0).rgb;
    let ao = textureSampleLevel(ao_tex, lin_sampler, uv, 0.0).r;
    let lit = c * mix(1.0, clamp(ao, 0.0, 1.0), fx.ao_strength * fx.flags.y);
    c = lit + ssr * (fx.ssr_strength * fx.flags.x);
    return vec4<f32>(c, 1.0);
}
