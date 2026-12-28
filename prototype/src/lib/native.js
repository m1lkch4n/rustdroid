// HorizonNative v2 adapter with a browser-only mock.
//
// Transport (real APK): window.HorizonNative exposes one async function per
// method; the WebView shim owns invoke(requestId, method, argumentsJson) and
// resolves the returned promise. Events arrive as `horizon:<type>` custom
// events (the shim calls window.__horizonEmit). This module adds:
//   - per-method timeouts (default 20 s, wallpaper.pick 600 s),
//   - argument-size limits before the call,
//   - event payload sanitizing (strings <= 160),
//   - a v1 fallback (v2-only methods answer E_UNSUPPORTED, nothing throws),
//   - a demo mock for ordinary browsers. Inside an Android WebView without a
//     bridge the mock is NOT installed: the caller sees mode 'unavailable'.

export const BRIDGE_API_VERSION = '2';
export const DEFAULT_TIMEOUT_MS = 20_000;
export const WALLPAPER_PICK_TIMEOUT_MS = 600_000;
export const ARGUMENT_LIMIT_BYTES = 16 * 1024;
export const STORAGE_ARGUMENT_LIMIT_BYTES = 256 * 1024;
export const EVENT_STRING_LIMIT = 160;

const STORAGE_PREFIX = 'horizon.';
const STORAGE_KEY_MAX_LENGTH = 160;
const STORAGE_VALUE_MAX_BYTES = 256 * 1024;
const SENSITIVE_STORAGE_KEY = /token|secret|password|credential|auth/i;
const MOCK_SYMBOL = Symbol.for('horizon.native.mock.v2');
export const EVENT_NAMES = Object.freeze([
  'authState',
  'profileChanged',
  'bootStage',
  'progress',
  'gameState',
  'telemetry',
  'instances',
  'error',
]);

export function success(data) {
  return { ok: true, data };
}

export function failure(code, message) {
  return { ok: false, error: { code, message } };
}

export function isValidStorageKey(key) {
  return (
    typeof key === 'string' &&
    key.startsWith(STORAGE_PREFIX) &&
    key.length <= STORAGE_KEY_MAX_LENGTH &&
    !SENSITIVE_STORAGE_KEY.test(key)
  );
}

function errorCode(value, fallback) {
  return typeof value === 'string' && /^[A-Z0-9_]{2,40}$/.test(value) ? value : fallback;
}

// ---------------------------------------------------------------- timeouts

/**
 * Race a bridge promise against a timeout. A late settlement is ignored by the
 * race and never surfaces as an unhandled rejection.
 */
export function withTimeout(promise, ms, code = 'E_TIMEOUT') {
  const timeoutMs = Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_TIMEOUT_MS;
  let timer = 0;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Bridge call timed out');
      error.code = code;
      reject(error);
    }, timeoutMs);
  });
  const call = Promise.resolve(promise);
  return Promise.race([call, timeout]).finally(() => clearTimeout(timer));
}

const FILE_PICKER_METHODS = new Set([
  'wallpaper.pick',
  'instances.mods.add',
  'instances.packs.add',
]);

export function timeoutFor(method) {
  return FILE_PICKER_METHODS.has(method) ? WALLPAPER_PICK_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
}

// ------------------------------------------------------- arguments / events

export function argumentsSize(args) {
  try {
    const serialized = JSON.stringify(args);
    if (typeof serialized !== 'string') return 0;
    return new TextEncoder().encode(serialized).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export function checkArgumentsLimit(method, args) {
  const limit =
    method === 'storage.set' ? STORAGE_ARGUMENT_LIMIT_BYTES : ARGUMENT_LIMIT_BYTES;
  if (argumentsSize(args) > limit) {
    return failure('E_INVALID_ARGUMENT', 'Bridge arguments exceed the size limit');
  }
  return null;
}

/** Shallow, bounded copy of an event payload: strings <= 160, max 32 keys. */
export function sanitizeEventDetail(detail, depth = 0) {
  if (typeof detail === 'string') return detail.slice(0, EVENT_STRING_LIMIT);
  if (typeof detail === 'number' || typeof detail === 'boolean' || detail === null) {
    return detail;
  }
  if (Array.isArray(detail)) {
    if (depth > 3) return [];
    return detail.slice(0, 32).map((item) => sanitizeEventDetail(item, depth + 1));
  }
  if (detail && typeof detail === 'object') {
    if (depth > 3) return {};
    const out = {};
    for (const [key, value] of Object.entries(detail).slice(0, 32)) {
      out[key] = sanitizeEventDetail(value, depth + 1);
    }
    return out;
  }
  return undefined;
}

// ------------------------------------------------------------------- platform

export function isWebViewUserAgent(userAgent) {
  if (typeof userAgent !== 'string' || !userAgent) return false;
  if (/;\s*wv\)/i.test(userAgent)) return true;
  return /Android/i.test(userAgent) && /Version\/\d+\.\d+/i.test(userAgent) && /Chrome\//i.test(userAgent);
}

function detectWebView() {
  return typeof navigator !== 'undefined' && isWebViewUserAgent(navigator.userAgent);
}

function dispatch(type, detail) {
  if (typeof window === 'undefined') return;
  try {
    if (typeof window.__horizonEmit === 'function') {
      window.__horizonEmit(type, detail);
    } else {
      window.dispatchEvent(new CustomEvent(`horizon:${type}`, { detail }));
    }
  } catch {
    // Event listeners must never break bridge methods.
  }
}

function readStorage(key) {
  const invalid = isValidStorageKey(key)
    ? null
    : failure('E_STORAGE', 'Invalid storage key');
  if (invalid) return invalid;
  try {
    const raw = window.localStorage.getItem(key);
    return success({ value: raw === null ? null : JSON.parse(raw) });
  } catch {
    return failure('E_STORAGE', 'Could not read setting');
  }
}

function writeStorage(key, value) {
  if (!isValidStorageKey(key)) return failure('E_STORAGE', 'Invalid storage key');
  try {
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      const serialized = JSON.stringify(value);
      if (typeof serialized !== 'string') {
        return failure('E_STORAGE', 'Value must be JSON serializable');
      }
      if (new TextEncoder().encode(serialized).byteLength > STORAGE_VALUE_MAX_BYTES) {
        return failure('E_STORAGE', 'Storage value is too large');
      }
      window.localStorage.setItem(key, serialized);
    }
    return success({ ok: true });
  } catch {
    return failure('E_STORAGE', 'Could not save setting');
  }
}

function removeStorage(key) {
  if (!isValidStorageKey(key)) return failure('E_STORAGE', 'Invalid storage key');
  try {
    const existed = window.localStorage.getItem(key) !== null;
    window.localStorage.removeItem(key);
    return success({ removed: existed });
  } catch {
    return failure('E_STORAGE', 'Could not remove setting');
  }
}

// ---------------------------------------------------------------- browser mock

const OFFLINE_PROFILE = Object.freeze({
  id: '00000000-0000-0000-0000-000000000000',
  name: 'Player',
  skinUrl: null,
  skinVariant: 'classic',
  capeUrl: null,
  updatedAt: 0,
  offline: true,
});

function createBrowserMock() {
  const state = {
    apiVersion: BRIDGE_API_VERSION,
    gameState: 'idle',
    requestId: null,
    instanceId: null,
    stage: 'STANDBY',
    progress: 0,
    since: 0,
    gameError: null,
    authState: 'signed_out',
    authAccountId: null,
    authError: null,
    profile: { ...OFFLINE_PROFILE },
    wallpaper: null,
    modCatalog: [],
    serverCatalog: [],
    discoverCatalog: [],
    lanWorlds: [],
    worlds: [],
    calls: [],
    latencyMs: 0,
    failNext: new Map(),
    hangNext: new Set(),
    launchTimer: 0,
    runningTimer: 0,
    authTimer: 0,
    stopTimer: 0,
    startedAt: 0,
    lastStage: '',
    capabilities: {
      apiVersion: BRIDGE_API_VERSION,
      engine: {
        backend: ['VULKAN', 'WGPU'],
        mode: ['BATCHED', 'COMPAT'],
        present: ['AUTO', 'FIFO', 'IMMEDIATE'],
        msaa: ['OFF'],
        shaderCache: false,
        validation: false,
      },
      auth: { mode: 'OFFLINE', configured: false },
      wallpaper: { pick: false, persist: false },
      graphics: { rawVulkan: false },
    },
  };

  const emit = (type, payload) => dispatch(type, payload);

  const clearLaunchTimers = () => {
    if (state.launchTimer) window.clearInterval(state.launchTimer);
    if (state.runningTimer) window.clearTimeout(state.runningTimer);
    state.launchTimer = 0;
    state.runningTimer = 0;
  };

  const setGameState = (next, extra = {}) => {
    state.gameState = next;
    state.since = Date.now();
    emit('gameState', { state: next, requestId: state.requestId, instanceId: state.instanceId, ...extra });
  };

  const emitStage = (stage, percent) => {
    state.stage = stage;
    state.progress = percent;
    if (stage === state.lastStage) return;
    state.lastStage = stage;
    emit('bootStage', { stage, requestId: state.requestId });
  };

  const finishLaunch = () => {
    clearLaunchTimers();
    emitStage('DONE', 100);
    emit('progress', { percent: 100, stage: 'DONE', requestId: state.requestId });
    setGameState('done');
  };

  const beginDemo = (request = {}) => {
    if (['downloading', 'preparing', 'launching', 'running', 'stopping'].includes(state.gameState)) {
      return failure('E_BUSY', 'A game launch is already active');
    }
    clearLaunchTimers();
    state.requestId = `mock-${Date.now().toString(36)}`;
    state.instanceId = typeof request.instanceId === 'string' ? request.instanceId : null;
    state.startedAt = performance.now();
    state.lastStage = '';
    state.gameError = null;
    setGameState('launching');
    emitStage('REQUEST_ACCEPTED', 0);
    emit('progress', { percent: 0, stage: 'REQUEST_ACCEPTED', requestId: state.requestId });
    emit('telemetry', {
      backend: request.options?.backend === 'WGPU' ? 'WGPU' : 'VULKAN',
      renderer: 'WEBGL2',
      fps: 60,
      source: 'demo',
    });

    state.launchTimer = window.setInterval(() => {
      const elapsed = Math.max(0, performance.now() - state.startedAt);
      const percent = Math.min(100, (elapsed / 3600) * 100);
      let stage = 'REQUEST_ACCEPTED';
      if (percent >= 6 && percent < 68) stage = 'LOADING ASSETS';
      else if (percent >= 68 && percent < 88) stage = 'ENGINE_STARTING';
      else if (percent >= 88 && percent < 96) stage = 'FIRST_FRAME';
      else if (percent >= 96) stage = 'RUNNING';
      emitStage(stage, percent);
      emit('progress', { percent, stage, requestId: state.requestId });

      if (percent >= 6 && percent < 68 && state.gameState !== 'downloading') {
        setGameState('downloading');
      } else if (percent >= 68 && percent < 96 && state.gameState !== 'preparing') {
        setGameState('preparing');
      } else if (percent >= 96 && state.gameState !== 'running') {
        setGameState('running');
        if (state.launchTimer) window.clearInterval(state.launchTimer);
        state.launchTimer = 0;
        state.runningTimer = window.setTimeout(finishLaunch, 2600);
      }
    }, 80);

    return success({ accepted: true, requestId: state.requestId });
  };

  const abortDemo = () => {
    if (['idle', 'done', 'stopped'].includes(state.gameState) && !state.launchTimer) {
      return success({ accepted: true, requestId: state.requestId });
    }
    clearLaunchTimers();
    if (state.stopTimer) window.clearTimeout(state.stopTimer);
    setGameState('stopping');
    state.stopTimer = window.setTimeout(() => {
      state.stopTimer = 0;
      emitStage('STANDBY', 0);
      emit('progress', { percent: 0, stage: 'STANDBY', requestId: state.requestId });
      setGameState('stopped');
    }, 450);
    return success({ accepted: true, requestId: state.requestId });
  };

  const setAuth = (next, error = null) => {
    state.authState = next;
    state.authError = error;
    emit('authState', { state: next, accountId: state.authAccountId || undefined, error: error || undefined });
  };

  const signIn = () => {
    if (state.authState === 'signing_in') return success({ state: 'signing_in' });
    setAuth('signing_in');
    if (state.authTimer) window.clearTimeout(state.authTimer);
    state.authTimer = window.setTimeout(() => {
      state.authTimer = 0;
      state.authAccountId = OFFLINE_PROFILE.id;
      state.profile = { ...OFFLINE_PROFILE, updatedAt: Date.now() };
      setAuth('signed_in');
      emit('profileChanged', state.profile);
    }, 780);
    return success({ state: 'signing_in' });
  };

  const signOut = () => {
    if (state.authTimer) window.clearTimeout(state.authTimer);
    state.authTimer = 0;
    state.authAccountId = null;
    state.profile = { ...OFFLINE_PROFILE };
    setAuth('signed_out');
    return success({ state: 'signed_out' });
  };

  const filterText = (list, query) => {
    const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
    if (!q) return list;
    return list.filter((item) =>
      `${item.name || ''} ${item.motd || ''} ${item.address || ''}`.toLowerCase().includes(q),
    );
  };

  const filterServers = (list, params = {}) => {
    let out = filterText(list, params.query);
    const filters = Array.isArray(params.filters) ? params.filters : [];
    if (filters.includes('26.3')) {
      out = out.filter((item) => String(item.version || '').startsWith('26.3'));
    }
    if (filters.includes('ONLINE')) out = out.filter((item) => item.online === true);
    return out;
  };

  const findServer = (address) =>
    [...state.serverCatalog, ...state.discoverCatalog, ...state.lanWorlds].find(
      (item) => item.address === address,
    );

  const mock = {
    [MOCK_SYMBOL]: true,
    get version() {
      return state.apiVersion;
    },
    apiVersion: async () => success(state.apiVersion),
    capabilities: async () =>
      state.apiVersion === '2'
        ? success(state.capabilities)
        : failure('E_UNSUPPORTED', 'capabilities needs bridge v2'),
    auth: {
      status: async () =>
        success({
          state: state.authState,
          ...(state.authAccountId ? { accountId: state.authAccountId } : {}),
          ...(state.authError ? { error: state.authError } : {}),
        }),
      signIn: async () => signIn(),
      signOut: async () => signOut(),
    },
    profile: {
      get: async () =>
        state.authState === 'signed_in'
          ? success(state.profile)
          : failure('E_NO_ACCOUNT', 'No signed-in Minecraft profile'),
    },
    worlds: {
      list: async () => success({ worlds: state.worlds.map((item) => ({ ...item })) }),
    },
    game: {
      state: async () => success({ state: state.gameState }),
      snapshot: async () =>
        state.apiVersion === '2'
          ? success({
              state: state.gameState,
              ...(state.requestId ? { requestId: state.requestId } : {}),
              ...(state.instanceId ? { instanceId: state.instanceId } : {}),
              stage: state.stage,
              progress: state.progress,
              since: state.since,
              ...(state.gameError ? { error: state.gameError } : {}),
            })
          : failure('E_UNSUPPORTED', 'game.snapshot needs bridge v2'),
      launch: async (request = {}) => beginDemo(request),
      abort: async () => abortDemo(),
    },
    storage: {
      get: async (key) => readStorage(key),
      set: async (key, value) => writeStorage(key, value),
      remove: async (key) =>
        state.apiVersion === '2'
          ? removeStorage(key)
          : failure('E_UNSUPPORTED', 'storage.remove needs bridge v2'),
    },
    mods: {
      catalog: async (params = {}) => success(filterText(state.modCatalog, params.query)),
    },
    servers: {
      search: async (params = {}) => success(filterServers(state.serverCatalog, params)),
      discover: async () => success(state.discoverCatalog.map((item) => ({ ...item }))),
      lan: async () => success(state.lanWorlds.map((item) => ({ ...item }))),
      ping: async (params = {}) => {
        const found = findServer(params.address);
        if (!found) return failure('E_NO_SERVER', 'No route to server');
        return success({
          address: found.address,
          online: found.online === true,
          players: found.players,
          max: found.maxPlayers ?? found.max,
          version: found.version,
          motd: found.motd,
          ping: found.ping,
        });
      },
    },
    wallpaper: {
      pick: async () =>
        state.apiVersion === '2'
          ? success(state.wallpaper)
          : failure('E_UNSUPPORTED', 'wallpaper.pick needs bridge v2'),
      get: async () =>
        state.apiVersion === '2'
          ? success(state.wallpaper)
          : failure('E_UNSUPPORTED', 'wallpaper.get needs bridge v2'),
      clear: async () => {
        if (state.apiVersion !== '2') return failure('E_UNSUPPORTED', 'wallpaper.clear needs bridge v2');
        state.wallpaper = null;
        return success({ cleared: true });
      },
    },
  };

  // Record every call and let tests inject failures / hangs / latency.
  const instrument = (target, prefix) => {
    for (const [key, value] of Object.entries(target)) {
      const name = prefix ? `${prefix}.${key}` : key;
      if (typeof value === 'function') {
        target[key] = (...args) => {
          state.calls.push(name);
          if (state.hangNext.has(name)) {
            state.hangNext.delete(name);
            return new Promise(() => {});
          }
          if (state.failNext.has(name)) {
            const injected = state.failNext.get(name);
            state.failNext.delete(name);
            return Promise.resolve(failure(injected.code, injected.message));
          }
          const result = value(...args);
          if (!state.latencyMs) return result;
          return new Promise((resolve, reject) => {
            window.setTimeout(() => Promise.resolve(result).then(resolve, reject), state.latencyMs);
          });
        };
      } else if (value && typeof value === 'object' && !Array.isArray(value)) {
        instrument(value, name);
      }
    }
  };
  instrument(mock, '');

  const control = {
    count: (method) => state.calls.filter((name) => name === method).length,
    calls: () => [...state.calls],
    resetCalls: () => {
      state.calls.length = 0;
    },
    reset: () => {
      clearLaunchTimers();
      if (state.authTimer) window.clearTimeout(state.authTimer);
      if (state.stopTimer) window.clearTimeout(state.stopTimer);
      state.authTimer = 0;
      state.stopTimer = 0;
      state.calls.length = 0;
      state.failNext.clear();
      state.hangNext.clear();
      state.latencyMs = 0;
      state.apiVersion = BRIDGE_API_VERSION;
      state.gameState = 'idle';
      state.requestId = null;
      state.instanceId = null;
      state.stage = 'STANDBY';
      state.progress = 0;
      state.gameError = null;
      state.authState = 'signed_out';
      state.authAccountId = null;
      state.authError = null;
      state.profile = { ...OFFLINE_PROFILE };
      state.wallpaper = null;
      state.modCatalog = [];
      state.serverCatalog = [];
      state.discoverCatalog = [];
      state.lanWorlds = [];
      state.worlds = [];
      emit('gameState', { state: 'idle' });
      emit('bootStage', { stage: 'STANDBY' });
      emit('progress', { percent: 0, stage: 'STANDBY' });
      emit('authState', { state: 'signed_out' });
    },
    latency: (ms) => {
      state.latencyMs = Math.max(0, Number(ms) || 0);
    },
    failNext: (method, code = 'E_ENGINE', message = 'Injected mock failure') => {
      state.failNext.set(method, { code: errorCode(code, 'E_ENGINE'), message: String(message).slice(0, 160) });
    },
    hangNext: (method) => {
      state.hangNext.add(method);
    },
    emit,
    setAuth: (next, profile) => {
      if (['signed_out', 'signing_in', 'signed_in', 'error'].includes(next)) {
        state.authState = next;
        state.authAccountId = profile?.id || (next === 'signed_in' ? OFFLINE_PROFILE.id : null);
        state.authError = next === 'error' ? 'E_AUTH' : null;
        if (profile) state.profile = profile;
      }
      emit('authState', { state: state.authState, error: state.authError || undefined });
      if (state.authState === 'signed_in') emit('profileChanged', state.profile);
    },
    setGameState: (next) => {
      if (typeof next === 'string') setGameState(next);
    },
    completeLaunch: () => finishLaunch(),
    setWallpaper: (media) => {
      state.wallpaper = media ? { ...media } : null;
    },
    setApiVersion: (version) => {
      state.apiVersion = String(version) === '1' ? '1' : BRIDGE_API_VERSION;
    },
    // Explicit test/demo data: the default mock returns empty catalogs.
    setModCatalog: (list) => {
      state.modCatalog = Array.isArray(list) ? list.map((item) => ({ ...item })) : [];
    },
    setServerCatalog: (list) => {
      state.serverCatalog = Array.isArray(list) ? list.map((item) => ({ ...item })) : [];
    },
    setDiscoverCatalog: (list) => {
      state.discoverCatalog = Array.isArray(list) ? list.map((item) => ({ ...item })) : [];
    },
    setLanWorlds: (list) => {
      state.lanWorlds = Array.isArray(list) ? list.map((item) => ({ ...item })) : [];
    },
    setWorlds: (list) => {
      state.worlds = Array.isArray(list) ? list.map((item) => ({ ...item })) : [];
    },
    capabilities: () => ({ ...state.capabilities }),
  };

  Object.freeze(mock);
  control.mock = mock;
  return control;
}

const hasInjectedBridge =
  typeof window !== 'undefined' && Boolean(window.HorizonNative);
const webViewWithoutBridge =
  typeof window !== 'undefined' && !hasInjectedBridge && detectWebView();

let mockControl = null;
if (typeof window !== 'undefined' && !hasInjectedBridge && !webViewWithoutBridge) {
  mockControl = createBrowserMock();
  // Expose the mock as the contract-shaped shim so ENGINE persistence uses its
  // storage methods without introducing a second storage path.
  window.HorizonNative = mockControl.mock;
  window.__horizonMock = mockControl;
}

export function getNativeBridge() {
  if (typeof window === 'undefined') return null;
  return window.HorizonNative || null;
}

export function isBrowserMock() {
  const bridge = getNativeBridge();
  return Boolean(bridge?.[MOCK_SYMBOL]);
}

export function isNativeBridge() {
  return Boolean(getNativeBridge() && !isBrowserMock());
}

/** 'native' | 'mock' | 'unavailable' (WebView without an injected bridge). */
export function getBridgeMode() {
  const bridge = getNativeBridge();
  if (!bridge) return 'unavailable';
  return bridge[MOCK_SYMBOL] ? 'mock' : 'native';
}

export function getMockControl() {
  if (typeof window === 'undefined') return null;
  return window.__horizonMock || null;
}

function normalizeFailure(error, fallbackCode = 'E_UNSUPPORTED') {
  const detail = error?.error && typeof error.error === 'object' ? error.error : error;
  const code = errorCode(detail?.code, errorCode(error?.code, fallbackCode));
  const message =
    typeof detail?.message === 'string' && detail.message.trim()
      ? detail.message.trim().slice(0, 160)
      : 'Native bridge call failed';
  return failure(code, message);
}

async function callBridge(path, args = [], options = {}) {
  const bridge = getNativeBridge();
  if (!bridge) return failure('E_ENGINE', 'Native bridge unavailable');
  const parts = path.split('.');
  let owner = bridge;
  for (const part of parts.slice(0, -1)) owner = owner?.[part];
  const fn = owner?.[parts[parts.length - 1]];
  if (typeof fn !== 'function') return failure('E_UNSUPPORTED', `Bridge method unavailable: ${path}`);

  const method = path;
  const limited = checkArgumentsLimit(method, args);
  if (limited) return limited;

  try {
    const response = await withTimeout(
      Promise.resolve(fn(...args)),
      options.timeoutMs ?? timeoutFor(method),
      'E_TIMEOUT',
    );
    if (response?.ok === false) return normalizeFailure(response);
    if (response?.ok === true) return response;
    return success(response);
  } catch (error) {
    return normalizeFailure(error, error?.code === 'E_TIMEOUT' ? 'E_TIMEOUT' : 'E_UNSUPPORTED');
  }
}

export const getApiVersion = () => callBridge('apiVersion');
export const getCapabilities = () => callBridge('capabilities');
export const getAuthStatus = () => callBridge('auth.status');
export const signIn = () => callBridge('auth.signIn', [], { timeoutMs: DEFAULT_TIMEOUT_MS });
export const signOut = () => callBridge('auth.signOut');
export const getProfile = () => callBridge('profile.get');
export const getGameState = () => callBridge('game.state');
export const getGameSnapshot = () => callBridge('game.snapshot');
export const launchGame = (request) => callBridge('game.launch', [request]);
export const abortGame = (requestId) =>
  callBridge('game.abort', requestId ? [{ requestId }] : []);
export const removeStoredValue = (key) => callBridge('storage.remove', [key]);
export const getWallpaperMedia = () => callBridge('wallpaper.get');
export const pickWallpaperMedia = () =>
  callBridge('wallpaper.pick', [], { timeoutMs: WALLPAPER_PICK_TIMEOUT_MS });
export const clearWallpaperMedia = () => callBridge('wallpaper.clear');
export const getModCatalog = (params = {}) =>
  callBridge('mods.catalog', [params], { timeoutMs: 30_000 });
export const listWorlds = () => callBridge('worlds.list');
export const listInstances = () => callBridge('instances.list', [{}]);
export const getInstance = (instanceId) => callBridge('instances.get', [instanceId]);
export const createInstance = (request = {}) => callBridge('instances.create', [request]);
export const updateInstance = (instanceId, patch = {}) =>
  callBridge('instances.update', [instanceId, patch]);
export const renameInstance = (instanceId, name) =>
  callBridge('instances.rename', [instanceId, name]);
export const buildInstance = (instanceId) =>
  callBridge('instances.build', [instanceId]);
export const deleteInstance = (instanceId) =>
  callBridge('instances.delete', [instanceId]);
export const selectInstance = (instanceId) =>
  callBridge('instances.select', [instanceId]);
export const listInstanceMods = (instanceId) =>
  callBridge('instances.mods.list', [instanceId]);
export const addInstanceMod = (instanceId) =>
  callBridge('instances.mods.add', [instanceId]);
export const installInstanceMod = (instanceId, source, projectId, version) =>
  callBridge(
    'instances.mods.install',
    [instanceId, source, projectId, ...(typeof version === 'string' && version ? [version] : [])],
    { timeoutMs: 180_000 },
  );
export const removeInstanceMod = (instanceId, fileName) =>
  callBridge('instances.mods.remove', [instanceId, fileName]);
export const toggleInstanceMod = (instanceId, fileName, enabled) =>
  callBridge('instances.mods.toggle', [
    instanceId,
    fileName,
    ...(typeof enabled === 'boolean' ? [enabled] : []),
  ]);
export const listInstancePacks = (instanceId) =>
  callBridge('instances.packs.list', [instanceId]);
export const addInstancePack = (instanceId) =>
  callBridge('instances.packs.add', [instanceId]);
export const installInstancePack = (instanceId, source, projectId, version) =>
  callBridge(
    'instances.packs.install',
    [instanceId, source, projectId, ...(typeof version === 'string' && version ? [version] : [])],
    { timeoutMs: 180_000 },
  );
export const removeInstancePack = (instanceId, fileName) =>
  callBridge('instances.packs.remove', [instanceId, fileName]);
export const toggleInstancePack = (instanceId, fileName, enabled) =>
  callBridge('instances.packs.toggle', [
    instanceId,
    fileName,
    ...(typeof enabled === 'boolean' ? [enabled] : []),
  ]);
export const moveInstancePack = (instanceId, fileName, direction) =>
  callBridge('instances.packs.move', [instanceId, fileName, direction]);
export const searchServers = (params = {}) => callBridge('servers.search', [params]);
export const discoverServers = () => callBridge('servers.discover');
export const getLanWorlds = () => callBridge('servers.lan');
export const pingServer = (address) => callBridge('servers.ping', [{ address }]);
export const getSavedServers = () => callBridge('servers.saved.list');
export const replaceSavedServers = (servers = []) => callBridge('servers.saved.replace', [{ servers }]);
export const addSavedServer = (name, address) => callBridge('servers.saved.add', [{ name, address }]);
export const removeSavedServer = (entry = {}) => callBridge('servers.saved.remove', [entry]);
export const openTrends = () => callBridge('trends.open');
export const getTrendsConfig = () => callBridge('trends.config');
export const trendsFetch = (request = {}) => callBridge('trends.fetch', [request]);
export const trendsJoin = (server = {}) => callBridge('trends.join', [server]);
export const trendsOpenExternal = (url) =>
  callBridge('trends.openExternal', [typeof url === 'string' ? url : url?.url || '']);
export const trendsMediaPrefetch = (payload = {}) => callBridge('trends.mediaPrefetch', [payload]);
export const closeTrends = () => callBridge('trends.close');

export function subscribeNativeEvents(handlers = {}) {
  if (typeof window === 'undefined') return () => {};
  const listeners = [];
  for (const type of EVENT_NAMES) {
    const handler = handlers[type];
    if (typeof handler !== 'function') continue;
    const listener = (event) => {
      try {
        handler(sanitizeEventDetail(event?.detail));
      } catch {
        // Ignore consumer failures at the bridge boundary.
      }
    };
    window.addEventListener(`horizon:${type}`, listener);
    listeners.push([`horizon:${type}`, listener]);
  }
  return () => {
    for (const [type, listener] of listeners) window.removeEventListener(type, listener);
  };
}

export const NATIVE_EVENT_NAMES = [...EVENT_NAMES];


/** Light haptic feedback: native bridge if exposed, else navigator.vibrate, else no-op. */
export function haptic(type = 'light') {
  try {
    if (typeof window !== 'undefined' && typeof window.HorizonNative?.haptic === 'function') {
      const result = window.HorizonNative.haptic(type);
      if (result && typeof result.catch === 'function') result.catch(() => {});
      return;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(type === 'medium' ? 15 : 8);
    }
  } catch {
    // haptics are best-effort
  }
}
