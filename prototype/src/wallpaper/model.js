// User wallpaper settings: validation, defaults and storage payload.
// The media file itself is never serialized: the browser keeps an object URL for
// the session, the APK will keep a SAF persistable URI on the native side.

export const WALLPAPER_STORAGE_KEY = 'horizon.wallpaper';
export const WALLPAPER_SCHEMA = 1;
export const WALLPAPER_FITS = ['FILL', 'FIT'];
export const WALLPAPER_DEFAULT_DIM = 35;
export const WALLPAPER_MAX_DIM = 85;
export const WALLPAPER_MAX_BYTES = 64 * 1024 * 1024;

export function createDefaultWallpaper() {
  return { enabled: false, fit: 'FILL', dim: WALLPAPER_DEFAULT_DIM };
}

export function clampDim(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return WALLPAPER_DEFAULT_DIM;
  return Math.min(WALLPAPER_MAX_DIM, Math.max(0, Math.round(number)));
}

/**
 * Validate a stored wallpaper payload (JSON string or object).
 * Accepts both { v, settings } and a bare settings object. Never throws.
 */
export function normalizeWallpaper(raw) {
  const base = createDefaultWallpaper();
  let payload = raw;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return base;
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return base;
  if ('v' in payload && payload.v !== WALLPAPER_SCHEMA) return base;
  const settings =
    payload.settings && typeof payload.settings === 'object' && !Array.isArray(payload.settings)
      ? payload.settings
      : payload;
  if (typeof settings.enabled === 'boolean') base.enabled = settings.enabled;
  if (WALLPAPER_FITS.includes(settings.fit)) base.fit = settings.fit;
  if (settings.dim !== undefined && settings.dim !== null) base.dim = clampDim(settings.dim);
  return base;
}

export function toStoragePayload(wallpaper) {
  const normalized = normalizeWallpaper(wallpaper);
  return { v: WALLPAPER_SCHEMA, settings: normalized };
}

/**
 * Validate a picked file before creating an object URL.
 * Returns { ok: true, kind: 'image' | 'video' } or { ok: false, code, message }.
 */
export function validateWallpaperFile(file) {
  if (!file || typeof file !== 'object') {
    return { ok: false, code: 'E_MEDIA', message: 'No file selected' };
  }
  const type = typeof file.type === 'string' ? file.type : '';
  const kind = type.startsWith('video/') ? 'video' : type.startsWith('image/') ? 'image' : null;
  if (!kind) {
    return { ok: false, code: 'E_MEDIA', message: 'Only image or video files are supported' };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, code: 'E_MEDIA', message: 'The selected file is empty' };
  }
  if (file.size > WALLPAPER_MAX_BYTES) {
    return { ok: false, code: 'E_MEDIA', message: 'The file is larger than 64 MiB' };
  }
  return { ok: true, kind };
}

export function wallpaperMediaKind(file) {
  const result = validateWallpaperFile(file);
  return result.ok ? result.kind : null;
}
