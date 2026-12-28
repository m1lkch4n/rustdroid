//! Horizon's own in-game menu: the RUSTDROID replacement for the upstream
//! MCPE floating "..." button and the Horizon Control Hub.
//!
//! The upstream menu stays in the tree behind [`enabled`] so a build can still
//! reach it with `HORIZON_LAUNCHER_UI=upstream`. In our path only this module
//! draws the menu and only it receives the menu touches.
//!
//! Visual language (v15): the menu sits over a full-screen animated 2.5D
//! shader scene (`fs_scene` in `hud.wgsl`, ported from the launcher's
//! LiquidScene): graphite backdrop with warm/cool glow, drafting platform,
//! dashed orbits with comets, the embossed Rust gear ring + static orange R,
//! orbiting micro-voxels, embers, tooth sparks, scanlines and grain. A dark
//! local panel (94% `SURFACE`) keeps text readable while the scene stays vivid
//! in the free right zone. Buttons follow RUSTDROID (dark flat plates, 1px
//! hairlines, 45-degree cuts, solid orange active state with dark ink);
//! toggles and sliders keep the praised gray Bedrock/MCPE look. The alpha
//! helper, switch track/thumb proportions and plate/state vocabulary follow
//! Starling's MIT revision `97dd365`:
//!
//!   Adapted from starling-client/starling @ 97dd36553a67cbd7af3038603464f7725b9efaa0
//!   (`android_control_theme.rs`: `color::with_alpha`, `m3_switch`,
//!   `rounded`/`border`/`goy_box`; `options_ui_draw.rs`: button usage), MIT License.
//!   Copyright (c) 2026 Ludovic Marie and the Horizon contributors.
//!   Changes: toggles/sliders reimplemented as gray Bedrock-style controls,
//!   buttons as RUSTDROID cut plates; launcher v14 motion + 2.5D scene.
//!
//! Rust gear/R artwork: CC-BY 4.0 rust-lang/rust-artwork, see
//! `THIRD_PARTY_NOTICES.md`; Rust and the Rust logo are trademarks of the Rust
//! Foundation, used in this non-commercial fork without endorsement.

use crate::{
    hud::{Blend, HudAtlas, HudBatch, RUST_GEAR_SPRITE, RUST_R_SPRITE},
    touch::{ControlStyle, CustomButton, JoystickMoveArea, Mode, Settings},
    touch_ui::InGameMenuAction,
    ui_theme::{Face, Ui, motion},
};
use std::time::Instant;
use winit::event::TouchPhase;

// ---------------------------------------------------------------------------
// Palette (No-Box HUD / Tactical Telemetry substrate)
// ---------------------------------------------------------------------------

const fn col(r: u8, g: u8, b: u8, a: u8) -> u32 {
    (a as u32) << 24 | (b as u32) << 16 | (g as u32) << 8 | r as u32
}

pub const BG: u32 = col(8, 9, 12, 255);
pub const SURFACE: u32 = col(14, 17, 22, 255);
pub const SURFACE_2: u32 = col(20, 23, 31, 255);
pub const SURFACE_3: u32 = col(25, 29, 38, 255);
pub const LINE: u32 = col(38, 42, 51, 255);
pub const LINE_STRONG: u32 = col(52, 57, 70, 255);
pub const TEXT: u32 = col(243, 241, 234, 255);
pub const MUTED: u32 = col(154, 160, 170, 255);
pub const ACCENT: u32 = col(255, 91, 31, 255);
pub const ACCENT_HOT: u32 = col(255, 122, 69, 255);
pub const ON_ACCENT: u32 = col(11, 6, 3, 255);
pub const FOCUS: u32 = col(255, 209, 102, 255);
pub const DANGER: u32 = col(255, 68, 56, 255);
pub const SCRIM: u32 = col(8, 9, 12, 214);

// Gray Bedrock/MCPE-style control palette (adapted from Starling @ 97dd365
// surface/edge helpers, recoloured to RUSTDROID graphite; no orange fills).
pub const CTRL_BG: u32 = col(43, 46, 53, 255);
pub const CTRL_HOVER: u32 = col(55, 59, 68, 255);
pub const CTRL_PRESSED: u32 = col(33, 36, 42, 255);
pub const CTRL_EDGE: u32 = col(84, 90, 102, 255);
pub const CTRL_EDGE_SOFT: u32 = col(62, 67, 78, 255);
pub const CTRL_ACTIVE: u32 = col(72, 77, 88, 255);
pub const CTRL_TRACK: u32 = col(35, 38, 44, 255);
pub const CTRL_THUMB: u32 = col(200, 204, 212, 255);
// RUSTDROID button language (segments + action buttons): dark flat surfaces,
// 1px hairlines, 45-degree cut corners, solid orange active state with dark ink.
pub const BTN_BG: u32 = col(20, 23, 31, 255); // #14171F
pub const BTN_HOVER: u32 = col(28, 33, 44, 255); // #1C212C
pub const BTN_PRESSED: u32 = col(9, 11, 15, 255); // #090B0F
pub const BTN_EDGE: u32 = col(52, 57, 70, 255); // #343946
pub const BTN_EDGE_SOFT: u32 = col(38, 42, 51, 255); // #262A33
pub const BTN_TEXT: u32 = col(232, 230, 224, 255); // #E8E6E0
pub const NAV_TEXT: u32 = col(196, 200, 208, 255); // #C4C8D0
const BTN_CUT: f32 = 8.0;
const PANEL_ALPHA: f32 = 0.94;

// In-game 2.5D scene look (prototype LiquidScene + RUSTDROID palette).
const SCENE_SCALE: f32 = 0.90;
const GEAR_SPIN: f32 = 0.20; // rad/s (prototype PLAY)

// Motion timings (seconds) and constants (mirror the v14 launcher timings).
const OPEN_SECS: f32 = 0.40;
const CLOSE_SECS: f32 = 0.30;
const STAGGER_SECS: f32 = 0.035;
const STAGGER_DELAY: f32 = 0.05;
const ROW_REVEAL_SECS: f32 = 0.36;
/// Android-style touch slop (dp): a press only clicks when the finger stays
/// within this radius; beyond it the gesture is a scroll or a slider drag.
const TOUCH_SLOP: f32 = 10.0;
/// Pixels (dp) scrolled per mouse-wheel line.
const WHEEL_STEP: f32 = 64.0;
const PRESS_SCALE: f32 = 0.97;
const RELEASE_SECS: f32 = 0.45;
const INDICATOR_STIFFNESS: f32 = 140.0;
/// ζ = 0.55 => c = 2 ζ sqrt(k).
const INDICATOR_DAMPING: f32 = 13.02;
const GEAR_SPEED: f32 = GEAR_SPIN; // rad/s
const GEAR_REST_ANGLE: f32 = 0.45;
const PTR_STIFFNESS: f32 = 24.0;
/// ζ = 0.85 => c = 2 ζ sqrt(k).
const PTR_DAMPING: f32 = 8.33;
const NO_KEY: u32 = u32::MAX;
const FLOAT_KEY: u32 = 0;
const NAV_KEY_BASE: u32 = 100;
const ROW_KEY_BASE: u32 = 1_000;
const SEG_KEY_BASE: u32 = 10_000;

/// Motion is disabled by system reduced-motion or the in-game "GAME ANIMATIONS"
/// switch (the host mirrors both into `ui_theme::motion`).
#[inline]
fn animations_disabled() -> bool {
    motion::reduced_motion() || motion::game_animations_disabled()
}

/// Launcher `power3.out` (0.36–0.46 s). `reduced_motion` -> snap.
fn ease_out_power3(t: f32) -> f32 {
    let x = t.clamp(0.0, 1.0);
    1.0 - (1.0 - x).powi(3)
}

/// Launcher `expo.out` (opening/closing panel and row reveal).
fn ease_out_expo(t: f32) -> f32 {
    let x = t.clamp(0.0, 1.0);
    if x >= 1.0 {
        1.0
    } else {
        1.0 - 2.0f32.powf(-10.0 * x)
    }
}

/// CSS-like `elastic.out` for press-release rebound (overshoots, then settles).
fn ease_out_elastic(t: f32) -> f32 {
    let x = t.clamp(0.0, 1.0);
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    let period = 0.3;
    let s = period / 4.0;
    (2.0f32).powf(-10.0 * x) * ((x - s) * std::f32::consts::TAU / period).sin() + 1.0
}

/// Semi-implicit Hooke spring with fixed 1/120 s substeps; returns early on
/// reduced motion by snapping (the caller checks that).
fn spring_step(pos: &mut f32, vel: &mut f32, target: f32, stiffness: f32, damping: f32, dt: f32) {
    let mut remaining = dt.clamp(0.0, 0.1);
    let step = 1.0 / 120.0;
    while remaining > 0.0 {
        let h = remaining.min(step);
        let force = (target - *pos) * stiffness - *vel * damping;
        *vel += force * h;
        *pos += *vel * h;
        remaining -= h;
    }
    if (*pos - target).abs() < 0.0005 && vel.abs() < 0.002 {
        *pos = target;
        *vel = 0.0;
    }
}

/// Alpha-scaled HUD colour (adapted from Starling `color::with_alpha`).
fn with_alpha(c: u32, alpha: f32) -> u32 {
    let base = (c >> 24) as f32;
    (c & 0x00ff_ffff) | ((base * alpha.clamp(0.0, 1.0)).round() as u32) << 24
}

/// Scale `r` about its centre (press squash, no layout shift).
fn scale_rect(r: [f32; 4], s: f32) -> [f32; 4] {
    if (s - 1.0).abs() < 0.0005 {
        return r;
    }
    let cx = r[0] + r[2] * 0.5;
    let cy = r[1] + r[3] * 0.5;
    [cx - r[2] * s * 0.5, cy - r[3] * s * 0.5, r[2] * s, r[3] * s]
}

fn shift_layout(mut lay: Layout, dy: f32) -> Layout {
    for r in [
        &mut lay.panel,
        &mut lay.header,
        &mut lay.nav,
        &mut lay.content,
        &mut lay.footer,
    ] {
        r[1] += dy;
    }
    lay
}

/// Per-frame animation state driven purely by HUD dt (no threads).
#[derive(Clone, Copy)]
struct AnimState {
    last: Option<Instant>,
    was_open: bool,
    /// Linear 0..1 opening/closing progress; eased for drawing.
    open_raw: f32,
    time: f32,
    gear_angle: f32,
    gear_vel: f32,
    tab: Tab,
    tab_elapsed: f32,
    nav_pos: f32,
    nav_vel: f32,
    nav_pulse_index: usize,
    nav_pulse_t: f32,
    scroll_vis: f32,
    press_key: u32,
    press_held: bool,
    press_t: f32,
    /// Scene pointer parallax (spring-smoothed, -1..1) and touch pulse.
    ptr_x: f32,
    ptr_y: f32,
    ptr_vx: f32,
    ptr_vy: f32,
    ptr_tx: f32,
    ptr_ty: f32,
    pulse: f32,
    /// Last content viewport height and scroll range (for wheel/key page scroll).
    view_h: f32,
    scroll_max: f32,
}

impl Default for AnimState {
    fn default() -> Self {
        Self {
            last: None,
            was_open: false,
            open_raw: 0.0,
            time: 0.0,
            gear_angle: GEAR_REST_ANGLE,
            gear_vel: 0.0,
            tab: Tab::Controls,
            tab_elapsed: 99.0,
            nav_pos: 1.0,
            nav_vel: 0.0,
            nav_pulse_index: usize::MAX,
            nav_pulse_t: 99.0,
            scroll_vis: 0.0,
            press_key: NO_KEY,
            press_held: false,
            press_t: 0.0,
            ptr_x: 0.0,
            ptr_y: 0.0,
            ptr_vx: 0.0,
            ptr_vy: 0.0,
            ptr_tx: 0.0,
            ptr_ty: 0.0,
            pulse: 0.0,
            view_h: 0.0,
            scroll_max: 0.0,
        }
    }
}

impl AnimState {
    fn open_visual(&self) -> f32 {
        if self.was_open {
            ease_out_expo(self.open_raw)
        } else {
            ease_out_power3(self.open_raw)
        }
    }

    fn enter_pulse(&mut self) {
        self.pulse = 0.8;
    }

    fn press(&mut self, key: u32) {
        self.press_key = key;
        self.press_held = true;
        self.press_t = 0.0;
    }

    fn release_press(&mut self) {
        if self.press_held {
            self.press_held = false;
            self.press_t = 0.0;
        }
    }

    fn cancel_press(&mut self) {
        self.press_key = NO_KEY;
        self.press_held = false;
        self.press_t = 0.0;
    }

    fn press_scale(&self, key: u32) -> f32 {
        self.press_scale_inner(key, animations_disabled())
    }

    fn press_scale_inner(&self, key: u32, disabled: bool) -> f32 {
        if disabled || key == NO_KEY || self.press_key != key {
            return 1.0;
        }
        if self.press_held {
            return PRESS_SCALE;
        }
        if self.press_t >= RELEASE_SECS {
            return 1.0;
        }
        let t = (self.press_t / RELEASE_SECS).clamp(0.0, 1.0);
        PRESS_SCALE + (1.0 - PRESS_SCALE) * ease_out_elastic(t)
    }

    fn step(&mut self, now: Instant, open: bool, tab: Tab, scroll_target: f32, nav_target: f32) {
        let disabled = animations_disabled();
        self.step_inner(now, open, tab, scroll_target, nav_target, disabled);
    }

    fn step_inner(
        &mut self,
        now: Instant,
        open: bool,
        tab: Tab,
        scroll_target: f32,
        nav_target: f32,
        disabled: bool,
    ) {
        let dt = self
            .last
            .map(|prev| now.duration_since(prev).as_secs_f32().clamp(0.0, 0.05))
            .unwrap_or(if open && !self.was_open {
                1.0 / 60.0
            } else {
                0.0
            });
        self.last = Some(now);
        if self.tab != tab {
            self.tab = tab;
            self.tab_elapsed = if disabled { 99.0 } else { 0.0 };
            self.scroll_vis = scroll_target;
            self.nav_pulse_index = nav_target.round().max(0.0) as usize;
            self.nav_pulse_t = 0.0;
        }
        if open && !self.was_open {
            self.tab_elapsed = if disabled { 99.0 } else { 0.0 };
            self.scroll_vis = scroll_target;
            if disabled {
                self.open_raw = 1.0;
            }
        }
        self.was_open = open;
        if disabled {
            self.open_raw = if open { 1.0 } else { 0.0 };
            self.time = 0.0;
            self.gear_vel = 0.0;
            self.gear_angle = GEAR_REST_ANGLE;
            self.nav_pos = nav_target;
            self.nav_vel = 0.0;
            self.tab_elapsed = 99.0;
            self.scroll_vis = scroll_target;
            self.nav_pulse_t = 99.0;
            self.ptr_x = 0.0;
            self.ptr_y = 0.0;
            self.ptr_vx = 0.0;
            self.ptr_vy = 0.0;
            self.ptr_tx = 0.0;
            self.ptr_ty = 0.0;
            self.pulse = 0.0;
            if !self.press_held {
                self.press_key = NO_KEY;
            }
            return;
        }
        // Scene pointer parallax spring + touch pulse decay.
        spring_step(
            &mut self.ptr_x,
            &mut self.ptr_vx,
            self.ptr_tx,
            PTR_STIFFNESS,
            PTR_DAMPING,
            dt,
        );
        spring_step(
            &mut self.ptr_y,
            &mut self.ptr_vy,
            self.ptr_ty,
            PTR_STIFFNESS,
            PTR_DAMPING,
            dt,
        );
        self.pulse = (self.pulse * (-4.5 * dt).exp()).max(0.0);
        if self.pulse < 0.001 {
            self.pulse = 0.0;
        }
        // Open/close progress (expo.out eased at draw time).
        let target = if open { 1.0 } else { 0.0 };
        let rate = dt / if open { OPEN_SECS } else { CLOSE_SECS };
        if self.open_raw < target {
            self.open_raw = (self.open_raw + rate).min(target);
        } else if self.open_raw > target {
            self.open_raw = (self.open_raw - rate).max(target);
        }
        self.time += dt;
        // Background gear: slow spin with a soft ramp while the menu is open.
        let gear_target = if open && self.open_raw > 0.02 {
            GEAR_SPEED
        } else {
            0.0
        };
        let blend = 1.0 - (-dt * 2.2).exp();
        self.gear_vel += (gear_target - self.gear_vel) * blend;
        if self.gear_vel.abs() < 0.0005 && gear_target == 0.0 {
            self.gear_vel = 0.0;
        }
        self.gear_angle = (self.gear_angle + self.gear_vel * dt).rem_euclid(std::f32::consts::TAU);
        // Content stagger clock.
        self.tab_elapsed += dt;
        // Active nav indicator spring (k 140, ζ 0.55).
        spring_step(
            &mut self.nav_pos,
            &mut self.nav_vel,
            nav_target,
            INDICATOR_STIFFNESS,
            INDICATOR_DAMPING,
            dt,
        );
        if self.nav_pulse_index != usize::MAX {
            self.nav_pulse_t += dt;
            if self.nav_pulse_t > RELEASE_SECS {
                self.nav_pulse_index = usize::MAX;
            }
        }
        // Smooth scrolling (light glide; 1:1 feel while dragging).
        let diff = scroll_target - self.scroll_vis;
        if diff.abs() < 0.03 {
            self.scroll_vis = scroll_target;
        } else {
            self.scroll_vis += diff * (1.0 - (-34.0 * dt).exp());
        }
        // Press-release rebound.
        if self.press_key != NO_KEY && !self.press_held {
            self.press_t += dt;
            if self.press_t >= RELEASE_SECS {
                self.press_key = NO_KEY;
                self.press_t = 0.0;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Feature flag: our UI by default, upstream only on request
// ---------------------------------------------------------------------------

static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();

/// Whether Horizon's No-Box in-game menu replaces the upstream Control Hub.
///
/// On by default (that is what our APK ships). `HORIZON_LAUNCHER_UI=upstream`
/// (or `0`/`off`/`false`) restores the upstream MCPE button and Control Hub for
/// comparison and debugging.
pub fn enabled() -> bool {
    *ENABLED.get_or_init(|| match std::env::var("HORIZON_LAUNCHER_UI") {
        Ok(v) => !matches!(
            v.trim().to_ascii_lowercase().as_str(),
            "0" | "off" | "false" | "upstream" | "legacy"
        ),
        Err(_) => true,
    })
}

// ---------------------------------------------------------------------------
// Persistent menu state (lives in TouchUi)
// ---------------------------------------------------------------------------

/// Live copy of the engine's video options, refreshed by the host before drawing.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VideoState {
    pub fov: f32,
    pub render_distance: i32,
    pub gamma: f32,
    pub view_bobbing: bool,
}

impl Default for VideoState {
    fn default() -> Self {
        Self {
            fov: 70.0,
            render_distance: 12,
            gamma: 0.5,
            view_bobbing: true,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tab {
    Controls,
    Video,
    Exit,
}

/// Content gesture: a press that may become a scroll or a slider drag once it
/// crosses [`TOUCH_SLOP`], a confirmed slider drag, or nothing.
#[derive(Clone, Copy)]
enum Gesture {
    Press {
        id: u64,
        start: [f32; 2],
        scroll0: f32,
        row: Option<usize>,
        slider: Option<Slider>,
        moved: bool,
    },
    Slider {
        id: u64,
        slider: Slider,
    },
}

/// Full-screen placement editor for a custom button (new or existing).
struct PlacementEdit {
    index: usize,
    is_new: bool,
    btn: CustomButton,
    center: [f32; 2],
    size: f32,
    slot_picker: Option<usize>,
    drag: Option<(u64, [f32; 2], [f32; 2])>,
    icon_picker: bool,
    icon_scroll: f32,
    icon_press: Option<(u64, [f32; 2], f32, bool)>,
}

pub struct HorizonMenu {
    pub tab: Tab,
    pub scroll: f32,
    /// Button drag: `(touch id, grab offset, moved)`.
    drag: Option<(u64, [f32; 2], bool)>,
    /// Active content gesture (tap vs scroll vs horizontal slider drag).
    gesture: Option<Gesture>,
    /// Row held under the finger, drawn with the focus hairline.
    pressed: Option<usize>,
    /// Custom-button workshop overlay (CONTROLS -> CUSTOM BUTTONS).
    custom_open: bool,
    custom_scroll: f32,
    /// Key picker: `(custom button index, event slot 0..4)`.
    picker: Option<(usize, usize)>,
    custom_press: Option<(u64, [f32; 2], f32, bool)>,
    picker_press: Option<(u64, [f32; 2], i32)>,
    label_edit: Option<(usize, String)>,
    placement: Option<PlacementEdit>,
    /// Latest engine video options, set by the host each frame.
    pub video: VideoState,
    /// Per-frame motion state (dt-driven from the HUD loop).
    anim: AnimState,
}

impl Default for HorizonMenu {
    fn default() -> Self {
        Self {
            tab: Tab::Controls,
            scroll: 0.0,
            drag: None,
            gesture: None,
            pressed: None,
            custom_open: false,
            custom_scroll: 0.0,
            picker: None,
            custom_press: None,
            picker_press: None,
            label_edit: None,
            placement: None,
            video: VideoState::default(),
            anim: AnimState::default(),
        }
    }
}

impl HorizonMenu {
    /// The floating button is mid-drag: the host must keep feeding touches even
    /// while the menu is closed.
    pub fn is_dragging(&self) -> bool {
        self.drag.is_some()
    }

    /// Scroll the open menu content by `delta` dp (positive scrolls down).
    /// Used by mouse wheel, trackpad and keyboard handlers.
    pub fn scroll_by(&mut self, delta: f32) {
        if !delta.is_finite() || delta == 0.0 {
            return;
        }
        let maxs = self.anim.scroll_max.max(0.0);
        self.scroll = (self.scroll + delta).clamp(0.0, maxs);
        if animations_disabled() {
            self.anim.scroll_vis = self.scroll;
        }
    }

    /// Scroll by `pages` viewport heights (positive = down, e.g. PageDown).
    pub fn scroll_page(&mut self, pages: f32) {
        let step = (self.anim.view_h * 0.85).max(120.0);
        self.scroll_by(pages * step);
    }

    /// Mouse-wheel/trackpad scroll in wheel lines (positive = wheel up).
    pub fn scroll_wheel(&mut self, lines: f32) {
        self.scroll_by(-lines * WHEEL_STEP);
    }

    /// Whether the current tab has content outside the viewport.
    pub fn can_scroll(&self) -> bool {
        self.anim.scroll_max > 0.5
    }

    /// Whether the custom-button LABEL field is being edited through the
    /// host's text-input bridge (platform::show/poll).
    pub fn label_edit_active(&self) -> bool {
        self.label_edit.is_some()
    }

    /// Current label buffer for the host to seed `platform::show`.
    pub fn label_edit_text(&self) -> Option<&str> {
        self.label_edit.as_ref().map(|(_, text)| text.as_str())
    }

    /// Applies an on-screen/hardware keyboard Output to the label buffer and
    /// writes it to `settings.custom_buttons[index].custom_label` (saved live).
    pub fn apply_label_output(
        &mut self,
        out: &crate::osk::Output,
        settings: &mut Settings,
    ) -> bool {
        let Some((idx, mut buf)) = self.label_edit.take() else {
            return false;
        };
        use crate::osk::Output;
        let mut done = false;
        match out {
            Output::Text(txt) => {
                for ch in txt.chars() {
                    if !ch.is_control() && buf.chars().count() < CUSTOM_LABEL_MAX {
                        buf.push(ch);
                    }
                }
            }
            Output::Backspace => {
                buf.pop();
            }
            Output::Enter | Output::Close => {
                done = true;
            }
            Output::Key(code) => match code {
                winit::keyboard::KeyCode::Backspace => {
                    buf.pop();
                }
                winit::keyboard::KeyCode::Enter | winit::keyboard::KeyCode::Escape => {
                    done = true;
                }
                _ => {}
            },
        }
        if !done {
            self.label_edit = Some((idx, buf.clone()));
        }
        if let Some(pl) = self.placement.as_mut() {
            pl.btn.custom_label = buf;
        } else {
            if let Some(btn) = settings.custom_buttons.get_mut(idx) {
                btn.custom_label = buf;
            }
            let _ = settings.save();
        }
        true
    }

    fn on_open(&mut self) {
        self.scroll = 0.0;
        self.gesture = None;
        self.pressed = None;
        self.custom_open = false;
        self.custom_scroll = 0.0;
        self.picker = None;
        self.custom_press = None;
        self.picker_press = None;
        self.label_edit = None;
        self.placement = None;
        self.anim.tab_elapsed = 0.0;
        self.anim.tab = self.tab;
        self.anim.scroll_vis = 0.0;
        self.anim.ptr_tx = 0.0;
        self.anim.ptr_ty = 0.0;
        self.anim.pulse = 1.0;
    }

    pub fn close(&mut self) {
        self.gesture = None;
        self.pressed = None;
        self.custom_open = false;
        self.picker = None;
        self.custom_press = None;
        self.picker_press = None;
        self.label_edit = None;
        self.placement = None;
        self.anim.release_press();
    }

    /// Open the menu from an external entry point (Options > RUSTDROID //
    /// SETTINGS), keeping the current tab and resetting transient state.
    pub fn open(&mut self) {
        self.on_open();
    }
}

/// Open the overlay from a physical in-game button and report the open state.
/// The host keeps its current screen; closing the overlay (RESUME / scrim /
/// Back) only clears `open`, so vanilla Options is still underneath.
pub fn open_from_settings(menu: &mut HorizonMenu, open: &mut bool) {
    *open = true;
    menu.open();
}

fn nav_target_index(tab: Tab) -> f32 {
    match tab {
        Tab::Controls => 1.0,
        Tab::Video => 2.0,
        Tab::Exit => 3.0,
    }
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
struct Layout {
    panel: [f32; 4],
    header: [f32; 4],
    nav: [f32; 4],
    content: [f32; 4],
    footer: [f32; 4],
    compact: bool,
}

fn layout(w: f32, h: f32) -> Layout {
    let m = if w < 560.0 { 8.0 } else { 14.0 };
    let pw = if w >= 700.0 {
        (w * 0.68).min(680.0)
    } else {
        w - 2.0 * m
    };
    let ph = h - 2.0 * m;
    let compact = w < 640.0;
    let header_h = 46.0;
    let footer_h = 20.0;
    let header = [m, m, pw, header_h];
    let (nav, content) = if compact {
        let nav_h = 48.0;
        (
            [m, m + header_h, pw, nav_h],
            [
                m,
                m + header_h + nav_h + 4.0,
                pw,
                ph - header_h - nav_h - 4.0 - footer_h,
            ],
        )
    } else {
        let nav_w = 152.0;
        (
            [m, m + header_h + 6.0, nav_w, ph - header_h - 6.0 - footer_h],
            [
                m + nav_w + 8.0,
                m + header_h + 6.0,
                pw - nav_w - 8.0 - 8.0,
                ph - header_h - 6.0 - footer_h,
            ],
        )
    };
    Layout {
        panel: [m, m, pw, ph],
        header,
        nav,
        content,
        footer: [m, m + ph - footer_h, pw, footer_h],
        compact,
    }
}

fn inside(r: [f32; 4], p: [f32; 2]) -> bool {
    p[0] >= r[0] && p[0] <= r[0] + r[2] && p[1] >= r[1] && p[1] <= r[1] + r[3]
}

fn button_pos(s: &Settings, w: f32, h: f32) -> [f32; 2] {
    let max_x = (w - 52.0).max(4.0);
    let max_y = (h - 52.0).max(4.0);
    [
        (s.floating_menu_pos[0] * w).clamp(4.0, max_x),
        (s.floating_menu_pos[1] * h).clamp(4.0, max_y),
    ]
}

// ---------------------------------------------------------------------------
// Rows and widgets
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
enum Item {
    Section(&'static str),
    Title(&'static str),
    Toggle(Toggle),
    Segment(Segment),
    Slider(Slider),
    Button(Button),
    Note(&'static str),
    /// Opens the custom-button workshop overlay (add/edit/delete combos).
    CustomManage,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Toggle {
    VirtualMouse,
    Gyro,
    InvertY,
    AnalogMove,
    DynamicJoystick,
    LeftHanded,
    SplitControls,
    SprintJoystick,
    SprintButton,
    SprintToggle,
    AutoJump,
    Vibrate,
    ContextualInteract,
    CrosshairGestures,
    AttackLook,
    ZeroLatency,
    GameAnimations,
    InventoryControls,
    OffhandButton,
    ShieldButton,
    ViewBobbing,
    CustomAlways(usize),
}

impl Toggle {
    fn label(self) -> &'static str {
        match self {
            Self::VirtualMouse => "VIRTUAL MOUSE",
            Self::Gyro => "GYROSCOPE AIM",
            Self::InvertY => "INVERT Y AXIS",
            Self::AnalogMove => "ANALOG MOVEMENT",
            Self::DynamicJoystick => "DYNAMIC JOYSTICK",
            Self::LeftHanded => "LEFT-HANDED LAYOUT",
            Self::SplitControls => "SPLIT CONTROLS",
            Self::SprintJoystick => "SPRINT WITH JOYSTICK",
            Self::SprintButton => "SPRINT BUTTON",
            Self::SprintToggle => "SPRINT TOGGLE",
            Self::AutoJump => "AUTO JUMP",
            Self::Vibrate => "HAPTIC FEEDBACK",
            Self::ContextualInteract => "CONTEXTUAL INTERACT",
            Self::CrosshairGestures => "CROSSHAIR GESTURES",
            Self::AttackLook => "ATTACK BUTTON LOOKS",
            Self::ZeroLatency => "ZERO-LATENCY TOUCH",
            Self::GameAnimations => "GAME ANIMATIONS",
            Self::InventoryControls => "INVENTORY CONTROLS",
            Self::OffhandButton => "OFFHAND BUTTON",
            Self::ShieldButton => "SHIELD BUTTON",
            Self::ViewBobbing => "VIEW BOBBING",
            Self::CustomAlways(_) => "ALWAYS VISIBLE",
        }
    }

    fn get(self, s: &Settings, video: &VideoState) -> bool {
        match self {
            Self::VirtualMouse => s.virtual_mouse_enabled,
            Self::Gyro => s.gyroscope,
            Self::InvertY => s.invert_y,
            Self::AnalogMove => s.analog_movement,
            Self::DynamicJoystick => s.dynamic_joystick,
            Self::LeftHanded => s.left_handed,
            Self::SplitControls => s.split_controls,
            Self::SprintJoystick => s.sprint_with_joystick,
            Self::SprintButton => s.sprint_button,
            Self::SprintToggle => s.sprint_toggle,
            Self::AutoJump => s.auto_jump,
            Self::Vibrate => s.vibrate,
            Self::ContextualInteract => s.contextual_interact,
            Self::CrosshairGestures => s.crosshair_gestures,
            Self::AttackLook => s.attack_button_look,
            Self::ZeroLatency => s.zero_latency_touch,
            Self::GameAnimations => !s.disable_game_animations,
            Self::InventoryControls => s.inventory_controls,
            Self::OffhandButton => s.offhand_button,
            Self::ShieldButton => s.shield_button,
            Self::ViewBobbing => video.view_bobbing,
            Self::CustomAlways(i) => s
                .custom_buttons
                .get(i)
                .is_some_and(|b| b.always_visible),
        }
    }

    /// Toggles the host already implements as an `InGameMenuAction` (they have
    /// side effects beyond the settings file).
    fn action(self) -> Option<InGameMenuAction> {
        use InGameMenuAction as A;
        Some(match self {
            Self::VirtualMouse => A::ToggleVirtualMouse,
            Self::Gyro => A::ToggleGyro,
            Self::InvertY => A::ToggleInvertY,
            Self::LeftHanded => A::ToggleLeftHanded,
            Self::SplitControls => A::ToggleSplitTouch,
            Self::SprintToggle => A::ToggleSprintMode,
            Self::AutoJump => A::ToggleAutoJump,
            Self::Vibrate => A::ToggleVibrate,
            Self::GameAnimations => A::ToggleGameAnimations,
            Self::InventoryControls => A::ToggleInventoryControls,
            Self::ViewBobbing => A::ToggleViewBobbing,
            _ => return None,
        })
    }

    /// Plain settings with no host side effect: flip in place, save on change.
    fn apply(self, s: &mut Settings) {
        match self {
            Self::AnalogMove => s.analog_movement = !s.analog_movement,
            Self::DynamicJoystick => s.dynamic_joystick = !s.dynamic_joystick,
            Self::SprintJoystick => s.sprint_with_joystick = !s.sprint_with_joystick,
            Self::SprintButton => s.sprint_button = !s.sprint_button,
            Self::ContextualInteract => s.contextual_interact = !s.contextual_interact,
            Self::CrosshairGestures => s.crosshair_gestures = !s.crosshair_gestures,
            Self::AttackLook => s.attack_button_look = !s.attack_button_look,
            Self::ZeroLatency => s.zero_latency_touch = !s.zero_latency_touch,
            Self::OffhandButton => s.offhand_button = !s.offhand_button,
            Self::ShieldButton => s.shield_button = !s.shield_button,
            Self::CustomAlways(i) => {
                if let Some(b) = s.custom_buttons.get_mut(i) {
                    b.always_visible = !b.always_visible;
                }
            }
            _ => return,
        }
        let _ = s.save();
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Segment {
    Style,
    Mode,
    MoveArea,
}

impl Segment {
    fn label(self) -> &'static str {
        match self {
            Self::Style => "CONTROL SCHEME",
            Self::Mode => "MOVEMENT & AIM",
            Self::MoveArea => "JOYSTICK ACTIVE ZONE",
        }
    }

    fn options(self) -> &'static [&'static str] {
        match self {
            Self::Style => &["MCPE", "GOY"],
            Self::Mode => &["CROSSHAIR", "TAP", "D-PAD"],
            Self::MoveArea => &["MID-L", "RIGHT", "FIXED", "FOLLOW"],
        }
    }

    fn current(self, s: &Settings) -> usize {
        match self {
            Self::Style => match s.control_style {
                ControlStyle::Mcpe => 0,
                ControlStyle::GoyControl => 1,
            },
            Self::Mode => s.mode.index(),
            Self::MoveArea => JoystickMoveArea::ALL
                .iter()
                .position(|m| *m == s.joystick_style.move_area)
                .unwrap_or(0),
        }
    }

    fn apply(self, index: usize, s: &mut Settings) -> Option<InGameMenuAction> {
        match self {
            Self::Style => Some(InGameMenuAction::SetControlStyle(if index == 0 {
                ControlStyle::Mcpe
            } else {
                ControlStyle::GoyControl
            })),
            Self::Mode => {
                if let Some(mode) = Mode::ALL.get(index) {
                    s.mode = *mode;
                    if *mode != Mode::Crosshair {
                        s.split_controls = false;
                    }
                    let _ = s.save();
                }
                None
            }
            Self::MoveArea => {
                if let Some(area) = JoystickMoveArea::ALL.get(index) {
                    s.joystick_style.move_area = *area;
                    let _ = s.save();
                }
                None
            }
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Slider {
    Sensitivity,
    PointerSize,
    MouseSpeed,
    GyroSensitivity,
    ButtonScale,
    CircleSize,
    DynamicAreaX,
    DynamicAreaY,
    ResolutionScale,
    Fov,
    RenderDistance,
    Gamma,
}

impl Slider {
    fn label(self) -> &'static str {
        match self {
            Self::Sensitivity => "LOOK SENSITIVITY",
            Self::PointerSize => "POINTER SIZE",
            Self::MouseSpeed => "VIRTUAL MOUSE SPEED",
            Self::GyroSensitivity => "GYRO SENSITIVITY",
            Self::ButtonScale => "BUTTON SCALE",
            Self::CircleSize => "JOYSTICK RADIUS",
            Self::DynamicAreaX => "DYNAMIC AREA WIDTH",
            Self::DynamicAreaY => "DYNAMIC AREA HEIGHT",
            Self::ResolutionScale => "3D RESOLUTION SCALE",
            Self::Fov => "FIELD OF VIEW",
            Self::RenderDistance => "RENDER DISTANCE",
            Self::Gamma => "BRIGHTNESS",
        }
    }

    fn range(self) -> (f32, f32, f32) {
        match self {
            Self::Sensitivity => (0.10, 3.00, 0.05),
            Self::PointerSize => (0.50, 2.00, 0.05),
            Self::MouseSpeed => (0.25, 3.00, 0.05),
            Self::GyroSensitivity => (0.10, 3.00, 0.05),
            Self::ButtonScale => (0.50, 2.00, 0.05),
            Self::CircleSize => (16.0, 64.0, 1.0),
            Self::DynamicAreaX | Self::DynamicAreaY => (0.0, 1.0, 0.05),
            Self::ResolutionScale => (25.0, 100.0, 5.0),
            Self::Fov => (30.0, 110.0, 1.0),
            Self::RenderDistance => (2.0, crate::options_file::MAX_RENDER_DISTANCE as f32, 1.0),
            Self::Gamma => (0.0, 1.0, 0.05),
        }
    }

    fn get(self, s: &Settings, video: &VideoState) -> f32 {
        match self {
            Self::Sensitivity => s.sensitivity,
            Self::PointerSize => s.virtual_mouse_pointer_scale,
            Self::MouseSpeed => s.virtual_mouse_sensitivity,
            Self::GyroSensitivity => s.gyro_sensitivity,
            Self::ButtonScale => s.button_scale,
            Self::CircleSize => s.circle_size,
            Self::DynamicAreaX => s.dynamic_area_x,
            Self::DynamicAreaY => s.dynamic_area_y,
            Self::ResolutionScale => s.resolution_scale_percent as f32,
            Self::Fov => video.fov,
            Self::RenderDistance => video.render_distance as f32,
            Self::Gamma => video.gamma,
        }
    }

    fn value_text(self, v: f32) -> String {
        match self {
            Self::CircleSize | Self::RenderDistance => format!("{v:.0}"),
            Self::Fov => format!("{v:.0}°"),
            Self::ResolutionScale | Self::Gamma => {
                format!("{:.0}%", if self == Self::Gamma { v * 100.0 } else { v })
            }
            Self::DynamicAreaX | Self::DynamicAreaY => format!("{:.0}%", v * 100.0),
            _ => format!("{v:.2}x"),
        }
    }

    fn enabled(self, s: &Settings) -> bool {
        match self {
            Self::GyroSensitivity => s.gyroscope,
            Self::PointerSize | Self::MouseSpeed => s.virtual_mouse_enabled,
            Self::DynamicAreaX | Self::DynamicAreaY => s.dynamic_joystick,
            _ => true,
        }
    }

    /// Sliders the host already applies through an action (live side effects);
    /// the others are written straight into the settings.
    fn action(self, v: f32) -> Option<InGameMenuAction> {
        use InGameMenuAction as A;
        Some(match self {
            Self::Sensitivity => A::SetTouchSensitivity(v),
            Self::PointerSize => A::SetVirtualMousePointerSize(v),
            Self::MouseSpeed => A::SetVirtualMouseSpeed(v),
            Self::GyroSensitivity => A::SetGyroSensitivity(v),
            Self::ButtonScale => A::SetButtonScale(v),
            Self::ResolutionScale => A::SetResolutionScale(v as u32),
            Self::Fov => A::SetFov(v),
            Self::RenderDistance => A::SetRenderDistance(v as i32),
            Self::Gamma => A::SetGamma(v),
            _ => return None,
        })
    }

    fn apply(self, v: f32, s: &mut Settings) {
        match self {
            Self::CircleSize => s.circle_size = v,
            Self::DynamicAreaX => s.dynamic_area_x = v,
            Self::DynamicAreaY => s.dynamic_area_y = v,
            _ => {}
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Button {
    ExitConfirm,
    ExitCancel,
}

impl Button {
    fn label(self) -> &'static str {
        match self {
            Self::ExitConfirm => "SAVE & EXIT TO LAUNCHER",
            Self::ExitCancel => "CANCEL",
        }
    }
}

const CONTROLS_ROWS: &[Item] = &[
    Item::Section("INPUT SCHEME"),
    Item::Segment(Segment::Style),
    Item::Segment(Segment::Mode),
    Item::Segment(Segment::MoveArea),
    Item::Section("AIMING"),
    Item::Slider(Slider::Sensitivity),
    Item::Toggle(Toggle::InvertY),
    Item::Toggle(Toggle::Gyro),
    Item::Slider(Slider::GyroSensitivity),
    Item::Section("POINTER"),
    Item::Toggle(Toggle::VirtualMouse),
    Item::Slider(Slider::PointerSize),
    Item::Slider(Slider::MouseSpeed),
    Item::Section("LAYOUT"),
    Item::Toggle(Toggle::SplitControls),
    Item::Toggle(Toggle::LeftHanded),
    Item::Toggle(Toggle::AnalogMove),
    Item::Toggle(Toggle::DynamicJoystick),
    Item::Slider(Slider::DynamicAreaX),
    Item::Slider(Slider::DynamicAreaY),
    Item::Slider(Slider::ButtonScale),
    Item::Slider(Slider::CircleSize),
    Item::Section("GAMEPLAY"),
    Item::Toggle(Toggle::SprintJoystick),
    Item::Toggle(Toggle::SprintButton),
    Item::Toggle(Toggle::SprintToggle),
    Item::Toggle(Toggle::AutoJump),
    Item::Toggle(Toggle::ContextualInteract),
    Item::Toggle(Toggle::CrosshairGestures),
    Item::Toggle(Toggle::AttackLook),
    Item::Toggle(Toggle::InventoryControls),
    Item::Toggle(Toggle::OffhandButton),
    Item::Toggle(Toggle::ShieldButton),
    Item::Section("SYSTEM"),
    Item::Toggle(Toggle::Vibrate),
    Item::Toggle(Toggle::ZeroLatency),
    Item::Toggle(Toggle::GameAnimations),
    Item::Section("CUSTOM BUTTONS"),
    Item::CustomManage,
    Item::Note("CHANGES APPLY IMMEDIATELY AND SAVE TO THE ACTIVE PROFILE."),
];

const VIDEO_ROWS: &[Item] = &[
    Item::Section("CAMERA"),
    Item::Slider(Slider::Fov),
    Item::Slider(Slider::RenderDistance),
    Item::Slider(Slider::Gamma),
    Item::Toggle(Toggle::ViewBobbing),
    Item::Section("RENDER"),
    Item::Slider(Slider::ResolutionScale),
    Item::Toggle(Toggle::GameAnimations),
    Item::Section("HUD"),
    Item::Note("HUD OPACITY AND GUI SCALE LIVE IN THE ENGINE OPTIONS."),
    Item::Note("TOUCH OVERLAYS FOLLOW THE NO-BOX HUD PALETTE."),
];

const EXIT_ROWS: &[Item] = &[
    Item::Section("SESSION"),
    Item::Title("EXIT TO LAUNCHER?"),
    Item::Note("THE WORLD IS SAVED BEFORE THE GAME CLOSES."),
    Item::Note("UNSAVED CHANGES IN THE CURRENT TICK MAY BE LOST."),
    Item::Button(Button::ExitConfirm),
    Item::Button(Button::ExitCancel),
];

fn rows(tab: Tab) -> &'static [Item] {
    match tab {
        Tab::Controls => CONTROLS_ROWS,
        Tab::Video => VIDEO_ROWS,
        Tab::Exit => EXIT_ROWS,
    }
}

const SEG_TOP: f32 = 30.0;
const SEG_H: f32 = 48.0;
const BTN_H: f32 = 48.0;

fn row_height(item: Item) -> f32 {
    match item {
        Item::Section(_) => 34.0,
        Item::Title(_) => 44.0,
        Item::Toggle(_) => 56.0,
        Item::Segment(_) => SEG_TOP + SEG_H + 10.0,
        Item::Slider(_) => 68.0,
        Item::Button(_) => BTN_H + 12.0,
        Item::Note(_) => 28.0,
        Item::CustomManage => BTN_H + 12.0,
    }
}

fn content_height(tab: Tab) -> f32 {
    rows(tab).iter().map(|r| row_height(*r)).sum::<f32>() + 10.0
}

fn max_scroll(tab: Tab, content_h: f32) -> f32 {
    (content_height(tab) - content_h).max(0.0)
}

fn row_rect(tab: Tab, content: [f32; 4], scroll: f32, index: usize) -> [f32; 4] {
    let mut y = content[1] + 4.0 - scroll;
    for (i, item) in rows(tab).iter().enumerate() {
        let h = row_height(*item);
        if i == index {
            return [content[0] + 4.0, y, content[2] - 18.0, h];
        }
        y += h;
    }
    [0.0; 4]
}

fn hit_row(tab: Tab, content: [f32; 4], scroll: f32, p: [f32; 2]) -> Option<usize> {
    if !inside(content, p) {
        return None;
    }
    for i in 0..rows(tab).len() {
        if inside(row_rect(tab, content, scroll, i), p) {
            return Some(i);
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Drawing primitives
// ---------------------------------------------------------------------------

/// Flat RUSTDROID plate with 45-degree cuts on the top-right and bottom-left
/// corners (like the launcher `.seg-btn`), in dp.
fn cut_fill(ui: &mut Ui, x: f32, y: f32, w: f32, h: f32, cut: f32, color: u32) {
    if w <= 0.0 || h <= 0.0 || color >> 24 == 0 {
        return;
    }
    let cut = cut.clamp(0.0, w.min(h) * 0.5);
    let (s, d) = (ui.batch.scale, ui.density);
    let to = |x: f32, y: f32| [x * d / s, y * d / s];
    let atlas = ui.atlas;
    let pts = [
        (x, y),
        (x + w - cut, y),
        (x + w, y + cut),
        (x + w, y + h),
        (x + cut, y + h),
        (x, y + h - cut),
    ];
    let batch = &mut *ui.batch;
    for (a, b, c) in [(0, 1, 2), (0, 2, 3), (0, 3, 4), (0, 4, 5)] {
        let (p0, p1, p2) = (pts[a], pts[b], pts[c]);
        let (p0, p1, p2) = (to(p0.0, p0.1), to(p1.0, p1.1), to(p2.0, p2.1));
        batch.fill_quad(atlas, [p0, p1, p2, p2], color);
    }
}

/// A cut-corner plate with a 1px hairline edge.
fn cut_plate(ui: &mut Ui, x: f32, y: f32, w: f32, h: f32, cut: f32, fill: u32, edge: u32) {
    cut_fill(ui, x, y, w, h, cut, edge);
    cut_fill(
        ui,
        x + 1.0,
        y + 1.0,
        w - 2.0,
        h - 2.0,
        (cut - 1.0).max(0.0),
        fill,
    );
}

fn hairline(ui: &mut Ui, x: f32, y: f32, w: f32, color: u32) {
    ui.fill(x, y, w.max(0.0), 1.0, color);
}

fn registration_marks(ui: &mut Ui, r: [f32; 4], alpha: f32) {
    let [x, y, w, h] = r;
    let t = 7.0;
    let color = with_alpha(LINE_STRONG, alpha);
    for (cx, cy, sx, sy) in [
        (x, y, 1.0, 1.0),
        (x + w, y, -1.0, 1.0),
        (x, y + h, 1.0, -1.0),
        (x + w, y + h, -1.0, -1.0),
    ] {
        ui.fill(
            if sx > 0.0 { cx } else { cx - t },
            if sy > 0.0 { cy } else { cy - 1.0 },
            t,
            1.0,
            color,
        );
        ui.fill(
            if sx > 0.0 { cx } else { cx - 1.0 },
            if sy > 0.0 { cy } else { cy - t },
            1.0,
            t,
            color,
        );
    }
}

fn lerp_rect(a: [f32; 4], b: [f32; 4], t: f32) -> [f32; 4] {
    std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t)
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

/// Draw the floating button (menu closed) or the full RUSTDROID menu.
pub fn draw(
    menu: &mut HorizonMenu,
    b: &mut HudBatch,
    a: &HudAtlas,
    settings: &Settings,
    open: bool,
    expanded: bool,
) {
    if !enabled() {
        return;
    }
    let hud_scale = crate::touch::current_hud_opacity_scale();
    if !open && (hud_scale <= 0.001 || expanded) {
        menu.anim.was_open = false;
        menu.anim.open_raw = 0.0;
        menu.anim.cancel_press();
        return;
    }
    let mut ui = Ui::mobile(a, b, (0.0, 0.0));
    // Keep scroll bounds fresh for wheel/keyboard scrolling between frames.
    let lay_now = layout(ui.w, ui.h);
    menu.anim.view_h = lay_now.content[3];
    menu.anim.scroll_max = max_scroll(menu.tab, lay_now.content[3]);
    menu.scroll = menu.scroll.clamp(0.0, menu.anim.scroll_max);
    menu.anim.step(
        Instant::now(),
        open,
        menu.tab,
        menu.scroll,
        nav_target_index(menu.tab),
    );
    let open_e = menu.anim.open_visual();
    if !open && open_e <= 0.002 {
        draw_button(&mut ui, settings, hud_scale.clamp(0.0, 1.0), &menu.anim);
    } else if open {
        draw_menu(&mut ui, menu, settings);
    } else {
        // Closing: keep the overlay fading out above the floating button.
        draw_button(&mut ui, settings, hud_scale.clamp(0.0, 1.0), &menu.anim);
        draw_menu(&mut ui, menu, settings);
    }
    ui.finish();
}

/// The button/menu touch owner. Returns an action the host already knows how
/// to run, or `Close` for "handled, nothing else to do".
pub fn touch(
    menu: &mut HorizonMenu,
    b: &mut HudBatch,
    a: &HudAtlas,
    id: u64,
    phase: TouchPhase,
    p_gui: [f32; 2],
    settings: &mut Settings,
    open: &mut bool,
) -> Option<InGameMenuAction> {
    if !enabled() {
        return None;
    }
    let ui = Ui::mobile(a, b, (0.0, 0.0));
    let (w, h) = (ui.w, ui.h);
    let p = [
        p_gui[0] * ui.batch.scale / ui.density,
        p_gui[1] * ui.batch.scale / ui.density,
    ];
    if matches!(phase, TouchPhase::Ended | TouchPhase::Cancelled) {
        menu.anim.release_press();
    }
    if *open {
        // Pointer parallax + scene pulse follow the active touch.
        menu.anim.ptr_tx = ((p[0] / w.max(1.0) - 0.5) * 2.0).clamp(-1.0, 1.0);
        menu.anim.ptr_ty = (-(p[1] / h.max(1.0) - 0.5) * 2.0).clamp(-1.0, 1.0);
        if phase == TouchPhase::Started {
            menu.anim.pulse = 1.0;
        }
    }

    // Floating button drag / tap.
    if let Some((drag_id, offset, moved)) = menu.drag {
        if drag_id == id {
            match phase {
                TouchPhase::Moved => {
                    let max_x = (w - 52.0).max(4.0);
                    let max_y = (h - 52.0).max(4.0);
                    let nx = (p[0] - offset[0]).clamp(4.0, max_x);
                    let ny = (p[1] - offset[1]).clamp(4.0, max_y);
                    let moved = moved
                        || (nx - (settings.floating_menu_pos[0] * w))
                            .hypot(ny - (settings.floating_menu_pos[1] * h))
                            > 4.0;
                    if moved {
                        settings.floating_menu_pos = [
                            (nx / w.max(1.0)).clamp(0.005, 0.96),
                            (ny / h.max(1.0)).clamp(0.005, 0.94),
                        ];
                        menu.anim.cancel_press();
                    }
                    menu.drag = Some((id, offset, moved));
                    return Some(InGameMenuAction::Close);
                }
                TouchPhase::Ended | TouchPhase::Cancelled => {
                    menu.drag = None;
                    if moved {
                        let _ = settings.save();
                    } else if phase == TouchPhase::Ended {
                        *open = !*open;
                        if *open {
                            menu.on_open();
                        } else {
                            menu.close();
                        }
                    }
                    return Some(InGameMenuAction::Close);
                }
                _ => {}
            }
        }
    }

    if !*open {
        if phase == TouchPhase::Started {
            let [bx, by] = button_pos(settings, w, h);
            if inside([bx, by, 48.0, 48.0], p) {
                menu.drag = Some((id, [p[0] - bx, p[1] - by], false));
                menu.anim.press(FLOAT_KEY);
                return Some(InGameMenuAction::Close);
            }
        }
        return None;
    }

    let lay = layout(w, h);

    if menu.placement.is_some() {
        return placement_touch(menu, w, h, id, phase, p, settings);
    }

    // Navigation: immediate on press.
    if phase == TouchPhase::Started && inside(lay.nav, p) {
        let index = nav_index(lay, p);
        if !matches!(NAV.get(index).map(|n| n.1), Some(NavTarget::Tab(_))) {
            menu.anim.press(NAV_KEY_BASE + index as u32);
        }
        match NAV.get(index).map(|n| n.1) {
            Some(NavTarget::Resume) => {
                *open = false;
                menu.close();
                return Some(InGameMenuAction::Close);
            }
            Some(NavTarget::Tab(tab)) => {
                menu.anim.press(NAV_KEY_BASE + index as u32);
                menu.tab = tab;
                menu.scroll = 0.0;
                menu.gesture = None;
                menu.pressed = None;
                menu.custom_open = false;
                menu.custom_scroll = 0.0;
                menu.picker = None;
                menu.custom_press = None;
                menu.picker_press = None;
                menu.placement = None;
                menu.anim.scroll_max = max_scroll(tab, lay.content[3]);
                return Some(InGameMenuAction::Close);
            }
            _ => {}
        }
    }

    // Tap on the scrim resumes; the touch is consumed so it cannot reach the world.
    if phase == TouchPhase::Started && !inside(lay.panel, p) {
        *open = false;
        menu.close();
        return Some(InGameMenuAction::Close);
    }

    // Custom-button workshop overlay (swallows content touches while open).
    if menu.custom_open {
        return custom_touch(menu, lay, id, phase, p, settings);
    }

    // Content gestures: tap only below TOUCH_SLOP; beyond it the gesture is a
    // 1:1 vertical scroll (from anywhere in the content, including over
    // buttons/segments/toggles/sliders) or a horizontal slider drag on a slider.
    if let Some(gesture) = menu.gesture
        && gesture_id(gesture) == id
    {
        match gesture {
            Gesture::Press {
                start,
                scroll0,
                row,
                slider,
                moved,
                ..
            } => match phase {
                TouchPhase::Moved => {
                    let dx = p[0] - start[0];
                    let dy = p[1] - start[1];
                    if !moved && dx.hypot(dy) > TOUCH_SLOP {
                        let horizontal = dx.abs() > dy.abs() * 1.15;
                        menu.pressed = None;
                        menu.anim.cancel_press();
                        if let Some(sl) = slider
                            && horizontal
                            && sl.enabled(settings)
                        {
                            menu.gesture = Some(Gesture::Slider { id, slider: sl });
                            let rect = slider_track_rect(menu.tab, lay.content, menu.scroll, sl);
                            return slider_value(sl, rect, p[0], settings)
                                .or(Some(InGameMenuAction::Close));
                        }
                        let maxs = max_scroll(menu.tab, lay.content[3]);
                        menu.scroll = (scroll0 - dy).clamp(0.0, maxs);
                        menu.gesture = Some(Gesture::Press {
                            id,
                            start,
                            scroll0,
                            row,
                            slider,
                            moved: true,
                        });
                    } else if moved {
                        let maxs = max_scroll(menu.tab, lay.content[3]);
                        menu.scroll = (scroll0 - dy).clamp(0.0, maxs);
                    }
                    return Some(InGameMenuAction::Close);
                }
                TouchPhase::Ended | TouchPhase::Cancelled => {
                    menu.gesture = None;
                    menu.pressed = None;
                    if !moved && phase == TouchPhase::Ended {
                        if let Some(sl) = slider {
                            if sl.enabled(settings) {
                                let rect =
                                    slider_track_rect(menu.tab, lay.content, menu.scroll, sl);
                                let action = slider_value(sl, rect, start[0], settings);
                                let _ = settings.save();
                                return action.or(Some(InGameMenuAction::Close));
                            }
                        } else if let Some(index) = row {
                            return activate(menu, lay, index, start, settings, open);
                        }
                    }
                    if moved {
                        menu.anim.cancel_press();
                    }
                    return Some(InGameMenuAction::Close);
                }
                _ => {}
            },
            Gesture::Slider { slider, .. } => match phase {
                TouchPhase::Moved => {
                    let rect = slider_track_rect(menu.tab, lay.content, menu.scroll, slider);
                    return slider_value(slider, rect, p[0], settings)
                        .or(Some(InGameMenuAction::Close));
                }
                TouchPhase::Ended | TouchPhase::Cancelled => {
                    menu.gesture = None;
                    menu.pressed = None;
                    let _ = settings.save();
                    return Some(InGameMenuAction::Close);
                }
                _ => {}
            },
        }
    }

    if !inside(lay.content, p) {
        return Some(InGameMenuAction::Close);
    }

    if phase != TouchPhase::Started {
        return Some(InGameMenuAction::Close);
    }

    // Any press inside the content pane may scroll, even over buttons or empty
    // gaps; sliders additionally allow a horizontal dominant-axis drag.
    let row = hit_row(menu.tab, lay.content, menu.scroll, p);
    let slider = row.and_then(|index| match rows(menu.tab)[index] {
        Item::Slider(slider) if slider.enabled(settings) => Some(slider),
        _ => None,
    });
    if let Some(index) = row {
        menu.pressed = Some(index);
        menu.anim
            .press(row_press_key(menu.tab, lay.content, menu.scroll, index, p));
    }
    menu.gesture = Some(Gesture::Press {
        id,
        start: p,
        scroll0: menu.scroll,
        row,
        slider,
        moved: false,
    });
    Some(InGameMenuAction::Close)
}

fn gesture_id(gesture: Gesture) -> u64 {
    match gesture {
        Gesture::Press { id, .. } | Gesture::Slider { id, .. } => id,
    }
}

fn custom_touch(
    menu: &mut HorizonMenu,
    lay: Layout,
    id: u64,
    phase: TouchPhase,
    p: [f32; 2],
    settings: &mut Settings,
) -> Option<InGameMenuAction> {
    if let Some((bi, slot)) = menu.picker {
        let items = custom_layout(lay, settings, Some((bi, slot)), 0.0);
        match phase {
            TouchPhase::Started => {
                let tok = custom_hit_at(&items, p).and_then(|h| match h {
                    CustomHit::Token(i) => Some(i as i32),
                    CustomHit::Cancel => Some(-1),
                    _ => None,
                });
                menu.picker_press = Some((id, p, tok.unwrap_or(-2)));
            }
            TouchPhase::Moved => {
                if let Some((pid, start, _)) = menu.picker_press
                    && pid == id
                    && (p[0] - start[0]).hypot(p[1] - start[1]) > TOUCH_SLOP
                {
                    menu.picker_press = Some((pid, start, -2));
                }
            }
            TouchPhase::Ended | TouchPhase::Cancelled => {
                if let Some((pid, start, tok)) = menu.picker_press
                    && pid == id
                {
                    menu.picker_press = None;
                    let same = (p[0] - start[0]).hypot(p[1] - start[1]) <= TOUCH_SLOP;
                    if same && phase == TouchPhase::Ended {
                        match tok {
                            -1 => menu.picker = None,
                            t if t >= 0 => {
                                custom_picker_apply(menu, settings, Some(t as usize))
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
        return Some(InGameMenuAction::Close);
    }
    let maxs = custom_max_scroll(lay, settings, false);
    menu.custom_scroll = menu.custom_scroll.clamp(0.0, maxs);
    match phase {
        TouchPhase::Started => {
            menu.custom_press = Some((id, p, menu.custom_scroll, false));
        }
        TouchPhase::Moved => {
            if let Some((pid, start, scroll0, moved)) = menu.custom_press
                && pid == id
            {
                let dx = p[0] - start[0];
                let dy = p[1] - start[1];
                if moved {
                    menu.custom_scroll = (scroll0 - dy).clamp(0.0, maxs);
                } else if dx.hypot(dy) > TOUCH_SLOP {
                    if dy.abs() >= dx.abs() {
                        menu.custom_scroll = (scroll0 - dy).clamp(0.0, maxs);
                    }
                    menu.custom_press = Some((pid, start, scroll0, true));
                }
            }
        }
        TouchPhase::Ended | TouchPhase::Cancelled => {
            if let Some((pid, start, _, moved)) = menu.custom_press
                && pid == id
            {
                menu.custom_press = None;
                let same = (p[0] - start[0]).hypot(p[1] - start[1]) <= TOUCH_SLOP;
                if !moved && same && phase == TouchPhase::Ended {
                    let items = custom_layout(lay, settings, None, menu.custom_scroll);
                    if let Some(hit) = custom_hit_at(&items, start) {
                        return custom_activate(menu, hit, settings);
                    }
                }
            }
        }
    }
    Some(InGameMenuAction::Close)
}

fn row_press_key(tab: Tab, content: [f32; 4], scroll: f32, index: usize, p: [f32; 2]) -> u32 {
    match rows(tab).get(index).copied() {
        Some(Item::Segment(seg)) => {
            let r = row_rect(tab, content, scroll, index);
            let oy = r[1] + SEG_TOP;
            if p[1] >= oy && p[1] <= oy + SEG_H {
                let n = seg.options().len() as f32;
                let gap = 4.0;
                let cell = (r[2] - gap * (n - 1.0)) / n;
                let idx = (((p[0] - r[0]) / (cell + gap)).floor() as i64)
                    .clamp(0, (n as i64).saturating_sub(1)) as u32;
                SEG_KEY_BASE + index as u32 * 16 + idx
            } else {
                ROW_KEY_BASE + index as u32
            }
        }
        _ => ROW_KEY_BASE + index as u32,
    }
}

fn slider_track_rect(tab: Tab, content: [f32; 4], scroll: f32, slider: Slider) -> [f32; 4] {
    for i in 0..rows(tab).len() {
        if matches!(rows(tab)[i], Item::Slider(s) if s == slider) {
            return row_rect(tab, content, scroll, i);
        }
    }
    [content[0], content[1], content[2], 68.0]
}

fn slider_value(
    slider: Slider,
    rect: [f32; 4],
    px: f32,
    settings: &mut Settings,
) -> Option<InGameMenuAction> {
    let (min, max, step) = slider.range();
    let x0 = rect[0] + 12.0;
    let x1 = rect[0] + rect[2] - 12.0;
    let t = ((px - x0) / (x1 - x0).max(1.0)).clamp(0.0, 1.0);
    let raw = min + t * (max - min);
    let v = (((raw - min) / step).round() * step + min).clamp(min, max);
    if let Some(action) = slider.action(v) {
        return Some(action);
    }
    slider.apply(v, settings);
    None
}

fn activate(
    menu: &mut HorizonMenu,
    lay: Layout,
    index: usize,
    p: [f32; 2],
    settings: &mut Settings,
    open: &mut bool,
) -> Option<InGameMenuAction> {
    match rows(menu.tab).get(index).copied()? {
        Item::Toggle(t) => {
            if let Some(action) = t.action() {
                return Some(action);
            }
            t.apply(settings);
            None
        }
        Item::Segment(seg) => {
            let rect = row_rect(menu.tab, lay.content, menu.scroll, index);
            let n = seg.options().len() as f32;
            let gap = 4.0;
            let cell = (rect[2] - gap * (n - 1.0)) / n;
            let oy = rect[1] + SEG_TOP;
            if p[1] >= oy && p[1] <= oy + SEG_H {
                let idx = (((p[0] - rect[0]) / (cell + gap)).floor() as usize)
                    .min(seg.options().len().saturating_sub(1));
                return seg.apply(idx, settings);
            }
            None
        }
        Item::Button(Button::ExitConfirm) => Some(InGameMenuAction::ExitToLauncher),
        Item::Button(Button::ExitCancel) => {
            *open = false;
            menu.close();
            Some(InGameMenuAction::Close)
        }
        Item::CustomManage => {
            menu.custom_open = true;
            menu.custom_scroll = 0.0;
            menu.picker = None;
            menu.gesture = None;
            menu.pressed = None;
            None
        }
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
enum NavTarget {
    Resume,
    Tab(Tab),
}

const NAV: [(&str, NavTarget); 4] = [
    ("RESUME", NavTarget::Resume),
    ("CONTROLS", NavTarget::Tab(Tab::Controls)),
    ("VIDEO", NavTarget::Tab(Tab::Video)),
    ("EXIT TO LAUNCHER", NavTarget::Tab(Tab::Exit)),
];

fn nav_rects(lay: Layout) -> [([f32; 4], &'static str, NavTarget); 4] {
    if lay.compact {
        let cw = lay.nav[2] / 4.0;
        std::array::from_fn(|i| {
            (
                [lay.nav[0] + i as f32 * cw, lay.nav[1], cw, lay.nav[3]],
                NAV[i].0,
                NAV[i].1,
            )
        })
    } else {
        std::array::from_fn(|i| {
            (
                [lay.nav[0], lay.nav[1] + i as f32 * 50.0, lay.nav[2], 48.0],
                NAV[i].0,
                NAV[i].1,
            )
        })
    }
}

fn nav_index(lay: Layout, p: [f32; 2]) -> usize {
    for (i, (r, _, _)) in nav_rects(lay).into_iter().enumerate() {
        if inside(r, p) {
            return i;
        }
    }
    usize::MAX
}

// ---------------------------------------------------------------------------
// Rendering: button
// ---------------------------------------------------------------------------

fn draw_button(ui: &mut Ui, settings: &Settings, alpha: f32, anim: &AnimState) {
    let [x, y] = button_pos(settings, ui.w, ui.h);
    let a = |c: u32| with_alpha(c, alpha);
    // Press/release spring about the button centre (no layout shift).
    let s = anim.press_scale(FLOAT_KEY).clamp(0.9, 1.1);
    let cx = x + 24.0;
    let cy = y + 24.0;
    let sx = |v: f32| cx + (v - cx) * s;
    let sy = |v: f32| cy + (v - cy) * s;
    let scaled_fill = |ui: &mut Ui, bx: f32, by: f32, bw: f32, bh: f32, color: u32| {
        ui.fill(sx(bx), sy(by), bw * s, bh * s, color);
    };
    // Contact shadow, flat and offset (no blur/bevel).
    ui.fill(
        sx(x + 2.0),
        sy(y + 2.0),
        48.0 * s,
        48.0 * s,
        a(col(0, 0, 0, 110)),
    );
    cut_plate(
        ui,
        sx(x),
        sy(y),
        48.0 * s,
        48.0 * s,
        9.0 * s,
        a(SURFACE),
        a(LINE_STRONG),
    );
    // Orange corner tick.
    scaled_fill(ui, x + 1.0, y + 1.0, 10.0, 2.0, a(ACCENT));
    scaled_fill(ui, x + 1.0, y + 1.0, 2.0, 10.0, a(ACCENT));
    // H monogram, drawn as three flat bars.
    let ink = a(ACCENT);
    scaled_fill(ui, x + 14.0, y + 15.0, 3.0, 18.0, ink);
    scaled_fill(ui, x + 31.0, y + 15.0, 3.0, 18.0, ink);
    scaled_fill(ui, x + 17.0, y + 23.0, 14.0, 3.0, ink);
    // Baseline telemetry notch.
    scaled_fill(ui, x + 34.0, y + 36.0, 8.0, 2.0, a(MUTED));
}

// ---------------------------------------------------------------------------
// Rendering: menu
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// Custom-button workshop (CONTROLS -> CUSTOM BUTTONS): list existing
// CustomButton bindings (up to 4 keys/actions), add/delete, assign a key from
// the in-menu picker, rename via the host's existing text-input bridge
// (EditCustomLabel -> platform::show/poll -> apply_label_output), always_visible.
// ---------------------------------------------------------------------------

const CUSTOM_TOKENS: [(&str, &str); 25] = [
    ("key.keyboard.w", "W"),
    ("key.keyboard.a", "A"),
    ("key.keyboard.s", "S"),
    ("key.keyboard.d", "D"),
    ("key.keyboard.space", "SPACE"),
    ("key.keyboard.left.shift", "SHIFT"),
    ("key.keyboard.left.control", "CTRL"),
    ("key.keyboard.e", "E"),
    ("key.keyboard.q", "Q"),
    ("key.keyboard.r", "R"),
    ("key.keyboard.f", "F"),
    ("key.keyboard.t", "T"),
    ("key.keyboard.c", "C"),
    ("key.keyboard.v", "V"),
    ("key.keyboard.tab", "TAB"),
    ("key.keyboard.1", "1"),
    ("key.keyboard.2", "2"),
    ("key.keyboard.3", "3"),
    ("key.keyboard.4", "4"),
    ("key.keyboard.5", "5"),
    ("key.mouse.left", "LMB"),
    ("key.mouse.right", "RMB"),
    ("action:key.attack", "ATTACK"),
    ("action:key.use", "USE"),
    ("action:key.sneak", "SNEAK"),
];

/// Icon catalog shown in the placement editor (matches
/// `assets/icons` / manifest: 49 Material/Lucide/RUSTDROID masks).
const ICON_CATALOG: [(&str, &str); 49] = [
    ("attack", "Attack"),
    ("jump", "Jump"),
    ("sneak", "Sneak / Crouch"),
    ("sprint", "Sprint"),
    ("use", "Use / Interact"),
    ("inventory", "Inventory (RUSTDROID)"),
    ("shield", "Shield / Block"),
    ("chat", "Chat"),
    ("pause", "Pause / Menu"),
    ("settings", "Settings"),
    ("view", "View / Perspective"),
    ("debug", "Debug"),
    ("mouse", "Virtual mouse"),
    ("dpad", "D-pad / Move"),
    ("sword", "Sword"),
    ("pickaxe", "Pickaxe"),
    ("axe", "Axe"),
    ("shovel", "Shovel"),
    ("bow", "Bow"),
    ("heart", "Heart / Health"),
    ("apple", "Food / Apple"),
    ("potion", "Potion"),
    ("torch", "Torch / Flame"),
    ("chest", "Chest / Storage"),
    ("backpack", "Backpack"),
    ("compass", "Compass"),
    ("map", "Map"),
    ("diamond", "Diamond / Gem"),
    ("anvil", "Anvil"),
    ("hammer", "Hammer"),
    ("wrench", "Wrench / Repair"),
    ("keyboard", "Keyboard"),
    ("gamepad", "Gamepad"),
    ("mouse_device", "Mouse (device)"),
    ("crosshair", "Crosshair / Aim"),
    ("move", "Move"),
    ("arrow_up", "Arrow up"),
    ("arrow_down", "Arrow down"),
    ("arrow_left", "Arrow left"),
    ("arrow_right", "Arrow right"),
    ("plus", "Plus"),
    ("minus", "Minus"),
    ("check", "Check"),
    ("close", "Close"),
    ("home", "Home"),
    ("star", "Star / Favorite"),
    ("flag", "Flag / Waypoint"),
    ("hand", "Hand"),
    ("package", "Package / Item"),
];

fn icon_name(id: &str) -> &'static str {
    if id.is_empty() {
        return "NO ICON (LABEL ONLY)";
    }
    for (cid, name) in ICON_CATALOG {
        if cid == id {
            return name;
        }
    }
    "NO ICON (LABEL ONLY)"
}

/// Draws a catalog icon mask into the UI batch (nearest atlas sampling,
/// tinted `color`), in dp coordinates.
fn draw_catalog_icon(ui: &mut Ui, id: &str, cx: f32, cy: f32, size: f32, color: u32) {
    if id.is_empty() {
        return;
    }
    let key = format!("horizon/icon/{id}");
    let Some(rect) = ui.atlas.sprites.get(&key).copied() else {
        return;
    };
    let (s, d) = (ui.batch.scale, ui.density);
    let x = ((cx - size * 0.5) * d / s).round();
    let y = ((cy - size * 0.5) * d / s).round();
    let sz = (size * d / s).max(1.0);
    ui.batch.rect_uv(x, y, sz, sz, rect, color);
}

const CUSTOM_LABEL_MAX: usize = 18;

fn custom_token_label(token: &str) -> String {
    if token.is_empty() || token == "key.keyboard.unknown" {
        return "EMPTY".into();
    }
    if let Some((_, short)) = CUSTOM_TOKENS.iter().find(|(t, _)| *t == token) {
        return (*short).into();
    }
    let friendly = crate::touch::custom::friendly_token_name_cow(token);
    friendly.to_uppercase()
}

#[derive(Clone, Copy)]
enum CustomHit {
    Back,
    Header(usize),
    Move(usize),
    Slot(usize, usize),
    Label(usize),
    Always(usize),
    Delete(usize),
    Add,
    Token(usize),
    Cancel,
}

fn custom_max_scroll(lay: Layout, settings: &Settings, picker: bool) -> f32 {
    if picker {
        return 0.0;
    }
    let n = settings.custom_buttons.len() as f32;
    let total = 56.0 + n * (34.0 + 56.0 + 56.0 + 56.0 + 52.0 + 56.0 + 8.0) + 60.0;
    (total - (lay.content[3] - 8.0)).max(0.0)
}

fn custom_layout(
    lay: Layout,
    settings: &Settings,
    picker: Option<(usize, usize)>,
    scroll: f32,
) -> Vec<(CustomHit, [f32; 4])> {
    let c = lay.content;
    let x = c[0] + 4.0;
    let w = (c[2] - 22.0).max(80.0);
    let mut out = Vec::new();
    if picker.is_some() {
        let y = c[1] + 4.0;
        out.push((CustomHit::Cancel, [x + w - 88.0, y, 88.0, 48.0]));
        let gy = y + 52.0;
        let cols = 5.0;
        let gap = 4.0;
        let cw = (w - gap * (cols - 1.0)) / cols;
        let ch = 44.0;
        for idx in 0..CUSTOM_TOKENS.len() {
            let col = (idx % 5) as f32;
            let row = (idx / 5) as f32;
            out.push((
                CustomHit::Token(idx),
                [x + col * (cw + gap), gy + row * (ch + gap), cw, ch],
            ));
        }
        return out;
    }
    let mut y = c[1] + 4.0 - scroll;
    out.push((CustomHit::Back, [x, y, w, 48.0]));
    y += 56.0;
    for i in 0..settings.custom_buttons.len() {
        out.push((CustomHit::Header(i), [x, y, w, 34.0]));
        y += 34.0;
        out.push((CustomHit::Move(i), [x, y, w, 48.0]));
        y += 56.0;
        let gap = 4.0;
        let cw = (w - gap * 3.0) / 4.0;
        for slot in 0..4 {
            out.push((
                CustomHit::Slot(i, slot),
                [x + slot as f32 * (cw + gap), y, cw, 48.0],
            ));
        }
        y += 56.0;
        out.push((CustomHit::Label(i), [x, y, w, 48.0]));
        y += 56.0;
        out.push((CustomHit::Always(i), [x, y, w, 52.0]));
        y += 52.0;
        out.push((CustomHit::Delete(i), [x, y, w, 48.0]));
        y += 56.0 + 8.0;
    }
    out.push((CustomHit::Add, [x, y, w, 48.0]));
    out
}

fn custom_hit_at(items: &[(CustomHit, [f32; 4])], p: [f32; 2]) -> Option<CustomHit> {
    items
        .iter()
        .rev()
        .find(|(_, r)| inside(*r, p))
        .map(|(h, _)| *h)
}

fn custom_text_button(
    ui: &mut Ui,
    bounds: [f32; 4],
    label: &str,
    fill: u32,
    edge: u32,
    ink: u32,
    alpha: f32,
) {
    let [x, y, w, h] = bounds;
    cut_plate(
        ui,
        x,
        y,
        w,
        h,
        BTN_CUT,
        with_alpha(fill, alpha),
        with_alpha(edge, alpha),
    );
    ui.centered_fit(
        Face::HudMedium,
        11.5,
        [x + 6.0, y, w - 12.0, h],
        with_alpha(ink, alpha),
        label,
    );
}

fn draw_custom_screen(
    ui: &mut Ui,
    lay: Layout,
    menu: &HorizonMenu,
    settings: &Settings,
    open_e: f32,
) {
    let c = lay.content;
    if let Some((bi, slot)) = menu.picker {
        let title = format!("BUTTON {} // KEY {}", bi + 1, slot + 1);
        ui.text(
            Face::HudDisplay,
            13.0,
            c[0] + 4.0,
            c[1] + 16.0,
            with_alpha(TEXT, open_e),
            &title,
        );
        for (hit, r) in custom_layout(lay, settings, menu.picker, 0.0) {
            match hit {
                CustomHit::Cancel => custom_text_button(
                    ui,
                    r,
                    "CANCEL",
                    BTN_BG,
                    BTN_EDGE,
                    TEXT,
                    open_e,
                ),
                CustomHit::Token(idx) => {
                    if let Some((_, short)) = CUSTOM_TOKENS.get(idx) {
                        custom_text_button(
                            ui,
                            r,
                            short,
                            BTN_BG,
                            BTN_EDGE_SOFT,
                            BTN_TEXT,
                            open_e,
                        );
                    }
                }
                _ => {}
            }
        }
        return;
    }
    let maxs = custom_max_scroll(lay, settings, false);
    let scroll = menu.custom_scroll.clamp(0.0, maxs);
    let items = custom_layout(lay, settings, None, scroll);
    for (hit, r) in items {
        match hit {
            CustomHit::Back => custom_text_button(
                ui,
                r,
                "< BACK",
                BTN_BG,
                BTN_EDGE,
                TEXT,
                open_e,
            ),
            CustomHit::Header(i) => {
                let btn = &settings.custom_buttons[i];
                let label = format!("BUTTON {}", i + 1);
                let [x, y, w, _] = r;
                ui.text(
                    Face::HudMono,
                    10.0,
                    x,
                    y + 10.0,
                    with_alpha(MUTED, open_e),
                    &label,
                );
                let name = ui.fit_text(Face::HudDisplay, 13.0, &btn.label(), w - 96.0);
                ui.text(
                    Face::HudDisplay,
                    13.0,
                    x + 82.0,
                    y + 5.0,
                    with_alpha(TEXT, open_e),
                    &name,
                );
            }
            CustomHit::Move(_) => {
                custom_text_button(ui, r, "EDIT POSITION", BTN_BG, ACCENT, TEXT, open_e);
            }
            CustomHit::Slot(i, slot) => {
                let token = settings.custom_buttons[i].event_slot(slot);
                let short = custom_token_label(token);
                let active = !short.is_empty() && short != "EMPTY";
                custom_text_button(
                    ui,
                    r,
                    &format!("+{}", short),
                    if active { BTN_BG } else { SURFACE_2 },
                    if active { ACCENT } else { BTN_EDGE_SOFT },
                    if active { TEXT } else { MUTED },
                    open_e,
                );
            }
            CustomHit::Label(i) => {
                let label = format!("LABEL: {}", settings.custom_buttons[i].label());
                custom_text_button(ui, r, &label, BTN_BG, BTN_EDGE, BTN_TEXT, open_e);
            }
            CustomHit::Always(i) => {
                draw_toggle(
                    ui,
                    Toggle::CustomAlways(i),
                    r,
                    settings,
                    menu.video,
                    &menu.anim,
                    0,
                    open_e,
                );
            }
            CustomHit::Delete(_) => custom_text_button(
                ui,
                r,
                "DELETE BUTTON",
                col(32, 13, 11, 255),
                DANGER,
                TEXT,
                open_e,
            ),
            CustomHit::Add => custom_text_button(
                ui,
                r,
                "+ ADD BUTTON",
                BTN_BG,
                ACCENT,
                TEXT,
                open_e,
            ),
            CustomHit::Token(_) | CustomHit::Cancel => {}
        }
    }
    if maxs > 0.5 {
        let track = [c[0] + c[2] - 5.0, c[1] + 4.0, 3.0, (c[3] - 8.0).max(12.0)];
        ui.fill(
            track[0],
            track[1],
            track[2],
            track[3],
            with_alpha(LINE, open_e),
        );
        let th = (track[3] * c[3] / (c[3] + maxs)).clamp(28.0, track[3]);
        let t = (scroll / maxs).clamp(0.0, 1.0);
        ui.fill(
            track[0],
            track[1] + (track[3] - th) * t,
            track[2],
            th,
            with_alpha(ACCENT_HOT, open_e),
        );
    }
}


fn custom_picker_apply(menu: &mut HorizonMenu, settings: &mut Settings, token_idx: Option<usize>) {
    let Some((bi, slot)) = menu.picker.take() else {
        return;
    };
    let Some(idx) = token_idx else {
        return;
    };
    let Some((token, _)) = CUSTOM_TOKENS.get(idx).copied() else {
        return;
    };
    if !CustomButton::valid_token(token) {
        return;
    }
    if let Some(btn) = settings.custom_buttons.get_mut(bi) {
        btn.set_event_slot(slot, token.to_owned());
        if slot == 0 && btn.custom_label.is_empty() {
            btn.custom_label = custom_token_label(token);
        }
    }
    let _ = settings.save();
}

fn custom_activate(
    menu: &mut HorizonMenu,
    hit: CustomHit,
    settings: &mut Settings,
) -> Option<InGameMenuAction> {
    match hit {
        CustomHit::Back => {
            menu.custom_open = false;
            menu.picker = None;
            menu.custom_press = None;
            menu.custom_scroll = 0.0;
        }
        CustomHit::Slot(i, slot) => {
            if i < settings.custom_buttons.len() {
                menu.picker = Some((i, slot));
            }
        }
        CustomHit::Label(i) => {
            if let Some(btn) = settings.custom_buttons.get(i) {
                menu.label_edit = Some((i, btn.label()));
                return Some(InGameMenuAction::EditCustomLabel(i));
            }
        }
        CustomHit::Always(i) => {
            if let Some(btn) = settings.custom_buttons.get_mut(i) {
                btn.always_visible = !btn.always_visible;
                let _ = settings.save();
            }
        }
        CustomHit::Delete(i) => {
            if i < settings.custom_buttons.len() {
                settings.custom_buttons.remove(i);
                let _ = settings.save();
                menu.picker = None;
            }
        }
        CustomHit::Move(i) => {
            if let Some(btn) = settings.custom_buttons.get(i).cloned() {
                open_placement(menu, settings, i, btn, false);
            }
        }
        CustomHit::Add => {
            let idx = settings.custom_buttons.len();
            let btn = CustomButton::new("key.keyboard.unknown".into(), idx);
            open_placement(menu, settings, idx, btn, true);
        }
        CustomHit::Header(_) | CustomHit::Token(_) | CustomHit::Cancel => {}
    }
    Some(InGameMenuAction::Close)
}


// ---------------------------------------------------------------------------
// Full-screen custom-button placement editor: dim scene, safe zone + grid,
// draggable button (position saved in CustomButton.layouts[mode]), key-slot
// picker, LABEL, ALWAYS VISIBLE, SIZE, SAVE / CANCEL / DELETE.
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
enum PlacementHit {
    Slot(usize),
    Label,
    Icon,
    Always,
    SizeDown,
    SizeUp,
    Save,
    Cancel,
    Delete,
    Token(usize),
    IconChoice(usize),
    PickCancel,
}

fn open_placement(
    menu: &mut HorizonMenu,
    settings: &Settings,
    index: usize,
    btn: CustomButton,
    is_new: bool,
) {
    let mode = settings.mode.index();
    let pl = &btn.layouts[mode];
    menu.placement = Some(PlacementEdit {
        index,
        is_new,
        center: pl.center,
        size: pl.size,
        btn,
        slot_picker: None,
        drag: None,
        icon_picker: false,
        icon_scroll: 0.0,
        icon_press: None,
    });
    menu.custom_open = false;
    menu.picker = None;
    menu.custom_press = None;
    menu.picker_press = None;
    menu.anim.enter_pulse();
}

fn placement_clamp(c: [f32; 2], size: f32, w: f32, h: f32) -> [f32; 2] {
    let half = size * h * 0.5;
    let mx = (half + w * 0.03) / w.max(1.0);
    let my = (half + h * 0.04) / h.max(1.0);
    [
        c[0].clamp(mx, (1.0 - mx).max(mx)),
        c[1].clamp(my, (1.0 - my).max(my)),
    ]
}

fn placement_button_rect(pl: &PlacementEdit, w: f32, h: f32) -> [f32; 4] {
    let c = placement_clamp(pl.center, pl.size, w, h);
    let s = pl.size * h;
    [c[0] * w - s * 0.5, c[1] * h - s * 0.5, s, s]
}

fn placement_panel(w: f32, h: f32) -> [f32; 4] {
    let m = if w < 560.0 { 8.0 } else { 14.0 };
    let cw = (w * 0.36).clamp(220.0, 300.0).min(w - 2.0 * m);
    [m, m, cw, h - 2.0 * m]
}

fn placement_layout(
    pl: &PlacementEdit,
    settings: &Settings,
    w: f32,
    h: f32,
) -> (Vec<(PlacementHit, [f32; 4])>, [f32; 4], [f32; 4]) {
    let panel = placement_panel(w, h);
    let btn = placement_button_rect(pl, w, h);
    let mut out = Vec::new();
    let x = panel[0] + 12.0;
    let cw = panel[2] - 24.0;
    let mut y = panel[1] + 12.0;
    y += 30.0; // title
    let gap = 4.0;
    let cell = (cw - gap * 3.0) / 4.0;
    for slot in 0..4 {
        out.push((
            PlacementHit::Slot(slot),
            [x + slot as f32 * (cell + gap), y, cell, 44.0],
        ));
    }
    y += 52.0;
    out.push((PlacementHit::Label, [x, y, cw, 44.0]));
    y += 50.0;
    out.push((PlacementHit::Icon, [x, y, cw, 44.0]));
    y += 50.0;
    out.push((PlacementHit::Always, [x, y, cw, 44.0]));
    y += 50.0;
    let half = (cw - gap) * 0.5;
    out.push((PlacementHit::SizeDown, [x, y, half, 44.0]));
    out.push((PlacementHit::SizeUp, [x + half + gap, y, half, 44.0]));
    y += 50.0;
    out.push((PlacementHit::Save, [x, y, half, 46.0]));
    out.push((PlacementHit::Cancel, [x + half + gap, y, half, 46.0]));
    y += 52.0;
    out.push((PlacementHit::Delete, [x, y, cw, 44.0]));
    let _ = settings;
    (out, panel, btn)
}

fn placement_token_layout(w: f32, h: f32) -> (Vec<(PlacementHit, [f32; 4])>, [f32; 4]) {
    let panel = placement_panel(w, h);
    let sx = panel[0] + panel[2] + 12.0;
    let sw = (w - sx - 12.0).max(120.0);
    let sy = panel[1] + 8.0;
    let mut out = Vec::new();
    out.push((PlacementHit::PickCancel, [sx + sw - 76.0, sy, 76.0, 40.0]));
    let gy = sy + 46.0;
    let gap = 4.0;
    let cols = 5.0;
    let cw = (sw - gap * (cols - 1.0)) / cols;
    let ch = 42.0;
    for idx in 0..CUSTOM_TOKENS.len() {
        let col = (idx % 5) as f32;
        let row = (idx / 5) as f32;
        out.push((
            PlacementHit::Token(idx),
            [sx + col * (cw + gap), gy + row * (ch + gap), cw, ch],
        ));
    }
    (out, [sx, sy, sw, h - sy - panel[1]])
}

fn placement_icon_grid(pl: &PlacementEdit, w: f32, h: f32) -> (Vec<(PlacementHit, [f32; 4])>, f32) {
    let panel = placement_panel(w, h);
    let sx = panel[0] + panel[2] + 12.0;
    let sw = (w - sx - 12.0).max(120.0);
    let sy = panel[1] + 8.0;
    let avail_h = (h - sy - panel[1] - 50.0).max(80.0);
    let mut out = Vec::new();
    out.push((PlacementHit::PickCancel, [sx + sw - 76.0, sy, 76.0, 40.0]));
    let cols: usize = if sw >= 460.0 { 7 } else { 5 };
    let gap = 4.0;
    let cell_w = (sw - gap * (cols as f32 - 1.0)) / cols as f32;
    let cell_h = 50.0;
    let total = 50usize; // NO ICON + 49 catalog icons
    let rows = total.div_ceil(cols);
    let content_h = rows as f32 * (cell_h + gap) - gap;
    let maxs = (content_h - avail_h).max(0.0);
    let scroll = pl.icon_scroll.clamp(0.0, maxs);
    let gy = sy + 46.0 - scroll;
    for idx in 0..total {
        let col = idx % cols;
        let row = idx / cols;
        out.push((
            PlacementHit::IconChoice(idx),
            [
                sx + col as f32 * (cell_w + gap),
                gy + row as f32 * (cell_h + gap),
                cell_w,
                cell_h,
            ],
        ));
    }
    (out, maxs)
}

fn placement_icon_id(idx: usize) -> &'static str {
    if idx == 0 {
        ""
    } else {
        ICON_CATALOG.get(idx - 1).map_or("", |(id, _)| *id)
    }
}

fn placement_icon_name(idx: usize) -> &'static str {
    if idx == 0 {
        "NONE"
    } else {
        ICON_CATALOG.get(idx - 1).map_or("NONE", |(_, name)| *name)
    }
}

fn placement_touch(
    menu: &mut HorizonMenu,
    w: f32,
    h: f32,
    id: u64,
    phase: TouchPhase,
    p: [f32; 2],
    settings: &mut Settings,
) -> Option<InGameMenuAction> {
    let Some(pl) = menu.placement.as_mut() else {
        return Some(InGameMenuAction::Close);
    };
    // Icon catalog overlay (50 cells: NONE + 49 masks), drag-scrollable.
    if pl.icon_picker {
        let (_, maxs) = placement_icon_grid(pl, w, h);
        pl.icon_scroll = pl.icon_scroll.clamp(0.0, maxs);
        match phase {
            TouchPhase::Started => pl.icon_press = Some((id, p, pl.icon_scroll, false)),
            TouchPhase::Moved => {
                if let Some((pid, start, s0, moved)) = pl.icon_press
                    && pid == id
                {
                    let dx = p[0] - start[0];
                    let dy = p[1] - start[1];
                    if moved {
                        pl.icon_scroll = (s0 - dy).clamp(0.0, maxs);
                    } else if dx.hypot(dy) > TOUCH_SLOP {
                        if dy.abs() >= dx.abs() {
                            pl.icon_scroll = (s0 - dy).clamp(0.0, maxs);
                        }
                        pl.icon_press = Some((pid, start, s0, true));
                    }
                }
            }
            TouchPhase::Ended | TouchPhase::Cancelled => {
                if let Some((pid, start, _, moved)) = pl.icon_press
                    && pid == id
                {
                    pl.icon_press = None;
                    let same = (p[0] - start[0]).hypot(p[1] - start[1]) <= TOUCH_SLOP;
                    if !moved && same && phase == TouchPhase::Ended {
                        let (cells, _) = placement_icon_grid(pl, w, h);
                        for (hit, r) in cells {
                            if !inside(r, start) {
                                continue;
                            }
                            match hit {
                                PlacementHit::PickCancel => pl.icon_picker = false,
                                PlacementHit::IconChoice(idx) => {
                                    pl.btn.icon = placement_icon_id(idx).to_owned();
                                    pl.icon_picker = false;
                                }
                                _ => {}
                            }
                            break;
                        }
                    }
                }
            }
        }
        return Some(InGameMenuAction::Close);
    }
    // Key-slot picker overlay.
    if let Some(slot) = pl.slot_picker {
        if phase == TouchPhase::Started {
            let (tokens, _) = placement_token_layout(w, h);
            for (hit, r) in tokens {
                if !inside(r, p) {
                    continue;
                }
                match hit {
                    PlacementHit::PickCancel => pl.slot_picker = None,
                    PlacementHit::Token(idx) => {
                        if let Some((tok, _)) = CUSTOM_TOKENS.get(idx).copied()
                            && CustomButton::valid_token(tok)
                        {
                            pl.btn.set_event_slot(slot, tok.to_owned());
                            if slot == 0 && pl.btn.custom_label.is_empty() {
                                pl.btn.custom_label = custom_token_label(tok);
                            }
                        }
                        pl.slot_picker = None;
                    }
                    _ => {}
                }
                return Some(InGameMenuAction::Close);
            }
        }
        return Some(InGameMenuAction::Close);
    }
    let (items, _, btn) = placement_layout(pl, settings, w, h);
    // Drag the button (Confirmed on Started inside it); all touches consumed.
    if let Some((did, grab, start_center)) = pl.drag {
        if did == id {
            match phase {
                TouchPhase::Moved => {
                    let c = [
                        start_center[0] + (p[0] - grab[0]) / w.max(1.0),
                        start_center[1] + (p[1] - grab[1]) / h.max(1.0),
                    ];
                    pl.center = placement_clamp(c, pl.size, w, h);
                }
                TouchPhase::Ended | TouchPhase::Cancelled => pl.drag = None,
                _ => {}
            }
        }
        return Some(InGameMenuAction::Close);
    }
    if phase != TouchPhase::Started {
        return Some(InGameMenuAction::Close);
    }
    if inside(btn, p) {
        pl.drag = Some((id, p, pl.center));
        return Some(InGameMenuAction::Close);
    }
    for (hit, r) in items {
        if !inside(r, p) {
            continue;
        }
        match hit {
            PlacementHit::Slot(slot) => pl.slot_picker = Some(slot),
            PlacementHit::Label => {
                menu.label_edit = Some((0, pl.btn.custom_label.clone()));
                return Some(InGameMenuAction::EditCustomLabel(0));
            }
            PlacementHit::Icon => {
                pl.icon_picker = true;
                pl.icon_scroll = 0.0;
                pl.icon_press = None;
            }
            PlacementHit::Always => pl.btn.always_visible = !pl.btn.always_visible,
            PlacementHit::SizeDown => {
                pl.size = (pl.size - 0.01).clamp(0.07, 0.20);
                pl.center = placement_clamp(pl.center, pl.size, w, h);
            }
            PlacementHit::SizeUp => {
                pl.size = (pl.size + 0.01).clamp(0.07, 0.20);
                pl.center = placement_clamp(pl.center, pl.size, w, h);
            }
            PlacementHit::Save => {
                let Some(mut pl) = menu.placement.take() else {
                    return Some(InGameMenuAction::Close);
                };
                pl.center = placement_clamp(pl.center, pl.size, w, h);
                let mode = settings.mode.index();
                pl.btn.layouts[mode].center = pl.center;
                pl.btn.layouts[mode].size = pl.size;
                if pl.is_new {
                    if settings.custom_buttons.len() <= 64 {
                        settings.custom_buttons.push(pl.btn);
                    }
                } else if let Some(slot) = settings.custom_buttons.get_mut(pl.index) {
                    *slot = pl.btn;
                }
                let _ = settings.save();
                menu.custom_open = true;
                menu.custom_scroll = 0.0;
            }
            PlacementHit::Cancel => {
                menu.placement = None;
                menu.custom_open = true;
            }
            PlacementHit::Delete => {
                let Some(pl) = menu.placement.take() else {
                    return Some(InGameMenuAction::Close);
                };
                if !pl.is_new && pl.index < settings.custom_buttons.len() {
                    settings.custom_buttons.remove(pl.index);
                    let _ = settings.save();
                }
                menu.custom_open = true;
                menu.custom_scroll = 0.0;
            }
            _ => {}
        }
        return Some(InGameMenuAction::Close);
    }
    Some(InGameMenuAction::Close)
}

fn draw_placement_screen(
    ui: &mut Ui,
    lay: Layout,
    menu: &HorizonMenu,
    settings: &Settings,
    open_e: f32,
) {
    let Some(pl) = menu.placement.as_ref() else {
        return;
    };
    let (w, h) = (ui.w, ui.h);
    let a = |c: u32| with_alpha(c, open_e);
    // Dimmed scene/game backdrop.
    ui.fill(0.0, 0.0, w, h, a(col(5, 6, 9, 255)));
    ui.fill(0.0, 0.0, w, h, with_alpha(BG, 0.78 * open_e));
    let (items, panel, btn) = placement_layout(pl, settings, w, h);
    // Stage: safe zone, grid, guide crosshair through the button.
    let sx = panel[0] + panel[2] + 12.0;
    let sw = (w - sx - 12.0).max(80.0);
    let sy = panel[1];
    let sh = (h - panel[1] * 2.0).max(80.0);
    let safe = [
        sx + sw * 0.04,
        sy + sh * 0.06,
        sw * 0.92,
        sh * 0.88,
    ];
    for i in 1..8 {
        let t = i as f32 / 8.0;
        ui.fill(
            sx + sw * t,
            sy,
            1.0,
            sh,
            with_alpha(LINE, 0.45 * open_e),
        );
        ui.fill(
            sx,
            sy + sh * t,
            sw,
            1.0,
            with_alpha(LINE, 0.45 * open_e),
        );
    }
    ui.border(safe[0], safe[1], safe[2], safe[3], 0.0, a(LINE_STRONG));
    ui.fill(safe[0], safe[1], 14.0, 2.0, a(ACCENT));
    ui.fill(safe[0], safe[1], 2.0, 14.0, a(ACCENT));
    let bcx = btn[0] + btn[2] * 0.5;
    let bcy = btn[1] + btn[3] * 0.5;
    ui.fill(sx, bcy, sw, 1.0, with_alpha(ACCENT, 0.35 * open_e));
    ui.fill(bcx, sy, 1.0, sh, with_alpha(ACCENT, 0.35 * open_e));
    // Draggable button.
    cut_plate(
        ui,
        btn[0],
        btn[1],
        btn[2],
        btn[3],
        BTN_CUT,
        with_alpha(if pl.btn.always_visible { BTN_BG } else { SURFACE_2 }, open_e),
        a(ACCENT),
    );
    if pl.btn.icon.is_empty() {
        ui.centered_fit(
            Face::HudMedium,
            12.0,
            [btn[0] + 4.0, btn[1], btn[2] - 8.0, btn[3]],
            a(TEXT),
            &pl.btn.label(),
        );
    } else {
        draw_catalog_icon(
            ui,
            &pl.btn.icon,
            btn[0] + btn[2] * 0.5,
            btn[1] + btn[3] * 0.40,
            (btn[2] * 0.44).clamp(18.0, 34.0),
            a(TEXT),
        );
        ui.centered_fit(
            Face::HudMono,
            9.0,
            [btn[0] + 3.0, btn[1] + btn[3] * 0.58, btn[2] - 6.0, btn[3] * 0.34],
            a(TEXT),
            &ui.fit_text(Face::HudMono, 9.0, &pl.btn.label(), (btn[2] - 8.0).max(8.0)),
        );
    }
    // Control panel (same RUSTDROID surface as the menu).
    ui.fill(
        panel[0],
        panel[1],
        panel[2],
        panel[3],
        with_alpha(SURFACE, 0.96 * open_e),
    );
    ui.border(
        panel[0],
        panel[1],
        panel[2],
        panel[3],
        0.0,
        a(LINE_STRONG),
    );
    ui.fill(panel[0], panel[1], 2.0, panel[3], a(ACCENT));
    ui.text(
        Face::HudDisplay,
        12.5,
        panel[0] + 12.0,
        panel[1] + 12.0,
        a(TEXT),
        "PLACE BUTTON",
    );
    for (hit, r) in &items {
        match *hit {
            PlacementHit::Slot(slot) => {
                let tok = pl.btn.event_slot(slot);
                let label = format!("+{}", custom_token_label(tok));
                let active = !tok.is_empty() && tok != "key.keyboard.unknown";
                custom_text_button(
                    ui,
                    *r,
                    &label,
                    BTN_BG,
                    if active { ACCENT } else { BTN_EDGE_SOFT },
                    if active { TEXT } else { MUTED },
                    open_e,
                );
            }
            PlacementHit::Label => custom_text_button(
                ui,
                *r,
                &format!("LABEL: {}", pl.btn.label()),
                BTN_BG,
                BTN_EDGE,
                BTN_TEXT,
                open_e,
            ),
            PlacementHit::Icon => {
                let label = format!("ICON: {}", icon_name(&pl.btn.icon));
                custom_text_button(
                    ui,
                    *r,
                    &label,
                    BTN_BG,
                    if pl.btn.icon.is_empty() { BTN_EDGE } else { ACCENT },
                    BTN_TEXT,
                    open_e,
                );
            }
            PlacementHit::Always => custom_text_button(
                ui,
                *r,
                if pl.btn.always_visible {
                    "ALWAYS VISIBLE: ON"
                } else {
                    "ALWAYS VISIBLE: OFF"
                },
                if pl.btn.always_visible { BTN_BG } else { SURFACE_2 },
                if pl.btn.always_visible { ACCENT } else { BTN_EDGE },
                BTN_TEXT,
                open_e,
            ),
            PlacementHit::SizeDown => {
                custom_text_button(ui, *r, "SIZE -", BTN_BG, BTN_EDGE, BTN_TEXT, open_e)
            }
            PlacementHit::SizeUp => {
                custom_text_button(ui, *r, "SIZE +", BTN_BG, BTN_EDGE, BTN_TEXT, open_e)
            }
            PlacementHit::Save => custom_text_button(
                ui,
                *r,
                "SAVE",
                BTN_BG,
                ACCENT,
                TEXT,
                open_e,
            ),
            PlacementHit::Cancel => custom_text_button(
                ui,
                *r,
                "CANCEL",
                BTN_BG,
                BTN_EDGE,
                BTN_TEXT,
                open_e,
            ),
            PlacementHit::Delete => custom_text_button(
                ui,
                *r,
                "DELETE BUTTON",
                col(32, 13, 11, 255),
                DANGER,
                TEXT,
                open_e,
            ),
            _ => {}
        }
    }
    if pl.icon_picker {
        ui.fill(sx, sy, sw, sh, with_alpha(BG, 0.88 * open_e));
        ui.text(
            Face::HudDisplay,
            12.5,
            sx + 4.0,
            sy + 8.0,
            a(TEXT),
            "ICON CATALOG",
        );
        let (cells, _) = placement_icon_grid(pl, w, h);
        for (hit, r) in cells {
            match hit {
                PlacementHit::PickCancel => {
                    custom_text_button(ui, r, "CANCEL", BTN_BG, BTN_EDGE, TEXT, open_e)
                }
                PlacementHit::IconChoice(idx) => {
                    let id = placement_icon_id(idx);
                    let selected = pl.btn.icon == id;
                    cut_plate(
                        ui,
                        r[0],
                        r[1],
                        r[2],
                        r[3],
                        BTN_CUT,
                        with_alpha(if selected { SURFACE_3 } else { BTN_BG }, open_e),
                        with_alpha(if selected { ACCENT } else { BTN_EDGE_SOFT }, open_e),
                    );
                    if id.is_empty() {
                        ui.centered_fit(
                            Face::HudMono,
                            8.0,
                            [r[0] + 2.0, r[1], r[2] - 4.0, r[3]],
                            a(TEXT),
                            "NONE",
                        );
                    } else {
                        draw_catalog_icon(
                            ui,
                            id,
                            r[0] + r[2] * 0.5,
                            r[1] + r[3] * 0.40,
                            24.0,
                            a(if selected { ACCENT_HOT } else { TEXT }),
                        );
                        let name = ui.fit_text(Face::HudMono, 7.5, placement_icon_name(idx), r[2] - 4.0);
                        ui.centered_fit(
                            Face::HudMono,
                            7.5,
                            [r[0] + 2.0, r[1] + r[3] * 0.64, r[2] - 4.0, r[3] * 0.32],
                            a(MUTED),
                            &name,
                        );
                    }
                }
                _ => {}
            }
        }
    }
    if let Some(slot) = pl.slot_picker {
        ui.fill(sx, sy, sw, sh, with_alpha(BG, 0.82 * open_e));
        ui.text(
            Face::HudMono,
            10.0,
            sx + 4.0,
            sy + 8.0,
            a(MUTED),
            &format!("PICK KEY {}", slot + 1),
        );
        let (tokens, _) = placement_token_layout(w, h);
        for (hit, r) in tokens {
            match hit {
                PlacementHit::PickCancel => {
                    custom_text_button(ui, r, "CANCEL", BTN_BG, BTN_EDGE, TEXT, open_e)
                }
                PlacementHit::Token(idx) => {
                    if let Some((_, short)) = CUSTOM_TOKENS.get(idx) {
                        let cur = pl.btn.event_slot(slot) == CUSTOM_TOKENS[idx].0;
                        custom_text_button(
                            ui,
                            r,
                            short,
                            BTN_BG,
                            if cur { ACCENT } else { BTN_EDGE_SOFT },
                            if cur { TEXT } else { BTN_TEXT },
                            open_e,
                        );
                    }
                }
                _ => {}
            }
        }
    }
    let _ = lay;
}

fn draw_menu(ui: &mut Ui, menu: &HorizonMenu, settings: &Settings) {
    let open_e = menu.anim.open_visual();
    if open_e <= 0.002 {
        return;
    }
    let base = layout(ui.w, ui.h);
    // 1) Full-screen animated 2.5D shader scene (fs_scene) instead of the old
    // flat scrim + PNG gear: background, platform, orbits, Rust gear, voxels,
    // embers, scanlines, grain. Fades with the menu open progress.
    draw_scene(ui, base, &menu.anim, open_e);
    // 2) Launcher-style skewed wipe bars sweep across the scene while opening.
    draw_wipe(ui, &menu.anim);
    if menu.placement.is_some() {
        draw_placement_screen(ui, base, menu, settings, open_e);
        return;
    }
    let start = ui.batch.vertices.len();
    // Panel settles up 8dp while easing in (fits the 8dp compact margin).
    let dy = (1.0 - ease_out_power3(menu.anim.open_raw)) * 8.0;
    let lay = shift_layout(base, dy);

    // 3) Dark local backing panel over the scene: readable text, scene glows
    // through faintly and stays vivid in the free right zone.
    ui.fill(
        lay.panel[0],
        lay.panel[1],
        lay.panel[2],
        lay.panel[3],
        with_alpha(SURFACE, PANEL_ALPHA * open_e),
    );
    // Soft vertical sheen/hairline structure (flat, no glass blur).
    ui.fill(
        lay.panel[0],
        lay.panel[1],
        lay.panel[2],
        1.0,
        with_alpha(LINE_STRONG, open_e),
    );
    ui.border(
        lay.panel[0],
        lay.panel[1],
        lay.panel[2],
        lay.panel[3],
        0.0,
        with_alpha(LINE_STRONG, open_e),
    );
    ui.fill(
        lay.panel[0],
        lay.panel[1],
        2.0,
        lay.panel[3],
        with_alpha(ACCENT, open_e),
    );
    registration_marks(ui, lay.panel, open_e);

    draw_header(ui, lay, open_e);
    draw_nav(ui, lay, &menu.anim, open_e);

    let maxs = max_scroll(menu.tab, lay.content[3]);
    let scroll = if animations_disabled() {
        menu.scroll
    } else {
        menu.anim.scroll_vis
    }
    .clamp(0.0, maxs);
    if menu.custom_open {
        ui.clipped(lay.content, |ui| {
            draw_custom_screen(ui, lay, menu, settings, open_e)
        });
    } else {
        ui.clipped(lay.content, |ui| {
            draw_rows(ui, lay, menu, scroll, settings, open_e)
        });
    }
    if maxs > 0.5 && !menu.custom_open {
        // Visible thin scrollbar: hairline track + bright accent thumb.
        let track = [
            lay.content[0] + lay.content[2] - 5.0,
            lay.content[1] + 4.0,
            3.0,
            (lay.content[3] - 8.0).max(12.0),
        ];
        ui.fill(
            track[0],
            track[1],
            track[2],
            track[3],
            with_alpha(LINE, open_e),
        );
        let thumb_h =
            (track[3] * lay.content[3] / (lay.content[3] + maxs)).clamp(28.0, track[3]);
        let t = (scroll / maxs).clamp(0.0, 1.0);
        let dragging = matches!(menu.gesture, Some(Gesture::Press { moved: true, .. }));
        ui.fill(
            track[0],
            track[1] + (track[3] - thumb_h) * t,
            track[2],
            thumb_h,
            with_alpha(if dragging { ACCENT } else { ACCENT_HOT }, open_e),
        );
    }

    draw_footer(ui, lay, open_e);

    // Panel reveal scale (0.96 -> 1.0) about its centre; vertices only, so hit
    // tests and layout are untouched.
    let scale = 0.96 + 0.04 * open_e;
    if (scale - 1.0).abs() > 0.0005 {
        let (s, d) = (ui.batch.scale, ui.density);
        let cx = (base.panel[0] + base.panel[2] * 0.5) * d / s;
        let cy = (base.panel[1] + base.panel[3] * 0.5) * d / s;
        ui.batch.scale_since(start, cx, cy, scale, scale);
    }
}

/// Full-screen 2.5D shader backdrop: one quad with `Blend::IngameScene`,
/// parameters for the Rust gear/R atlas rects, anchor in the free right zone,
/// pointer parallax, spin-up, pulse and open progress.
fn draw_scene(ui: &mut Ui, lay: Layout, anim: &AnimState, open_e: f32) {
    let (Some(gear), Some(r)) = (
        ui.atlas.sprites.get(RUST_GEAR_SPRITE).copied(),
        ui.atlas.sprites.get(RUST_R_SPRITE).copied(),
    ) else {
        // Fallback (boot atlas before resources): flat graphite.
        ui.fill(0.0, 0.0, ui.w, ui.h, with_alpha(BG, open_e));
        return;
    };
    let disabled = animations_disabled();
    let aspect = ui.w / ui.h.max(1.0);
    // Scene coordinates are height-normalized with y up (prototype LiquidScene).
    let (anchor_x, anchor_y) = if lay.compact {
        (0.04 * aspect, 0.05)
    } else {
        let free_cx = (lay.panel[0] + lay.panel[2] + ui.w) * 0.5;
        ((free_cx - ui.w * 0.5) / ui.h.max(1.0), 0.06)
    };
    let gear_scale = if lay.compact { 0.78 } else { SCENE_SCALE };
    let pulse = if disabled {
        0.0
    } else {
        anim.pulse.clamp(0.0, 1.0)
    };
    let time = if disabled { 0.0 } else { anim.time };
    let angle = if disabled {
        GEAR_REST_ANGLE
    } else {
        anim.gear_angle
    };
    let spin_fx = if disabled {
        0.0
    } else {
        (anim.gear_vel / GEAR_SPEED).clamp(0.0, 1.0) * 0.55 + pulse * 0.9
    };
    let r_glow = if disabled {
        0.28
    } else {
        (0.30 + 0.12 * (anim.time * 1.6).sin() + 0.55 * pulse).clamp(0.0, 1.2)
    };
    let arc = if disabled {
        1.0
    } else {
        open_e.clamp(0.0, 1.0)
    };
    let ptr_x = if disabled { 0.0 } else { anim.ptr_x };
    let ptr_y = if disabled { 0.0 } else { anim.ptr_y };
    ui.batch.scene = [
        [time, open_e, angle, spin_fx],
        [anchor_x, anchor_y, gear_scale, r_glow],
        [ptr_x, ptr_y, if disabled { 0.0 } else { 1.0 }, arc],
        [gear.u0, gear.v0, gear.u1, gear.v1],
        [r.u0, r.v0, r.u1, r.v1],
        [pulse, 0.15, 0.25, 0.15 + 0.10 * pulse],
    ];
    let (s, d) = (ui.batch.scale, ui.density);
    let to = |x: f32, y: f32| [x * d / s, y * d / s];
    let start = ui.batch.vertices.len();
    ui.batch.quad(
        [to(0.0, 0.0), to(ui.w, 0.0), to(ui.w, ui.h), to(0.0, ui.h)],
        [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
        u32::MAX,
    );
    ui.batch.blend_since(start, Blend::IngameScene);
}

/// Launcher "section wipe": skewed graphite/steel/orange bars sweep left to
/// right behind the panel during the open transition.
fn draw_wipe(ui: &mut Ui, anim: &AnimState) {
    if animations_disabled() {
        return;
    }
    let raw = anim.open_raw;
    if raw <= 0.001 || raw >= 0.999 {
        return;
    }
    let alpha = (raw * std::f32::consts::PI).sin().clamp(0.0, 1.0);
    let (w, h) = (ui.w, ui.h);
    let (s, d) = (ui.batch.scale, ui.density);
    let to = |x: f32, y: f32| [x * d / s, y * d / s];
    let atlas = ui.atlas;
    let sweep = -0.35 * w + ease_out_power3(raw) * 1.75 * w;
    let skew = h * 0.42;
    let bars = [
        (0.0, 0.14, ACCENT, 0.30),
        (0.16, 0.20, col(148, 173, 199, 255), 0.16),
        (0.40, 0.06, ACCENT_HOT, 0.34),
    ];
    for (off, wf, color, a) in bars {
        let bw = w * wf;
        let x = sweep + off * w;
        let corners = [
            to(x, 0.0),
            to(x + bw, 0.0),
            to(x + bw - skew, h),
            to(x - skew, h),
        ];
        ui.batch
            .fill_quad(atlas, corners, with_alpha(color, alpha * a));
    }
}

fn draw_header(ui: &mut Ui, lay: Layout, alpha: f32) {
    let [x, y, w, h] = lay.header;
    let a = |c: u32| with_alpha(c, alpha);
    ui.fill(x + 14.0, y + 13.0, 8.0, 8.0, a(ACCENT));
    ui.fill(x + 14.0, y + 25.0, 4.0, 4.0, a(MUTED));
    ui.text(
        Face::HudDisplay,
        15.0,
        x + 30.0,
        y + 7.0,
        a(TEXT),
        "RUSTDROID // MENU",
    );
    ui.text(
        Face::HudMono,
        9.0,
        x + 30.0,
        y + 26.0,
        a(MUTED),
        "fork of horizon",
    );
    hairline(ui, x + 14.0, y + h - 1.0, w - 28.0, a(LINE));
}

fn draw_nav(ui: &mut Ui, lay: Layout, anim: &AnimState, alpha: f32) {
    let compact = lay.compact;
    let rects = nav_rects(lay);
    let disabled = animations_disabled();

    // Sliding orange 2px indicator (spring k=140, ζ=0.55), interpolated between
    // adjacent nav slots so switching tabs reads as one continuous move.
    let pos = anim.nav_pos.clamp(0.0, 3.0);
    let i0 = (pos.floor() as usize).min(3);
    let i1 = (i0 + 1).min(3);
    let ind = lerp_rect(rects[i0].0, rects[i1].0, (pos - i0 as f32).clamp(0.0, 1.0));
    let ind_alpha = alpha
        * if disabled {
            1.0
        } else {
            ease_out_power3((anim.open_raw * OPEN_SECS - 0.10) / 0.22)
        };
    if ind_alpha > 0.01 {
        ui.fill(
            ind[0],
            ind[1],
            ind[2],
            ind[3],
            with_alpha(BTN_BG, 0.92 * ind_alpha),
        );
        if compact {
            ui.fill(
                ind[0] + 6.0,
                ind[1] + ind[3] - 2.0,
                ind[2] - 12.0,
                2.0,
                with_alpha(ACCENT, ind_alpha),
            );
        } else {
            ui.fill(
                ind[0],
                ind[1] + 4.0,
                2.0,
                ind[3] - 8.0,
                with_alpha(ACCENT, ind_alpha),
            );
        }
    }

    for (i, (r, label, target)) in rects.into_iter().enumerate() {
        let is_active = match target {
            NavTarget::Resume => false,
            NavTarget::Tab(t) => t == anim.tab,
        };
        // Nav cascade: y 12 -> 0 and opacity 0 -> 1, stagger 0.035 s.
        let delay = STAGGER_DELAY + i as f32 * STAGGER_SECS;
        let local = if disabled {
            1.0
        } else {
            ((anim.open_raw * OPEN_SECS - delay) / ROW_REVEAL_SECS).clamp(0.0, 1.0)
        };
        if local <= 0.0 {
            continue;
        }
        let eased = ease_out_expo(local);
        let ny = (1.0 - eased) * 12.0;
        let r_draw = scale_rect(
            [r[0], r[1] + ny, r[2], r[3]],
            anim.press_scale(NAV_KEY_BASE + i as u32),
        );
        let ink_alpha = alpha * eased;
        let color = if is_active { TEXT } else { NAV_TEXT };
        let size = if compact { 10.0 } else { 11.5 };
        let face = if is_active {
            Face::HudDisplay
        } else {
            Face::HudMedium
        };
        let fitted = ui.fit_text(face, size, label, r_draw[2] - 12.0);
        // The active label gives a tiny elastic pop on tab change.
        let pop = if is_active && !disabled && anim.nav_pulse_index == i {
            let t = (anim.nav_pulse_t / RELEASE_SECS).clamp(0.0, 1.0);
            1.0 + 0.06 * (1.0 - ease_out_elastic(t))
        } else {
            1.0
        };
        let (tx, ty) = if compact {
            let tw = ui.measure(face, size, &fitted);
            (r_draw[0] + (r_draw[2] - tw) / 2.0, r_draw[1] + 15.0)
        } else {
            (r_draw[0] + 12.0, r_draw[1] + 14.0)
        };
        let start = ui.batch.vertices.len();
        let tw = ui.text(face, size, tx, ty, with_alpha(color, ink_alpha), &fitted);
        if (pop - 1.0).abs() > 0.001 {
            let (s, d) = (ui.batch.scale, ui.density);
            let cx = (tx + tw * 0.5) * d / s;
            let cy = (ty + size * 0.72) * d / s;
            ui.batch.scale_since(start, cx, cy, pop, pop);
        }
        if !compact {
            hairline(ui, r[0], r[1] + r[3], r[2], with_alpha(LINE, ink_alpha));
        }
    }
}

fn draw_footer(ui: &mut Ui, lay: Layout, alpha: f32) {
    let [x, y, w, h] = lay.footer;
    let a = |c: u32| with_alpha(c, alpha);
    hairline(ui, x + 14.0, y, w - 28.0, a(LINE));
    ui.text(
        Face::HudMono,
        9.0,
        x + 14.0,
        y + 5.0,
        a(MUTED),
        "TOUCH CONTROLS",
    );
    let right = "TAP OUTSIDE TO RESUME";
    let tw = ui.measure(Face::HudMono, 9.0, right);
    if w > 360.0 {
        ui.text(
            Face::HudMono,
            9.0,
            x + w - tw - 14.0,
            y + 4.0,
            a(MUTED),
            right,
        );
    }
    let _ = h;
}

fn draw_rows(
    ui: &mut Ui,
    lay: Layout,
    menu: &HorizonMenu,
    scroll: f32,
    settings: &Settings,
    open_e: f32,
) {
    let disabled = animations_disabled();
    for (i, item) in rows(menu.tab).iter().enumerate() {
        let r = row_rect(menu.tab, lay.content, scroll, i);
        if r[1] + r[3] < lay.content[1] || r[1] > lay.content[1] + lay.content[3] {
            continue;
        }
        // Launcher-style content cascade: y 12 -> 0, opacity 0 -> 1, 0.035 s
        // stagger. Capped so scrolled lists remain responsive.
        let delay = STAGGER_DELAY + (i.min(9) as f32) * STAGGER_SECS;
        let local = if disabled {
            1.0
        } else {
            ((menu.anim.tab_elapsed - delay) / ROW_REVEAL_SECS).clamp(0.0, 1.0)
        };
        if local <= 0.0 {
            continue;
        }
        let eased = ease_out_expo(local);
        let alpha = eased * open_e;
        let r_draw = [r[0], r[1] + (1.0 - eased) * 12.0, r[2], r[3]];
        draw_row(
            ui,
            *item,
            r_draw,
            settings,
            menu.video,
            menu.pressed == Some(i),
            &menu.anim,
            i,
            alpha,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_row(
    ui: &mut Ui,
    item: Item,
    r: [f32; 4],
    settings: &Settings,
    video: VideoState,
    pressed: bool,
    anim: &AnimState,
    index: usize,
    alpha: f32,
) {
    let [x, y, w, h] = r;
    match item {
        Item::Section(label) => {
            ui.fill(x, y + 14.0, 3.0, 8.0, with_alpha(ACCENT, alpha));
            let tw = ui.text(
                Face::HudMono,
                10.0,
                x + 9.0,
                y + 8.0,
                with_alpha(MUTED, alpha),
                label,
            );
            hairline(
                ui,
                x + 9.0 + tw + 8.0,
                y + 15.0,
                w - tw - 25.0,
                with_alpha(LINE, alpha),
            );
        }
        Item::Title(label) => {
            ui.text(
                Face::HudDisplay,
                18.0,
                x,
                y + 8.0,
                with_alpha(TEXT, alpha),
                label,
            );
        }
        Item::Note(label) => {
            let fitted = ui.fit_text(Face::HudMono, 10.0, label, w);
            ui.text(
                Face::HudMono,
                10.0,
                x,
                y + 6.0,
                with_alpha(MUTED, alpha),
                &fitted,
            );
        }
        Item::Toggle(t) => draw_toggle(ui, t, r, settings, video, anim, index, alpha),
        Item::Segment(s) => draw_segment(ui, s, r, settings, anim, index, alpha),
        Item::Slider(s) => draw_slider(ui, s, r, settings, video, anim, index, alpha),
        Item::Button(b) => draw_action_button(ui, b, r, anim, index, alpha),
        Item::CustomManage => {
            let key = ROW_KEY_BASE + index as u32;
            let br = scale_rect([x, y + 4.0, w, BTN_H], anim.press_scale(key));
            let held = anim.press_held && anim.press_key == key;
            let fill = if held { BTN_PRESSED } else { BTN_BG };
            cut_plate(
                ui,
                br[0],
                br[1],
                br[2],
                br[3],
                BTN_CUT,
                with_alpha(fill, alpha),
                with_alpha(if held { ACCENT } else { BTN_EDGE }, alpha),
            );
            ui.fill(
                br[0] + 1.0,
                br[1] + 12.0,
                2.0,
                br[3] - 24.0,
                with_alpha(ACCENT, alpha),
            );
            let n = settings.custom_buttons.len();
            let label = format!("CUSTOM BUTTONS  ({n})  >");
            ui.centered_fit(
                Face::HudMedium,
                12.0,
                [br[0] + 12.0, br[1], br[2] - 24.0, br[3]],
                with_alpha(TEXT, alpha),
                &label,
            );
        }
    }
    if pressed {
        ui.fill(x, y, 2.0, h, with_alpha(FOCUS, alpha));
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_toggle(
    ui: &mut Ui,
    t: Toggle,
    r: [f32; 4],
    settings: &Settings,
    video: VideoState,
    anim: &AnimState,
    index: usize,
    alpha: f32,
) {
    let [x, y, w, h] = r;
    let a = |c: u32| with_alpha(c, alpha);
    let on = t.get(settings, &video);
    let label = ui.fit_text(Face::HudMedium, 12.0, t.label(), w - 112.0);
    ui.text(Face::HudMedium, 12.0, x, y + 17.0, a(TEXT), &label);
    let state = if on { "ON" } else { "OFF" };
    // 48x26dp switch (Bedrock-like track with a clear thumb, ≥48dp touch row).
    let (sw, sh) = (48.0, 26.0);
    let key = ROW_KEY_BASE + index as u32;
    let sr = scale_rect(
        [x + w - sw, y + (h - sh) * 0.5 - 1.0, sw, sh],
        anim.press_scale(key),
    );
    let state_w = ui.measure(Face::HudMono, 9.5, state);
    ui.text(
        Face::HudMono,
        9.5,
        sr[0] - state_w - 10.0,
        y + 21.0,
        if on { a(ACCENT) } else { a(MUTED) },
        state,
    );
    let held = anim.press_held && anim.press_key == key;
    let fill = if on {
        CTRL_ACTIVE
    } else if held {
        CTRL_PRESSED
    } else {
        CTRL_TRACK
    };
    ui.rounded(sr[0], sr[1], sr[2], sr[3], 4.0, a(fill));
    ui.border(
        sr[0],
        sr[1],
        sr[2],
        sr[3],
        4.0,
        a(if on { CTRL_EDGE } else { CTRL_EDGE_SOFT }),
    );
    // Thumb: small rounded square; the accent stays a small detail when on.
    let th = 18.0;
    let tx = if on {
        sr[0] + sr[2] - th - 4.0
    } else {
        sr[0] + 4.0
    };
    let ty = sr[1] + (sr[3] - th) * 0.5;
    ui.rounded(tx, ty, th, th, 3.0, a(if on { ACCENT } else { CTRL_THUMB }));
    if on {
        ui.fill(tx + 8.0, ty + 5.0, 2.0, 8.0, a(ON_ACCENT));
    }
    hairline(ui, x, y + h - 1.0, w, a(LINE));
}

fn draw_segment(
    ui: &mut Ui,
    seg: Segment,
    r: [f32; 4],
    settings: &Settings,
    anim: &AnimState,
    index: usize,
    alpha: f32,
) {
    let [x, y, w, _h] = r;
    let a = |c: u32| with_alpha(c, alpha);
    ui.text(Face::HudMedium, 12.0, x, y + 7.0, a(TEXT), seg.label());
    let opts = seg.options();
    let n = opts.len() as f32;
    let gap = 4.0;
    let cell = (w - gap * (n - 1.0)) / n;
    let oy = y + SEG_TOP;
    let sel = seg.current(settings);
    for (i, label) in opts.iter().enumerate() {
        let rx = x + i as f32 * (cell + gap);
        let key = SEG_KEY_BASE + index as u32 * 16 + i as u32;
        let cr = scale_rect([rx, oy, cell, SEG_H], anim.press_scale(key));
        let active = i == sel;
        let held = anim.press_held && anim.press_key == key;
        // RUSTDROID language: dark flat plate + hairline; active = solid Rust
        // orange with dark ink (launcher `.seg-btn.is-active`); pressed darkens.
        let (fill, edge) = if active {
            (
                if held { col(224, 75, 22, 255) } else { ACCENT },
                ACCENT_HOT,
            )
        } else if held {
            (BTN_PRESSED, ACCENT)
        } else {
            (BTN_BG, BTN_EDGE_SOFT)
        };
        cut_plate(ui, cr[0], cr[1], cr[2], cr[3], BTN_CUT, a(fill), a(edge));
        let color = if active { ON_ACCENT } else { BTN_TEXT };
        ui.centered_fit(
            Face::HudMedium,
            11.5,
            [cr[0] + 6.0, cr[1], cr[2] - 12.0, cr[3]],
            a(color),
            label,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_slider(
    ui: &mut Ui,
    s: Slider,
    r: [f32; 4],
    settings: &Settings,
    video: VideoState,
    anim: &AnimState,
    index: usize,
    alpha: f32,
) {
    let [x, y, w, _h] = r;
    let a = |c: u32| with_alpha(c, alpha);
    let enabled = s.enabled(settings);
    let (min, max, _) = s.range();
    let v = s.get(settings, &video).clamp(min, max);
    let t = ((v - min) / (max - min).max(f32::EPSILON)).clamp(0.0, 1.0);
    let label_color = if enabled { TEXT } else { MUTED };
    ui.text(Face::HudMedium, 12.0, x, y + 7.0, a(label_color), s.label());
    let vt = s.value_text(v);
    let vw = ui.measure(Face::HudMono, 10.0, &vt);
    ui.text(
        Face::HudMono,
        10.0,
        x + w - vw,
        y + 10.0,
        a(if enabled { ACCENT } else { MUTED }),
        &vt,
    );
    let x0 = x + 12.0;
    let x1 = x + w - 12.0;
    let ty = y + 44.0;
    ui.fill(x0, ty, x1 - x0, 2.0, a(LINE_STRONG));
    ui.fill(
        x0,
        ty,
        (x1 - x0) * t,
        2.0,
        a(if enabled { CTRL_THUMB } else { MUTED }),
    );
    // Quarter ticks, telemetry style.
    for q in 1..4 {
        let tx = x_out(x0, x1, q as f32 / 4.0);
        ui.fill(tx, ty + 5.0, 1.0, 3.0, a(LINE));
    }
    let key = ROW_KEY_BASE + index as u32;
    let kr = scale_rect(
        [x0 + (x1 - x0) * t - 8.0, ty - 11.0, 16.0, 24.0],
        anim.press_scale(key),
    );
    ui.rounded(
        kr[0],
        kr[1],
        kr[2],
        kr[3],
        3.0,
        a(if enabled {
            if anim.press_held && anim.press_key == key {
                CTRL_PRESSED
            } else {
                CTRL_ACTIVE
            }
        } else {
            CTRL_TRACK
        }),
    );
    ui.border(
        kr[0],
        kr[1],
        kr[2],
        kr[3],
        3.0,
        a(if enabled { CTRL_EDGE } else { CTRL_EDGE_SOFT }),
    );
    // Small light grip bar (high contrast on the gray plate).
    ui.fill(
        kr[0] + kr[2] * 0.5 - 1.0,
        kr[1] + 6.0,
        2.0,
        kr[3] - 12.0,
        a(if enabled { TEXT } else { MUTED }),
    );
    hairline(ui, x, y + r[3] - 1.0, w, a(LINE));
}

fn x_out(x0: f32, x1: f32, t: f32) -> f32 {
    x0 + (x1 - x0) * t
}

fn draw_action_button(
    ui: &mut Ui,
    b: Button,
    r: [f32; 4],
    anim: &AnimState,
    index: usize,
    alpha: f32,
) {
    let [x, y, w, _h] = r;
    let a = |c: u32| with_alpha(c, alpha);
    let danger = b == Button::ExitConfirm;
    let key = ROW_KEY_BASE + index as u32;
    let br = scale_rect([x, y + 4.0, w, BTN_H], anim.press_scale(key));
    let held = anim.press_held && anim.press_key == key;
    let fill = if danger {
        if held {
            col(22, 8, 7, 255)
        } else {
            col(32, 13, 11, 255)
        }
    } else if held {
        BTN_PRESSED
    } else {
        BTN_BG
    };
    let edge = if held {
        ACCENT
    } else if danger {
        DANGER
    } else {
        BTN_EDGE
    };
    cut_plate(ui, br[0], br[1], br[2], br[3], BTN_CUT, a(fill), a(edge));
    if danger {
        ui.fill(br[0] + 1.0, br[1] + 10.0, 3.0, br[3] - 20.0, a(DANGER));
    } else {
        ui.fill(br[0] + 1.0, br[1] + 12.0, 2.0, br[3] - 24.0, a(ACCENT));
    }
    ui.centered_fit(
        Face::HudMedium,
        12.0,
        [br[0] + 12.0, br[1], br[2] - 24.0, br[3]],
        a(TEXT),
        b.label(),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_row_hit_tests_to_itself() {
        let content = [0.0, 0.0, 320.0, 500.0];
        for tab in [Tab::Controls, Tab::Video, Tab::Exit] {
            for i in 0..rows(tab).len() {
                let r = row_rect(tab, content, 0.0, i);
                let p = [r[0] + 4.0, r[1] + r[3] * 0.5];
                assert_eq!(hit_row(tab, content, 0.0, p), Some(i), "{tab:?} row {i}");
            }
        }
    }

    #[test]
    fn scrolling_moves_rows_without_losing_hits() {
        let content = [0.0, 0.0, 320.0, 500.0];
        let scroll = 40.0;
        let r = row_rect(Tab::Controls, content, scroll, 3);
        assert_eq!(
            hit_row(Tab::Controls, content, scroll, [r[0] + 2.0, r[1] + 2.0]),
            Some(3)
        );
    }

    #[test]
    fn slider_writes_a_direct_setting() {
        let mut s = Settings::default();
        let before = s.circle_size;
        let rect = [0.0, 0.0, 200.0, 68.0];
        assert!(slider_value(Slider::CircleSize, rect, 190.0, &mut s).is_none());
        assert!(s.circle_size > before);
    }

    #[test]
    fn slider_actions_use_the_host_path() {
        let mut s = Settings::default();
        let rect = [0.0, 0.0, 200.0, 68.0];
        assert!(matches!(
            slider_value(Slider::Sensitivity, rect, 100.0, &mut s),
            Some(InGameMenuAction::SetTouchSensitivity(_))
        ));
    }

    #[test]
    fn easing_curves_have_launcher_endpoints() {
        for f in [ease_out_power3, ease_out_expo, ease_out_elastic] {
            assert!((f(0.0)).abs() < 0.001, "f(0) = {}", f(0.0));
            assert!((f(1.0) - 1.0).abs() < 0.001, "f(1) = {}", f(1.0));
            assert!(f(0.5) > 0.5, "midpoint should be eased out");
        }
        // Elastic release overshoots past 1 before settling.
        assert!((0..=20).any(|i| ease_out_elastic(i as f32 / 20.0) > 1.01));
    }

    #[test]
    fn open_gear_and_indicator_animate_from_dt() {
        let mut a = AnimState::default();
        let start = Instant::now();
        let mut now = start;
        // 60 frames at ~16.7 ms: menu opens, gear spins up, nav spring settles.
        for _ in 0..60 {
            now += std::time::Duration::from_micros(16_667);
            a.step_inner(now, true, Tab::Exit, 0.0, 3.0, false);
        }
        assert!((a.open_raw - 1.0).abs() < 0.001);
        assert!(a.gear_vel > 0.1 && a.gear_vel <= GEAR_SPEED + 0.001);
        assert!(a.gear_angle != GEAR_REST_ANGLE);
        assert!((a.nav_pos - 3.0).abs() < 0.02, "nav pos {}", a.nav_pos);
        assert!(a.tab_elapsed > 0.5);
        // Closing eases back and the gear winds down.
        for _ in 0..40 {
            now += std::time::Duration::from_micros(16_667);
            a.step_inner(now, false, Tab::Exit, 0.0, 3.0, false);
        }
        assert!(a.open_raw.abs() < 0.001);
        assert!(a.gear_vel < 0.05);
        // The spring is underdamped (ζ = 0.55): it overshoots the target at most once.
        let mut b = AnimState::default();
        let mut now = start;
        let mut peak = b.nav_pos;
        for _ in 0..30 {
            now += std::time::Duration::from_micros(16_667);
            b.step_inner(now, true, Tab::Exit, 0.0, 3.0, false);
            peak = peak.max(b.nav_pos);
        }
        assert!(peak > 3.02 && peak < 3.6, "spring overshoot {peak}");
    }

    #[test]
    fn reduced_motion_snaps_everything_static() {
        let mut a = AnimState::default();
        a.press(ROW_KEY_BASE);
        let start = Instant::now();
        let mut now = start;
        for _ in 0..10 {
            now += std::time::Duration::from_micros(16_667);
            a.step_inner(now, true, Tab::Controls, 12.0, 1.0, true);
        }
        assert_eq!(a.open_raw, 1.0);
        assert_eq!(a.gear_angle, GEAR_REST_ANGLE);
        assert_eq!(a.gear_vel, 0.0);
        assert_eq!(a.nav_pos, 1.0);
        assert_eq!(a.scroll_vis, 12.0);
        assert_eq!(a.press_scale_inner(ROW_KEY_BASE, true), 1.0);
        a.step_inner(now, false, Tab::Controls, 0.0, 1.0, true);
        assert_eq!(a.open_raw, 0.0);
    }

    #[test]
    fn press_release_springs_back_without_layout_shift() {
        let mut a = AnimState::default();
        a.press(ROW_KEY_BASE + 3);
        assert_eq!(a.press_scale_inner(ROW_KEY_BASE + 3, false), PRESS_SCALE);
        a.release_press();
        let start = Instant::now();
        let mut now = start;
        let mut max_scale = 0.0f32;
        for _ in 0..40 {
            now += std::time::Duration::from_micros(16_667);
            a.step_inner(now, true, Tab::Controls, 0.0, 1.0, false);
            max_scale = max_scale.max(a.press_scale_inner(ROW_KEY_BASE + 3, false));
        }
        assert!(max_scale <= 1.02 && max_scale > 0.99, "max {max_scale}");
        assert_eq!(a.press_scale_inner(ROW_KEY_BASE + 4, false), 1.0);
        // Scaled rect keeps the same centre (no layout shift).
        let r = [10.0, 20.0, 100.0, 48.0];
        let s = scale_rect(r, 0.97);
        assert!((s[0] + s[2] * 0.5 - 60.0).abs() < 0.001);
        assert!((s[1] + s[3] * 0.5 - 44.0).abs() < 0.001);
    }

    #[test]
    fn tab_switch_restarts_content_reveal() {
        let mut a = AnimState::default();
        let start = Instant::now();
        let mut now = start;
        a.step_inner(now, true, Tab::Controls, 0.0, 1.0, false);
        for _ in 0..30 {
            now += std::time::Duration::from_micros(16_667);
            a.step_inner(now, true, Tab::Controls, 0.0, 1.0, false);
        }
        assert!(a.tab_elapsed > 0.4);
        now += std::time::Duration::from_micros(16_667);
        a.step_inner(now, true, Tab::Video, 0.0, 2.0, false);
        assert_eq!(a.tab_elapsed, 0.0);
        assert_eq!(a.scroll_vis, 0.0);
        assert_eq!(a.nav_pulse_index, 2);
    }

    fn smoke_atlas() -> HudAtlas {
        use crate::hud::Rect;
        let mut atlas = HudAtlas::boot();
        let rect = |u0: f32, v0: f32| Rect {
            u0,
            v0,
            u1: u0 + 0.08,
            v1: v0 + 0.08,
            w: 512,
            h: 512,
        };
        atlas
            .sprites
            .insert(RUST_GEAR_SPRITE.into(), rect(0.40, 0.40));
        atlas.sprites.insert(RUST_R_SPRITE.into(), rect(0.60, 0.40));
        atlas
    }

    #[test]
    fn host_smoke_draws_all_tabs_and_gear_within_bounds() {
        let atlas = smoke_atlas();
        let settings = Settings::default();
        let gear = atlas.sprites[RUST_GEAR_SPRITE];
        let rr = atlas.sprites[RUST_R_SPRITE];
        for tab in [Tab::Controls, Tab::Video, Tab::Exit] {
            for window in [[1600u32, 900u32], [2400, 1080]] {
                let mut batch = HudBatch::new(window);
                let mut menu = HorizonMenu::default();
                menu.tab = tab;
                menu.anim.was_open = true;
                menu.anim.open_raw = 1.0;
                menu.anim.tab = tab;
                menu.anim.tab_elapsed = 99.0;
                menu.anim.nav_pos = nav_target_index(tab);
                menu.anim.gear_angle = 0.35;
                let before = batch.vertices.len();
                draw(&mut menu, &mut batch, &atlas, &settings, true, false);
                assert!(batch.vertices.len() > before + 100, "{tab:?} drew nothing");
                let (w, h) = (batch.width, batch.height);
                // Full-screen shader scene quad with the gear/R atlas rects.
                assert!(
                    batch.blends.iter().any(|(_, b)| *b == Blend::IngameScene),
                    "scene blend missing on {tab:?}"
                );
                assert_eq!(batch.scene[3], [gear.u0, gear.v0, gear.u1, gear.v1]);
                assert_eq!(batch.scene[4], [rr.u0, rr.v0, rr.u1, rr.v1]);
                assert_eq!(batch.scene[0][1], 1.0);
                let scene_verts = batch
                    .vertices
                    .iter()
                    .filter(|v| (v.uv[0] <= 1.0 && v.uv[1] <= 1.0) && v.color == u32::MAX)
                    .count();
                assert!(scene_verts >= 6, "scene quad missing on {tab:?}");
                for v in &batch.vertices {
                    assert!(v.pos[0].is_finite() && v.pos[1].is_finite());
                    assert!(
                        v.pos[0] >= -1.0 && v.pos[0] <= w + 1.0,
                        "{tab:?} x {} outside 0..{w}",
                        v.pos[0]
                    );
                    assert!(
                        v.pos[1] >= -1.0 && v.pos[1] <= h + 1.0,
                        "{tab:?} y {} outside 0..{h}",
                        v.pos[1]
                    );
                }
            }
        }
    }

    #[test]
    fn host_smoke_draws_button_and_respects_reduced_motion() {
        let atlas = smoke_atlas();
        let settings = Settings::default();
        let mut batch = HudBatch::new([1600, 900]);
        let mut menu = HorizonMenu::default();
        draw(&mut menu, &mut batch, &atlas, &settings, false, false);
        assert!(!batch.vertices.is_empty());
        assert!(
            batch
                .vertices
                .iter()
                .all(|v| v.pos[0].is_finite() && v.pos[1].is_finite())
        );
        motion::set_game_animations_disabled(true);
        let mut batch = HudBatch::new([1600, 900]);
        let mut menu = HorizonMenu::default();
        menu.tab = Tab::Controls;
        let before = batch.vertices.len();
        draw(&mut menu, &mut batch, &atlas, &settings, true, false);
        motion::set_game_animations_disabled(false);
        assert!(batch.vertices.len() > before + 100);
        assert_eq!(menu.anim.gear_angle, GEAR_REST_ANGLE);
        assert_eq!(menu.anim.open_raw, 1.0);
    }

    fn tap_dp(
        atlas: &HudAtlas,
        menu: &mut HorizonMenu,
        open: &mut bool,
        settings: &mut Settings,
        window: [u32; 2],
        p_dp: [f32; 2],
        id: u64,
    ) -> Option<InGameMenuAction> {
        let mut batch = HudBatch::new(window);
        let (density, scale) = {
            let ui = Ui::mobile(atlas, &mut batch, (0.0, 0.0));
            (ui.density, ui.batch.scale)
        };
        let p_gui = [p_dp[0] * density / scale, p_dp[1] * density / scale];
        let started = touch(
            menu,
            &mut batch,
            atlas,
            id,
            TouchPhase::Started,
            p_gui,
            settings,
            open,
        );
        let ended = touch(
            menu,
            &mut batch,
            atlas,
            id,
            TouchPhase::Ended,
            p_gui,
            settings,
            open,
        );
        started.or(ended)
    }

    #[test]
    fn settings_entry_opens_rustdroid_and_resume_returns_to_options() {
        let atlas = smoke_atlas();
        let mut settings = Settings::default();
        let window = [1600, 900];
        let (w, h, density, scale) = {
            let mut batch = HudBatch::new(window);
            let ui = Ui::mobile(&atlas, &mut batch, (0.0, 0.0));
            (ui.w, ui.h, ui.density, ui.batch.scale)
        };
        let mut menu = HorizonMenu::default();
        let mut open = false;
        menu.scroll = 40.0;
        // The physical Options > RUSTDROID // SETTINGS row uses the host path.
        open_from_settings(&mut menu, &mut open);
        assert!(open);
        assert_eq!(menu.scroll, 0.0);
        assert_eq!(menu.tab, Tab::Controls);

        // RESUME (and any scrim tap) closes only the overlay; the caller keeps
        // its Options screen and stack untouched.
        let lay = layout(w, h);
        let nav = nav_rects(lay);
        let resume = nav[0].0;
        let p = [resume[0] + resume[2] * 0.5, resume[1] + resume[3] * 0.5];
        let g = [p[0] * density / scale, p[1] * density / scale];
        let mut batch = HudBatch::new(window);
        let action = touch(
            &mut menu,
            &mut batch,
            &atlas,
            7,
            TouchPhase::Started,
            g,
            &mut settings,
            &mut open,
        );
        assert_eq!(action, Some(InGameMenuAction::Close));
        assert!(!open);
    }

    #[test]
    fn legacy_floating_button_still_opens_and_scrim_still_closes() {
        let atlas = smoke_atlas();
        let mut settings = Settings::default();
        let window = [1600, 900];
        let (w, h) = {
            let mut batch = HudBatch::new(window);
            let ui = Ui::mobile(&atlas, &mut batch, (0.0, 0.0));
            (ui.w, ui.h)
        };
        let mut menu = HorizonMenu::default();
        let mut open = false;
        // Quick fallback: drag/tap the floating 48x48 button as before.
        let [bx, by] = button_pos(&settings, w, h);
        tap_dp(
            &atlas,
            &mut menu,
            &mut open,
            &mut settings,
            window,
            [bx + 24.0, by + 24.0],
            11,
        );
        assert!(
            open,
            "floating button tap must still open RUSTDROID // MENU"
        );
        // Tap outside the panel (scrim) closes it back to the host screen.
        tap_dp(
            &atlas,
            &mut menu,
            &mut open,
            &mut settings,
            window,
            [2.0, 2.0],
            12,
        );
        assert!(!open, "scrim tap must close RUSTDROID // MENU");
        assert!(menu.gesture.is_none() && menu.drag.is_none());
    }
}
