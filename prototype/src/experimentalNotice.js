// Mandatory first-run acknowledgement for experimental shaders/post-processing.
// Persisted in localStorage (cleared with app data); shown in debug and release.
export const EXPERIMENTAL_NOTICE_KEY = 'rustdroid.experimentalNotice.v1';
export const EXPERIMENTAL_NOTICE_VERSION = 1;

function defaultStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  } catch {
    /* private mode / disabled storage */
  }
  return null;
}

/** True once the user has pressed CONTINUE on the experimental shaders notice. */
export function hasAcknowledgedExperimentalNotice(storage = defaultStorage()) {
  if (!storage) return false;
  try {
    const raw = storage.getItem(EXPERIMENTAL_NOTICE_KEY);
    if (raw === null || raw === undefined || raw === '') return false;
    if (raw === String(EXPERIMENTAL_NOTICE_VERSION)) return true;
    const parsed = JSON.parse(raw);
    return parsed === true || Boolean(parsed && parsed.acknowledged === true);
  } catch {
    return false;
  }
}

/** Mirror the acknowledgement to the Android host so native entry points can gate. */
export function syncExperimentalNoticeNative() {
  try {
    const notice = typeof window !== 'undefined' ? window.HorizonNative?.notice : null;
    if (notice && typeof notice.acknowledge === 'function') {
      return Promise.resolve(notice.acknowledge()).catch(() => null);
    }
  } catch {
    /* native bridge unavailable */
  }
  return null;
}

/** Clear the native mirror (used when localStorage says the notice is still pending). */
export function resetExperimentalNoticeNative() {
  try {
    const notice = typeof window !== 'undefined' ? window.HorizonNative?.notice : null;
    if (notice && typeof notice.reset === 'function') {
      return Promise.resolve(notice.reset()).catch(() => null);
    }
  } catch {
    /* native bridge unavailable */
  }
  return null;
}

/** Persist the acknowledgement. Returns true when the flag was stored. */
export function acknowledgeExperimentalNotice(storage = defaultStorage()) {
  if (!storage) return false;
  try {
    storage.setItem(
      EXPERIMENTAL_NOTICE_KEY,
      JSON.stringify({ version: EXPERIMENTAL_NOTICE_VERSION, acknowledged: true }),
    );
    return true;
  } catch {
    return false;
  }
}
