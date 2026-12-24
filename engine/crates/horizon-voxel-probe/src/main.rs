//! M1 harness: builds the synthetic scene, traces a 1/4-res sun shadow map
//! with 3D DDA, prints the coverage and CPU timing (baseline for the GPU
//! compute version in `shaders/voxel_sun_shadow.comp`).
use horizon_voxel_probe::{sun_shadow_samples, test_scene};
use std::time::Instant;

fn main() {
    let g = test_scene();
    let dir = [-0.5f32, 1.0, 0.2];
    let l = (dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]).sqrt();
    let sun = [dir[0] / l, dir[1] / l, dir[2] / l];
    // Full "screen" 640x360 ground plane sampled at 1/4 res -> 160x90 rays.
    let (w, h) = (160u32, 90u32);
    let t0 = Instant::now();
    let samples = sun_shadow_samples(&g, [0.0, 2.0, 0.0], [32.0, 2.0, 32.0], w, h, sun, 64.0);
    let dt = t0.elapsed();
    let lit = samples.iter().filter(|&&v| v == 1.0).count();
    println!(
        "voxel-probe: {}x{} samples (1/4 of 640x360), lit={} shadowed={} in {:?} ({:.0} ns/ray)",
        w,
        h,
        lit,
        samples.len() - lit,
        dt,
        dt.as_nanos() as f64 / samples.len() as f64
    );
    // ASCII preview of the shadow map.
    for j in (0..h).step_by(3) {
        let mut line = String::with_capacity(w as usize);
        for i in 0..w {
            line.push(if samples[(j * w + i) as usize] == 1.0 {
                '.'
            } else {
                '#'
            });
        }
        println!("{line}");
    }
}
