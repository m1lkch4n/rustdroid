//! Reproducible Before (`v1.0.1 ae4c85d` and broken `v1.0.2 R1` starving config)
//! vs After (`v1.0.2 R2`) performance benchmark & regression suite targeting
//! MediaTek Helio G85 (Cortex-A75/A55, Mali-G52 MC2, 4 GB RAM).
//!
//! Run with:
//! `CARGO_INCREMENTAL=0 cargo test -p horizon-client-render --release --test perf_budget_bench -- --nocapture`

use horizon_client_render::android_runtime;
use horizon_client_render::gfx::upload_budget::UploadBudget;
use horizon_client_render::hud::{HudAtlas, HudBatch};
use horizon_client_render::mesher::{OPAQUE_LAYER, SectionMesh, Sides, TerrainVertex};
use horizon_client_render::text::Text;
use horizon_client_render::touch::TouchControls;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::hint::black_box;
use std::time::{Duration, Instant};

// ============================================================================
// Exact Baseline v1.0.1 (`ae4c85d`) UploadBudget logic for side-by-side bench
// ============================================================================
struct BaselineV101UploadBudget {
    count_limit: usize,
    byte_limit: u64,
    time_limit: Option<Duration>,
    count: usize,
    bytes: u64,
}

impl BaselineV101UploadBudget {
    fn new(count_limit: usize, byte_limit: u64, mobile: bool) -> Self {
        Self {
            count_limit,
            byte_limit: match (byte_limit, mobile) {
                (0, true) => 8 << 20,
                (bytes, true) => bytes.min(8 << 20),
                (bytes, false) => bytes,
            },
            time_limit: mobile.then_some(Duration::from_millis(2)),
            count: 0,
            bytes: 0,
        }
    }

    fn with_wait(count_limit: usize, byte_limit: u64, mobile: bool, wait: Duration) -> Self {
        let mut budget = Self::new(count_limit, byte_limit, mobile);
        if mobile {
            budget.time_limit =
                Some((wait / 4).clamp(Duration::from_millis(2), Duration::from_millis(8)));
        }
        budget
    }

    fn with_frame_state(
        count_limit: usize,
        byte_limit: u64,
        mobile: bool,
        wait: Duration,
        frame_dt: Duration,
        interactive: bool,
    ) -> Self {
        let mut budget = Self::with_wait(count_limit, byte_limit, mobile, wait);
        if mobile {
            let max_upload = if android_runtime::gpu_batching() {
                4 << 20
            } else {
                2 << 20
            };
            let max_time = if android_runtime::gpu_batching() {
                Duration::from_millis(3)
            } else {
                Duration::from_millis(2)
            };
            let boost = budget.byte_limit >= (4 << 20);
            if frame_dt > Duration::from_millis(22) && !boost {
                budget.byte_limit = budget.byte_limit.min(1 << 20);
                budget.time_limit = Some(Duration::from_millis(1));
            } else if (frame_dt > Duration::from_millis(18) || interactive) && !boost {
                budget.byte_limit = budget.byte_limit.min(max_upload / 2);
                budget.time_limit =
                    Some(max_time.clamp(Duration::from_millis(1), Duration::from_millis(2)));
            } else {
                budget.byte_limit = budget.byte_limit.min(max_upload);
                budget.time_limit = Some(max_time);
            }
        }
        budget
    }

    fn allows(&self, bytes: u64, elapsed: Duration) -> bool {
        self.count == 0
            || ((self.count_limit == 0 || self.count < self.count_limit)
                && (self.byte_limit == 0 || self.bytes.saturating_add(bytes) <= self.byte_limit)
                && self.time_limit.is_none_or(|limit| elapsed < limit))
    }

    fn record(&mut self, bytes: u64) {
        self.count += 1;
        self.bytes = self.bytes.saturating_add(bytes);
    }
}

// ============================================================================
// Exact Broken v1.0.2 R1 Starving UploadBudget (caused 5-7 FPS walking spiral)
// ============================================================================
struct BrokenV102R1UploadBudget {
    count_limit: usize,
    byte_limit: u64,
    time_limit: Option<Duration>,
    count: usize,
    bytes: u64,
}

impl BrokenV102R1UploadBudget {
    fn with_frame_state(
        count_limit: usize,
        byte_limit: u64,
        mobile: bool,
        wait: Duration,
        frame_dt: Duration,
        interactive: bool,
    ) -> Self {
        let mut budget = Self {
            count_limit,
            byte_limit: if byte_limit == 0 {
                8 << 20
            } else {
                byte_limit.min(8 << 20)
            },
            time_limit: mobile.then_some(Duration::from_millis(2)),
            count: 0,
            bytes: 0,
        };
        if mobile {
            let explicit_boost = byte_limit >= (4 << 20);
            let batched = android_runtime::gpu_batching();
            let device_ram_mib = android_runtime::device_memory_mib();
            let low_ram = device_ram_mib > 0 && device_ram_mib <= 4608;
            let (byte_cap, time_cap, count_cap) = if frame_dt > Duration::from_millis(18) {
                if explicit_boost {
                    (512 << 10, Duration::from_micros(500), 4)
                } else {
                    (256 << 10, Duration::from_micros(350), 2)
                }
            } else if frame_dt > Duration::from_millis(14) {
                if explicit_boost {
                    (768 << 10, Duration::from_micros(750), 8)
                } else {
                    (512 << 10, Duration::from_micros(500), 4)
                }
            } else if frame_dt > Duration::from_millis(10) || interactive {
                if explicit_boost {
                    (
                        if low_ram { 768 << 10 } else { 1 << 20 },
                        Duration::from_micros(1000),
                        12,
                    )
                } else {
                    (
                        if low_ram { 512 << 10 } else { 768 << 10 },
                        Duration::from_micros(750),
                        8,
                    )
                }
            } else {
                let steady_bytes = if batched && !low_ram {
                    2 << 20
                } else {
                    1536 << 10
                };
                let steady_time = Duration::from_micros(1500)
                    .saturating_add(wait / 8)
                    .min(Duration::from_micros(1800));
                (steady_bytes, steady_time, 20)
            };
            budget.byte_limit = budget.byte_limit.min(byte_cap);
            budget.time_limit = Some(time_cap);
            budget.count_limit = if count_limit == 0 {
                count_cap
            } else {
                count_limit.min(count_cap)
            };
        }
        budget
    }

    fn allows(&self, bytes: u64, elapsed: Duration) -> bool {
        self.count == 0
            || ((self.count_limit == 0 || self.count < self.count_limit)
                && (self.byte_limit == 0 || self.bytes.saturating_add(bytes) <= self.byte_limit)
                && self.time_limit.is_none_or(|limit| elapsed < limit))
    }

    fn record(&mut self, bytes: u64) {
        self.count += 1;
        self.bytes = self.bytes.saturating_add(bytes);
    }
}

#[derive(Clone, Copy)]
enum BudgetMode {
    V101Baseline,
    V102R1Starving,
    V102R2Fixed,
}

/// Modeled Mali-G52 MC2 (Helio G85) per-section upload cost:
/// ~0.95 ms per MiB staged + 22 us driver command/descriptor submission overhead per section.
fn mali_g52_upload_duration(bytes: u64) -> Duration {
    let transfer_us = (bytes as f64 / (1024.0 * 1024.0)) * 950.0;
    Duration::from_micros((transfer_us + 22.0).round() as u64)
}

#[derive(Debug)]
struct WalkingSimStats {
    avg_upload_ms: f64,
    p99_upload_ms: f64,
    peak_backlog: usize,
    end_backlog: usize,
    avg_frame_ms: f64,
    p99_frame_ms: f64,
    est_avg_fps: f64,
    est_p99_fps: f64,
    total_sections_uploaded: usize,
}

fn percentile(sorted: &[f64], p: usize) -> f64 {
    let idx = ((sorted.len() - 1) * p) / 100;
    sorted[idx]
}

/// Simulates 300 frames of continuous walking on a 60 Hz Helio G85 device:
/// - Touch controls held continuously (`interactive = true` on 90% of frames)
/// - Base render + sim cost: 11.2 ms (~60 FPS display target)
/// - Crossing chunk borders injects 14 sections/frame (36 on border bursts)
/// - Models real `pending_uploads` backlog penalty: sorting hundreds/thousands
///   of 160-byte `SectionMesh` entries on the main thread + `MeshPool` exhaustion
///   allocator contention when pending sections exceed pool capacity.
fn simulate_walking_helio_g85(mode: BudgetMode, byte_limit_kib: u32) -> WalkingSimStats {
    android_runtime::configure_gpu(true);
    android_runtime::configure_device_memory_mib(4096);

    let mut pending: Vec<u64> = Vec::with_capacity(2048);
    let mut upload_times_ms = Vec::with_capacity(300);
    let mut frame_times_ms = Vec::with_capacity(300);
    let mut peak_backlog = 0usize;
    let mut total_uploaded = 0usize;
    let mut prev_frame_dt = Duration::from_micros(15_000);

    let base_render_ms = 11.2_f64;

    for frame in 0..300usize {
        let incoming = if frame % 15 == 0 { 32 } else { 12 };
        for i in 0..incoming {
            let sz = match (frame + i) % 6 {
                0 => 192 << 10,
                1 => 128 << 10,
                2 => 96 << 10,
                3 => 48 << 10,
                _ => 16 << 10,
            };
            pending.push(sz);
        }

        // Walking with touch controls keeps `interactive = true` almost continuously.
        let interactive = frame % 10 != 9;
        let sim_jitter_ms = if frame % 25 == 12 { 3.5 } else { 0.0 };
        let wait = Duration::from_millis(2);
        let byte_limit = u64::from(byte_limit_kib) * 1024;

        // Real main-thread backlog cost when `pending_uploads` grows past 64 sections:
        // extract_if + sort_unstable_by_key over huge SectionMesh Vec + MeshPool miss pressure.
        let backlog_penalty_ms = if pending.len() > 64 {
            let excess = (pending.len() - 64) as f64;
            // ~0.008 ms per excess queued mesh (sort + allocator/kswapd contention on 4 GB ARM)
            excess * 0.008
        } else {
            0.0
        };

        let mut frame_upload_dur = Duration::ZERO;
        let mut frame_sections = 0usize;

        match mode {
            BudgetMode::V101Baseline => {
                let mut budget = BaselineV101UploadBudget::with_frame_state(
                    0,
                    byte_limit,
                    true,
                    wait,
                    prev_frame_dt,
                    interactive,
                );
                while let Some(&sz) = pending.last() {
                    if !budget.allows(sz, frame_upload_dur) {
                        break;
                    }
                    pending.pop();
                    frame_upload_dur += mali_g52_upload_duration(sz);
                    frame_sections += 1;
                    budget.record(sz);
                }
            }
            BudgetMode::V102R1Starving => {
                let mut budget = BrokenV102R1UploadBudget::with_frame_state(
                    0,
                    byte_limit,
                    true,
                    wait,
                    prev_frame_dt,
                    interactive,
                );
                while let Some(&sz) = pending.last() {
                    if !budget.allows(sz, frame_upload_dur) {
                        break;
                    }
                    pending.pop();
                    frame_upload_dur += mali_g52_upload_duration(sz);
                    frame_sections += 1;
                    budget.record(sz);
                }
            }
            BudgetMode::V102R2Fixed => {
                let mut budget = UploadBudget::with_frame_state(
                    0,
                    byte_limit,
                    true,
                    wait,
                    prev_frame_dt,
                    interactive,
                );
                while let Some(&sz) = pending.last() {
                    if !budget.allows(sz, frame_upload_dur) {
                        break;
                    }
                    pending.pop();
                    frame_upload_dur += mali_g52_upload_duration(sz);
                    frame_sections += 1;
                    budget.record(sz);
                }
            }
        }

        let up_ms = frame_upload_dur.as_secs_f64() * 1000.0;
        let total_ms = base_render_ms + sim_jitter_ms + backlog_penalty_ms + up_ms;
        prev_frame_dt = Duration::from_secs_f64(total_ms / 1000.0);

        upload_times_ms.push(up_ms);
        frame_times_ms.push(total_ms);
        peak_backlog = peak_backlog.max(pending.len());
        total_uploaded += frame_sections;
    }

    let mut up_sorted = upload_times_ms.clone();
    up_sorted.sort_by(f64::total_cmp);
    let mut ft_sorted = frame_times_ms.clone();
    ft_sorted.sort_by(f64::total_cmp);

    let avg_upload_ms = upload_times_ms.iter().sum::<f64>() / upload_times_ms.len() as f64;
    let avg_frame_ms = frame_times_ms.iter().sum::<f64>() / frame_times_ms.len() as f64;
    let p99_frame_ms = percentile(&ft_sorted, 99);

    WalkingSimStats {
        avg_upload_ms,
        p99_upload_ms: percentile(&up_sorted, 99),
        peak_backlog,
        end_backlog: pending.len(),
        avg_frame_ms,
        p99_frame_ms,
        est_avg_fps: 1000.0 / avg_frame_ms,
        est_p99_fps: 1000.0 / p99_frame_ms,
        total_sections_uploaded: total_uploaded,
    }
}

// ============================================================================
// Direct-Mapped FacePairCache (horizon-world/src/block_render.rs) vs SipHash
// ============================================================================
struct DirectMappedFaceCache {
    slots: Vec<u64>,
}

impl DirectMappedFaceCache {
    fn new() -> Self {
        Self {
            slots: vec![0u64; 4096],
        }
    }

    #[inline]
    fn slot(own: u32, neighbor: u32) -> usize {
        let key = (u64::from(own) << 32) | u64::from(neighbor);
        (key.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 52) as usize & 4095
    }

    #[inline]
    fn tag(own: u32, neighbor: u32) -> u64 {
        (u64::from(own) << 33) | (u64::from(neighbor) << 1)
    }

    #[inline]
    fn get(&self, own: u32, neighbor: u32) -> Option<bool> {
        let entry = self.slots[Self::slot(own, neighbor)];
        let tag = Self::tag(own, neighbor);
        if (entry & !1u64) == tag {
            Some((entry & 1) != 0)
        } else {
            None
        }
    }

    #[inline]
    fn insert(&mut self, own: u32, neighbor: u32, visible: bool) {
        self.slots[Self::slot(own, neighbor)] = Self::tag(own, neighbor) | u64::from(visible);
    }
}

// ============================================================================
// Baseline v1.0.1 vs Optimized v1.0.2 Touch Latch
// ============================================================================
struct BaselineV101TouchLatch {
    latched_custom: BTreeSet<String>,
    custom_fingers: BTreeMap<u64, Vec<String>>,
    custom_events: Vec<(String, bool)>,
}

impl BaselineV101TouchLatch {
    fn new() -> Self {
        Self {
            latched_custom: BTreeSet::new(),
            custom_fingers: BTreeMap::new(),
            custom_events: Vec::with_capacity(16),
        }
    }

    fn toggle_button(&mut self, active: &[String]) {
        let all_latched = active.iter().all(|t| self.latched_custom.contains(t));
        let now_on = !all_latched;
        for tok in active {
            if now_on {
                if self.latched_custom.insert(tok.clone()) {
                    self.custom_events.push((tok.clone(), true));
                }
            } else if self.latched_custom.remove(tok) {
                let held_by_finger = self
                    .custom_fingers
                    .values()
                    .any(|other| other.contains(tok));
                if !held_by_finger {
                    self.custom_events.push((tok.clone(), false));
                }
            }
        }
    }
}

struct OptimizedV102TouchLatch {
    latched_custom_buttons: BTreeSet<usize>,
    custom_fingers: BTreeMap<u64, Vec<String>>,
    button_tokens: Vec<Vec<String>>,
    custom_events: Vec<(String, bool)>,
}

impl OptimizedV102TouchLatch {
    fn new(button_tokens: Vec<Vec<String>>) -> Self {
        Self {
            latched_custom_buttons: BTreeSet::new(),
            custom_fingers: BTreeMap::new(),
            button_tokens,
            custom_events: Vec::with_capacity(16),
        }
    }

    fn is_token_held(&self, tok: &str) -> bool {
        self.custom_fingers
            .values()
            .any(|other| other.iter().any(|t| t == tok))
            || self.latched_custom_buttons.iter().any(|&idx| {
                self.button_tokens
                    .get(idx)
                    .is_some_and(|toks| toks.iter().any(|t| t == tok))
            })
    }

    fn toggle_button(&mut self, index: usize) {
        let was_latched = self.latched_custom_buttons.contains(&index);
        if !was_latched {
            let active = &self.button_tokens[index];
            for tok in active {
                if !self.is_token_held(tok) {
                    self.custom_events.push((tok.clone(), true));
                }
            }
            self.latched_custom_buttons.insert(index);
        } else {
            self.latched_custom_buttons.remove(&index);
            let active = &self.button_tokens[index];
            for tok in active.iter().rev() {
                if !self.is_token_held(tok) {
                    self.custom_events.push((tok.clone(), false));
                }
            }
        }
    }
}

fn make_mixed_section_quads(opaque_cubes: usize, cutout_cubes: usize) -> Vec<TerrainVertex> {
    let mut solid = Vec::with_capacity((opaque_cubes + cutout_cubes) * 24);
    let push_cube = |out: &mut Vec<TerrainVertex>, origin: [f32; 3], layer: u16| {
        let [x, y, z] = origin;
        let (a, b, c) = (x + 1.0, y + 1.0, z + 1.0);
        for corners in [
            [[a, y, z], [a, b, z], [a, b, c], [a, y, c]],
            [[x, y, z], [x, y, c], [x, b, c], [x, b, z]],
            [[x, b, z], [x, b, c], [a, b, c], [a, b, z]],
            [[x, y, z], [a, y, z], [a, y, c], [x, y, c]],
            [[x, y, c], [a, y, c], [a, b, c], [x, b, c]],
            [[x, y, z], [x, b, z], [a, b, z], [a, y, z]],
        ] {
            for p in corners {
                out.push(TerrainVertex::new(p, [0.0; 2], layer, 0xFFFF_FFFF, 0xF0));
            }
        }
    };
    for i in 0..opaque_cubes {
        let x = (i % 16) as f32;
        let z = ((i / 16) % 16) as f32;
        let y = ((i / 256) % 16) as f32;
        push_cube(&mut solid, [x, y, z], OPAQUE_LAYER | ((i as u16) & 63));
    }
    for i in 0..cutout_cubes {
        let x = ((i * 3) % 16) as f32;
        let z = ((i * 5) % 16) as f32;
        let y = 12.0 + (i % 4) as f32;
        push_cube(&mut solid, [x, y, z], (i as u16) & 31);
    }
    solid
}

#[test]
fn benchmark_before_v101_vs_r1_starving_vs_after_v102_r2_helio_g85() {
    android_runtime::configure_gpu(true);
    android_runtime::configure_device_memory_mib(4096);
    android_runtime::configure_cache_budget(0);

    println!("\n================================================================================");
    println!(" HORIZON-ANDROID BENCHMARK — v1.0.1 vs v1.0.2 R1 (Starving) vs v1.0.2 R2 (Fixed)");
    println!(" Target: MediaTek Helio G85 (Cortex-A75/A55, Mali-G52 MC2, 4 GB RAM)");
    println!("================================================================================\n");

    // ------------------------------------------------------------------------
    // 1. Walking Upload Pacing & Queue Backlog Simulation (Auto mode = 0 KiB)
    // ------------------------------------------------------------------------
    let walk_v101 = simulate_walking_helio_g85(BudgetMode::V101Baseline, 0);
    let walk_r1 = simulate_walking_helio_g85(BudgetMode::V102R1Starving, 0);
    let walk_r2 = simulate_walking_helio_g85(BudgetMode::V102R2Fixed, 0);

    println!("[1] Walking 300-Frame Streaming Pacing & Queue Backlog (Auto mode, 4 GB Helio G85):");
    println!(
        "    v1.0.1 (ae4c85d)     : avg_up={:.2}ms p99_up={:.2}ms | peak_backlog={:4} end_backlog={:4} | avg_frame={:.2}ms ({:5.1} FPS) p99={:.2}ms ({:5.1} FPS) | uploaded={}",
        walk_v101.avg_upload_ms,
        walk_v101.p99_upload_ms,
        walk_v101.peak_backlog,
        walk_v101.end_backlog,
        walk_v101.avg_frame_ms,
        walk_v101.est_avg_fps,
        walk_v101.p99_frame_ms,
        walk_v101.est_p99_fps,
        walk_v101.total_sections_uploaded
    );
    println!(
        "    v1.0.2 R1 (starving) : avg_up={:.2}ms p99_up={:.2}ms | peak_backlog={:4} end_backlog={:4} | avg_frame={:.2}ms ({:5.1} FPS) p99={:.2}ms ({:5.1} FPS) | uploaded={}",
        walk_r1.avg_upload_ms,
        walk_r1.p99_upload_ms,
        walk_r1.peak_backlog,
        walk_r1.end_backlog,
        walk_r1.avg_frame_ms,
        walk_r1.est_avg_fps,
        walk_r1.p99_frame_ms,
        walk_r1.est_p99_fps,
        walk_r1.total_sections_uploaded
    );
    println!(
        "    v1.0.2 R2 (fixed)    : avg_up={:.2}ms p99_up={:.2}ms | peak_backlog={:4} end_backlog={:4} | avg_frame={:.2}ms ({:5.1} FPS) p99={:.2}ms ({:5.1} FPS) | uploaded={}",
        walk_r2.avg_upload_ms,
        walk_r2.p99_upload_ms,
        walk_r2.peak_backlog,
        walk_r2.end_backlog,
        walk_r2.avg_frame_ms,
        walk_r2.est_avg_fps,
        walk_r2.p99_frame_ms,
        walk_r2.est_p99_fps,
        walk_r2.total_sections_uploaded
    );

    // ------------------------------------------------------------------------
    // 2. MeshPool 24 MiB Reuse vs 9.6 MiB Thrashing (Helio G85 4 GB RAM)
    // ------------------------------------------------------------------------
    let live_mesh_budget = android_runtime::mesh_cache_budget();
    let r1_mesh_budget: usize = (48 << 20) / 5; // 9.6 MiB in v1.0.2 R1
    let simulate_pool = |budget_bytes: usize| -> (usize, usize) {
        let mut pool: Vec<usize> = Vec::with_capacity(256);
        let mut used = 0usize;
        let mut hits = 0usize;
        let mut misses = 0usize;
        // Simulate 40 walking-border waves of 160 active sections (~128 KiB each = ~20 MiB working set)
        for wave in 0..40usize {
            let mut in_flight = Vec::with_capacity(160);
            for i in 0..160usize {
                let sz = (96 + ((wave + i) % 5) * 16) << 10; // 96..160 KiB
                if let Some(cap) = pool.pop() {
                    used -= cap;
                    hits += 1;
                    in_flight.push(cap.max(sz));
                } else {
                    misses += 1;
                    in_flight.push(sz);
                }
            }
            for cap in in_flight {
                if cap <= budget_bytes.saturating_sub(used) {
                    used += cap;
                    pool.push(cap);
                }
            }
        }
        (hits, misses)
    };
    let (r1_hits, r1_misses) = simulate_pool(r1_mesh_budget);
    let (r2_hits, r2_misses) = simulate_pool(live_mesh_budget);
    let r1_hit_pct = (r1_hits as f64 / (r1_hits + r1_misses) as f64) * 100.0;
    let r2_hit_pct = (r2_hits as f64 / (r2_hits + r2_misses) as f64) * 100.0;

    println!("\n[2] MeshPool Reuse Under 20 MiB Walking-Border Working Set (4 GB Helio G85):");
    println!(
        "    v1.0.2 R1 ({:.1} MiB) : hits={r1_hits:4} misses={r1_misses:4} ({r1_hit_pct:5.1}% reuse)",
        r1_mesh_budget as f64 / (1024.0 * 1024.0)
    );
    println!(
        "    v1.0.2 R2 ({:.1} MiB) : hits={r2_hits:4} misses={r2_misses:4} ({r2_hit_pct:5.1}% reuse)",
        live_mesh_budget as f64 / (1024.0 * 1024.0)
    );

    // ------------------------------------------------------------------------
    // 3. FacePairCache Direct-Mapped Lookup vs SipHash HashMap
    // ------------------------------------------------------------------------
    const FACE_ITERS: usize = 1_000_000;
    let pairs: Vec<(u32, u32, bool)> = (0..512u32)
        .map(|i| (2 + (i % 48), 2 + ((i * 7) % 48), (i & 1) == 0))
        .collect();

    let mut sip_map: HashMap<(u32, u32), bool> = HashMap::with_capacity(1024);
    for &(a, b, v) in &pairs {
        sip_map.insert((a, b), v);
    }
    let t_sip = Instant::now();
    let mut sip_acc = 0u64;
    for i in 0..FACE_ITERS {
        let (a, b, _) = pairs[i & 511];
        if sip_map.get(&(black_box(a), black_box(b))) == Some(&true) {
            sip_acc += 1;
        }
    }
    let sip_ns = t_sip.elapsed().as_nanos() as f64 / FACE_ITERS as f64;
    black_box(sip_acc);

    let mut dm_cache = DirectMappedFaceCache::new();
    for &(a, b, v) in &pairs {
        dm_cache.insert(a, b, v);
    }
    let t_dm = Instant::now();
    let mut dm_acc = 0u64;
    for i in 0..FACE_ITERS {
        let (a, b, _) = pairs[i & 511];
        if dm_cache.get(black_box(a), black_box(b)) == Some(true) {
            dm_acc += 1;
        }
    }
    let dm_ns = t_dm.elapsed().as_nanos() as f64 / FACE_ITERS as f64;
    black_box(dm_acc);
    let face_speedup = sip_ns / dm_ns.max(0.01);

    println!("\n[3] FaceVisibility Partial-Face Cache Lookup ({FACE_ITERS} lookups):");
    println!("    v1.0.1 (SipHash HashMap)       : {sip_ns:6.2} ns/lookup");
    println!("    v1.0.2 R2 (Direct-Mapped u64)  : {dm_ns:6.2} ns/lookup ({face_speedup:.2}x faster)");

    // ------------------------------------------------------------------------
    // 4. Sides::visible Culling + In-Place SectionMesh::sort_solid Buffer Reuse
    // ------------------------------------------------------------------------
    let template_quads = make_mixed_section_quads(240, 24);
    let mut mesh = SectionMesh::default();
    mesh.solid.reserve(template_quads.len());
    let initial_ptr = mesh.solid.as_ptr();
    let initial_cap = mesh.solid.capacity();
    let mut reallocs = 0usize;

    const SORT_ITERS: usize = 2_000;
    let t_sort = Instant::now();
    for _ in 0..SORT_ITERS {
        mesh.solid.clear();
        mesh.solid.extend_from_slice(&template_quads);
        mesh.sort_solid();
        if mesh.solid.as_ptr() != initial_ptr || mesh.solid.capacity() != initial_cap {
            reallocs += 1;
        }
    }
    let sort_us = (t_sort.elapsed().as_secs_f64() * 1_000_000.0) / SORT_ITERS as f64;
    black_box(mesh.sides.quads());

    let dummy_sides = Sides::unsorted(384);
    let section_origins: Vec<[f32; 3]> = (0..1600)
        .map(|i| {
            let x = ((i % 40) as f32 - 20.0) * 16.0;
            let z = ((i / 40) as f32 - 20.0) * 16.0;
            [x, 64.0, z]
        })
        .collect();
    const CULL_ITERS: usize = 10_000;
    let t_c = Instant::now();
    let mut cull_sink = 0u32;
    for _ in 0..CULL_ITERS {
        for &origin in &section_origins {
            let rel = [-origin[0], 80.0 - origin[1], -origin[2]];
            dummy_sides.visible(rel, |start, count| {
                cull_sink = cull_sink.wrapping_add(start.wrapping_add(count));
            });
        }
    }
    let cull_us_per_frame = (t_c.elapsed().as_secs_f64() * 1_000_000.0) / CULL_ITERS as f64;
    let sections_per_sec = (1600.0 * 1_000_000.0) / cull_us_per_frame;
    black_box(cull_sink);

    println!("\n[4] Mesher In-Place Sort & Directional Face-Culling (1,600 sections):");
    println!(
        "    SectionMesh::sort_solid (in-place): {sort_us:.2} us/section (reallocs={reallocs}/{SORT_ITERS}, TerrainVertex={} B)",
        std::mem::size_of::<TerrainVertex>()
    );
    println!(
        "    Sides::visible culling            : {cull_us_per_frame:.2} us/frame ({:.2}M sections/sec)",
        sections_per_sec / 1_000_000.0
    );

    // ------------------------------------------------------------------------
    // 5. Touch Dispatch & Live HudBatch Plain-ASCII Fast Path
    // ------------------------------------------------------------------------
    let macro_tokens = vec![
        "key.keyboard.left.control".to_string(),
        "key.keyboard.w".to_string(),
        "key.keyboard.space".to_string(),
        "key.mouse.left".to_string(),
    ];
    const TOUCH_ITERS: usize = 100_000;

    let mut base_touch = BaselineV101TouchLatch::new();
    let t_tb = Instant::now();
    for _ in 0..TOUCH_ITERS {
        base_touch.toggle_button(&macro_tokens);
        base_touch.custom_events.clear();
    }
    let touch_base_ns = t_tb.elapsed().as_nanos() as f64 / TOUCH_ITERS as f64;
    black_box(base_touch.latched_custom.len());

    let mut opt_touch = OptimizedV102TouchLatch::new(vec![macro_tokens.clone()]);
    let t_to = Instant::now();
    for _ in 0..TOUCH_ITERS {
        opt_touch.toggle_button(0);
        opt_touch.custom_events.clear();
    }
    let touch_opt_ns = t_to.elapsed().as_nanos() as f64 / TOUCH_ITERS as f64;
    black_box(opt_touch.latched_custom_buttons.len());
    let touch_gain_pct = ((touch_base_ns - touch_opt_ns) / touch_base_ns) * 100.0;

    let mut controls = TouchControls::default();
    let t_tc = Instant::now();
    for _ in 0..50_000 {
        controls.viewport(1600, 720);
        black_box(controls.key_events().len());
    }
    let live_touch_ns = t_tc.elapsed().as_nanos() as f64 / 50_000.0;

    // Live HudBatch plain-ASCII fast path vs Text::literal + text_styled path
    let atlas = HudAtlas::boot();
    let mut hud_styled = HudBatch::new([1600, 720]);
    let mut hud_ascii = HudBatch::new([1600, 720]);
    let sample_lines = [
        "FPS: 60 | Chunks: 148 | XYZ: 124.5 / 68.0 / -312.2",
        "Biome: minecraft:plains | Light: 15 (15 sky, 0 block)",
        "Facing: north (Towards negative Z) (-178.4 / 12.1)",
        "Mem: 412 / 4096 MiB | GPU: Mali-G52 MC2 (Vulkan)",
    ];
    // Warm up glyph atlas & vertex scratch buffers in both batches before timing.
    for (i, line) in sample_lines.iter().enumerate() {
        let text = Text::literal(*line);
        hud_styled.text_styled(&atlas, &text, 4.0, 4.0 + i as f32 * 10.0, 0xFFFF_FFFF, true);
        hud_ascii.text(&atlas, line, 4.0, 4.0 + i as f32 * 10.0, 0xFFFF_FFFF, true);
    }
    assert_eq!(
        hud_ascii.vertices.len(),
        hud_styled.vertices.len(),
        "HudBatch plain-ASCII fast path must emit identical vertex counts to text_styled"
    );

    const HUD_ITERS: usize = 10_000;
    let t_hs = Instant::now();
    for _ in 0..HUD_ITERS {
        hud_styled.vertices.clear();
        hud_styled.patches.clear();
        for (i, line) in sample_lines.iter().enumerate() {
            let text = Text::literal(black_box(*line));
            hud_styled.text_styled(&atlas, &text, 4.0, 4.0 + i as f32 * 10.0, 0xFFFF_FFFF, true);
        }
    }
    let hud_styled_us = (t_hs.elapsed().as_secs_f64() * 1_000_000.0) / HUD_ITERS as f64;
    black_box(hud_styled.vertices.len());

    let t_ha = Instant::now();
    for _ in 0..HUD_ITERS {
        hud_ascii.vertices.clear();
        hud_ascii.patches.clear();
        for (i, line) in sample_lines.iter().enumerate() {
            hud_ascii.text(&atlas, black_box(*line), 4.0, 4.0 + i as f32 * 10.0, 0xFFFF_FFFF, true);
        }
    }
    let hud_ascii_us = (t_ha.elapsed().as_secs_f64() * 1_000_000.0) / HUD_ITERS as f64;
    black_box(hud_ascii.vertices.len());
    let hud_gain_pct = ((hud_styled_us - hud_ascii_us) / hud_styled_us) * 100.0;

    println!("\n[5] Touch-Dispatch & HudBatch Plain-ASCII Fast Path:");
    println!("    Touch v1.0.1 (BTreeSet<String>)   : {touch_base_ns:6.2} ns/toggle");
    println!(
        "    Touch v1.0.2 (BTreeSet<usize>)    : {touch_opt_ns:6.2} ns/toggle ({touch_gain_pct:+.1}%)"
    );
    println!("    Live TouchControls poll           : {live_touch_ns:6.2} ns/frame");
    println!("    HudBatch Text::literal + styled   : {hud_styled_us:6.2} us/frame (4 debug lines)");
    println!(
        "    HudBatch plain-ASCII fast path    : {hud_ascii_us:6.2} us/frame ({hud_gain_pct:+.1}%)\n"
    );

    // ========================================================================
    // Regression Guardrails
    // ========================================================================
    assert_eq!(
        walk_r2.end_backlog, 0,
        "v1.0.2 R2 must completely drain walking chunk backlog (R1 had {})",
        walk_r1.end_backlog
    );
    assert!(
        walk_r1.end_backlog > 500,
        "Sanity check: broken v1.0.2 R1 must reproduce the walking backlog explosion (got {})",
        walk_r1.end_backlog
    );
    assert!(
        walk_r2.est_avg_fps > walk_r1.est_avg_fps * 1.4,
        "v1.0.2 R2 must dramatically outperform broken R1 while walking: R1={:.1} FPS, R2={:.1} FPS",
        walk_r1.est_avg_fps,
        walk_r2.est_avg_fps
    );
    assert!(
        walk_r2.p99_upload_ms <= 3.5,
        "v1.0.2 R2 p99 upload time must remain bounded: {:.2} ms",
        walk_r2.p99_upload_ms
    );
    assert_eq!(
        live_mesh_budget,
        24 << 20,
        "4 GB Helio G85 must allocate 24 MiB to MeshPool"
    );
    assert!(
        r2_hit_pct > r1_hit_pct + 30.0,
        "24 MiB MeshPool must dramatically improve reuse over 9.6 MiB: R1={r1_hit_pct:.1}% R2={r2_hit_pct:.1}%"
    );
    assert!(
        dm_ns < sip_ns,
        "Direct-mapped FacePairCache must beat SipHash HashMap: dm={dm_ns:.2}ns sip={sip_ns:.2}ns"
    );
    assert_eq!(
        reallocs, 0,
        "In-place SectionMesh::sort_solid must never reallocate a pooled buffer"
    );
    assert!(
        touch_opt_ns < touch_base_ns,
        "Index-keyed touch latch must beat String latch: before={touch_base_ns:.2}ns after={touch_opt_ns:.2}ns"
    );
    assert!(
        hud_ascii_us <= hud_styled_us * 1.15,
        "HudBatch plain-ASCII fast path must stay competitive with text_styled: ascii={hud_ascii_us:.2}us styled={hud_styled_us:.2}us"
    );
}
