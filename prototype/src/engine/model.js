// ENGINE model: launch parameters and extended launcher options.
import { normalizeAddress } from '../servers/model.js';
// Mods and resource packs are owned by INSTANCES builds since v16.

// ENGINE is a catalog of categories, not a tab strip. The first screen is the
// category index; a category opens its own HUD rows with a 48px back row.
export const ENGINE_CATEGORIES = [
  {
    id: 'render',
    label: 'RENDER SETTINGS',
    note: 'BACKEND · MODE · PRESENT',
  },
  {
    id: 'interface',
    label: 'INTERFACE',
    note: 'APPEARANCE · PROFILES',
  },
  {
    id: 'other',
    label: 'OTHER',
    note: 'ACCOUNT · TELEMETRY · RESET',
  },
];

// Legacy deep links (?tab=) keep working where a category still exists.
// mods/packs moved to INSTANCES and are redirected by the app shell.
export const LEGACY_ENGINE_TABS = {
  settings: 'render',
  other: 'other',
};

/** Resolve ?cat= or a legacy ?tab= value to a category id (null = index). */
export function resolveEngineCategory(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  if (ENGINE_CATEGORIES.some((category) => category.id === raw)) return raw;
  return LEGACY_ENGINE_TABS[raw] || null;
}

export const SETTINGS_GROUPS = [
  {
    id: 'backend',
    label: 'BACKEND',
    options: ['VULKAN', 'WGPU'],
    foot: { VULKAN: 'ASH // VK 1.3', WGPU: 'WGPU FALLBACK' },
  },
  {
    id: 'mode',
    label: 'MODE',
    options: ['BATCHED', 'COMPAT'],
    foot: { BATCHED: 'GPU BATCHING', COMPAT: 'COMPATIBILITY' },
  },
  {
    id: 'present',
    label: 'PRESENT',
    options: ['AUTO', 'FIFO', 'IMMEDIATE'],
    foot: { AUTO: 'DRIVER DEFAULT', FIFO: 'VSYNC ON', IMMEDIATE: 'LOW LATENCY' },
  },
  {
    id: 'msaa',
    label: 'MSAA',
    options: ['OFF', '2X', '4X'],
    foot: { OFF: 'OFF', '2X': 'BALANCED', '4X': 'MAX QUALITY' },
  },
  {
    id: 'shaderCache',
    label: 'SHADER CACHE',
    options: ['ON', 'OFF'],
    foot: { ON: 'PIPELINE CACHE', OFF: 'NO CACHE' },
  },
  {
    id: 'validation',
    label: 'VALIDATION',
    options: ['OFF', 'ON'],
    foot: { OFF: 'PRODUCTION', ON: 'VULKAN LAYERS' },
  },
];

export const OTHER_DEFS = [
  {
    id: 'telemetry',
    label: 'TELEMETRY',
    options: ['OFF', 'LOCAL'],
    foot: { OFF: 'NO TELEMETRY', LOCAL: 'ON-DEVICE ONLY' },
  },
  {
    id: 'updateChannel',
    label: 'UPDATE CHANNEL',
    options: ['STABLE', 'BETA'],
    foot: { STABLE: 'STABLE RELEASES', BETA: 'EARLY BUILDS' },
  },
  {
    id: 'keepOpen',
    label: 'KEEP OPEN IN BACKGROUND',
    options: ['ON', 'OFF'],
    foot: { ON: 'STAY RESIDENT', OFF: 'PAUSE WHEN HIDDEN' },
  },
  {
    id: 'haptics',
    label: 'HAPTICS',
    options: ['ON', 'OFF'],
    foot: { ON: 'TAP FEEDBACK', OFF: 'NO FEEDBACK' },
  },
  {
    id: 'animations',
    label: 'ANIMATIONS',
    options: ['SYSTEM', 'FULL', 'REDUCED'],
    foot: { SYSTEM: 'FOLLOW SYSTEM', FULL: 'FULL MOTION', REDUCED: 'REDUCED MOTION' },
  },
];

export const ENGINE_SCHEMA = 5;

export const SHADER_DEFS = [
  {
    id: 'postProcessing',
    label: 'POST-PROCESSING (M3)',
    hint: 'AgX // BLOOM // AUTO EXPOSURE',
  },
  { id: 'reflections', label: 'SSR REFLECTIONS', hint: 'SCREEN-SPACE REFLECTIONS' },
  { id: 'ao', label: 'AO', hint: 'AMBIENT OCCLUSION' },
];

export const EXPERIMENTAL_SHADERS_NOTE = 'EXPERIMENTAL // CAN CAUSE GLITCHES OR LOWER FPS';

const DEFAULT_SHADERS = {
  postProcessing: true,
  reflections: true,
  ao: true,
};

const DEFAULT_ENGINE = {
  backend: 'VULKAN',
  mode: 'BATCHED',
  present: 'AUTO',
  msaa: 'OFF',
  shaderCache: 'OFF',
  validation: 'OFF',
  shaders: DEFAULT_SHADERS,
  other: {
    telemetry: 'OFF',
    updateChannel: 'STABLE',
    keepOpen: 'ON',
    haptics: 'ON',
    animations: 'SYSTEM',
  },
};

export function createDefaultEngine() {
  return {
    ...DEFAULT_ENGINE,
    shaders: { ...DEFAULT_SHADERS },
    other: { ...DEFAULT_ENGINE.other },
  };
}

function boolOr(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/** Effective shader flags: SSR/AO only run inside the M3 post chain. */
export function effectiveShaders(shaders) {
  const source = shaders && typeof shaders === 'object' ? shaders : DEFAULT_SHADERS;
  const postProcessing = boolOr(source.postProcessing, true);
  return {
    postProcessing,
    reflections: postProcessing && boolOr(source.reflections, true),
    ao: postProcessing && boolOr(source.ao, true),
  };
}

function pick(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

/**
 * Validate stored ENGINE settings and migrate old schemas. v1-v3 payloads
 * keep their launch settings; their mod/pack lists moved to INSTANCES and are
 * ignored here.
 */
export function normalizeEngine(raw) {
  const base = createDefaultEngine();
  let payload = raw;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return base;
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return base;
  if (![1, 2, 3, 4, ENGINE_SCHEMA].includes(payload.v)) return base;
  const s = payload.settings;
  if (!s || typeof s !== 'object' || Array.isArray(s)) return base;

  base.backend = pick(s.backend, ['VULKAN', 'WGPU'], base.backend);
  base.mode = pick(s.mode, ['BATCHED', 'COMPAT'], base.mode);
  base.present = pick(s.present, ['AUTO', 'FIFO', 'IMMEDIATE'], base.present);
  base.msaa = pick(s.msaa, ['OFF', '2X', '4X'], base.msaa);
  const shaderCache = pick(s.shaderCache, ['ON', 'OFF'], base.shaderCache);
  // v1's default was ON, but the native host does not support enabling the
  // persistent shader cache. Migrate legacy payloads; v2+ preserves an explicit
  // user choice so unsupported settings remain visible and are never coerced.
  base.shaderCache = payload.v === 1 && shaderCache === 'ON' ? 'OFF' : shaderCache;
  base.validation = pick(s.validation, ['OFF', 'ON'], base.validation);

  // v4 and older payloads had no shader block: experimental shaders default ON.
  if (s.shaders && typeof s.shaders === 'object' && !Array.isArray(s.shaders)) {
    base.shaders.postProcessing = boolOr(s.shaders.postProcessing, base.shaders.postProcessing);
    base.shaders.reflections = boolOr(s.shaders.reflections, base.shaders.reflections);
    base.shaders.ao = boolOr(s.shaders.ao, base.shaders.ao);
  }

  if (s.other && typeof s.other === 'object' && !Array.isArray(s.other)) {
    base.other.telemetry = pick(s.other.telemetry, ['OFF', 'LOCAL'], base.other.telemetry);
    base.other.updateChannel = pick(s.other.updateChannel, ['STABLE', 'BETA'], base.other.updateChannel);
    base.other.keepOpen = pick(s.other.keepOpen, ['ON', 'OFF'], base.other.keepOpen);
    base.other.haptics = pick(s.other.haptics, ['ON', 'OFF'], base.other.haptics);
    base.other.animations = pick(
      s.other.animations,
      ['SYSTEM', 'FULL', 'REDUCED'],
      base.other.animations,
    );
  }

  return base;
}

export function toStoragePayload(engine) {
  return { v: ENGINE_SCHEMA, settings: engine };
}

/** True when the native host (or mock) advertises support for a value. */
export function isEngineOptionSupported(groupId, option, capabilities) {
  const caps = capabilities?.engine;
  if (!caps || typeof caps !== 'object') return true;
  if (groupId === 'msaa') {
    return !Array.isArray(caps.msaa) || caps.msaa.includes(option);
  }
  if (groupId === 'shaderCache') {
    return option === 'OFF' || caps.shaderCache === true;
  }
  if (groupId === 'validation') {
    return option === 'OFF' || caps.validation === true;
  }
  return true;
}

/** Never send a value the host answers with E_UNSUPPORTED. */
export function clampEngineForCapabilities(engine, capabilities) {
  const base = engine && typeof engine === 'object' ? engine : createDefaultEngine();
  const next = {
    ...base,
    shaders: { ...(base.shaders || createDefaultEngine().shaders) },
    other: { ...(base.other || createDefaultEngine().other) },
  };
  if (!isEngineOptionSupported('msaa', next.msaa, capabilities)) next.msaa = 'OFF';
  if (!isEngineOptionSupported('shaderCache', next.shaderCache, capabilities)) next.shaderCache = 'OFF';
  if (!isEngineOptionSupported('validation', next.validation, capabilities)) next.validation = 'OFF';
  return next;
}

/**
 * Single source of truth for `game.launch` requests: selected server becomes
 * the normalized `server` address the Android manager forwards to the engine.
 */
export function buildGameLaunchRequest({
  engine,
  capabilities,
  serverAddress = null,
  browserMock = false,
  activeBuildId = null,
}) {
  const effective = clampEngineForCapabilities(engine, capabilities);
  const shaders = effectiveShaders(effective.shaders);
  const server = normalizeAddress(serverAddress || null);
  return {
    ...(browserMock && activeBuildId ? { instanceId: activeBuildId } : {}),
    ...(server ? { server } : {}),
    options: {
      backend: effective.backend,
      mode: effective.mode,
      present: effective.present,
      msaa: effective.msaa,
      shaderCache: effective.shaderCache === 'ON',
      validation: effective.validation === 'ON',
      postProcessing: shaders.postProcessing,
      reflections: shaders.reflections,
      ao: shaders.ao,
    },
  };
}
