// Horizon M3 in-game auto exposure: one 8x8 workgroup reduces 1/8-resolution
// log2 luminance samples of the linear HDR frame and adapts a persistent
// exposure buffer over time. After Themaister/Granite luminance.comp (MIT,
// see THIRD_PARTY_NOTICES.md); adapted for wgpu from the M3 raw-Vulkan
// prototype (engine/crates/horizon-vulkan-layer/shaders/m3_luminance.comp).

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

@group(0) @binding(0) var hdr: texture_2d<f32>;
@group(0) @binding(1) var lin_sampler: sampler;
@group(0) @binding(2) var<uniform> params: Params;
@group(0) @binding(3) var<storage, read_write> exposure: Exposure;

var<workgroup> shared_log: array<f32, 64>;

@compute @workgroup_size(8, 8, 1)
fn cs_luminance(
    @builtin(local_invocation_id) local: vec3<u32>,
    @builtin(local_invocation_index) lid: u32,
) {
    let dims = textureDimensions(hdr);
    // Fixed 32x18 max sampling grid (~1/8 res at 720p): clamped log-average
    // stays stable while the single workgroup does at most 9 taps per thread.
    let sample_size = clamp(dims / 8u, vec2<u32>(1u, 1u), vec2<u32>(32u, 18u));
    let size_f = vec2<f32>(f32(sample_size.x), f32(sample_size.y));
    var total = 0.0;
    var y = local.y;
    while (y < sample_size.y) {
        var x = local.x;
        while (x < sample_size.x) {
            let uv = (vec2<f32>(f32(x), f32(y)) + 0.5) / size_f;
            let c = textureSampleLevel(hdr, lin_sampler, uv, 0.0).rgb;
            let lum = max(dot(c, vec3<f32>(0.2126, 0.7152, 0.0722)), 1e-6);
            total += log2(lum);
            x += 8u;
        }
        y += 8u;
    }
    shared_log[lid] = total;
    workgroupBarrier();
    var stride = 32u;
    while (stride > 0u) {
        if (lid < stride) {
            shared_log[lid] += shared_log[lid + stride];
        }
        workgroupBarrier();
        stride /= 2u;
    }
    if (lid == 0u) {
        let loglum = clamp(shared_log[0] / (size_f.x * size_f.y), -6.0, 0.5);
        let prev = exposure.values.x;
        let lerp = clamp(params.exposure_lerp, 0.0, 1.0);
        var new_log = mix(prev, loglum, lerp);
        // Temporal adaptation: after the first frame's snap, cap the per-frame
        // EV change so cave/portal/teleport transitions ramp instead of flash.
        if (lerp < 0.99) {
            new_log = clamp(new_log, prev - 0.15, prev + 0.15);
        }
        let avg = exp2(new_log);
        exposure.values = vec4<f32>(new_log, avg, 1.0 / avg, 0.18 / avg);
    }
}
