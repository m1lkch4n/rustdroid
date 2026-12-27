// Horizon Launcher M2 probe, subpass 1: reads the subpass-0 attachment as an
// input attachment (stays on-chip) and the compute DDA sun-shadow result from
// a storage buffer, and writes the final 8-bit frame.
#version 450
layout(location = 0) in vec2 vUV;
layout(location = 0) out vec4 outColor;

layout(input_attachment_index = 0, set = 0, binding = 1) uniform subpassInput in_grad;
layout(set = 0, binding = 0) readonly buffer Lit { uint lit[]; } lit_buf;

layout(push_constant) uniform Push { uint width; uint height; } pc;

void main() {
    vec2 grad = subpassLoad(in_grad).rg;
    ivec2 px = ivec2(floor(vUV * vec2(float(pc.width), float(pc.height))));
    px = clamp(px, ivec2(0), ivec2(pc.width - 1, pc.height - 1));
    uint lit = lit_buf.lit[uint(px.y * int(pc.width) + px.x)];
    if (lit != 0u) {
        // Lit: green with a visible gradient from the FP16 input attachment.
        outColor = vec4(0.0, 0.6 + 0.4 * grad.x, 0.0, 1.0);
    } else {
        outColor = vec4(0.05, 0.05, 0.08, 1.0);
    }
}
