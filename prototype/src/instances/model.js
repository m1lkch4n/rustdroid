// INSTANCES model: isolated mod builds plus the mod/resource-pack entries that
// come from the official Horizon registry. Validation never throws and the
// defaults contain no invented mods: DEFAULT is a real empty profile.

export const INSTANCES_STORAGE_KEY = 'horizon.instances';
export const INSTANCES_SCHEMA = 1;
export const DEFAULT_BUILD_ID = 'default';
export const BUILD_NAME_MAX = 32;
export const MOD_REGISTRY_HOST = 'horizon-rust.github.io/horizon-mods';
export const MOD_SITE_URL = 'https://playhorizon.dev/mods';

// Mirrors horizon_mods::index::Kind.
export const MOD_KINDS = [
  'mod',
  'native-mod',
  'modpack',
  'resourcepack',
  'shader',
  'shaderpack',
  'datapack',
];

export const BUILD_MODES = ['QUICK', 'MAX'];
export const BUILD_MODE_LABELS = {
  QUICK: 'QUICK',
  MAX: 'MAX PERFORMANCE',
};
export const BUILD_MODE_FOOT = {
  QUICK: 'FAST COMPILE // DEBUG PROFILE, LOWER FPS',
  MAX: 'OPTIMIZED RELEASE // MAXIMUM FPS',
};
export const BUILD_STATUSES = ['READY', 'NEEDS BUILD', 'BUILDING', 'ERROR'];

const DEFAULT_PACK_DEF = Object.freeze({
  id: 'default',
  name: 'DEFAULT',
  version: '',
  kind: 'resourcepack',
  source: 'local',
  enabled: true,
  installed: true,
  updateAvailable: false,
  summary: 'BASE',
  locked: true,
});

/** Fresh locked base pack (always last in the priority stack). */
export function createDefaultPack() {
  return { ...DEFAULT_PACK_DEF };
}

function cleanString(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Validate one registry/installed entry. Returns null for unusable entries.
 * Shape: { id, name, version, kind, source, enabled, installed,
 *          updateAvailable, summary }
 */
export function normalizeCatalogEntry(raw, fallbackKind = 'mod') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 64) : '';
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) return null;
  const name = cleanString(raw.name, 64);
  if (!name) return null;
  return {
    id,
    name,
    version: cleanString(raw.version, 32),
    kind: MOD_KINDS.includes(raw.kind) ? raw.kind : fallbackKind,
    source: raw.source === 'local' ? 'local' : 'horizon',
    enabled: raw.enabled !== false,
    installed: raw.installed !== false,
    updateAvailable: raw.updateAvailable === true,
    summary: cleanString(raw.summary, 160),
  };
}

function normalizeEntryList(raw, fallbackKind) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const entry = normalizeCatalogEntry(item, fallbackKind);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry);
  }
  return out;
}

export function normalizeModList(raw) {
  return normalizeEntryList(raw, 'mod');
}

/** Priority stack, highest first; DEFAULT is always present, enabled and last. */
export function normalizePackList(raw) {
  const list = normalizeEntryList(raw, 'resourcepack').filter((pack) => pack.id !== 'default');
  return [...list, createDefaultPack()];
}

export function createDefaultBuild() {
  return {
    id: DEFAULT_BUILD_ID,
    name: 'DEFAULT',
    mode: 'MAX',
    mods: [],
    packs: [createDefaultPack()],
    status: 'READY',
    updatedAt: 0,
  };
}

export function createDefaultBuilds() {
  return [createDefaultBuild()];
}

function normalizeBuildId(value) {
  if (typeof value !== 'string') return '';
  const id = value.trim().toLowerCase().slice(0, 48);
  return /^[a-z0-9][a-z0-9._-]*$/.test(id) ? id : '';
}

function normalizeBuildName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, BUILD_NAME_MAX);
}

/** One build; BUILDING is transient and normalizes to NEEDS BUILD on reload. */
export function normalizeBuild(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = normalizeBuildId(raw.id);
  const name = normalizeBuildName(raw.name);
  if (!id || !name) return null;
  const status =
    raw.status === 'READY' || raw.status === 'ERROR'
      ? raw.status
      : raw.status === 'BUILDING'
        ? 'NEEDS BUILD'
        : 'NEEDS BUILD';
  return {
    id,
    name,
    mode: raw.mode === 'QUICK' ? 'QUICK' : 'MAX',
    mods: normalizeModList(raw.mods),
    packs: normalizePackList(raw.packs),
    status,
    updatedAt: Number.isFinite(raw.updatedAt) ? Math.max(0, Math.round(raw.updatedAt)) : 0,
  };
}

export function normalizeBuilds(raw) {
  if (!Array.isArray(raw)) return [];
  const ids = new Set();
  const names = new Set();
  const out = [];
  for (const item of raw) {
    const build = normalizeBuild(item);
    if (!build) continue;
    const nameKey = build.name.toLowerCase();
    if (ids.has(build.id) || names.has(nameKey)) continue;
    ids.add(build.id);
    names.add(nameKey);
    out.push(build);
  }
  return out;
}

/**
 * Validate the `horizon.instances` payload ({ v, activeId, builds }) or a bare
 * build array. Returns null for unusable data (the caller keeps defaults).
 */
export function normalizeInstances(raw) {
  let payload = raw;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  if (Array.isArray(payload)) {
    const builds = normalizeBuilds(payload);
    return { builds, activeId: builds[0]?.id || null };
  }
  if (!payload || typeof payload !== 'object') return null;
  if ('v' in payload && payload.v !== INSTANCES_SCHEMA) return null;
  if (!Array.isArray(payload.builds)) return null;
  const builds = normalizeBuilds(payload.builds);
  const activeId =
    typeof payload.activeId === 'string' && builds.some((build) => build.id === payload.activeId)
      ? payload.activeId
      : builds[0]?.id || null;
  return { builds, activeId };
}

export function toStoragePayload(builds, activeId) {
  return {
    v: INSTANCES_SCHEMA,
    activeId: typeof activeId === 'string' ? activeId : null,
    builds,
  };
}

const INVALID_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/;

/** 1..32 chars, no path/control characters, unique (case-insensitive). */
export function validateBuildName(value, builds = [], selfId = null) {
  const name = normalizeBuildName(value);
  if (!name) return { ok: false, code: 'E_EMPTY', message: 'Name is required' };
  if (INVALID_NAME_CHARS.test(value)) {
    return { ok: false, code: 'E_INVALID', message: 'No slashes or control characters' };
  }
  const key = name.toLowerCase();
  const taken = builds.some(
    (build) => build.id !== selfId && build.name.toLowerCase() === key,
  );
  if (taken) return { ok: false, code: 'E_DUPLICATE', message: 'Name already in use' };
  return { ok: true, name };
}

export function createBuildId(name, takenIds = []) {
  const slug =
    normalizeBuildName(name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'build';
  const taken = new Set(takenIds);
  if (!taken.has(slug)) return slug;
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${slug}-${index}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${slug}-${Date.now().toString(36)}`;
}

/** Next free auto-name for a newly created build ("BUILD 1", "BUILD 2", ...). */
export function nextBuildName(builds = []) {
  const taken = new Set(
    (Array.isArray(builds) ? builds : [])
      .map((item) => normalizeBuildName(item?.name).toLowerCase())
      .filter(Boolean),
  );
  for (let index = 1; index < 1000; index += 1) {
    const name = `BUILD ${index}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
  return `BUILD ${Date.now().toString(36).slice(-4).toUpperCase()}`;
}

export function countBuildMods(build) {
  if (Number.isFinite(build?.modsCount)) return build.modsCount;
  return (build?.mods || []).filter((mod) => mod.installed && mod.enabled).length;
}

export function countBuildPacks(build) {
  if (Number.isFinite(build?.packsCount)) return build.packsCount;
  return (build?.packs || []).filter((pack) => pack.locked || (pack.installed && pack.enabled)).length;
}

export function buildModeShort(mode) {
  return mode === 'QUICK' ? 'QUICK' : 'MAX';
}

export function buildMetaLine(build) {
  const mods = countBuildMods(build);
  const packs = countBuildPacks(build);
  return `${mods} ${mods === 1 ? 'MOD' : 'MODS'} · ${packs} ${
    packs === 1 ? 'PACK' : 'PACKS'
  } · ${buildModeShort(build.mode)}`;
}

/**
 * Old ENGINE v3 payloads may carry real installed entries. Return them so the
 * DEFAULT build can adopt them once; demo v1/v2 lists were already discarded.
 */
export function migrateLegacyEngine(raw) {
  let payload = raw;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  if (!payload || typeof payload !== 'object' || payload.v !== 3) return null;
  const settings = payload.settings;
  if (!settings || typeof settings !== 'object') return null;
  const mods = normalizeModList(settings.mods);
  const packs = normalizePackList(settings.packs);
  if (mods.length === 0 && packs.length <= 1) return null;
  return { mods, packs };
}
