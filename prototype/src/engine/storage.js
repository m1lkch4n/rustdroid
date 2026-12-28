// Persistence for ENGINE settings: native bridge when present, localStorage fallback.
// Only non-sensitive launcher settings are stored under `horizon.engine`.
import { normalizeEngine, toStoragePayload } from './model.js';

export const STORAGE_KEY = 'horizon.engine';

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

function getStoredVersion(value) {
  let payload = value;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload.v
    : null;
}

/**
 * Load stored engine settings. Resolves to a validated engine object or null.
 * Never rejects.
 */
export async function loadStoredEngine() {
  const native = getNativeStorage();
  if (native) {
    try {
      const response = await native.get(STORAGE_KEY);
      if (response && response.ok && response.data && typeof response.data === 'object') {
        const value = response.data.value;
        if (value !== undefined && value !== null) {
          const normalized = normalizeEngine(value);
          if (getStoredVersion(value) === 1) saveStoredEngine(normalized);
          return normalized;
        }
      }
    } catch {
      /* ignore bridge errors, keep defaults */
    }
    return null;
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw !== null && raw !== '') {
      const normalized = normalizeEngine(raw);
      if (getStoredVersion(raw) === 1) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(toStoragePayload(normalized)));
      }
      return normalized;
    }
  } catch {
    /* ignore storage errors (private mode, quota) */
  }
  return null;
}

/** Save engine settings (debounced by the caller). Errors are swallowed. */
export function saveStoredEngine(engine) {
  const payload = toStoragePayload(engine);
  const native = getNativeStorage();
  if (native) {
    try {
      const response = native.set(STORAGE_KEY, payload);
      swallow(response);
    } catch {
      /* ignore bridge errors */
    }
    return;
  }

  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore storage errors */
  }
}

/** Clear stored engine settings (RESET ALL SETTINGS). Errors are swallowed. */
export function clearStoredEngine() {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore storage errors */
  }

  const native = getNativeStorage();
  if (!native) return;
  try {
    if (typeof native.remove === 'function') {
      swallow(native.remove(STORAGE_KEY));
    } else {
      // Native v1 contract has no remove(): storing JSON null clears the value.
      swallow(native.set(STORAGE_KEY, null));
    }
  } catch {
    /* ignore bridge errors */
  }
}
