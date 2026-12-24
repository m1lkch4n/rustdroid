//! Compiles `shaders/voxel_sun_shadow.comp` to SPIR-V at build time.
//! The SPIR-V goes to OUT_DIR only (never committed). Override the compiler
//! with GLSLC=/path/to/glslc (NDK shader-tools or system glslc).
use std::path::PathBuf;
use std::process::Command;

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    // engine/crates/horizon-vulkan-probe -> ../../../shaders
    let shader = manifest.join("../../../shaders/voxel_sun_shadow.comp");
    println!("cargo:rerun-if-changed={}", shader.display());
    println!("cargo:rerun-if-env-changed=GLSLC");
    let glslc = std::env::var("GLSLC").unwrap_or_else(|_| "glslc".to_owned());
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("voxel_sun_shadow.spv");
    let status = Command::new(&glslc)
        .args(["-fshader-stage=compute", "--target-env=vulkan1.1"])
        .arg(&shader)
        .arg("-o")
        .arg(&out)
        .status()
        .unwrap_or_else(|e| panic!("cannot run glslc ({glslc}): {e}; set GLSLC=/path/to/glslc"));
    if !status.success() {
        panic!("glslc failed for {}", shader.display());
    }
}
