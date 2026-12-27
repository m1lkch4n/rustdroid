// Horizon M3 in-game post-processing (WGSL port of the M3 raw-Vulkan prototype,
// engine/crates/horizon-vulkan-layer/shaders/m3_*.comp; MIT, Horizon graphics).
// Formulas:
//  - AgX tone mapper ported from google/filament ToneMapper.cpp (Apache-2.0,
//    AgXInsetMatrix/AgXOutsetMatrix, AgxMinEv/AgxMaxEv and the polynomial
//    contrast approximation; see THIRD_PARTY_NOTICES.md);
//  - bloom threshold/down/up kernels after Themaister/Granite
//    assets/shaders/post/bloom_*.comp (MIT);
//  - log-luminance auto exposure in m3_post_luminance.wgsl after Granite
//    assets/shaders/post/luminance.comp (MIT).
//
// Pipeline: decode the 8-bit gamma frame to linear Rgba16Float inside the
// compose/effect passes (no full-res decode target) -> threshold + half-res
// downsample chain -> tent upsample chain -> exposure (compute) -> AgX
// tonemap + bloom + vignette + grain back to the 8-bit frame.

struct Params {
    exposure_bias: f32,
    exposure_lerp: f32,
    bloom_strength: f32,
    vignette: f32,
    grain: f32,
    frame: f32,
    threshold: f32,
    bloom_knee: f32,
};

struct Exposure {
    values: vec4<f32>, // x avg log2 luminance, y avg linear, z 1/avg, w exposure
};

@group(0) @binding(0) var tex0: texture_2d<f32>;
@group(0) @binding(1) var tex1: texture_2d<f32>;
@group(0) @binding(2) var lin_sampler: sampler;
@group(0) @binding(3) var<uniform> params: Params;
@group(0) @binding(4) var<storage, read> exposure: Exposure;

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

// Bright-pass term: max-channel luminance threshold in linear light with a
// quadratic soft knee so the bloom fades in instead of popping at the cut.
fn threshold_color(c: vec3<f32>) -> vec3<f32> {
    let l = max(max(c.r, c.g), c.b) + 1e-4;
    let knee = max(params.bloom_knee, 1e-4);
    let soft = clamp(l - params.threshold + knee, 0.0, 2.0 * knee);
    let contribution = max(soft * soft / (4.0 * knee), l - params.threshold) / l;
    return c * contribution;
}

// Fused bright-pass + first Granite 9-tap downsample (hdr -> 1/4 res bloom[1]):
// removes the separate half-res threshold pass/target write.
@fragment fn fs_threshold_down(in: FullOut) -> @location(0) vec4<f32> {
    let texel = 1.0 / vec2<f32>(textureDimensions(tex0));
    var v = 0.25 * threshold_color(textureSampleLevel(tex0, lin_sampler, in.uv, 0.0).rgb);
    v += 0.0625 * threshold_color(textureSampleLevel(tex0, lin_sampler, in.uv + vec2(-1.75, 1.75) * texel, 0.0).rgb);
    v += 0.125 * threshold_color(textureSampleLevel(tex0, lin_sampler, in.uv + vec2(0.0, 1.75) * texel, 0.0).rgb);
    v += 0.0625 * threshold_color(textureSampleLevel(tex0, lin_sampler, in.uv + vec2(1.75, 1.75) * texel, 0.0).rgb);
    v += 0.125 * threshold_color(textureSampleLevel(tex0, lin_sampler, in.uv + vec2(-1.75, 0.0) * texel, 0.0).rgb);
    v += 0.125 * threshold_color(textureSampleLevel(tex0, lin_sampler, in.uv + vec2(1.75, 0.0) * texel, 0.0).rgb);
    v += 0.0625 * threshold_color(textureSampleLevel(tex0, lin_sampler, in.uv + vec2(-1.75, -1.75) * texel, 0.0).rgb);
    v += 0.125 * threshold_color(textureSampleLevel(tex0, lin_sampler, in.uv + vec2(0.0, -1.75) * texel, 0.0).rgb);
    v += 0.0625 * threshold_color(textureSampleLevel(tex0, lin_sampler, in.uv + vec2(1.75, -1.75) * texel, 0.0).rgb);
    return vec4(v, 1.0);
}

// Granite bloom_downsample.comp: 9-tap kernel with 1.75-texel offsets.
@fragment fn fs_down(in: FullOut) -> @location(0) vec4<f32> {
    let texel = 1.0 / vec2<f32>(textureDimensions(tex0));
    var v = 0.25 * textureSampleLevel(tex0, lin_sampler, in.uv, 0.0);
    v += 0.0625 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(-1.75, 1.75) * texel, 0.0);
    v += 0.125 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(0.0, 1.75) * texel, 0.0);
    v += 0.0625 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(1.75, 1.75) * texel, 0.0);
    v += 0.125 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(-1.75, 0.0) * texel, 0.0);
    v += 0.125 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(1.75, 0.0) * texel, 0.0);
    v += 0.0625 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(-1.75, -1.75) * texel, 0.0);
    v += 0.125 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(0.0, -1.75) * texel, 0.0);
    v += 0.0625 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(1.75, -1.75) * texel, 0.0);
    return v;
}

// Granite bloom_upsample.comp: 9-tap tent with 0.875-texel offsets, blended
// additively into the next larger mip.
@fragment fn fs_up(in: FullOut) -> @location(0) vec4<f32> {
    let texel = 1.0 / vec2<f32>(textureDimensions(tex0));
    var v = 0.25 * textureSampleLevel(tex0, lin_sampler, in.uv, 0.0);
    v += 0.0625 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(-0.875, 0.875) * texel, 0.0);
    v += 0.125 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(0.0, 0.875) * texel, 0.0);
    v += 0.0625 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(0.875, 0.875) * texel, 0.0);
    v += 0.125 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(-0.875, 0.0) * texel, 0.0);
    v += 0.125 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(0.875, 0.0) * texel, 0.0);
    v += 0.0625 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(-0.875, -0.875) * texel, 0.0);
    v += 0.125 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(0.0, -0.875) * texel, 0.0);
    v += 0.0625 * textureSampleLevel(tex0, lin_sampler, in.uv + vec2(0.875, -0.875) * texel, 0.0);
    return v;
}

// AgX (google/filament ToneMapper.cpp, Apache-2.0). Column-major matrices as in
// the Filament/GLSL source.
const AGX_INSET = mat3x3<f32>(
    vec3<f32>(0.856627153315983, 0.137318972929847, 0.11189821299995),
    vec3<f32>(0.0951212405381588, 0.761241990602591, 0.0767994186031903),
    vec3<f32>(0.0482516061458583, 0.101439036467562, 0.811302368396859),
);
// inverse(AgXOutsetMatrixInv), column-major (rows sum to 1: neutral stays neutral).
const AGX_OUTSET = mat3x3<f32>(
    vec3<f32>(1.12710058181444, -0.141329763498438, -0.141329763498438),
    vec3<f32>(-0.110606643096603, 1.15782370221627, -0.110606643096603),
    vec3<f32>(-0.0164939387178346, -0.0164939387178343, 1.25193640659504),
);
const AGX_MIN_EV: f32 = -12.47393;
const AGX_MAX_EV: f32 = 4.026069;

fn agx_contrast(x: vec3<f32>) -> vec3<f32> {
    let x2 = x * x;
    let x4 = x2 * x2;
    let x6 = x4 * x2;
    return -17.86 * x6 * x + 78.01 * x6 - 126.7 * x4 * x + 92.06 * x4
        - 28.72 * x2 * x + 4.361 * x2 - 0.1718 * x + 0.002857;
}

fn agx(v_in: vec3<f32>) -> vec3<f32> {
    var v = max(v_in, vec3<f32>(0.0));
    v = AGX_INSET * v;
    v = max(v, vec3<f32>(1e-10));
    v = log2(v);
    v = (v - vec3<f32>(AGX_MIN_EV)) / vec3<f32>(AGX_MAX_EV - AGX_MIN_EV);
    v = clamp(v, vec3<f32>(0.0), vec3<f32>(1.0));
    v = agx_contrast(v);
    v = AGX_OUTSET * v;
    return pow(max(v, vec3<f32>(0.0)), vec3<f32>(2.2));
}

fn hash12(p: vec2<f32>) -> f32 {
    var p3 = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
    p3 += dot(p3, vec3<f32>(p3.y, p3.z, p3.x) + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

@fragment fn fs_tonemap(in: FullOut) -> @location(0) vec4<f32> {
    let hdr = textureSampleLevel(tex0, lin_sampler, in.uv, 0.0).rgb;
    let bloom = textureSampleLevel(tex1, lin_sampler, in.uv, 0.0).rgb;
    let exp = exposure.values.w;
    var color = agx((hdr + bloom * params.bloom_strength) * exp * params.exposure_bias);

    let d = in.uv - vec2<f32>(0.5);
    let vig = 1.0 - params.vignette * dot(d, d) * 1.8;
    color *= clamp(vig, 0.0, 1.0);
    let size = vec2<f32>(textureDimensions(tex0));
    color += vec3<f32>((hash12(in.uv * size + params.frame) - 0.5) * params.grain);
    return vec4(clamp(color, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
