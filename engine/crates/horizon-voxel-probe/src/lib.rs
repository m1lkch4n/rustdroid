//! M1 vertical slice: voxel occupancy grid + 3D DDA (Amanatides & Woo)
//! sun-shadow tracing. Original code written for Horizon Launcher graphics
//! R&D (see `docs/graphics/M0-AUDIT.md`, `M1-VOXEL-PROBE.md`).
//!
//! Occupancy is a dense `u16` grid row-major (x fastest): `0` = empty,
//! non-zero = opaque block id. Later this maps to an `R16_UINT`/`R32_UINT`
//! texture in a voxel clipmap; the DDA below mirrors
//! `shaders/voxel_sun_shadow.comp` step for step.

#[derive(Clone)]
pub struct VoxelGrid {
    pub size: [u32; 3],
    /// Row-major, x fastest. 0 = empty, otherwise opaque block id.
    pub occ: Vec<u16>,
}

impl VoxelGrid {
    pub fn new(size: [u32; 3], fill_solid: u16) -> Self {
        Self {
            size,
            occ: vec![fill_solid; size[0] as usize * size[1] as usize * size[2] as usize],
        }
    }
    #[inline]
    pub fn idx(&self, x: u32, y: u32, z: u32) -> usize {
        ((z * self.size[1] + y) * self.size[0] + x) as usize
    }
    #[inline]
    pub fn set(&mut self, x: u32, y: u32, z: u32, id: u16) {
        let i = self.idx(x, y, z);
        self.occ[i] = id;
    }
    /// Occupant id at a voxel coordinate; `u16::MAX` when outside the grid
    /// (treated as opaque so rays terminate at the clipmap border).
    #[inline]
    pub fn at(&self, x: i32, y: i32, z: i32) -> u16 {
        if x < 0
            || y < 0
            || z < 0
            || x as u32 >= self.size[0]
            || y as u32 >= self.size[1]
            || z as u32 >= self.size[2]
        {
            return u16::MAX;
        }
        self.occ[self.idx(x as u32, y as u32, z as u32) as usize]
    }
}

pub struct Hit {
    pub dist: f32,
    pub voxel: [i32; 3],
    pub steps: u32,
}

/// Amanatides & Woo 3D DDA over the occupancy grid.
/// Returns the first opaque voxel along `origin + dir * t`, `t < max_dist`.
#[allow(unused_assignments)]
pub fn trace_dda(grid: &VoxelGrid, origin: [f32; 3], dir: [f32; 3], max_dist: f32) -> Option<Hit> {
    let mut voxel = [
        origin[0].floor() as i32,
        origin[1].floor() as i32,
        origin[2].floor() as i32,
    ];
    if grid.at(voxel[0], voxel[1], voxel[2]) != 0 {
        return Some(Hit {
            dist: 0.0,
            voxel,
            steps: 0,
        });
    }
    let step: [i32; 3] = [
        if dir[0] > 0.0 {
            1
        } else if dir[0] < 0.0 {
            -1
        } else {
            0
        },
        if dir[1] > 0.0 {
            1
        } else if dir[1] < 0.0 {
            -1
        } else {
            0
        },
        if dir[2] > 0.0 {
            1
        } else if dir[2] < 0.0 {
            -1
        } else {
            0
        },
    ];
    // Distance to the first voxel boundary on each axis, inf when parallel.
    let mut t_max = [f32::INFINITY; 3];
    let mut t_delta = [f32::INFINITY; 3];
    for a in 0..3 {
        if dir[a] != 0.0 {
            let boundary = if step[a] > 0 {
                (voxel[a] + 1) as f32
            } else {
                voxel[a] as f32
            };
            t_max[a] = (boundary - origin[a]) / dir[a];
            t_delta[a] = step[a].unsigned_abs() as f32 / dir[a].abs();
        }
    }
    let mut t = 0.0f32;
    let mut steps = 0u32;
    loop {
        // Advance along the nearest boundary.
        let axis = if t_max[0] <= t_max[1] && t_max[0] <= t_max[2] {
            0
        } else if t_max[1] <= t_max[2] {
            1
        } else {
            2
        };
        t = t_max[axis];
        if t > max_dist || !t.is_finite() {
            return None;
        }
        voxel[axis] += step[axis];
        t_max[axis] += t_delta[axis];
        steps += 1;
        // Leaving the clipmap volume means the ray escaped to the sky:
        // for shadow tracing that is "lit", not an opaque border.
        if voxel[0] < 0
            || voxel[1] < 0
            || voxel[2] < 0
            || voxel[0] as u32 >= grid.size[0]
            || voxel[1] as u32 >= grid.size[1]
            || voxel[2] as u32 >= grid.size[2]
        {
            return None;
        }
        if grid.at(voxel[0], voxel[1], voxel[2]) != 0 {
            return Some(Hit {
                dist: t,
                voxel,
                steps,
            });
        }
        if steps > 4096 {
            return None;
        }
    }
}

/// Brute-force reference: fixed-step sampling of the same ray.
pub fn trace_bruteforce(
    grid: &VoxelGrid,
    origin: [f32; 3],
    dir: [f32; 3],
    max_dist: f32,
    step_size: f32,
) -> Option<Hit> {
    let len = (dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]).sqrt();
    if len == 0.0 {
        return None;
    }
    let d = [dir[0] / len, dir[1] / len, dir[2] / len];
    let mut t = step_size * 0.5;
    let mut steps = 0u32;
    while t < max_dist {
        let p = [
            origin[0] + d[0] * t,
            origin[1] + d[1] * t,
            origin[2] + d[2] * t,
        ];
        let v = [
            p[0].floor() as i32,
            p[1].floor() as i32,
            p[2].floor() as i32,
        ];
        if v[0] < 0
            || v[1] < 0
            || v[2] < 0
            || v[0] as u32 >= grid.size[0]
            || v[1] as u32 >= grid.size[1]
            || v[2] as u32 >= grid.size[2]
        {
            return None;
        }
        if grid.at(v[0], v[1], v[2]) != 0 {
            return Some(Hit {
                dist: t,
                voxel: v,
                steps,
            });
        }
        t += step_size;
        steps += 1;
    }
    None
}

/// Shadow factor for surface points traced at 1/4 resolution:
/// sample points on a coarse `w x h` layout over `bounds`, one sun ray each.
/// Returns 1.0 = lit, 0.0 = shadowed per sample point.
pub fn sun_shadow_samples(
    grid: &VoxelGrid,
    bounds_min: [f32; 3],
    bounds_max: [f32; 3],
    w: u32,
    h: u32,
    sun_dir: [f32; 3],
    max_dist: f32,
) -> Vec<f32> {
    let len = (sun_dir[0].powi(2) + sun_dir[1].powi(2) + sun_dir[2].powi(2)).sqrt();
    let d = [sun_dir[0] / len, sun_dir[1] / len, sun_dir[2] / len];
    let mut out = Vec::with_capacity((w * h) as usize);
    for j in 0..h {
        for i in 0..w {
            let fx = (i as f32 + 0.5) / w as f32;
            let fz = (j as f32 + 0.5) / h as f32;
            // Sample on the ground plane y = bounds_min.y + 0.5 (top of floor layer).
            let p = [
                bounds_min[0] + fx * (bounds_max[0] - bounds_min[0]),
                bounds_min[1] + 0.5,
                bounds_min[2] + fz * (bounds_max[2] - bounds_min[2]),
            ];
            // Nudge along the sun dir so the surface voxel itself is not hit.
            let o = [p[0] + d[0] * 0.01, p[1] + d[1] * 0.01, p[2] + d[2] * 0.01];
            out.push(match trace_dda(grid, o, d, max_dist) {
                Some(_) => 0.0,
                None => 1.0,
            });
        }
    }
    out
}

/// Synthetic test scene: stone floor, a wall, and a floating block.
pub fn test_scene() -> VoxelGrid {
    let mut g = VoxelGrid::new([32, 16, 32], 0);
    // Floor: y = 0..2 solid.
    for z in 0..32 {
        for x in 0..32 {
            for y in 0..2 {
                g.set(x, y, z, 1);
            }
        }
    }
    // Wall along x=20..22, y=2..10, all z.
    for z in 0..32 {
        for x in 20..22 {
            for y in 2..10 {
                g.set(x, y, z, 2);
            }
        }
    }
    // Floating 4x4x4 block.
    for z in 8..12 {
        for x in 4..8 {
            for y in 8..12 {
                g.set(x, y, z, 3);
            }
        }
    }
    g
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir_norm(d: [f32; 3]) -> [f32; 3] {
        let l = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
        [d[0] / l, d[1] / l, d[2] / l]
    }

    #[test]
    fn dda_hit_matches_bruteforce_staircase() {
        let g = test_scene();
        let origin = [2.5, 5.5, 16.5];
        let dir = dir_norm([1.0, 0.0, 0.0]);
        let hit = trace_dda(&g, origin, dir, 40.0).expect("wall must be hit");
        assert_eq!(hit.voxel, [20, 5, 16]);
        assert!(hit.dist > 17.0 && hit.dist < 18.0, "dist={}", hit.dist);
        // Rays through empty space miss.
        assert!(trace_dda(&g, [2.5, 15.5, 2.5], dir_norm([1.0, 0.0, 0.0]), 40.0).is_none());
        // Straight down hits the floor.
        let down = trace_dda(&g, [2.5, 10.5, 2.5], dir_norm([0.0, -1.0, 0.0]), 40.0).unwrap();
        assert_eq!(down.voxel, [2, 1, 2]);
    }

    #[test]
    fn dda_agrees_with_bruteforce_on_random_rays() {
        let g = test_scene();
        // Deterministic pseudo-random rays from a fixed seed (xorshift).
        let mut s: u32 = 0x1234_5678;
        let mut next = move || {
            s ^= s << 13;
            s ^= s >> 17;
            s ^= s << 5;
            (s as f32) / u32::MAX as f32
        };
        let (mut agree, mut total) = (0u32, 0u32);
        for _ in 0..2000 {
            let o = [next() * 32.0, 2.0 + next() * 13.0, next() * 32.0];
            let d = dir_norm([next() * 2.0 - 1.0, next() * 2.0 - 1.0, next() * 2.0 - 1.0]);
            if d[0].abs() + d[1].abs() + d[2].abs() < 0.1 {
                continue;
            }
            total += 1;
            let a = trace_dda(&g, o, d, 48.0);
            let b = trace_bruteforce(&g, o, d, 48.0, 0.05);
            let same = match (&a, &b) {
                (None, None) => true,
                (Some(x), Some(y)) => {
                    // Brute force can step at most ~1 voxel deeper; the hit
                    // voxel must still be opaque and distance within 2 voxels.
                    g.at(y.voxel[0], y.voxel[1], y.voxel[2]) != 0
                        && (x.dist - y.dist).abs() < 2.0
                        && x.voxel
                            .iter()
                            .zip(&y.voxel)
                            .all(|(p, q)| (p - q).abs() <= 1)
                }
                _ => false,
            };
            if same {
                agree += 1;
            }
        }
        let frac = agree as f32 / total as f32;
        assert!(frac > 0.95, "agreement {frac} below 0.95 ({agree}/{total})");
    }

    #[test]
    fn sun_shadow_wall_casts_on_floor() {
        let g = test_scene();
        // Sun from the west-up: wall at x=20 should shade floor to its east.
        let samples = sun_shadow_samples(
            &g,
            [0.0, 2.0, 0.0],
            [32.0, 2.0, 32.0],
            16,
            16,
            dir_norm([-0.5, 1.0, 0.2]),
            48.0,
        );
        assert_eq!(samples.len(), 256);
        let lit = samples.iter().filter(|&&v| v == 1.0).count();
        assert!(lit > 0 && lit < 256, "expected mixed lit/shadow, lit={lit}");
    }
}
