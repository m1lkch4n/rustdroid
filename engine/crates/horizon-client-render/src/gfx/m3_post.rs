//! Horizon M3 in-game post-processing (opt-in, off by default): AgX tone
//! mapping (google/filament, Apache-2.0), Dual-Kawase bloom (kernels after
//! Themaister/Granite, MIT), log-luminance auto exposure with temporal
//! adaptation (after Granite luminance), a light vignette and film grain.
//! Since v20 the chain also runs half-resolution screen-space reflections
//! (SSR) and depth-based ambient occlusion (AO) from a snapshot of the world
//! depth (`m3_effects.wgsl`), composed into the linear HDR frame before bloom
//! and AgX.
//!
//! The game draws its world, hand and effects into the 8-bit frame in vanilla
//! gamma space. This chain decodes that frame to linear light in the compose
//! and effect passes (no full-resolution decode target), runs a half-resolution
//! bloom chain and the exposure compute pass, then replaces the frame through
//! the AgX tonemap. With the flag off nothing here runs and the frame is
//! byte-for-byte the old pipeline.
//!
//! Ported from the M3 raw-Vulkan prototype:
//! `engine/crates/horizon-vulkan-layer/{src/m3.rs,shaders/m3_*.comp}`.

use bytemuck::{Pod, Zeroable};

/// Number of downsample steps below the half-resolution threshold target.
const BLOOM_LEVELS: usize = 4;
/// Quality knobs. Effect buffers are half-res on desktop and quarter-res on
/// Android (quality LOW); SSR/AO both use these targets so there are no extra
/// full-res passes. Temporal accumulation lives in the effect-res resolve.
#[cfg(target_os = "android")]
const FX_DIVISOR: u32 = 4;
#[cfg(not(target_os = "android"))]
const FX_DIVISOR: u32 = 2;
/// SSR ray-march steps: Android LOW = 8, desktop HIGH = 10. The shader uses a
/// geometric step distribution (sub-block near, longer far) with first-crossing
/// bisection so these steps cover the whole SSR distance without skipping.
#[cfg(target_os = "android")]
const SSR_STEPS: f32 = 8.0;
#[cfg(not(target_os = "android"))]
const SSR_STEPS: f32 = 10.0;
/// Maximum SSR ray distance in blocks (LOW 36 on Android, 48 on desktop).
#[cfg(target_os = "android")]
const SSR_MAX_DIST: f32 = 36.0;
#[cfg(not(target_os = "android"))]
const SSR_MAX_DIST: f32 = 48.0;
const SSR_STRENGTH: f32 = 1.8;
const AO_STRENGTH: f32 = 0.55;
/// Temporal blend weight for the SSR resolve (0 disables accumulation);
/// scaled down by camera motion in `apply` and clamped in the shader.
const TEMPORAL_BLEND: f32 = 0.12;
/// Camera jump (blocks) after which SSR history is discarded (teleport).
const TEMPORAL_MAX_DELTA: f32 = 24.0;
/// The engine's near plane (`world_projection` in gfx.rs, reversed-Z).
const NEAR_PLANE: f32 = 0.05;
/// SSR debug view selector (`HORIZON_GAME_SSR_DEBUG`): 0 off, 1 SSR buffer,
/// 2 world normals, 3 AO, 4 material mask, 5 analytic reflection sky.
pub fn parse_debug(value: Option<&str>) -> u8 {
    match value.map(|v| v.trim().to_ascii_lowercase()) {
        Some(v) => match v.as_str() {
            "1" | "on" | "true" | "ssr" => 1,
            "2" | "normal" | "normals" => 2,
            "3" | "ao" => 3,
            "4" | "mask" | "material" | "materials" => 4,
            "5" | "sky" | "reflection" => 5,
            _ => 0,
        },
        None => 0,
    }
}

pub fn requested_debug() -> u8 {
    parse_debug(std::env::var("HORIZON_GAME_SSR_DEBUG").ok().as_deref())
}

pub fn debug_name(mode: u8) -> &'static str {
    match mode {
        1 => "SSR only",
        2 => "world normals",
        3 => "AO",
        4 => "material mask",
        5 => "reflection sky",
        _ => "off",
    }
}

/// Whether the M3 post chain is on: `HORIZON_GAME_POST` (1/on/m3/true or
/// 0/off/false) overrides the `horizon-graphics.txt` setting when set.
pub fn requested(setting: bool) -> bool {
    parse_env(std::env::var("HORIZON_GAME_POST").ok().as_deref(), setting)
}

fn parse_env(value: Option<&str>, setting: bool) -> bool {
    match value {
        Some(v) => match v.trim().to_ascii_lowercase().as_str() {
            "0" | "off" | "false" | "none" => false,
            "1" | "on" | "true" | "m3" => true,
            _ => setting,
        },
        None => setting,
    }
}

/// `HORIZON_GAME_SSR` / `HORIZON_GAME_AO` override the graphics settings.
pub fn requested_effect(env: &str, setting: bool) -> bool {
    match std::env::var(env) {
        Ok(v) => parse_env(Some(&v), setting),
        Err(_) => setting,
    }
}

/// Camera and switch data for the SSR/AO passes of one frame.
#[derive(Clone, Copy)]
pub struct EffectsView {
    /// Camera-relative view inverse (rotation, converts view dirs to world).
    pub inv_view: [[f32; 4]; 4],
    /// Previous frame's projection * view (camera-relative world -> clip),
    /// used to reproject the SSR history.
    pub prev_view_proj: [[f32; 4]; 4],
    /// Previous frame's view rotation matrix.
    pub prev_view: [[f32; 4]; 4],
    /// Current camera minus previous camera position, world space (blocks).
    pub cam_delta: [f32; 3],
    pub tan_half_fov: f32,
    pub aspect: f32,
    pub far: f32,
    pub sun_dir: [f32; 3],
    pub reflections: bool,
    pub ao: bool,
    /// Debug view (`HORIZON_GAME_SSR_DEBUG`): 0 off, 1 SSR, 2 normals,
    /// 3 AO, 4 material mask, 5 reflection sky.
    pub debug: u8,
}

impl EffectsView {
    /// No SSR/AO (only the base chain: AgX, bloom, exposure).
    #[cfg(test)]
    pub fn off() -> Self {
        let identity = [
            [1.0, 0.0, 0.0, 0.0],
            [0.0, 1.0, 0.0, 0.0],
            [0.0, 0.0, 1.0, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ];
        Self {
            inv_view: identity,
            prev_view_proj: identity,
            prev_view: identity,
            cam_delta: [0.0; 3],
            tan_half_fov: 1.0,
            aspect: 1.0,
            far: 100.0,
            sun_dir: [0.0, 1.0, 0.0],
            reflections: false,
            ao: false,
            debug: 0,
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct EffectsUniform {
    inv_view: [[f32; 4]; 4],
    prev_view_proj: [[f32; 4]; 4],
    prev_view: [[f32; 4]; 4],
    tan_half_fov: f32,
    aspect: f32,
    near: f32,
    far: f32,
    ssr_strength: f32,
    ao_strength: f32,
    _pad0: [f32; 2],
    /// x reflections on, y AO on, z SSR steps, w debug mode (0..5)
    flags: [f32; 4],
    sun_dir: [f32; 4],
    /// xyz camera delta, w history valid
    prev_cam_delta: [f32; 4],
    /// x temporal blend, y SSR max distance, z/w reserved
    misc: [f32; 4],
}

const _: [(); 288] = [(); std::mem::size_of::<EffectsUniform>()];

struct DepthTarget {
    texture: wgpu::Texture,
    view: wgpu::TextureView,
    size: [u32; 2],
}

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Params {
    exposure_bias: f32,
    exposure_lerp: f32,
    bloom_strength: f32,
    vignette: f32,
    grain: f32,
    frame: f32,
    threshold: f32,
    bloom_knee: f32,
}

struct Targets {
    size: [u32; 2],
    fx_size: [u32; 2],
    depth_generation: u32,
    hdr_lit: wgpu::TextureView,
    ssr_tex: wgpu::Texture,
    ssr_view: wgpu::TextureView,
    ssr_raw_view: wgpu::TextureView,
    ssr_history_tex: wgpu::Texture,
    ao_raw_view: wgpu::TextureView,
    ao_view: wgpu::TextureView,
    bloom: Vec<wgpu::TextureView>,
    threshold_down: wgpu::BindGroup,
    down: Vec<wgpu::BindGroup>,
    up: Vec<wgpu::BindGroup>,
    tonemap: wgpu::BindGroup,
    luminance: wgpu::BindGroup,
    _sky_tex: wgpu::Texture,
    sky_view: wgpu::TextureView,
    ssr_temporal_group: wgpu::BindGroup,
    ao_group: wgpu::BindGroup,
    ao_blur_group: wgpu::BindGroup,
}

pub struct M3Post {
    layout: wgpu::BindGroupLayout,
    compute_layout: wgpu::BindGroupLayout,
    effects_layout: wgpu::BindGroupLayout,
    threshold_down: wgpu::RenderPipeline,
    down: wgpu::RenderPipeline,
    up: wgpu::RenderPipeline,
    tonemap: wgpu::RenderPipeline,
    ssr: wgpu::RenderPipeline,
    ssr_temporal: wgpu::RenderPipeline,
    sky_probe: wgpu::RenderPipeline,
    ao: wgpu::RenderPipeline,
    ao_blur: wgpu::RenderPipeline,
    compose: wgpu::RenderPipeline,
    luminance: wgpu::ComputePipeline,
    sampler: wgpu::Sampler,
    params: wgpu::Buffer,
    effects: wgpu::Buffer,
    exposure: wgpu::Buffer,
    depth: Option<DepthTarget>,
    depth_generation: u32,
    dummy_depth: wgpu::TextureView,
    dummy_fx: wgpu::TextureView,
    targets: Option<Targets>,
    frame: u32,
    /// Previous frame's SSR history is valid (false after target rebuild).
    history_valid: bool,
}

fn texture_entry(binding: u32, visibility: wgpu::ShaderStages) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding,
        visibility,
        ty: wgpu::BindingType::Texture {
            sample_type: wgpu::TextureSampleType::Float { filterable: true },
            view_dimension: wgpu::TextureViewDimension::D2,
            multisampled: false,
        },
        count: None,
    }
}

fn uniform_entry(binding: u32, visibility: wgpu::ShaderStages) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding,
        visibility,
        ty: wgpu::BindingType::Buffer {
            ty: wgpu::BufferBindingType::Uniform,
            has_dynamic_offset: false,
            min_binding_size: None,
        },
        count: None,
    }
}

fn mip_size(base: [u32; 2], level: u32) -> [u32; 2] {
    [(base[0] >> level).max(1), (base[1] >> level).max(1)]
}

impl M3Post {
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue, format: wgpu::TextureFormat) -> Self {
        let output_format = format.remove_srgb_suffix();
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Horizon M3 post"),
            source: wgpu::ShaderSource::Wgsl(include_str!("../m3_post.wgsl").into()),
        });
        let luminance_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Horizon M3 luminance"),
            source: wgpu::ShaderSource::Wgsl(include_str!("../m3_post_luminance.wgsl").into()),
        });
        let effects_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Horizon M3 effects"),
            source: wgpu::ShaderSource::Wgsl(include_str!("../m3_effects.wgsl").into()),
        });
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Horizon M3 post bindings"),
            entries: &[
                texture_entry(0, wgpu::ShaderStages::FRAGMENT),
                texture_entry(1, wgpu::ShaderStages::FRAGMENT),
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                uniform_entry(3, wgpu::ShaderStages::FRAGMENT),
                wgpu::BindGroupLayoutEntry {
                    binding: 4,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: true },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });
        let compute_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Horizon M3 luminance bindings"),
            entries: &[
                texture_entry(0, wgpu::ShaderStages::COMPUTE),
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                uniform_entry(2, wgpu::ShaderStages::COMPUTE),
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::COMPUTE,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: false },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });
        let effects_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Horizon M3 effects bindings"),
            entries: &[
                texture_entry(0, wgpu::ShaderStages::FRAGMENT),
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Depth,
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                texture_entry(2, wgpu::ShaderStages::FRAGMENT),
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                uniform_entry(4, wgpu::ShaderStages::FRAGMENT),
                texture_entry(5, wgpu::ShaderStages::FRAGMENT),
                texture_entry(6, wgpu::ShaderStages::FRAGMENT),
                texture_entry(7, wgpu::ShaderStages::FRAGMENT),
            ],
        });
        let effects_pipeline_layout =
            device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("Horizon M3 effects"),
                bind_group_layouts: &[Some(&effects_layout)],
                ..Default::default()
            });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("Horizon M3 post"),
            bind_group_layouts: &[Some(&layout)],
            ..Default::default()
        });
        let compute_pipeline_layout =
            device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("Horizon M3 luminance"),
                bind_group_layouts: &[Some(&compute_layout)],
                ..Default::default()
            });
        let make_pipeline = |label, entry, format, blend| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&pipeline_layout),
                vertex: wgpu::VertexState {
                    module: &module,
                    entry_point: Some("vs_full"),
                    buffers: &[],
                    compilation_options: Default::default(),
                },
                fragment: Some(wgpu::FragmentState {
                    module: &module,
                    entry_point: Some(entry),
                    targets: &[Some(wgpu::ColorTargetState {
                        format,
                        blend,
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                    compilation_options: Default::default(),
                }),
                primitive: Default::default(),
                depth_stencil: None,
                multisample: Default::default(),
                multiview_mask: None,
                cache: None,
            })
        };
        let hdr = wgpu::TextureFormat::Rgba16Float;
        let additive = Some(wgpu::BlendState {
            color: wgpu::BlendComponent {
                src_factor: wgpu::BlendFactor::One,
                dst_factor: wgpu::BlendFactor::One,
                operation: wgpu::BlendOperation::Add,
            },
            alpha: wgpu::BlendComponent {
                src_factor: wgpu::BlendFactor::One,
                dst_factor: wgpu::BlendFactor::One,
                operation: wgpu::BlendOperation::Add,
            },
        });
        let threshold_down = make_pipeline(
            "Horizon M3 bloom threshold+down",
            "fs_threshold_down",
            hdr,
            None,
        );
        let down = make_pipeline("Horizon M3 bloom down", "fs_down", hdr, None);
        let up = make_pipeline("Horizon M3 bloom up", "fs_up", hdr, additive);
        let tonemap = make_pipeline("Horizon M3 tonemap", "fs_tonemap", output_format, None);
        let make_effect_pipeline = |label, entry| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&effects_pipeline_layout),
                vertex: wgpu::VertexState {
                    module: &effects_module,
                    entry_point: Some("vs_full"),
                    buffers: &[],
                    compilation_options: Default::default(),
                },
                fragment: Some(wgpu::FragmentState {
                    module: &effects_module,
                    entry_point: Some(entry),
                    targets: &[Some(wgpu::ColorTargetState {
                        format: hdr,
                        blend: None,
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                    compilation_options: Default::default(),
                }),
                primitive: Default::default(),
                depth_stencil: None,
                multisample: Default::default(),
                multiview_mask: None,
                cache: None,
            })
        };
        let ssr = make_effect_pipeline("Horizon M3 SSR", "fs_ssr");
        let ssr_temporal = make_effect_pipeline("Horizon M3 SSR temporal", "fs_ssr_temporal");
        let sky_probe = make_effect_pipeline("Horizon M3 sky probe", "fs_sky_probe");
        let ao = make_effect_pipeline("Horizon M3 AO", "fs_ao");
        let ao_blur = make_effect_pipeline("Horizon M3 AO blur", "fs_ao_blur");
        let compose = make_effect_pipeline("Horizon M3 compose", "fs_compose");
        let luminance = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("Horizon M3 luminance"),
            layout: Some(&compute_pipeline_layout),
            module: &luminance_module,
            entry_point: Some("cs_luminance"),
            compilation_options: Default::default(),
            cache: None,
        });
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("Horizon M3 post"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            ..Default::default()
        });
        let params = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Horizon M3 post params"),
            size: std::mem::size_of::<Params>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let exposure = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Horizon M3 exposure"),
            size: 16,
            usage: wgpu::BufferUsages::STORAGE
                | wgpu::BufferUsages::COPY_DST
                | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });
        let effects = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Horizon M3 effects"),
            size: std::mem::size_of::<EffectsUniform>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let dummy_depth = device
            .create_texture(&wgpu::TextureDescriptor {
                label: Some("Horizon M3 dummy depth"),
                size: wgpu::Extent3d {
                    width: 1,
                    height: 1,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Depth32Float,
                usage: wgpu::TextureUsages::TEXTURE_BINDING,
                view_formats: &[],
            })
            .create_view(&Default::default());
        // Placeholder for unused effect texture bindings (valid float view).
        let dummy_fx = device
            .create_texture(&wgpu::TextureDescriptor {
                label: Some("Horizon M3 dummy fx"),
                size: wgpu::Extent3d {
                    width: 1,
                    height: 1,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba16Float,
                usage: wgpu::TextureUsages::TEXTURE_BINDING,
                view_formats: &[],
            })
            .create_view(&Default::default());
        // Initial exposure state (as in the M3 prototype's exposure buffer).
        let init: [f32; 4] = [0.0, 1.0, 1.0, 0.18];
        queue.write_buffer(&exposure, 0, bytemuck::cast_slice(&init));
        Self {
            layout,
            compute_layout,
            effects_layout,
            threshold_down,
            down,
            up,
            tonemap,
            ssr,
            ssr_temporal,
            sky_probe,
            ao,
            ao_blur,
            compose,
            luminance,
            sampler,
            params,
            effects,
            exposure,
            depth: None,
            depth_generation: 0,
            dummy_depth,
            dummy_fx,
            targets: None,
            frame: 0,
            history_valid: false,
        }
    }

    /// Copies the frame's world depth (reversed-Z `Depth32Float`, at its own
    /// resolution) into a sampleable snapshot for the SSR/AO passes. Called
    /// right after the world is drawn, before the hand clears the depth buffer.
    pub fn snapshot_depth(
        &mut self,
        device: &wgpu::Device,
        encoder: &mut wgpu::CommandEncoder,
        source: &wgpu::TextureView,
        size: [u32; 2],
    ) {
        let size = [size[0].max(1), size[1].max(1)];
        if self.depth.as_ref().is_none_or(|d| d.size != size) {
            let texture = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("Horizon M3 depth snapshot"),
                size: wgpu::Extent3d {
                    width: size[0],
                    height: size[1],
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Depth32Float,
                usage: wgpu::TextureUsages::COPY_DST | wgpu::TextureUsages::TEXTURE_BINDING,
                view_formats: &[],
            });
            let view = texture.create_view(&Default::default());
            self.depth = Some(DepthTarget {
                texture,
                view,
                size,
            });
            self.depth_generation = self.depth_generation.wrapping_add(1);
        }
        let depth = self.depth.as_ref().expect("created above");
        encoder.copy_texture_to_texture(
            wgpu::TexelCopyTextureInfo {
                texture: source.texture(),
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyTextureInfo {
                texture: &depth.texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::Extent3d {
                width: size[0],
                height: size[1],
                depth_or_array_layers: 1,
            },
        );
    }

    fn group(
        &self,
        device: &wgpu::Device,
        tex0: &wgpu::TextureView,
        tex1: &wgpu::TextureView,
    ) -> wgpu::BindGroup {
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Horizon M3 post"),
            layout: &self.layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(tex0),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(tex1),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::Sampler(&self.sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: self.params.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 4,
                    resource: self.exposure.as_entire_binding(),
                },
            ],
        })
    }

    /// One effects bind group (shared layout). Unused bindings still point at
    /// a valid view of the right type.
    #[allow(clippy::too_many_arguments)]
    fn effect_group(
        &self,
        device: &wgpu::Device,
        depth_view: &wgpu::TextureView,
        t0: &wgpu::TextureView,
        t2: &wgpu::TextureView,
        t5: &wgpu::TextureView,
        t6: &wgpu::TextureView,
        t7: &wgpu::TextureView,
    ) -> wgpu::BindGroup {
        device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Horizon M3 effects"),
            layout: &self.effects_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(t0),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(depth_view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::TextureView(t2),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: wgpu::BindingResource::Sampler(&self.sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 4,
                    resource: self.effects.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 5,
                    resource: wgpu::BindingResource::TextureView(t5),
                },
                wgpu::BindGroupEntry {
                    binding: 6,
                    resource: wgpu::BindingResource::TextureView(t6),
                },
                wgpu::BindGroupEntry {
                    binding: 7,
                    resource: wgpu::BindingResource::TextureView(t7),
                },
            ],
        })
    }

    fn ensure(&mut self, device: &wgpu::Device, size: [u32; 2]) {
        let size = [size[0].max(2), size[1].max(2)];
        if self
            .targets
            .as_ref()
            .is_some_and(|t| t.size == size && t.depth_generation == self.depth_generation)
        {
            return;
        }
        let make = |label, size: [u32; 2]| {
            device
                .create_texture(&wgpu::TextureDescriptor {
                    label: Some(label),
                    size: wgpu::Extent3d {
                        width: size[0],
                        height: size[1],
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: wgpu::TextureFormat::Rgba16Float,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                        | wgpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                })
                .create_view(&Default::default())
        };
        let fx_tex = |label, size: [u32; 2], usage: wgpu::TextureUsages| {
            device.create_texture(&wgpu::TextureDescriptor {
                label: Some(label),
                size: wgpu::Extent3d {
                    width: size[0],
                    height: size[1],
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba16Float,
                usage,
                view_formats: &[],
            })
        };
        let fx_usage =
            wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING;
        let hdr_lit = make("Horizon M3 lit scene", size);
        let half = [(size[0] / 2).max(1), (size[1] / 2).max(1)];
        let fx_size = [(size[0] / FX_DIVISOR).max(1), (size[1] / FX_DIVISOR).max(1)];
        let sky_tex = fx_tex("Horizon M3 sky probe", [4, 1], fx_usage);
        let sky = sky_tex.create_view(&Default::default());
        let ssr_tex = fx_tex(
            "Horizon M3 SSR",
            fx_size,
            fx_usage | wgpu::TextureUsages::COPY_SRC,
        );
        let ssr = ssr_tex.create_view(&Default::default());
        let ssr_raw =
            fx_tex("Horizon M3 SSR raw", fx_size, fx_usage).create_view(&Default::default());
        let ssr_history_tex = fx_tex(
            "Horizon M3 SSR history",
            fx_size,
            wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        );
        let ssr_history = ssr_history_tex.create_view(&Default::default());
        let ao_raw =
            fx_tex("Horizon M3 AO raw", fx_size, fx_usage).create_view(&Default::default());
        let ao = fx_tex("Horizon M3 AO", fx_size, fx_usage).create_view(&Default::default());
        let bloom: Vec<_> = (0..=BLOOM_LEVELS)
            .map(|level| make("Horizon M3 bloom", mip_size(half, level as u32)))
            .collect();
        let threshold_down = self.group(device, &hdr_lit, &hdr_lit);
        let down = (1..BLOOM_LEVELS)
            .map(|i| self.group(device, &bloom[i], &bloom[i]))
            .collect();
        // up[i - 1] reads bloom[i] and accumulates into bloom[i - 1].
        let up = (1..=BLOOM_LEVELS)
            .map(|i| self.group(device, &bloom[i], &bloom[i]))
            .collect();
        let tonemap = self.group(device, &hdr_lit, &bloom[0]);
        // Effects groups (one layout: src, depth, extra, sampler, effects, ao).
        let depth_view = self
            .depth
            .as_ref()
            .map_or(&self.dummy_depth, |depth| &depth.view);
        let dummy = &self.dummy_fx;
        let ssr_temporal_group = self.effect_group(
            device,
            depth_view,
            dummy,
            &ssr_raw,
            dummy,
            &ssr_history,
            &sky,
        );
        let ao_group = self.effect_group(device, depth_view, dummy, dummy, dummy, dummy, dummy);
        let ao_blur_group =
            self.effect_group(device, depth_view, &ao_raw, dummy, dummy, dummy, dummy);
        // Compute bindings: hdr_lit, sampler, params, exposure.
        let luminance = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Horizon M3 luminance"),
            layout: &self.compute_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&hdr_lit),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Sampler(&self.sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: self.params.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: self.exposure.as_entire_binding(),
                },
            ],
        });
        self.targets = Some(Targets {
            size,
            fx_size,
            depth_generation: self.depth_generation,
            hdr_lit,
            _sky_tex: sky_tex,
            sky_view: sky,
            ssr_tex,
            ssr_view: ssr,
            ssr_raw_view: ssr_raw,
            ssr_history_tex,
            ao_raw_view: ao_raw,
            ao_view: ao,
            bloom,
            threshold_down,
            down,
            up,
            tonemap,
            luminance,
            ssr_temporal_group,
            ao_group,
            ao_blur_group,
        });
        self.history_valid = false;
    }

    /// Runs the whole chain: `source` (the 8-bit frame) -> linear HDR ->
    /// SSR/AO + compose -> bloom/exposure -> AgX tonemap written into `target`.
    #[allow(clippy::too_many_arguments)]
    pub fn apply(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        encoder: &mut wgpu::CommandEncoder,
        source: &wgpu::TextureView,
        target: &wgpu::TextureView,
        size: [u32; 2],
        view: &EffectsView,
    ) {
        self.ensure(device, size);
        let params = Params {
            exposure_bias: 1.0,
            // ~0.06 per frame at 60 Hz, capped in EV/frame by the compute pass.
            exposure_lerp: if self.frame == 0 { 1.0 } else { 0.06 },
            bloom_strength: 0.5,
            vignette: 0.25,
            grain: 0.015,
            frame: self.frame as f32,
            threshold: 0.55,
            bloom_knee: 0.25,
        };
        let delta_len = (view.cam_delta[0] * view.cam_delta[0]
            + view.cam_delta[1] * view.cam_delta[1]
            + view.cam_delta[2] * view.cam_delta[2])
            .sqrt();
        let history_ok = view.reflections && self.history_valid && delta_len < TEMPORAL_MAX_DELTA;
        queue.write_buffer(&self.params, 0, bytemuck::bytes_of(&params));
        let effects = EffectsUniform {
            inv_view: view.inv_view,
            prev_view_proj: view.prev_view_proj,
            prev_view: view.prev_view,
            tan_half_fov: view.tan_half_fov.max(0.01),
            aspect: view.aspect.max(0.01),
            near: NEAR_PLANE,
            far: view.far.max(1.0),
            ssr_strength: SSR_STRENGTH,
            ao_strength: AO_STRENGTH,
            _pad0: [0.0; 2],
            flags: [
                f32::from(view.reflections),
                f32::from(view.ao),
                SSR_STEPS,
                f32::from(view.debug),
            ],
            sun_dir: [view.sun_dir[0], view.sun_dir[1], view.sun_dir[2], 0.0],
            prev_cam_delta: [
                view.cam_delta[0],
                view.cam_delta[1],
                view.cam_delta[2],
                f32::from(history_ok),
            ],
            misc: [
                TEMPORAL_BLEND / (1.0 + delta_len * 1.5),
                SSR_MAX_DIST,
                0.0,
                0.0,
            ],
        };
        queue.write_buffer(&self.effects, 0, bytemuck::bytes_of(&effects));
        let targets = self.targets.as_ref().expect("M3 targets ensured");
        let depth_view = self
            .depth
            .as_ref()
            .map_or(&self.dummy_depth, |depth| &depth.view);
        let dummy = &self.dummy_fx;
        let clear = wgpu::LoadOp::Clear(wgpu::Color::BLACK);
        if view.reflections {
            // Source-driven groups are rebuilt per frame (the input view
            // changes); the fixed-target groups are cached in `Targets`.
            let sky_group =
                self.effect_group(device, depth_view, source, dummy, dummy, dummy, dummy);
            let ssr_group = self.effect_group(
                device,
                depth_view,
                source,
                dummy,
                dummy,
                dummy,
                &targets.sky_view,
            );
            draw_pass(
                encoder,
                "Horizon M3 sky probe",
                &self.sky_probe,
                &sky_group,
                &targets.sky_view,
                clear,
            );
            if history_ok {
                encoder.copy_texture_to_texture(
                    wgpu::TexelCopyTextureInfo {
                        texture: &targets.ssr_tex,
                        mip_level: 0,
                        origin: wgpu::Origin3d::ZERO,
                        aspect: wgpu::TextureAspect::All,
                    },
                    wgpu::TexelCopyTextureInfo {
                        texture: &targets.ssr_history_tex,
                        mip_level: 0,
                        origin: wgpu::Origin3d::ZERO,
                        aspect: wgpu::TextureAspect::All,
                    },
                    wgpu::Extent3d {
                        width: targets.fx_size[0],
                        height: targets.fx_size[1],
                        depth_or_array_layers: 1,
                    },
                );
            }
            draw_pass(
                encoder,
                "Horizon M3 SSR",
                &self.ssr,
                &ssr_group,
                &targets.ssr_raw_view,
                clear,
            );
            draw_pass(
                encoder,
                "Horizon M3 SSR temporal",
                &self.ssr_temporal,
                &targets.ssr_temporal_group,
                &targets.ssr_view,
                clear,
            );
        }
        if view.ao {
            draw_pass(
                encoder,
                "Horizon M3 AO",
                &self.ao,
                &targets.ao_group,
                &targets.ao_raw_view,
                clear,
            );
            draw_pass(
                encoder,
                "Horizon M3 AO blur",
                &self.ao_blur,
                &targets.ao_blur_group,
                &targets.ao_view,
                clear,
            );
        }
        let compose_group = self.effect_group(
            device,
            depth_view,
            source,
            &targets.ssr_view,
            &targets.ao_view,
            dummy,
            dummy,
        );
        draw_pass(
            encoder,
            "Horizon M3 compose",
            &self.compose,
            &compose_group,
            &targets.hdr_lit,
            clear,
        );
        draw_pass(
            encoder,
            "Horizon M3 bloom threshold",
            &self.threshold_down,
            &targets.threshold_down,
            &targets.bloom[1],
            clear,
        );
        for (i, group) in targets.down.iter().enumerate() {
            draw_pass(
                encoder,
                "Horizon M3 bloom down",
                &self.down,
                group,
                &targets.bloom[i + 2],
                clear,
            );
        }
        for i in (1..=BLOOM_LEVELS).rev() {
            // bloom[0] was not written by the fused threshold pass; clear it
            // on the final add-blend upsample instead of loading garbage.
            let load = if i == 1 {
                wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT)
            } else {
                wgpu::LoadOp::Load
            };
            draw_pass(
                encoder,
                "Horizon M3 bloom up",
                &self.up,
                &targets.up[i - 1],
                &targets.bloom[i - 1],
                load,
            );
        }
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("Horizon M3 luminance"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.luminance);
            pass.set_bind_group(0, &targets.luminance, &[]);
            pass.dispatch_workgroups(1, 1, 1);
        }
        draw_pass(
            encoder,
            "Horizon M3 tonemap",
            &self.tonemap,
            &targets.tonemap,
            target,
            clear,
        );
        self.history_valid = view.reflections;
        self.frame = self.frame.wrapping_add(1);
    }
}

/// A frame target for M3 post when the swapchain image cannot be sampled as a
/// texture (no `TEXTURE_BINDING` usage). The frame is drawn into this texture
/// and copied onto the swapchain at the end of the frame.
#[derive(Default)]
pub struct FrameTarget {
    inner: Option<(wgpu::Texture, wgpu::TextureFormat)>,
    blitter: Option<(wgpu::TextureFormat, wgpu::util::TextureBlitter)>,
    drawn: bool,
}

impl FrameTarget {
    /// The target for this frame, created or resized as needed. Its usage
    /// always includes `TEXTURE_BINDING` (M3 post's decode pass samples it).
    pub fn target(
        &mut self,
        device: &wgpu::Device,
        size: [u32; 2],
        format: wgpu::TextureFormat,
    ) -> wgpu::Texture {
        let format = format.remove_srgb_suffix();
        let size = [size[0].max(1), size[1].max(1)];
        if self
            .inner
            .as_ref()
            .is_none_or(|(t, f)| *f != format || [t.width(), t.height()] != size)
        {
            let texture = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("Horizon M3 frame"),
                size: wgpu::Extent3d {
                    width: size[0],
                    height: size[1],
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                    | wgpu::TextureUsages::TEXTURE_BINDING
                    | wgpu::TextureUsages::COPY_SRC,
                view_formats: &[],
            });
            self.inner = Some((texture, format));
        }
        self.drawn = true;
        self.inner.as_ref().expect("created above").0.clone()
    }

    /// Copies the frame onto `surface` when M3 post drew into this target.
    pub fn present(
        &mut self,
        device: &wgpu::Device,
        encoder: &mut wgpu::CommandEncoder,
        surface: &wgpu::Texture,
    ) {
        if !std::mem::take(&mut self.drawn) {
            return;
        }
        let Some((texture, format)) = &self.inner else {
            return;
        };
        if self.blitter.as_ref().is_none_or(|b| b.0 != *format) {
            self.blitter = Some((*format, wgpu::util::TextureBlitter::new(device, *format)));
        }
        let target = surface.create_view(&wgpu::TextureViewDescriptor {
            format: Some(*format),
            ..Default::default()
        });
        let source = texture.create_view(&Default::default());
        if let Some((_, blitter)) = &self.blitter {
            blitter.copy(device, encoder, &source, &target);
        }
    }
}

fn draw_pass(
    encoder: &mut wgpu::CommandEncoder,
    label: &str,
    pipeline: &wgpu::RenderPipeline,
    group: &wgpu::BindGroup,
    view: &wgpu::TextureView,
    load: wgpu::LoadOp<wgpu::Color>,
) {
    let attachments = [Some(wgpu::RenderPassColorAttachment {
        view,
        resolve_target: None,
        depth_slice: None,
        ops: wgpu::Operations {
            load,
            store: wgpu::StoreOp::Store,
        },
    })];
    let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
        label: Some(label),
        color_attachments: &attachments,
        ..Default::default()
    });
    pass.set_pipeline(pipeline);
    pass.set_bind_group(0, group, &[]);
    pass.draw(0..3, 0..1);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssr_debug_env_parses_modes() {
        assert_eq!(parse_debug(None), 0);
        assert_eq!(parse_debug(Some("0")), 0);
        assert_eq!(parse_debug(Some("off")), 0);
        assert_eq!(parse_debug(Some("1")), 1);
        assert_eq!(parse_debug(Some("on")), 1);
        assert_eq!(parse_debug(Some("2")), 2);
        assert_eq!(parse_debug(Some("normals")), 2);
        assert_eq!(parse_debug(Some("3")), 3);
        assert_eq!(parse_debug(Some("4")), 4);
        assert_eq!(parse_debug(Some("materials")), 4);
        assert_eq!(parse_debug(Some("5")), 5);
        assert_eq!(parse_debug(Some("sky")), 5);
        assert_eq!(parse_debug(Some("garbage")), 0);
    }

    #[test]
    fn env_overrides_the_graphics_setting() {
        assert!(!parse_env(None, false));
        assert!(parse_env(None, true));
        assert!(parse_env(Some("1"), false));
        assert!(parse_env(Some("M3"), false));
        assert!(parse_env(Some("on"), false));
        assert!(!parse_env(Some("0"), true));
        assert!(!parse_env(Some("off"), true));
        // Unknown values keep the setting.
        assert!(parse_env(Some("weird"), true));
        assert!(!parse_env(Some("weird"), false));
    }

    /// Auto exposure snaps on the first frame, then adapts toward a darker
    /// scene monotonically with a bounded per-frame EV step (no flashing).
    #[test]
    fn exposure_ramps_without_jumping() {
        let Some((device, queue)) = test_device() else {
            return;
        };
        let size = [32u32, 18];
        let make_src = |label, gray: u8| {
            let texture = device.create_texture(&wgpu::TextureDescriptor {
                label: Some(label),
                size: wgpu::Extent3d {
                    width: size[0],
                    height: size[1],
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                view_formats: &[],
            });
            let pixels = vec![gray; (size[0] * size[1]) as usize]
                .into_iter()
                .flat_map(|g| [g, g, g, 255])
                .collect::<Vec<u8>>();
            queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: &texture,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                &pixels,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(size[0] * 4),
                    rows_per_image: Some(size[1]),
                },
                wgpu::Extent3d {
                    width: size[0],
                    height: size[1],
                    depth_or_array_layers: 1,
                },
            );
            texture.create_view(&Default::default())
        };
        let bright = make_src("m3 exposure bright", 255);
        let dark = make_src("m3 exposure dark", 48);
        let dst = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("m3 exposure dst"),
            size: wgpu::Extent3d {
                width: size[0],
                height: size[1],
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        let dst_view = dst.create_view(&Default::default());
        let readback = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("m3 exposure readback"),
            size: 16,
            usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let mut post = M3Post::new(&device, &queue, wgpu::TextureFormat::Rgba8Unorm);
        let step = |src: &wgpu::TextureView, post: &mut M3Post| -> f32 {
            let mut encoder = device.create_command_encoder(&Default::default());
            post.apply(
                &device,
                &queue,
                &mut encoder,
                src,
                &dst_view,
                size,
                &EffectsView::off(),
            );
            encoder.copy_buffer_to_buffer(&post.exposure, 0, &readback, 0, 16);
            queue.submit([encoder.finish()]);
            let _ = device.poll(wgpu::PollType::Wait {
                submission_index: None,
                timeout: None,
            });
            let slice = readback.slice(..16);
            let (tx, rx) = std::sync::mpsc::channel();
            slice.map_async(wgpu::MapMode::Read, move |r| {
                let _ = tx.send(r);
            });
            let _ = device.poll(wgpu::PollType::Wait {
                submission_index: None,
                timeout: None,
            });
            rx.recv().unwrap().unwrap();
            let range = slice.get_mapped_range().unwrap();
            let values: [f32; 4] = bytemuck::cast_slice(&range)[..4].try_into().unwrap();
            drop(range);
            readback.unmap();
            values[3]
        };
        // First frame on a bright scene snaps exposure to the 0.18 key.
        let first = step(&bright, &mut post);
        assert!((first - 0.18).abs() < 0.01, "first exposure: {first}");
        // Scene goes dark: each subsequent frame may move at most 0.15 EV
        // (~1.11x exposure) while still adapting toward the darker target.
        let mut prev = first;
        for frame in 0..4 {
            let exp = step(&dark, &mut post);
            let ratio = exp / prev;
            assert!(
                ratio > 1.02 && ratio <= 1.12,
                "frame {frame}: exposure jumped {prev} -> {exp}"
            );
            prev = exp;
        }
    }

    fn test_device() -> Option<(wgpu::Device, wgpu::Queue)> {
        let instance =
            wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle().with_env());
        let adapter = pollster::block_on(instance.request_adapter(&Default::default())).ok()?;
        pollster::block_on(adapter.request_device(&Default::default())).ok()
    }

    /// Runs the chain offscreen over a dark frame with a white square and
    /// checks the output is tonemapped, that bloom spreads around the bright
    /// square and that exposure/bloom do not crush the frame.
    #[test]
    fn post_chain_tonemaps_and_blooms_offscreen() {
        let Some((device, queue)) = test_device() else {
            return;
        };
        let size = [64u32, 36];
        let pixels = |x: u32, y: u32| -> [u8; 4] {
            if (24..40).contains(&x) && (12..24).contains(&y) {
                [255, 255, 255, 255]
            } else {
                [26, 26, 26, 255] // 0.10 gamma -> ~0.006 linear
            }
        };
        let mut source = Vec::with_capacity((size[0] * size[1] * 4) as usize);
        for y in 0..size[1] {
            for x in 0..size[0] {
                source.extend_from_slice(&pixels(x, y));
            }
        }
        let texture = |label, usage| {
            device.create_texture(&wgpu::TextureDescriptor {
                label: Some(label),
                size: wgpu::Extent3d {
                    width: size[0],
                    height: size[1],
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage,
                view_formats: &[],
            })
        };
        let src = texture(
            "m3 test source",
            wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        );
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &src,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            &source,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(size[0] * 4),
                rows_per_image: Some(size[1]),
            },
            wgpu::Extent3d {
                width: size[0],
                height: size[1],
                depth_or_array_layers: 1,
            },
        );
        let dst = texture(
            "m3 test target",
            wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        );
        let src_view = src.create_view(&Default::default());
        let dst_view = dst.create_view(&Default::default());
        let (depth, depth_view) = test_depth(&device, &queue, size, &vec![0.0f32; 64 * 36]);
        let mut post = M3Post::new(&device, &queue, wgpu::TextureFormat::Rgba8Unorm);
        // Two frames, each in its own submit: the first snaps exposure, the
        // second uses the temporal lerp (params are written per frame).
        for _ in 0..2 {
            let mut encoder = device.create_command_encoder(&Default::default());
            post.snapshot_depth(&device, &mut encoder, &depth_view, size);
            post.apply(
                &device,
                &queue,
                &mut encoder,
                &src_view,
                &dst_view,
                size,
                &EffectsView::off(),
            );
            queue.submit([encoder.finish()]);
        }
        let _ = depth;
        let _ = device.poll(wgpu::PollType::Wait {
            submission_index: None,
            timeout: None,
        });
        let mut encoder = device.create_command_encoder(&Default::default());
        let readback = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("m3 test readback"),
            size: (size[0] * size[1] * 4) as u64,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                texture: &dst,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &readback,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(size[0] * 4),
                    rows_per_image: Some(size[1]),
                },
            },
            wgpu::Extent3d {
                width: size[0],
                height: size[1],
                depth_or_array_layers: 1,
            },
        );
        queue.submit([encoder.finish()]);
        let slice = readback.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |r| {
            let _ = tx.send(r);
        });
        let _ = device.poll(wgpu::PollType::Wait {
            submission_index: None,
            timeout: None,
        });
        rx.recv().unwrap().unwrap();
        let data = slice.get_mapped_range().unwrap();
        let at = |x: u32, y: u32, c: usize| -> u8 { data[((y * size[0] + x) * 4) as usize + c] };
        let luma = |x: u32, y: u32| -> f32 {
            (at(x, y, 0) as f32 + at(x, y, 1) as f32 + at(x, y, 2) as f32) / 3.0
        };
        let white = luma(32, 18);
        let dark = luma(2, 2);
        let near = luma(42, 18);
        // White square stays the brightest part and neutral (AgX keeps grey grey);
        // the dark background is lifted by exposure + AgX.
        assert!(white > 180.0, "white square: {white}");
        assert!(dark > 10.0 && dark < 120.0, "dark background: {dark}");
        let (r, g, b) = (at(32, 18, 0), at(32, 18, 1), at(32, 18, 2));
        let spread = r.max(g).max(b) - r.min(g).min(b);
        assert!(spread <= 4, "white square is tinted: ({r},{g},{b})");
        // Bloom halo: just outside the square is brighter than the far corner.
        assert!(near > dark + 6.0, "bloom halo near={near} far={dark}");
        // AgX+exposure changes the frame away from a raw 8-bit copy.
        assert!(at(2, 2, 0) != 26);
        assert!(at(32, 18, 0) != 255);
    }

    fn test_depth(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        size: [u32; 2],
        raw: &[f32],
    ) -> (wgpu::Texture, wgpu::TextureView) {
        // wgpu forbids queue.write_texture into depth formats, so the test
        // values are written through a fullscreen depth-only pass.
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("m3 test depth writer"),
            source: wgpu::ShaderSource::Wgsl(
                r#"
struct Data { size: vec2<f32>, pad: vec2<f32> };
@group(0) @binding(0) var<uniform> data: Data;
@group(0) @binding(1) var<storage, read> values: array<f32>;
struct Out { @builtin(frag_depth) depth: f32 };
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fs(@builtin(position) pos: vec4<f32>) -> Out {
    let dims = vec2<i32>(data.size);
    let xy = clamp(vec2<i32>(floor(pos.xy)), vec2<i32>(0), dims - vec2<i32>(1));
    var out: Out;
    out.depth = values[u32(xy.y) * u32(dims.x) + u32(xy.x)];
    return out;
}
"#
                .into(),
            ),
        });
        let data = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("m3 test depth data"),
            size: 16,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        queue.write_buffer(
            &data,
            0,
            bytemuck::cast_slice(&[size[0] as f32, size[1] as f32, 0.0f32, 0.0]),
        );
        let values = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("m3 test depth values"),
            size: (raw.len() * 4) as u64,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        queue.write_buffer(&values, 0, bytemuck::cast_slice(raw));
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("m3 test depth bindings"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: true },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });
        let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("m3 test depth bindings"),
            layout: &layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: data.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: values.as_entire_binding(),
                },
            ],
        });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("m3 test depth"),
            bind_group_layouts: &[Some(&layout)],
            ..Default::default()
        });
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("m3 test depth"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs"),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs"),
                targets: &[],
                compilation_options: Default::default(),
            }),
            primitive: Default::default(),
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth32Float,
                depth_write_enabled: Some(true),
                depth_compare: Some(wgpu::CompareFunction::Always),
                stencil: Default::default(),
                bias: Default::default(),
            }),
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        let depth = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("m3 test depth"),
            size: wgpu::Extent3d {
                width: size[0],
                height: size[1],
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Depth32Float,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                | wgpu::TextureUsages::COPY_SRC
                | wgpu::TextureUsages::COPY_DST
                | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let view = depth.create_view(&Default::default());
        let mut encoder = device.create_command_encoder(&Default::default());
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("m3 test depth"),
                color_attachments: &[],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &view,
                    depth_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Clear(0.0),
                        store: wgpu::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                ..Default::default()
            });
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &group, &[]);
            pass.draw(0..3, 0..1);
        }
        queue.submit([encoder.finish()]);
        let _ = device.poll(wgpu::PollType::Wait {
            submission_index: None,
            timeout: None,
        });
        (depth, view)
    }

    /// Runs the chain for two frames over `color`/`depth_raw` and returns RGBA8.
    fn run_chain(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        size: [u32; 2],
        color: &[u8],
        depth_raw: &[f32],
        view: &EffectsView,
    ) -> Vec<u8> {
        let mk = |label, format, usage| {
            device.create_texture(&wgpu::TextureDescriptor {
                label: Some(label),
                size: wgpu::Extent3d {
                    width: size[0],
                    height: size[1],
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format,
                usage,
                view_formats: &[],
            })
        };
        let src = mk(
            "m3 fx source",
            wgpu::TextureFormat::Rgba8Unorm,
            wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        );
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &src,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            color,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(size[0] * 4),
                rows_per_image: Some(size[1]),
            },
            wgpu::Extent3d {
                width: size[0],
                height: size[1],
                depth_or_array_layers: 1,
            },
        );
        let (depth_tex, depth_view) = test_depth(device, queue, size, depth_raw);
        let dst = mk(
            "m3 fx target",
            wgpu::TextureFormat::Rgba8Unorm,
            wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        );
        let src_view = src.create_view(&Default::default());
        let dst_view = dst.create_view(&Default::default());
        let mut post = M3Post::new(device, queue, wgpu::TextureFormat::Rgba8Unorm);
        for _ in 0..2 {
            let mut encoder = device.create_command_encoder(&Default::default());
            post.snapshot_depth(device, &mut encoder, &depth_view, size);
            post.apply(
                device,
                queue,
                &mut encoder,
                &src_view,
                &dst_view,
                size,
                view,
            );
            queue.submit([encoder.finish()]);
            let _ = device.poll(wgpu::PollType::Wait {
                submission_index: None,
                timeout: None,
            });
        }
        let _ = depth_tex;
        let unpadded = (size[0] * 4) as usize;
        let padded = unpadded.div_ceil(256) * 256;
        let bytes = (padded * size[1] as usize) as u64;
        let readback = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("m3 fx readback"),
            size: bytes,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = device.create_command_encoder(&Default::default());
        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                texture: &dst,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &readback,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(padded as u32),
                    rows_per_image: Some(size[1]),
                },
            },
            wgpu::Extent3d {
                width: size[0],
                height: size[1],
                depth_or_array_layers: 1,
            },
        );
        queue.submit([encoder.finish()]);
        let slice = readback.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |r| {
            let _ = tx.send(r);
        });
        let _ = device.poll(wgpu::PollType::Wait {
            submission_index: None,
            timeout: None,
        });
        rx.recv().unwrap().unwrap();
        let data = slice.get_mapped_range().unwrap();
        let mut out = Vec::with_capacity(unpadded * size[1] as usize);
        for row in 0..size[1] as usize {
            out.extend_from_slice(&data[row * padded..row * padded + unpadded]);
        }
        drop(data);
        readback.unmap();
        out
    }

    /// SSR and AO over a synthetic reversed-Z scene: sky above the horizon,
    /// floor below, a closer box occluding the floor on the left. With
    /// reflections the floor picks up the sky; with AO the floor beside the
    /// box darkens while the far floor stays the same.
    #[test]
    fn ssr_and_ao_change_the_synthetic_frame() {
        let Some((device, queue)) = test_device() else {
            return;
        };
        let size = [64u32, 36];
        let aspect = size[0] as f32 / size[1] as f32;
        let near = NEAR_PLANE;
        let far = 100.0f32;
        let tan = 0.9f32;
        let raw_from_d = |d: f32| (near * far / d - near) / (far - near);
        let mut color = Vec::new();
        let mut depth = Vec::with_capacity((size[0] * size[1]) as usize);
        for y in 0..size[1] {
            for x in 0..size[0] {
                let uv_y = (y as f32 + 0.5) / size[1] as f32;
                let ndc_y = 1.0 - 2.0 * uv_y;
                let dir_y = ndc_y * tan;
                if dir_y < -1e-3 {
                    let t = -1.0 / dir_y;
                    // Reversed-Z linearization yields view-space -z, which is t
                    // because the unnormalized ray direction has z = -1.
                    let d = t;
                    let occluder = (6..12).contains(&x) && (20..34).contains(&y);
                    depth.push(raw_from_d(if occluder { 1.1 } else { d }));
                    color.extend_from_slice(if occluder {
                        &[130, 130, 134, 255]
                    } else {
                        &[105, 105, 110, 255]
                    });
                } else {
                    depth.push(0.0);
                    color.extend_from_slice(&[200, 215, 235, 255]);
                }
            }
        }
        let base_view = EffectsView {
            inv_view: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
            prev_view_proj: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
            prev_view: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
            cam_delta: [0.0; 3],
            tan_half_fov: tan,
            aspect,
            far,
            sun_dir: [0.2, 1.0, 0.1],
            reflections: false,
            ao: false,
            debug: 0,
        };
        let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
        let baseline = run_chain(&device, &queue, size, &color, &depth, &base_view);
        let ssr = run_chain(
            &device,
            &queue,
            size,
            &color,
            &depth,
            &EffectsView {
                reflections: true,
                ..base_view
            },
        );
        let ao = run_chain(
            &device,
            &queue,
            size,
            &color,
            &depth,
            &EffectsView {
                ao: true,
                ..base_view
            },
        );
        // Debug views 1..4 and the temporal resolve must all pass validation.
        let mut debug_frames = Vec::new();
        for mode in 1..=4u8 {
            let px = run_chain(
                &device,
                &queue,
                size,
                &color,
                &depth,
                &EffectsView {
                    reflections: true,
                    ao: true,
                    debug: mode,
                    ..base_view
                },
            );
            assert_eq!(px.len(), color.len(), "debug {mode} output size");
            debug_frames.push(px);
        }
        let error = pollster::block_on(scope.pop());
        assert!(error.is_none(), "effects validation error: {error:?}");
        let luma = |pixels: &[u8], x: u32, y: u32| -> f32 {
            let i = ((y * size[0] + x) * 4) as usize;
            (pixels[i] as f32 + pixels[i + 1] as f32 + pixels[i + 2] as f32) / 3.0
        };
        let mean = |pixels: &[u8], x0: u32, x1: u32, y0: u32, y1: u32| -> f32 {
            let mut sum = 0.0;
            let mut n = 0.0;
            for y in y0..y1 {
                for x in x0..x1 {
                    sum += luma(pixels, x, y);
                    n += 1.0;
                }
            }
            sum / n
        };
        let base_floor = mean(&baseline, 15, 26, 24, 33);
        let base_far = mean(&baseline, 45, 58, 24, 33);
        let ssr_floor = mean(&ssr, 15, 26, 24, 33);
        let ao_near = mean(&ao, 13, 18, 24, 33);
        let base_near = mean(&baseline, 13, 18, 24, 33);
        let ao_far = mean(&ao, 45, 58, 24, 33);
        println!(
            "base_floor={base_floor:.1} base_far={base_far:.1} ssr_floor={ssr_floor:.1} \
             ao_near={ao_near:.1} base_near={base_near:.1} ao_far={ao_far:.1}"
        );
        // SSR adds the bright sky reflection to the floor. v21 lowers F0 to
        // physical values and gates rough/natural surfaces, so a plain neutral
        // floor (material mask ~0.5) gets a modest but clearly visible lift
        // (ice/water with mask ~1 reflect much more strongly).
        assert!(
            ssr_floor > base_floor * 1.15,
            "SSR did not brighten the floor: {ssr_floor} vs {base_floor}"
        );
        // Each debug view produces a distinct image (not the composed frame).
        for (i, px) in debug_frames.iter().enumerate() {
            assert_ne!(px, &baseline, "debug view {} matched baseline", i + 1);
        }
        // With effects off the frame is unchanged.
        let off = run_chain(&device, &queue, size, &color, &depth, &EffectsView::off());
        assert_eq!(baseline, off, "effects off changed the frame");
        // AO darkens the floor next to the occluder, not the far floor.
        assert!(
            ao_near < base_near * 0.97,
            "AO did not darken near the occluder: {ao_near} vs {base_near}"
        );
        assert!(
            (ao_far - base_far).abs() < base_far * 0.03,
            "AO changed the far floor: {ao_far} vs {base_far}"
        );
    }

    fn write_png(path: &str, size: [u32; 2], rgba: &[u8]) {
        let file = std::fs::File::create(path).unwrap();
        let mut encoder = png::Encoder::new(std::io::BufWriter::new(file), size[0], size[1]);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(rgba).unwrap();
    }

    /// Synthetic flat-ice scene with a sky gradient and mountain silhouettes
    /// on the horizon. Checks that the SSR reflection on the floor is a smooth
    /// gradient (no horizontal strips) and shows real sky colour.
    #[test]
    fn ssr_sky_reflection_is_smooth_on_flat_ice() {
        let Some((device, queue)) = test_device() else {
            return;
        };
        let size = [96u32, 54];
        let aspect = size[0] as f32 / size[1] as f32;
        let near = NEAR_PLANE;
        let far = 128.0f32;
        let tan = 0.85f32;
        let raw_from_d = |d: f32| (near * far / d - near) / (far - near);
        let mut color = Vec::new();
        let mut depth = Vec::with_capacity((size[0] * size[1]) as usize);
        for y in 0..size[1] {
            for x in 0..size[0] {
                let uv_y = (y as f32 + 0.5) / size[1] as f32;
                let ndc_y = 1.0 - 2.0 * uv_y;
                let dir_y = ndc_y * tan;
                let xf = x as f32 + 0.5;
                let m1 = xf >= 18.0
                    && xf < 44.0
                    && (y as f32 + 0.5) >= 27.0 - 13.0 * (1.0 - (xf - 31.0).abs() / 13.0);
                let m2 = xf >= 58.0
                    && xf < 86.0
                    && (y as f32 + 0.5) >= 27.0 - 10.0 * (1.0 - (xf - 72.0).abs() / 14.0);
                if dir_y > 1e-3 && (m1 || m2) {
                    depth.push(raw_from_d(30.0));
                    color.extend_from_slice(&[72, 88, 108, 255]);
                } else if dir_y > 1e-3 {
                    depth.push(0.0);
                    let sky = (uv_y / 0.5).clamp(0.0, 1.0);
                    color.extend_from_slice(&[
                        (60.0 + 130.0 * sky) as u8,
                        (110.0 + 100.0 * sky) as u8,
                        (190.0 + 40.0 * sky) as u8,
                        255,
                    ]);
                } else {
                    let t = -1.0 / dir_y.min(-1e-4);
                    depth.push(raw_from_d(t));
                    color.extend_from_slice(&[190, 208, 224, 255]);
                }
            }
        }
        let base_view = EffectsView {
            inv_view: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
            prev_view_proj: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
            prev_view: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
            cam_delta: [0.0; 3],
            tan_half_fov: tan,
            aspect,
            far,
            sun_dir: [0.25, 0.9, 0.2],
            reflections: true,
            ao: false,
            debug: 1,
        };
        let ssr = run_chain(&device, &queue, size, &color, &depth, &base_view);
        let luma = |x: u32, y: u32| -> f32 {
            let i = ((y * size[0] + x) * 4) as usize;
            (ssr[i] as f32 + ssr[i + 1] as f32 + ssr[i + 2] as f32) / 3.0
        };
        // Floor region below the horizon, away from the screen edges. A
        // clean reflection varies smoothly along y (distance/Fresnel) and
        // may contain real mountain silhouettes along x, but must not have
        // repeated horizontal strips (large row-to-row mean jumps).
        let (x0, x1, y0, y1) = (12u32, 84u32, 32u32, 48u32);
        let mut rows = Vec::new();
        let mut h_diff = 0.0f32;
        let mut h_n = 0.0f32;
        for y in y0..y1 {
            let mut sum = 0.0;
            for x in x0..x1 {
                sum += luma(x, y);
                if x + 1 < x1 {
                    h_diff += (luma(x + 1, y) - luma(x, y)).abs();
                    h_n += 1.0;
                }
            }
            rows.push(sum / (x1 - x0) as f32);
        }
        let max_step = rows
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .fold(0.0f32, f32::max);
        let row_mean = rows.iter().sum::<f32>() / rows.len() as f32;
        println!(
            "ice ssr: row_mean={row_mean:.2} max_row_step={max_step:.2} avg_h_diff={:.2} rows={rows:?}",
            h_diff / h_n
        );
        assert!(row_mean > 4.0, "ice SSR is empty: {row_mean}");
        assert!(
            max_step < 8.0,
            "ice SSR has horizontal strips: max row step {max_step}"
        );
        assert!(
            h_diff / h_n < 6.0,
            "ice SSR has noisy horizontal bands: {:.2}",
            h_diff / h_n
        );
        // Flat ice normal (debug 2) must be uniform up-facing, not speckled.
        let normals = run_chain(
            &device,
            &queue,
            size,
            &color,
            &depth,
            &EffectsView {
                debug: 2,
                ..base_view
            },
        );
        let nluma = |x: u32, y: u32| -> f32 {
            let i = ((y * size[0] + x) * 4) as usize;
            (normals[i] as f32 + normals[i + 1] as f32 + normals[i + 2] as f32) / 3.0
        };
        let mut n_diff = 0.0f32;
        let mut n_cnt = 0.0f32;
        for y in y0..y1 {
            for x in x0..x1 - 1 {
                n_diff += (nluma(x + 1, y) - nluma(x, y)).abs();
                n_cnt += 1.0;
            }
        }
        println!(
            "ice normals floor avg horizontal diff: {:.2}",
            n_diff / n_cnt
        );
        assert!(
            n_diff / n_cnt < 4.0,
            "flat ice normals are speckled: horizontal diff {:.2}",
            n_diff / n_cnt
        );
    }

    /// Writes /tmp/opencode/v21-preview-{base,ssr,ao,both,debug-normals,debug-mask,debug-sky}.png
    /// for a visual check of the synthetic ice/horizon scene (not part of the default test run).
    #[test]
    #[ignore]
    fn write_effect_preview_pngs() {
        let Some((device, queue)) = test_device() else {
            return;
        };
        let size = [160u32, 90];
        let aspect = size[0] as f32 / size[1] as f32;
        let near = NEAR_PLANE;
        let far = 128.0f32;
        let tan = 0.85f32;
        let raw_from_d = |d: f32| (near * far / d - near) / (far - near);
        let mut color = Vec::new();
        let mut depth = Vec::with_capacity((size[0] * size[1]) as usize);
        for y in 0..size[1] {
            for x in 0..size[0] {
                let uv_y = (y as f32 + 0.5) / size[1] as f32;
                let ndc_y = 1.0 - 2.0 * uv_y;
                let dir_y = ndc_y * tan;
                let xf = x as f32 + 0.5;
                let yf = y as f32 + 0.5;
                // Two mountain silhouettes rising from the horizon (y = 45).
                let m1 =
                    xf >= 18.0 && xf < 56.0 && yf >= 45.0 - 20.0 * (1.0 - (xf - 37.0).abs() / 19.0);
                let m2 = xf >= 96.0
                    && xf < 132.0
                    && yf >= 45.0 - 24.0 * (1.0 - (xf - 114.0).abs() / 18.0);
                if dir_y > 1e-3 && (m1 || m2) {
                    depth.push(raw_from_d(30.0));
                    color.extend_from_slice(&[72, 88, 108, 255]);
                } else if dir_y > 1e-3 {
                    depth.push(0.0);
                    let sky = (uv_y / 0.5).clamp(0.0, 1.0);
                    let sx = xf - 126.0;
                    let sy = yf - 11.0;
                    let sun_d = (sx * sx + sy * sy).sqrt();
                    let glow = (1.0 - sun_d / 10.0).clamp(0.0, 1.0);
                    let disk = if sun_d < 2.2 { 1.0 } else { 0.0 };
                    color.extend_from_slice(&[
                        (60.0 + 130.0 * sky + 40.0 * glow + 50.0 * disk).min(255.0) as u8,
                        (110.0 + 100.0 * sky + 35.0 * glow + 40.0 * disk).min(255.0) as u8,
                        (190.0 + 40.0 * sky + 10.0 * glow).min(255.0) as u8,
                        255,
                    ]);
                } else {
                    let t = -1.0 / dir_y.min(-1e-4);
                    depth.push(raw_from_d(t));
                    // Flat, smooth ice floor (no texture: strips would be the
                    // reflection/sky fallback, not the floor texture).
                    color.extend_from_slice(&[190, 208, 224, 255]);
                }
            }
        }
        let base = EffectsView {
            inv_view: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
            prev_view_proj: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
            prev_view: [
                [1.0, 0.0, 0.0, 0.0],
                [0.0, 1.0, 0.0, 0.0],
                [0.0, 0.0, 1.0, 0.0],
                [0.0, 0.0, 0.0, 1.0],
            ],
            cam_delta: [0.0; 3],
            tan_half_fov: tan,
            aspect,
            far,
            sun_dir: [0.25, 0.9, 0.2],
            reflections: false,
            ao: false,
            debug: 0,
        };
        let base_px = run_chain(&device, &queue, size, &color, &depth, &base);
        let ssr_px = run_chain(
            &device,
            &queue,
            size,
            &color,
            &depth,
            &EffectsView {
                reflections: true,
                ..base
            },
        );
        let ao_px = run_chain(
            &device,
            &queue,
            size,
            &color,
            &depth,
            &EffectsView { ao: true, ..base },
        );
        let both_px = run_chain(
            &device,
            &queue,
            size,
            &color,
            &depth,
            &EffectsView {
                reflections: true,
                ao: true,
                ..base
            },
        );
        let normals_px = run_chain(
            &device,
            &queue,
            size,
            &color,
            &depth,
            &EffectsView {
                reflections: true,
                ao: true,
                debug: 2,
                ..base
            },
        );
        let mask_px = run_chain(
            &device,
            &queue,
            size,
            &color,
            &depth,
            &EffectsView {
                reflections: true,
                ao: true,
                debug: 4,
                ..base
            },
        );
        let sky_px = run_chain(
            &device,
            &queue,
            size,
            &color,
            &depth,
            &EffectsView {
                reflections: true,
                ao: true,
                debug: 5,
                ..base
            },
        );
        for (name, px) in [
            ("base", &base_px),
            ("ssr", &ssr_px),
            ("ao", &ao_px),
            ("both", &both_px),
            ("debug-normals", &normals_px),
            ("debug-mask", &mask_px),
            ("debug-sky", &sky_px),
        ] {
            write_png(&format!("/tmp/opencode/v21-preview-{name}.png"), size, px);
        }
    }

    /// Regression test for the Android RMX3853 crash: a swapchain frame texture
    /// has RENDER_ATTACHMENT | COPY_SRC but no TEXTURE_BINDING, so M3 post
    /// cannot sample it. FrameTarget's target must allow both the render
    /// attachment and the texture-binding usage the decode pass needs.
    #[test]
    fn frame_target_is_sampleable_by_post() {
        let Some((device, queue)) = test_device() else {
            return;
        };
        let size = [16u32, 8];
        let format = wgpu::TextureFormat::Rgba8Unorm;
        let mut frame = FrameTarget::default();
        let texture = frame.target(&device, size, format);
        assert!(texture
            .usage()
            .contains(wgpu::TextureUsages::TEXTURE_BINDING));
        assert!(texture
            .usage()
            .contains(wgpu::TextureUsages::RENDER_ATTACHMENT));
        assert!(texture.usage().contains(wgpu::TextureUsages::COPY_SRC));
        assert_eq!([texture.width(), texture.height()], size);
        let view = texture.create_view(&Default::default());
        let mut post = M3Post::new(&device, &queue, format);
        let (depth, depth_view) = test_depth(&device, &queue, size, &[0.0f32; 16 * 8]);
        let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
        let mut encoder = device.create_command_encoder(&Default::default());
        post.snapshot_depth(&device, &mut encoder, &depth_view, size);
        post.apply(
            &device,
            &queue,
            &mut encoder,
            &view,
            &view,
            size,
            &EffectsView::off(),
        );
        queue.submit([encoder.finish()]);
        let _ = depth;
        let _ = device.poll(wgpu::PollType::Wait {
            submission_index: None,
            timeout: None,
        });
        let error = pollster::block_on(scope.pop());
        assert!(
            error.is_none(),
            "M3 post rejected its frame target: {error:?}"
        );

        // A swapchain-like texture without TEXTURE_BINDING is what crashed on
        // device; sampling it must be a validation error (so silently accepting
        // it would hide the cause).
        let bare = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("swapchain-like"),
            size: wgpu::Extent3d {
                width: size[0],
                height: size[1],
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let bare_view = bare.create_view(&Default::default());
        let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
        let mut post = M3Post::new(&device, &queue, format);
        let mut encoder = device.create_command_encoder(&Default::default());
        post.apply(
            &device,
            &queue,
            &mut encoder,
            &bare_view,
            &bare_view,
            size,
            &EffectsView::off(),
        );
        drop(encoder);
        let error = pollster::block_on(scope.pop());
        assert!(
            error.is_some(),
            "sampling a non-TEXTURE_BINDING target must fail"
        );
    }

    /// Host GPU cost of the chain per resolution (timestamp queries), to size
    /// the Adreno budget. Run with `--ignored --nocapture`.
    #[test]
    #[ignore]
    fn post_chain_gpu_cost_benchmark() {
        let instance =
            wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle().with_env());
        let Ok(adapter) = pollster::block_on(instance.request_adapter(&Default::default())) else {
            return;
        };
        let wanted = adapter.features()
            & (wgpu::Features::TIMESTAMP_QUERY | wgpu::Features::TIMESTAMP_QUERY_INSIDE_ENCODERS);
        let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor {
            required_features: wanted,
            ..Default::default()
        }))
        .unwrap();
        let timed = wanted.contains(wgpu::Features::TIMESTAMP_QUERY)
            && wanted.contains(wgpu::Features::TIMESTAMP_QUERY_INSIDE_ENCODERS);
        let queries = timed.then(|| {
            device.create_query_set(&wgpu::QuerySetDescriptor {
                label: Some("m3 bench"),
                ty: wgpu::QueryType::Timestamp,
                count: 2,
            })
        });
        let resolve = timed.then(|| {
            device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("m3 bench resolve"),
                size: 16,
                usage: wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC,
                mapped_at_creation: false,
            })
        });
        let readback = timed.then(|| {
            device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("m3 bench readback"),
                size: 16,
                usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            })
        });
        for (w, h) in [(320u32, 180u32), (1280, 720)] {
            let mk = |label, usage| {
                device.create_texture(&wgpu::TextureDescriptor {
                    label: Some(label),
                    size: wgpu::Extent3d {
                        width: w,
                        height: h,
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: wgpu::TextureFormat::Rgba8Unorm,
                    usage,
                    view_formats: &[],
                })
            };
            let src = mk(
                "m3 bench source",
                wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            );
            let dst = mk(
                "m3 bench target",
                wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            );
            let pixels: Vec<u8> = (0..w * h)
                .flat_map(|i| {
                    let x = (i % w) as u8;
                    [x.wrapping_mul(3), x.wrapping_mul(5), 128, 255]
                })
                .collect();
            queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: &src,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                &pixels,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(w * 4),
                    rows_per_image: Some(h),
                },
                wgpu::Extent3d {
                    width: w,
                    height: h,
                    depth_or_array_layers: 1,
                },
            );
            let src_view = src.create_view(&Default::default());
            let dst_view = dst.create_view(&Default::default());
            let size = [w, h];
            let depth_raw: Vec<f32> = (0..w * h)
                .map(|i| {
                    let y = i / w;
                    if y * 2 > h {
                        0.02
                    } else {
                        0.0
                    }
                })
                .collect();
            let (depth_tex, depth_view) = test_depth(&device, &queue, size, &depth_raw);
            let base_view = EffectsView {
                inv_view: [
                    [1.0, 0.0, 0.0, 0.0],
                    [0.0, 1.0, 0.0, 0.0],
                    [0.0, 0.0, 1.0, 0.0],
                    [0.0, 0.0, 0.0, 1.0],
                ],
                prev_view_proj: [
                    [1.0, 0.0, 0.0, 0.0],
                    [0.0, 1.0, 0.0, 0.0],
                    [0.0, 0.0, 1.0, 0.0],
                    [0.0, 0.0, 0.0, 1.0],
                ],
                prev_view: [
                    [1.0, 0.0, 0.0, 0.0],
                    [0.0, 1.0, 0.0, 0.0],
                    [0.0, 0.0, 1.0, 0.0],
                    [0.0, 0.0, 0.0, 1.0],
                ],
                cam_delta: [0.0; 3],
                tan_half_fov: 0.9,
                aspect: w as f32 / h as f32,
                far: 512.0,
                sun_dir: [0.2, 1.0, 0.1],
                reflections: false,
                ao: false,
                debug: 0,
            };
            for (label, reflections, ao) in
                [("post only", false, false), ("post+ssr+ao", true, true)]
            {
                let fx_view = EffectsView {
                    reflections,
                    ao,
                    ..base_view
                };
                let mut post = M3Post::new(&device, &queue, wgpu::TextureFormat::Rgba8Unorm);
                let mut samples = Vec::new();
                for frame in 0..12 {
                    let started = std::time::Instant::now();
                    let mut encoder = device.create_command_encoder(&Default::default());
                    if let (Some(q), Some(r)) = (&queries, &resolve) {
                        encoder.write_timestamp(q, 0);
                        post.snapshot_depth(&device, &mut encoder, &depth_view, size);
                        post.apply(
                            &device,
                            &queue,
                            &mut encoder,
                            &src_view,
                            &dst_view,
                            size,
                            &fx_view,
                        );
                        encoder.write_timestamp(q, 1);
                        encoder.resolve_query_set(q, 0..2, r, 0);
                        encoder.copy_buffer_to_buffer(r, 0, readback.as_ref().unwrap(), 0, 16);
                    } else {
                        post.snapshot_depth(&device, &mut encoder, &depth_view, size);
                        post.apply(
                            &device,
                            &queue,
                            &mut encoder,
                            &src_view,
                            &dst_view,
                            size,
                            &fx_view,
                        );
                    }
                    queue.submit([encoder.finish()]);
                    let _ = device.poll(wgpu::PollType::Wait {
                        submission_index: None,
                        timeout: None,
                    });
                    let wall_ms = started.elapsed().as_secs_f64() * 1000.0;
                    if frame >= 2 {
                        if let Some(buf) = &readback {
                            let slice = buf.slice(..);
                            let (tx, rx) = std::sync::mpsc::channel();
                            slice.map_async(wgpu::MapMode::Read, move |r| {
                                let _ = tx.send(r);
                            });
                            let _ = device.poll(wgpu::PollType::Wait {
                                submission_index: None,
                                timeout: None,
                            });
                            rx.recv().unwrap().unwrap();
                            let range = slice.get_mapped_range().unwrap();
                            let ts: [u64; 2] =
                                bytemuck::cast_slice(&range)[..2].try_into().unwrap();
                            drop(range);
                            buf.unmap();
                            let period_ns = f64::from(queue.get_timestamp_period());
                            samples.push((ts[1].saturating_sub(ts[0]) as f64 * period_ns) / 1e6);
                        } else {
                            samples.push(wall_ms);
                        }
                    }
                }
                let _ = &depth_tex;
                let min = samples.iter().cloned().fold(f64::INFINITY, f64::min);
                let avg = samples.iter().sum::<f64>() / samples.len() as f64;
                println!(
                    "M3 {label} {w}x{h}: {} min={min:.3} ms avg={avg:.3} ms",
                    if timed {
                        "GPU timestamp"
                    } else {
                        "submit+wait"
                    }
                );
            }
        }
    }
}
