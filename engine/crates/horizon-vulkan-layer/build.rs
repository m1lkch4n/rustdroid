//! Compiles the M2 probe shaders to SPIR-V in OUT_DIR (never committed).
//! Override the compiler with GLSLC=/path/to/glslc.
use std::path::PathBuf;
use std::process::Command;

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let shaders = manifest.join("../../../shaders");
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    println!("cargo:rerun-if-env-changed=GLSLC");
    let glslc = std::env::var("GLSLC").unwrap_or_else(|_| "glslc".to_owned());
    let list = [
        ("voxel_sun_shadow.comp", "compute"),
        ("voxel_frame_grad.vert", "vertex"),
        ("voxel_frame_grad.frag", "fragment"),
        ("voxel_frame.frag", "fragment"),
        ("swapchain_dda.vert", "vertex"),
        ("swapchain_dda.frag", "fragment"),
        ("fp16_probe.comp", "compute"),
        ("m3_gbuffer.comp", "compute"),
        ("m3_hiz_build.comp", "compute"),
        ("m3_ssr_trace.comp", "compute"),
        ("m3_voxel_reflect.comp", "compute"),
        ("m3_composite.comp", "compute"),
        ("m3_bloom_threshold.comp", "compute"),
        ("m3_bloom_downsample.comp", "compute"),
        ("m3_bloom_upsample.comp", "compute"),
        ("m3_luminance.comp", "compute"),
        ("m3_tonemap.comp", "compute"),
    ];
    for (file, stage) in list {
        let src = shaders.join(file);
        println!("cargo:rerun-if-changed={}", src.display());
        let out = out_dir.join(format!("{file}.spv"));
        let status = Command::new(&glslc)
            .arg(format!("-fshader-stage={stage}"))
            .arg("--target-env=vulkan1.1")
            .arg(&src)
            .arg("-o")
            .arg(&out)
            .status()
            .unwrap_or_else(|e| {
                panic!("cannot run glslc ({glslc}): {e}; set GLSLC=/path/to/glslc")
            });
        if !status.success() {
            panic!("glslc failed for {}", src.display());
        }
    }
}
