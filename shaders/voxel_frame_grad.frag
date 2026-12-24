// Horizon Launcher M2 probe, subpass 0: writes a simple gradient into the
// transient FP16 color attachment (stands in for a G-buffer target that never
// leaves GMEM). Subpass 1 reads it as an input attachment.
#version 450
layout(location = 0) in vec2 vUV;
layout(location = 0) out vec4 outColor;
void main() {
    outColor = vec4(vUV.x, vUV.y, 0.25, 1.0);
}
