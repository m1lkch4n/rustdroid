// Persistence for appearance + UI profiles: native bridge storage when present,
// localStorage fallback. Values are always normalized before they are used.
import {
  APPEARANCE_DEFAULT_PROFILE_ID,
  APPEARANCE_PROFILE_INDEX_KEY,
  APPEARANCE_PROFILE_PREFIX,
  APPEARANCE_STORAGE_KEY,
  normalizeAppearance,
  sanitizeProfileName,
  toStoragePayload,
} from './model.js';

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
  if (result && typeof result.then === 'function') result.then(undefined, () => {});
}

/** Read and JSON-parse one key. Resolves to null when missing or broken. */
export async function readStoredJson(key) {
  const native = getNativeStorage();
  if (native) {
    try {
      const response = await native.get(key);
      const value = response?.ok ? response.data?.value : null;
      if (typeof value === 'string') {
        try {
          return JSON.parse(value);
        } catch {
          return null;
        }
      }
      return value ?? null;
    } catch {
      return null;
    }
  }
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null || raw === '' ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Write one JSON value. Errors are swallowed (UI keeps working). */
export function writeStoredJson(key, value) {
  const native = getNativeStorage();
  if (native) {
    try {
      swallow(native.set(key, value));
    } catch {
      /* ignore bridge errors */
    }
    return;
  }
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore storage errors */
  }
}

/** Remove one key (native storage.remove when available, else set null). */
export function removeStoredJson(key) {
  const native = getNativeStorage();
  if (native) {
    try {
      if (typeof native.remove === 'function') {
        const result = native.remove(key);
        // A v1 bridge may expose remove() but answer E_UNSUPPORTED: clear via null.
        if (result && typeof result.then === 'function') {
          result.then(
            (response) => {
              if (!response?.ok) swallow(native.set(key, null));
            },
            () => {},
          );
        } else if (!result?.ok) {
          swallow(native.set(key, null));
        }
      } else {
        swallow(native.set(key, null));
      }
    } catch {
      /* ignore bridge errors */
    }
  }
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore storage errors */
  }
}

export async function loadStoredAppearance() {
  const value = await readStoredJson(APPEARANCE_STORAGE_KEY);
  if (value === null || value === undefined) return null;
  return normalizeAppearance(value);
}

export function saveStoredAppearance(appearance) {
  writeStoredJson(APPEARANCE_STORAGE_KEY, toStoragePayload(appearance));
}

export function clearStoredAppearance() {
  removeStoredJson(APPEARANCE_STORAGE_KEY);
}

// ---------------------------------------------------------------- UI profiles

function normalizeIndex(raw) {
  const entries = [];
  const seen = new Set();
  const list = Array.isArray(raw?.profiles) ? raw.profiles : Array.isArray(raw) ? raw : [];
  for (const item of list) {
    const id = typeof item?.id === 'string' ? item.id.slice(0, 32) : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    entries.push({ id, name: sanitizeProfileName(item.name) || id.toUpperCase() });
  }
  if (!seen.has(APPEARANCE_DEFAULT_PROFILE_ID)) {
    entries.unshift({ id: APPEARANCE_DEFAULT_PROFILE_ID, name: 'DEFAULT' });
  }
  return entries;
}

/** Resolves to [{ id, name }] with the undeletable DEFAULT profile first. */
export async function loadProfileIndex() {
  return normalizeIndex(await readStoredJson(APPEARANCE_PROFILE_INDEX_KEY));
}

export function saveProfileIndex(entries) {
  writeStoredJson(APPEARANCE_PROFILE_INDEX_KEY, { v: 1, profiles: normalizeIndex({ profiles: entries }) });
}

export async function loadProfileAppearance(id) {
  const value = await readStoredJson(`${APPEARANCE_PROFILE_PREFIX}${id}`);
  return value === null || value === undefined ? null : normalizeAppearance(value);
}

export function saveProfileAppearance(id, appearance) {
  writeStoredJson(`${APPEARANCE_PROFILE_PREFIX}${id}`, toStoragePayload(appearance));
}

export function deleteProfileAppearance(id) {
  if (id === APPEARANCE_DEFAULT_PROFILE_ID) return;
  removeStoredJson(`${APPEARANCE_PROFILE_PREFIX}${id}`);
}
