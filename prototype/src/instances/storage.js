// Persistence for INSTANCES builds: native bridge when present, localStorage
// fallback. `horizon.instances` only; legacy ENGINE entries migrate once.
import {
  INSTANCES_STORAGE_KEY,
  createDefaultBuild,
  migrateLegacyEngine,
  normalizeInstances,
  toStoragePayload,
} from './model.js';

const LEGACY_ENGINE_KEY = 'horizon.engine';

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

async function nativeGet(storage, key) {
  try {
    const response = await storage.get(key);
    if (response && response.ok && response.data && typeof response.data === 'object') {
      return response.data.value ?? null;
    }
  } catch {
    /* keep defaults */
  }
  return null;
}

function localGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Load builds (and the selected build). Resolves to { builds, activeId } or
 * null. Never rejects.
 */
export async function loadStoredInstances() {
  const native = getNativeStorage();
  if (native) {
    const value = await nativeGet(native, INSTANCES_STORAGE_KEY);
    if (value !== null) return normalizeInstances(value);
    const legacy = migrateLegacyEngine(await nativeGet(native, LEGACY_ENGINE_KEY));
    if (!legacy) return null;
    const build = { ...createDefaultBuild(), mods: legacy.mods, packs: legacy.packs, status: 'NEEDS BUILD' };
    saveStoredInstances([build], build.id);
    return { builds: [build], activeId: build.id };
  }

  const raw = localGet(INSTANCES_STORAGE_KEY);
  if (raw !== null && raw !== '') return normalizeInstances(raw);
  const legacy = migrateLegacyEngine(localGet(LEGACY_ENGINE_KEY));
  if (!legacy) return null;
  const build = { ...createDefaultBuild(), mods: legacy.mods, packs: legacy.packs, status: 'NEEDS BUILD' };
  saveStoredInstances([build], build.id);
  return { builds: [build], activeId: build.id };
}

/** Save builds. Errors are swallowed. */
export function saveStoredInstances(builds, activeId) {
  const payload = toStoragePayload(builds, activeId);
  const native = getNativeStorage();
  if (native) {
    try {
      swallow(native.set(INSTANCES_STORAGE_KEY, payload));
    } catch {
      /* ignore bridge errors */
    }
    return;
  }
  try {
    window.localStorage.setItem(INSTANCES_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore storage errors */
  }
}

/** Clear stored builds. Errors are swallowed. */
export function clearStoredInstances() {
  try {
    window.localStorage.removeItem(INSTANCES_STORAGE_KEY);
  } catch {
    /* ignore storage errors */
  }
  const native = getNativeStorage();
  if (!native) return;
  try {
    if (typeof native.remove === 'function') swallow(native.remove(INSTANCES_STORAGE_KEY));
    else swallow(native.set(INSTANCES_STORAGE_KEY, null));
  } catch {
    /* ignore bridge errors */
  }
}
