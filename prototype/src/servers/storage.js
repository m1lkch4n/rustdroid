// Persistence for saved servers: native bridge when present, localStorage
// fallback. Only user-chosen name/address and the last bridge status.
import {
  SERVERS_STORAGE_KEY,
  normalizeSavedServers,
  toServersStoragePayload,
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

/** Load saved servers. Resolves to an array (possibly empty). Never rejects. */
export async function loadStoredServers() {
  const native = getNativeStorage();
  if (native) {
    try {
      const response = await native.get(SERVERS_STORAGE_KEY);
      if (response && response.ok && response.data && typeof response.data === 'object') {
        return normalizeSavedServers(response.data.value);
      }
    } catch {
      /* keep empty */
    }
    return [];
  }
  try {
    const raw = window.localStorage.getItem(SERVERS_STORAGE_KEY);
    if (raw !== null && raw !== '') return normalizeSavedServers(raw);
  } catch {
    /* private mode / quota */
  }
  return [];
}

/** Save servers. Errors are swallowed. */
export function saveStoredServers(servers) {
  const payload = toServersStoragePayload(servers);
  const native = getNativeStorage();
  if (native) {
    try {
      swallow(native.set(SERVERS_STORAGE_KEY, payload));
    } catch {
      /* ignore bridge errors */
    }
    return;
  }
  try {
    window.localStorage.setItem(SERVERS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore storage errors */
  }
}
