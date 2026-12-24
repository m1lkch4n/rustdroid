#version 450

layout(set = 0, binding = 0) readonly buffer DdaResult {
    uint lit[];
} result_buffer;

layout(push_constant) uniform PresentPush {
    vec2 surface_extent;
} pc;

layout(location = 0) out vec4 out_color;

const ivec2 DDA_SIZE = ivec2(160, 90);

void main() {
    vec2 uv = gl_FragCoord.xy / max(pc.surface_extent, vec2(1.0));
    ivec2 cell = clamp(ivec2(uv * vec2(DDA_SIZE)), ivec2(0), DDA_SIZE - 1);
    uint sample_index = uint(cell.y * DDA_SIZE.x + cell.x);
    bool sunlit = result_buffer.lit[sample_index] != 0u;

    float horizon = clamp(1.0 - uv.y, 0.0, 1.0);
    float scan = 0.5 + 0.5 * sin(uv.y * pc.surface_extent.y * 0.16);
    vec3 sky = mix(vec3(0.035, 0.075, 0.105), vec3(0.20, 0.39, 0.47), horizon);
    vec3 shade = mix(vec3(0.035, 0.031, 0.029), vec3(0.20, 0.095, 0.045), scan * 0.55);
    vec3 color = sunlit ? sky : shade;

    float grid_x = step(0.965, fract(uv.x * 32.0));
    float grid_y = step(0.965, fract(uv.y * 18.0));
    color *= 1.0 - 0.24 * max(grid_x, grid_y);
    float horizon_line = 1.0 - smoothstep(0.0, 0.005, abs(uv.y - 0.43));
    color = mix(color, vec3(0.97, 0.31, 0.075), horizon_line * 0.72);
    out_color = vec4(color, 1.0);
}
