// INSTANCES transport boundary: real native bridge (`instances.*`) when the
// APK exposes it; otherwise the existing storage mock/local fallback stays in
// charge. Mapping and error copy are pure so node --test can cover them.
import {
  addInstanceMod,
  addInstancePack,
  buildInstance,
  createInstance,
  installInstanceMod,
  installInstancePack,
  deleteInstance,
  getInstance,
  getNativeBridge,
  listInstanceMods,
  listInstancePacks,
  listInstances,
  moveInstancePack,
  removeInstanceMod,
  removeInstancePack,
  renameInstance,
  selectInstance,
  toggleInstanceMod,
  toggleInstancePack,
  updateInstance,
} from '../lib/native.js';
import {
  buildMetaLine,
  countBuildMods,
  countBuildPacks,
  createDefaultPack,
  normalizeBuild,
} from './model.js';

const MOCK_SYMBOL = Symbol.for('horizon.native.mock.v2');
const INSTANCE_METHODS = [
  'list',
  'get',
  'create',
  'update',
  'rename',
  'delete',
  'select',
];
const MOD_METHODS = ['list', 'add', 'remove', 'toggle'];
const PACK_METHODS = ['list', 'add', 'remove', 'toggle', 'move'];

function hasMethods(target, names) {
  return Boolean(target && names.every((name) => typeof target[name] === 'function'));
}

/** True only for an injected native bridge with the full instances.* surface. */
export function isNativeInstancesAvailable(bridge = getNativeBridge()) {
  if (!bridge || bridge[MOCK_SYMBOL] === true) return false;
  const instances = bridge.instances;
  if (!hasMethods(instances, INSTANCE_METHODS)) return false;
  return hasMethods(instances.mods, MOD_METHODS) && hasMethods(instances.packs, PACK_METHODS);
}

export function instancesBackend(bridge = getNativeBridge()) {
  return isNativeInstancesAvailable(bridge) ? 'native' : 'local';
}

// ------------------------------------------------------------- error copy

const ERROR_TEXT = {
  E_BUSY: 'A GAME LAUNCH IS ACTIVE — TRY AGAIN WHEN IT STOPS',
  E_PROTECTED: 'THE DEFAULT INSTANCE IS LOCKED',
  E_CONFLICT: 'NAME OR FILE IS ALREADY IN USE',
  E_NOT_FOUND: 'INSTANCE OR FILE NO LONGER EXISTS',
  E_UNSUPPORTED: 'OPERATION IS NOT SUPPORTED BY THIS BUILD',
  E_LIMIT: 'INSTANCE LIMIT REACHED',
  E_INVALID_ARGUMENT: 'INVALID NAME, MODE OR FILE',
  E_TIMEOUT: 'NATIVE CALL TIMED OUT',
  E_INSTANCE: 'FILE OPERATION FAILED',
  E_STORAGE: 'COULD NOT WRITE APP STORAGE',
  E_ENGINE: 'NATIVE BRIDGE IS UNAVAILABLE',
  E_CANCELLED: 'FILE PICKER CANCELLED',
  E_FORMAT: 'NOT A VALID HORIZON MOD (.HMOD) OR RESOURCE PACK (.ZIP + PACK.MCMETA)',
  E_VERIFY: 'CHECKSUM OR SIZE CHECK FAILED',
  E_NETWORK: 'CATALOG OR DOWNLOAD UNAVAILABLE',
};

export function instanceErrorCode(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  return /^[A-Z0-9_]{2,40}$/.test(code) ? code : 'E_INSTANCE';
}

/** Short mono-HUD status text for a failed instances call. */
export function describeInstanceError(error) {
  const code = instanceErrorCode(error);
  const text = ERROR_TEXT[code] || 'INSTANCE OPERATION FAILED';
  return `${code} // ${text}`;
}

// ------------------------------------------------------------- mapping

function cleanText(value, max = 64) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function nativeStatus(raw) {
  return raw === 'NEEDS BUILD' || raw === 'BUILDING' || raw === 'ERROR' ? raw : 'READY';
}

function baseBuild(raw) {
  const id = cleanText(raw?.id, 48);
  const name = cleanText(raw?.name, 64);
  if (!id || !name) return null;
  const status = nativeStatus(raw?.status);
  return {
    id,
    name: name.toUpperCase(),
    mode: raw?.mode === 'QUICK' ? 'QUICK' : 'MAX',
    status: status === 'BUILDING' ? 'NEEDS BUILD' : status,
    updatedAt: Number.isFinite(raw?.updatedAt) ? Math.max(0, Math.round(raw.updatedAt)) : 0,
    active: raw?.active === true,
  };
}

/** One physical mod/pack entry from instances.get / mods.* / packs.*. */
export function mapNativeEntry(raw, kind = 'mod') {
  if (!raw || typeof raw !== 'object') return null;
  const fileName =
    typeof raw.fileName === 'string' && raw.fileName.trim()
      ? raw.fileName.trim()
      : typeof raw.id === 'string'
        ? raw.id.trim()
        : '';
  if (!fileName) return null;
  if (kind === 'resourcepack' && fileName === 'default') return createDefaultPack();
  const name = cleanText(raw.name, 64) || fileName;
  const locked = raw.locked === true;
  const entry = {
    id: fileName,
    name,
    version: cleanText(raw.version, 32),
    kind: kind === 'resourcepack' ? 'resourcepack' : 'mod',
    source: 'local',
    enabled: locked || raw.enabled !== false,
    installed: true,
    updateAvailable: false,
    summary: cleanText(raw.summary, 160),
    fileName,
    size: Number.isFinite(raw.size) ? Math.max(0, raw.size) : 0,
  };
  if (locked) entry.locked = true;
  return entry;
}

export function mapNativeEntries(raw, kind = 'mod') {
  const list = Array.isArray(raw) ? raw.map((item) => mapNativeEntry(item, kind)).filter(Boolean) : [];
  if (kind === 'resourcepack') {
    const local = list.filter((pack) => pack.id !== 'default' && !pack.locked);
    return [...local, createDefaultPack()];
  }
  return list;
}

/** Summary card from instances.list (no physical file lists). */
export function buildFromSummary(raw) {
  const base = baseBuild(raw);
  if (!base) return null;
  const modsCount = Number.isFinite(raw.modsCount) ? Math.max(0, Math.round(raw.modsCount)) : 0;
  const packsCount =
    (Number.isFinite(raw.packsCount) ? Math.max(0, Math.round(raw.packsCount)) : 0) + 1;
  return {
    ...base,
    mods: [],
    packs: [createDefaultPack()],
    modsCount,
    packsCount,
    detailLoaded: false,
  };
}

/** Full card from instances.get/create/update/rename. */
export function buildFromDetail(raw) {
  const base = baseBuild(raw);
  if (!base) return null;
  return {
    ...base,
    mods: mapNativeEntries(raw.mods, 'mod'),
    packs: mapNativeEntries(raw.packs, 'resourcepack'),
    detailLoaded: true,
  };
}

export function mapNativeList(data) {
  const builds = Array.isArray(data?.instances)
    ? data.instances.map(buildFromSummary).filter(Boolean)
    : [];
  const activeId =
    typeof data?.activeId === 'string' && builds.some((build) => build.id === data.activeId)
      ? data.activeId
      : builds[0]?.id || 'default';
  return { builds, activeId };
}

/** Apply an instances.* mutation response that carries mods/packs arrays. */
export function updateEntriesFromResult(build, data, kind) {
  if (!build || !data) return build;
  const source = kind === 'mods' ? data.mods : kind === 'packs' ? data.packs : null;
  if (!Array.isArray(source)) return build;
  const entries = mapNativeEntries(source, kind === 'packs' ? 'resourcepack' : 'mod');
  return {
    ...build,
    mods: kind === 'mods' ? entries : build.mods,
    packs: kind === 'packs' ? entries : build.packs,
    ...(kind === 'mods' ? { modsCount: undefined } : { packsCount: undefined }),
    detailLoaded: true,
  };
}

export function buildSummaryLine(build) {
  return buildMetaLine(build);
}

/** Active instance values shown on PLAY (profile, build mode, mods, packs). */
export function playTelemetry(build) {
  const mods = countBuildMods(build);
  const packs = countBuildPacks(build);
  const mode = build?.mode === 'QUICK' ? 'QUICK' : 'MAX';
  return {
    profile: build?.name || 'DEFAULT',
    mode,
    modeLabel: mode === 'QUICK' ? 'QUICK' : 'MAX PERFORMANCE',
    mods,
    packs,
    loadout: `${mods} ${mods === 1 ? 'MOD' : 'MODS'} · ${packs} ${packs === 1 ? 'PACK' : 'PACKS'}`,
  };
}

/** One instance mutation at a time; repeats answer E_BUSY instead of racing. */
export function createSingleFlight() {
  let busy = false;
  return {
    get busy() {
      return busy;
    },
    async run(task) {
      if (busy) {
        return {
          ok: false,
          error: { code: 'E_BUSY', message: 'Another instances operation is active' },
        };
      }
      busy = true;
      try {
        return await task();
      } finally {
        busy = false;
      }
    },
  };
}

export { countBuildMods, countBuildPacks };

// ------------------------------------------------------------- remote calls

export const nativeInstancesApi = {
  list: () => listInstances(),
  get: (instanceId) => getInstance(instanceId),
  create: (request) => createInstance(request),
  update: (instanceId, patch) => updateInstance(instanceId, patch),
  rename: (instanceId, name) => renameInstance(instanceId, name),
  build: (instanceId) => buildInstance(instanceId),
  delete: (instanceId) => deleteInstance(instanceId),
  select: (instanceId) => selectInstance(instanceId),
  modsList: (instanceId) => listInstanceMods(instanceId),
  modsAdd: (instanceId) => addInstanceMod(instanceId),
  modsInstall: (instanceId, source, projectId, version) =>
    installInstanceMod(instanceId, source, projectId, version),
  modsRemove: (instanceId, fileName) => removeInstanceMod(instanceId, fileName),
  modsToggle: (instanceId, fileName, enabled) =>
    toggleInstanceMod(instanceId, fileName, enabled),
  packsList: (instanceId) => listInstancePacks(instanceId),
  packsAdd: (instanceId) => addInstancePack(instanceId),
  packsInstall: (instanceId, source, projectId, version) =>
    installInstancePack(instanceId, source, projectId, version),
  packsRemove: (instanceId, fileName) => removeInstancePack(instanceId, fileName),
  packsToggle: (instanceId, fileName, enabled) =>
    toggleInstancePack(instanceId, fileName, enabled),
  packsMove: (instanceId, fileName, direction) =>
    moveInstancePack(instanceId, fileName, direction),
};

export { normalizeBuild };
