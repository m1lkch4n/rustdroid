// Appearance model: accent, radius, density, text scale, animations and HUD
// visibility. Stored under `horizon.appearance`; UI profiles live under
// `horizon.profile.ui.<id>`. Validation never throws and drops unknown keys.

export const APPEARANCE_STORAGE_KEY = 'horizon.appearance';
export const APPEARANCE_SCHEMA = 1;
export const APPEARANCE_PROFILE_PREFIX = 'horizon.profile.ui.';
export const APPEARANCE_PROFILE_INDEX_KEY = 'horizon.profile.ui.index';
export const APPEARANCE_DEFAULT_PROFILE_ID = 'default';
export const APPEARANCE_EXPORT_LIMIT_BYTES = 64 * 1024;

export const ACCENT_OPTIONS = ['RUST', 'STEEL', 'MOSS', 'CUSTOM'];
export const ACCENT_PRESETS = Object.freeze({
  RUST: '#ff5b1f',
  STEEL: '#94adc7',
  MOSS: '#8bf0b4',
});
export const DENSITY_OPTIONS = ['COMPACT', 'REGULAR', 'AIRY'];
export const ANIMATION_OPTIONS = ['SYSTEM', 'FULL', 'REDUCED'];
export const VISIBILITY_KEYS = ['status', 'engine', 'lastWorld'];
export const RADIUS_MAX = 12;
export const TEXT_SCALE_MIN = 90;
export const TEXT_SCALE_MAX = 115;
export const MIN_CONTRAST = 4.5;
export const SURFACE_HEX = '#08090c';

export function createDefaultAppearance() {
  return {
    accent: 'RUST',
    accentHex: null,
    radius: 0,
    density: 'REGULAR',
    textScale: 100,
    animations: 'SYSTEM',
    visibility: { status: true, engine: true, lastWorld: true },
  };
}

export function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

export function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

export function clampRadius(value) {
  return clampNumber(value, 0, RADIUS_MAX, 0);
}

export function clampTextScale(value) {
  return clampNumber(value, TEXT_SCALE_MIN, TEXT_SCALE_MAX, 100);
}

export function hexToRgb(hex) {
  if (!isHexColor(hex)) return null;
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

export function rgbToHex({ r, g, b }) {
  const to = (value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

export function relativeLuminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const channel = (value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

export function contrastRatio(foreground, background = SURFACE_HEX) {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const light = Math.max(a, b);
  const dark = Math.min(a, b);
  return (light + 0.05) / (dark + 0.05);
}

/** Lighten `hex` towards white until it reaches `min` contrast on `background`. */
export function ensureContrast(hex, background = SURFACE_HEX, min = MIN_CONTRAST) {
  if (!isHexColor(hex)) return { hex: ACCENT_PRESETS.RUST, ratio: 0, adjusted: true };
  let current = hex.toLowerCase();
  let ratio = contrastRatio(current, background);
  if (ratio >= min) return { hex: current, ratio, adjusted: false };
  const rgb = hexToRgb(current);
  for (let step = 1; step <= 20 && ratio < min; step += 1) {
    const mix = step / 20;
    current = rgbToHex({
      r: rgb.r + (255 - rgb.r) * mix,
      g: rgb.g + (255 - rgb.g) * mix,
      b: rgb.b + (255 - rgb.b) * mix,
    });
    ratio = contrastRatio(current, background);
  }
  return { hex: current, ratio, adjusted: true };
}

/** Requested accent colour before contrast correction (null for CUSTOM unset). */
export function requestedAccentHex(appearance) {
  if (appearance?.accent === 'CUSTOM') {
    return isHexColor(appearance.accentHex) ? appearance.accentHex.toLowerCase() : null;
  }
  return ACCENT_PRESETS[appearance?.accent] || ACCENT_PRESETS.RUST;
}

/** Final accent colour used in CSS: always readable on the dark surface. */
export function resolveAccent(appearance) {
  const requested = requestedAccentHex(appearance) || ACCENT_PRESETS.RUST;
  return { requested, ...ensureContrast(requested) };
}

/**
 * Validate a stored/exported appearance payload (JSON string or object).
 * Accepts { v, settings }, an export envelope { v, kind, settings } and a bare
 * settings object. Unknown keys are dropped. Never throws.
 */
export function normalizeAppearance(raw) {
  const base = createDefaultAppearance();
  let payload = raw;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return base;
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return base;
  if ('v' in payload && payload.v !== APPEARANCE_SCHEMA) return base;
  const settings =
    payload.settings && typeof payload.settings === 'object' && !Array.isArray(payload.settings)
      ? payload.settings
      : payload;

  if (ACCENT_OPTIONS.includes(settings.accent)) base.accent = settings.accent;
  if (isHexColor(settings.accentHex)) base.accentHex = settings.accentHex.toLowerCase();
  base.radius = clampRadius(settings.radius);
  if (DENSITY_OPTIONS.includes(settings.density)) base.density = settings.density;
  base.textScale = clampTextScale(settings.textScale);
  if (ANIMATION_OPTIONS.includes(settings.animations)) base.animations = settings.animations;
  if (settings.visibility && typeof settings.visibility === 'object' && !Array.isArray(settings.visibility)) {
    for (const key of VISIBILITY_KEYS) {
      if (typeof settings.visibility[key] === 'boolean') {
        base.visibility[key] = settings.visibility[key];
      }
    }
  }
  return base;
}

export function toStoragePayload(appearance) {
  return { v: APPEARANCE_SCHEMA, settings: normalizeAppearance(appearance) };
}

export function toExportPayload(appearance, profileName = '') {
  const payload = {
    v: APPEARANCE_SCHEMA,
    kind: 'horizon.appearance',
    settings: normalizeAppearance(appearance),
  };
  const name = sanitizeProfileName(profileName);
  if (name) payload.profile = name;
  return payload;
}

export function byteLength(text) {
  try {
    return new TextEncoder().encode(String(text)).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** Import a JSON file (string) or object through the same normalizer. */
export function parseAppearanceImport(raw) {
  let payload = raw;
  if (typeof payload === 'string') {
    if (byteLength(payload) > APPEARANCE_EXPORT_LIMIT_BYTES) {
      return { ok: false, code: 'E_STORAGE', message: 'Appearance file is larger than 64 KiB' };
    }
    try {
      payload = JSON.parse(payload);
    } catch {
      return { ok: false, code: 'E_INVALID_ARGUMENT', message: 'Appearance file is not valid JSON' };
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, code: 'E_INVALID_ARGUMENT', message: 'Appearance file has no settings object' };
  }
  if (payload.kind && payload.kind !== 'horizon.appearance') {
    return { ok: false, code: 'E_INVALID_ARGUMENT', message: 'This file is not an appearance profile' };
  }
  if ('v' in payload && payload.v !== APPEARANCE_SCHEMA) {
    return { ok: false, code: 'E_UNSUPPORTED', message: 'Unsupported appearance schema version' };
  }
  const appearance = normalizeAppearance(payload);
  const name = sanitizeProfileName(payload.profile);
  return { ok: true, appearance, name };
}

export function sanitizeProfileName(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32)
    .toUpperCase();
}

export function createProfileId(name, takenIds = []) {
  const slug = sanitizeProfileName(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'profile';
  const taken = new Set(takenIds);
  if (!taken.has(slug)) return slug;
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${slug}-${index}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${slug}-${Date.now().toString(36)}`;
}

/** Whether animations resolve to reduced motion, considering both controls. */
export function resolveReducedMotion(appearanceAnimations, engineAnimations, systemPrefersReduced) {
  const values = [appearanceAnimations, engineAnimations];
  if (values.includes('REDUCED')) return true;
  if (values.includes('FULL')) return false;
  return Boolean(systemPrefersReduced);
}
