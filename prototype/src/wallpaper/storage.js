// Wallpaper settings persistence: native bridge storage when present,
// localStorage fallback. Only { enabled, fit, dim } is stored; media stays
// outside storage (object URL for the session / SAF URI in the APK).
import { WALLPAPER_STORAGE_KEY, normalizeWallpaper, toStoragePayload } from './model.js';

function getNativeStorage() {
  try {
    if (typeof window === 'undefined') return null;
    const native = window.HorizonNative;
    if (
      native &&
      native.storage &&
      typeof native.storage.get === 'function' &&
      typeof native.storage.set === 'function'
    ) {
      return native.storage;
    }
  } catch {
    /* native bridge access is best-effort */
  }
  return null;
}

function swallow(result) {
  if (result && typeof result.then === 'function') {
    result.then(undefined, () => {});
  }
}

/** Load stored wallpaper settings. Resolves to a validated object or null. Never rejects. */
export async function loadStoredWallpaper() {
  const native = getNativeStorage();
  if (native) {
    try {
      const response = await native.get(WALLPAPER_STORAGE_KEY);
      if (response && response.ok && response.data && typeof response.data === 'object') {
        const value = response.data.value;
        if (value !== undefined && value !== null) return normalizeWallpaper(value);
      }
    } catch {
      /* keep defaults */
    }
    return null;
  }

  try {
    const raw = window.localStorage.getItem(WALLPAPER_STORAGE_KEY);
    if (raw !== null && raw !== '') return normalizeWallpaper(raw);
  } catch {
    /* private mode / quota */
  }
  return null;
}

/** Save wallpaper settings. Errors are swallowed. */
export function saveStoredWallpaper(wallpaper) {
  const payload = toStoragePayload(wallpaper);
  const native = getNativeStorage();
  if (native) {
    try {
      swallow(native.set(WALLPAPER_STORAGE_KEY, payload));
    } catch {
      /* ignore bridge errors */
    }
    return;
  }
  try {
    window.localStorage.setItem(WALLPAPER_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore storage errors */
  }
}
