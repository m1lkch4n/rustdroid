//! Data-driven environment attributes sampled from the pinned timelines
//! (`KeyframeTrackSampler`, `EasingType`): sky/fog colours, sky light factor,
//! celestial angles and star brightness for the overworld day cycle.
use crate::Result;
use serde_json::Value;
use std::{collections::HashMap, fs, path::Path};

#[derive(Clone, Copy, Debug)]
enum Easing {
    Linear,
    Constant,
    Bezier([f32; 4]),
}
impl Easing {
    fn apply(self, x: f32) -> f32 {
        match self {
            Self::Linear => x,
            Self::Constant => 0.0,
            Self::Bezier([x1, y1, x2, y2]) => {
                let curve =
                    |c1: f32, c2: f32| (3.0 * c1 - 3.0 * c2 + 1.0, -6.0 * c1 + 3.0 * c2, 3.0 * c1);
                let (ax, bx, cx) = curve(x1, x2);
                let (ay, by, cy) = curve(y1, y2);
                let sample = |(a, b, c): (f32, f32, f32), t: f32| ((a * t + b) * t + c) * t;
                let gradient = |t: f32| (3.0 * ax * t + 2.0 * bx) * t + cx;
                let mut t = x;
                let mut solved = false;
                for _ in 0..4 {
                    let error = sample((ax, bx, cx), t) - x;
                    if error.abs() < 1e-5 {
                        solved = true;
                        break;
                    }
                    let g = gradient(t);
                    if g < 1e-5 {
                        break;
                    }
                    t -= (error / g).clamp(-0.25, 0.25);
                }
                if !solved {
                    let (mut t0, mut t1) = (0.0f32, 1.0f32);
                    while t0 < t1 {
                        let error = sample((ax, bx, cx), t) - x;
                        if error.abs() < 1e-5 {
                            break;
                        }
                        if error < 0.0 {
                            t0 = t;
                        } else {
                            t1 = t;
                        }
                        let next = (t0 + t1) / 2.0;
                        if next == t {
                            break;
                        }
                        t = next;
                    }
                }
                sample((ay, by, cy), t)
            }
        }
    }
}
#[derive(Clone, Debug)]
struct Track {
    keyframes: Vec<(i64, [f32; 4])>,
    easing: Easing,
    multiply: bool,
}
fn parse_value(v: &Value) -> Option<[f32; 4]> {
    match v {
        Value::Number(n) => n.as_f64().map(|f| [f as f32, 0.0, 0.0, 0.0]),
        Value::Bool(b) => Some([f32::from(u8::from(*b)), 0.0, 0.0, 0.0]),
        Value::String(s) => {
            let hex = s.trim_start_matches('#');
            let c = u32::from_str_radix(hex, 16).ok()?;
            let f = |shift: u32| (c >> shift & 255) as f32 / 255.0;
            Some(if hex.len() == 8 {
                [f(16), f(8), f(0), f(24)]
            } else {
                [f(16), f(8), f(0), 1.0]
            })
        }
        _ => None,
    }
}
impl Track {
    fn sample(&self, ticks: i64, period: i64) -> [f32; 4] {
        let k = &self.keyframes;
        if k.len() == 1 {
            return k[0].1;
        }
        let t = ticks.rem_euclid(period);
        let (first, last) = (k[0], k[k.len() - 1]);
        let (from, from_t, to, to_t) = if t < first.0 {
            (last.1, last.0 - period, first.1, first.0)
        } else {
            let mut segment = (last.1, last.0, first.1, first.0 + period);
            for pair in k.windows(2) {
                if t < pair[1].0 {
                    segment = (pair[0].1, pair[0].0, pair[1].1, pair[1].0);
                    break;
                }
            }
            segment
        };
        if t <= from_t {
            return from;
        }
        if t >= to_t {
            return to;
        }
        let alpha = self
            .easing
            .apply((t - from_t) as f32 / (to_t - from_t) as f32);
        std::array::from_fn(|i| from[i] + (to[i] - from[i]) * alpha)
    }
}
struct ResolvedTracks {
    sky_color: Option<Track>,
    fog_color: Option<Track>,
    sky_light_factor: Option<Track>,
    sky_light_color: Option<Track>,
    sun_angle: Option<Track>,
    moon_angle: Option<Track>,
    star_angle: Option<Track>,
    star_brightness: Option<Track>,
    sunrise_sunset_color: Option<Track>,
    cloud_color: Option<Track>,
    sky_light_level: Option<Track>,
    base_sky_color: [f32; 4],
    base_fog_color: [f32; 4],
    base_sky_light_factor: f32,
    base_sky_light_color: [f32; 4],
    base_block_light_tint: [f32; 3],
    base_ambient_light_color: [f32; 3],
    base_cloud_color: [f32; 4],
    base_sky_light_level: f32,
    fog_start: f32,
    fog_end: f32,
    cloud_fog_end: f32,
}

pub struct Environment {
    period: i64,
    base: HashMap<String, [f32; 4]>,
    resolved: ResolvedTracks,
}
#[derive(Clone, Copy, Debug, Default)]
pub struct Sky {
    pub sky_color: [f32; 3],
    pub fog_color: [f32; 3],
    pub sky_light_factor: f32,
    pub sky_light_color: [f32; 3],
    pub block_light_tint: [f32; 3],
    pub ambient_light_color: [f32; 3],
    pub sun_angle: f32,
    pub moon_angle: f32,
    pub star_angle: f32,
    pub star_brightness: f32,
    pub sunrise_color: [f32; 4],
    pub cloud_color: [f32; 4],
    /// `gameplay/sky_light_level`, the server-side sky darkening.
    pub sky_light_level: f32,
    /// Environmental fog (`visual/fog_start_distance` / `fog_end_distance`).
    pub fog_start: f32,
    pub fog_end: f32,
    /// `visual/cloud_fog_end_distance`.
    pub cloud_fog_end: f32,
}
impl Environment {
    pub fn load(root: &Path) -> Result<Self> {
        Self::load_dimension(root, "overworld", true)
    }
    /// A dimension's base attributes, optionally driven by the day timeline.
    pub fn load_dimension(root: &Path, dimension: &str, day_cycle: bool) -> Result<Self> {
        let timeline: Value = if day_cycle {
            serde_json::from_slice(&fs::read(root.join("data/minecraft/timeline/day.json"))?)?
        } else {
            serde_json::json!({"period_ticks": 24000, "tracks": {}})
        };
        let dimension: Value = serde_json::from_slice(&fs::read(
            root.join(format!("data/minecraft/dimension_type/{dimension}.json")),
        )?)?;
        let mut tracks = HashMap::new();
        for (name, track) in timeline["tracks"].as_object().ok_or("invalid timeline")? {
            let easing = match &track["ease"] {
                Value::String(s) if s == "constant" => Easing::Constant,
                Value::Object(o) => match o.get("cubic_bezier").and_then(Value::as_array) {
                    Some(a) if a.len() == 4 => {
                        Easing::Bezier(std::array::from_fn(|i| a[i].as_f64().unwrap_or(0.0) as f32))
                    }
                    _ => Easing::Linear,
                },
                _ => Easing::Linear,
            };
            let keyframes: Vec<_> = track["keyframes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|k| Some((k["ticks"].as_i64()?, parse_value(&k["value"])?)))
                .collect();
            if keyframes.is_empty() {
                continue;
            }
            tracks.insert(
                name.clone(),
                Track {
                    keyframes,
                    easing,
                    multiply: track["modifier"].as_str() == Some("multiply"),
                },
            );
        }
        let mut base: HashMap<String, [f32; 4]> = [
            ("minecraft:visual/block_light_tint", "#ffd88c"),
            ("minecraft:visual/sky_light_color", "#ffffff"),
            ("minecraft:visual/ambient_light_color", "#000000"),
        ]
        .into_iter()
        .filter_map(|(k, v)| Some((k.to_owned(), parse_value(&Value::String(v.into()))?)))
        .collect();
        base.insert(
            "minecraft:visual/sky_light_factor".into(),
            [1.0, 0.0, 0.0, 0.0],
        );
        // Sky light level in light levels (the timeline multiplies it).
        base.insert(
            "minecraft:gameplay/sky_light_level".into(),
            [15.0, 0.0, 0.0, 0.0],
        );
        for (k, v) in dimension["attributes"].as_object().into_iter().flatten() {
            if let Some(v) = parse_value(v) {
                base.insert(k.clone(), v);
            }
        }
        let base_or = |name: &str, default: [f32; 4]| base.get(name).copied().unwrap_or(default);
        let base_three = |name: &str| {
            let b = base_or(name, [0.0, 0.0, 0.0, 1.0]);
            [b[0], b[1], b[2]]
        };
        let resolved = ResolvedTracks {
            sky_color: tracks.remove("minecraft:visual/sky_color"),
            fog_color: tracks.remove("minecraft:visual/fog_color"),
            sky_light_factor: tracks.remove("minecraft:visual/sky_light_factor"),
            sky_light_color: tracks.remove("minecraft:visual/sky_light_color"),
            sun_angle: tracks.remove("minecraft:visual/sun_angle"),
            moon_angle: tracks.remove("minecraft:visual/moon_angle"),
            star_angle: tracks.remove("minecraft:visual/star_angle"),
            star_brightness: tracks.remove("minecraft:visual/star_brightness"),
            sunrise_sunset_color: tracks.remove("minecraft:visual/sunrise_sunset_color"),
            cloud_color: tracks.remove("minecraft:visual/cloud_color"),
            sky_light_level: tracks.remove("minecraft:gameplay/sky_light_level"),
            base_sky_color: base_or("minecraft:visual/sky_color", [0.0, 0.0, 0.0, 1.0]),
            base_fog_color: base_or("minecraft:visual/fog_color", [0.0, 0.0, 0.0, 1.0]),
            base_sky_light_factor: base_or("minecraft:visual/sky_light_factor", [1.0, 0.0, 0.0, 0.0])[0],
            base_sky_light_color: base_or("minecraft:visual/sky_light_color", [0.0, 0.0, 0.0, 1.0]),
            base_block_light_tint: base_three("minecraft:visual/block_light_tint"),
            base_ambient_light_color: base_three("minecraft:visual/ambient_light_color"),
            base_cloud_color: base_or("minecraft:visual/cloud_color", [0.0; 4]),
            base_sky_light_level: base_or("minecraft:gameplay/sky_light_level", [1.0, 0.0, 0.0, 0.0])[0],
            fog_start: base_or("minecraft:visual/fog_start_distance", [0.0; 4])[0],
            fog_end: base_or("minecraft:visual/fog_end_distance", [1024.0, 0.0, 0.0, 0.0])[0],
            cloud_fog_end: base_or("minecraft:visual/cloud_fog_end_distance", [2048.0, 0.0, 0.0, 0.0])[0],
        };
        Ok(Self {
            period: timeline["period_ticks"].as_i64().unwrap_or(24000),
            base,
            resolved,
        })
    }
    fn base(&self, name: &str) -> [f32; 4] {
        self.base.get(name).copied().unwrap_or([0.0, 0.0, 0.0, 1.0])
    }
    /// The dimension's value of an RGB attribute (what biomes without it keep).
    pub fn base_rgb(&self, name: &str) -> [f32; 3] {
        let b = self.base(name);
        [b[0], b[1], b[2]]
    }
    /// Sky state for a time of day, with the biomes' (blended) sky and fog
    /// colours as base values.
    pub fn sample(
        &self,
        ticks: i64,
        biome_sky: Option<[f32; 3]>,
        biome_fog: Option<[f32; 3]>,
    ) -> Sky {
        let r = &self.resolved;
        let period = self.period;
        let rgb = |c: [f32; 3]| [c[0], c[1], c[2], 1.0];
        let eval = |track: Option<&Track>, base: [f32; 4]| match track {
            Some(t) => {
                let v = t.sample(ticks, period);
                if t.multiply {
                    std::array::from_fn(|i| base[i] * v[i])
                } else {
                    v
                }
            }
            None => base,
        };
        let scalar = |track: Option<&Track>, base: f32| match track {
            Some(t) if t.multiply => base * t.sample(ticks, period)[0],
            Some(t) => t.sample(ticks, period)[0],
            None => base,
        };
        let angle = |track: Option<&Track>| track.map_or(0.0, |t| t.sample(ticks, period)[0]);
        let three = |a: [f32; 4]| [a[0], a[1], a[2]];
        Sky {
            sky_color: three(eval(
                r.sky_color.as_ref(),
                biome_sky.map_or(r.base_sky_color, rgb),
            )),
            fog_color: three(eval(
                r.fog_color.as_ref(),
                biome_fog.map_or(r.base_fog_color, rgb),
            )),
            sky_light_factor: scalar(r.sky_light_factor.as_ref(), r.base_sky_light_factor),
            sky_light_color: three(eval(r.sky_light_color.as_ref(), r.base_sky_light_color)),
            block_light_tint: r.base_block_light_tint,
            ambient_light_color: r.base_ambient_light_color,
            sun_angle: angle(r.sun_angle.as_ref()),
            moon_angle: angle(r.moon_angle.as_ref()),
            star_angle: angle(r.star_angle.as_ref()),
            star_brightness: angle(r.star_brightness.as_ref()),
            sunrise_color: r
                .sunrise_sunset_color
                .as_ref()
                .map_or([0.0; 4], |t| t.sample(ticks, period)),
            cloud_color: eval(r.cloud_color.as_ref(), r.base_cloud_color),
            sky_light_level: scalar(r.sky_light_level.as_ref(), r.base_sky_light_level) / 15.0,
            fog_start: r.fog_start,
            fog_end: r.fog_end,
            cloud_fog_end: r.cloud_fog_end,
        }
    }
}
/// WeatherAttributes: rain then thunder layers lerped by their levels
/// (rain counts only the part not covered by thunder).
pub fn apply_weather(sky: &mut Sky, rain: f32, thunder: f32) {
    let grey = |c: [f32; 3]| c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
    let lerp3 = |t: f32, a: [f32; 3], b: [f32; 3]| -> [f32; 3] {
        std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t)
    };
    let lerp4 = |t: f32, a: [f32; 4], b: [f32; 4]| -> [f32; 4] {
        std::array::from_fn(|i| a[i] + (b[i] - a[i]) * t)
    };
    let lerp = |t: f32, a: f32, b: f32| a + (b - a) * t;
    // Vanilla stores these colours as 8-bit ARGB (`ARGB.colorFromFloat` floors).
    let q = |v: f32| (v * 255.0).floor() / 255.0;
    let night = [q(0.48), q(0.48), 1.0];
    // (level, sky gray (brightness, factor), fog multiplier, cloud gray, alpha, sunrise multiplier)
    let layers = [
        (
            rain - thunder,
            (0.6, 0.75),
            [q(0.5), q(0.5), q(0.6)],
            (0.24, 0.5),
            0.3125,
            [q(0.5), q(0.5), q(0.6)],
        ),
        (
            thunder,
            (0.24, 0.94),
            [q(0.25), q(0.25), q(0.3)],
            (0.095, 0.94),
            0.527_343_75,
            [q(0.25), q(0.25), q(0.3)],
        ),
    ];
    for (level, (sb, sf), fog, (cb, cf), alpha, sunrise) in layers {
        if level <= 0.0 {
            continue;
        }
        let g = grey(sky.sky_color) * sb;
        let target = lerp3(sf, sky.sky_color, [g; 3]);
        sky.sky_color = lerp3(level, sky.sky_color, target);
        let fogged = std::array::from_fn(|i| sky.fog_color[i] * fog[i]);
        sky.fog_color = lerp3(level, sky.fog_color, fogged);
        let cloud3 = [sky.cloud_color[0], sky.cloud_color[1], sky.cloud_color[2]];
        let g = grey(cloud3) * cb;
        let c = lerp3(cf, cloud3, [g; 3]);
        sky.cloud_color = lerp4(
            level,
            sky.cloud_color,
            [c[0], c[1], c[2], sky.cloud_color[3]],
        );
        // sky_light_level is a fraction of 15 here; the layer blends towards level 4.
        let target_level = lerp(alpha, sky.sky_light_level * 15.0, 4.0) / 15.0;
        sky.sky_light_level = lerp(level, sky.sky_light_level, target_level);
        sky.sky_light_color = lerp3(
            level,
            sky.sky_light_color,
            lerp3(q(alpha), sky.sky_light_color, night),
        );
        sky.sky_light_factor = lerp(
            level,
            sky.sky_light_factor,
            lerp(alpha, sky.sky_light_factor, 0.24),
        );
        sky.star_brightness = lerp(level, sky.star_brightness, 0.0);
        let s = sky.sunrise_color;
        sky.sunrise_color = lerp4(
            level,
            s,
            [
                s[0] * sunrise[0],
                s[1] * sunrise[1],
                s[2] * sunrise[2],
                s[3],
            ],
        );
    }
}

pub fn sky_darken(environment: &Environment, day_time: i64, rain: f32, thunder: f32) -> i32 {
    let mut sky = environment.sample(day_time, None, None);
    apply_weather(&mut sky, rain, thunder);
    // Level.updateSkyBrightness: darkening from the sky light level.
    (15.0 - 15.0 * sky.sky_light_level).round() as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn overworld() -> Option<Environment> {
        let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../.local/horizon-client/26.3");
        root.join("data/minecraft/timeline/day.json")
            .exists()
            .then(|| Environment::load(&root).unwrap())
    }

    #[test]
    fn dark_outside_follows_time_and_weather_levels() {
        let Some(env) = overworld() else {
            return;
        };
        let dark = |time, rain, thunder| sky_darken(&env, time, rain, thunder) >= 4;
        assert!(!dark(6000, 0.0, 0.0), "clear noon");
        assert!(!dark(6000, 1.0, 0.0), "rainy noon");
        assert!(dark(6000, 1.0, 1.0), "thunderstorm at noon");
        assert!(dark(18000, 0.0, 0.0), "clear midnight");
        assert!(!dark(1000, 0.0, 0.0), "clear morning");
    }

    #[test]
    fn track_sample_wraps_across_period_without_allocating() {
        let track = Track {
            keyframes: vec![
                (100, [0.0, 0.0, 0.0, 1.0]),
                (300, [1.0, 0.5, 0.0, 1.0]),
                (700, [0.5, 1.0, 1.0, 1.0]),
            ],
            easing: Easing::Linear,
            multiply: false,
        };
        // Wrap-around segment: last (700) to first (100 + 1000 = 1100), span 400.
        // At t = 900 (or -100), midpoint between [0.5, 1.0, 1.0, 1.0] and [0.0, 0.0, 0.0, 1.0].
        let mid = track.sample(900, 1000);
        assert!((mid[0] - 0.25).abs() < 1e-6);
        assert!((mid[1] - 0.5).abs() < 1e-6);
        assert_eq!(track.sample(-100, 1000), mid);
        // Wrap-around before first keyframe: t = 0 -> (0 - (-300)) / 400 = 0.75.
        let before_first = track.sample(0, 1000);
        assert!((before_first[0] - 0.125).abs() < 1e-6);
        assert!((before_first[1] - 0.25).abs() < 1e-6);
        // Interior segment: t = 200 -> midpoint between 100 and 300.
        let interior = track.sample(200, 1000);
        assert!((interior[0] - 0.5).abs() < 1e-6);
        assert!((interior[1] - 0.25).abs() < 1e-6);
    }
}
