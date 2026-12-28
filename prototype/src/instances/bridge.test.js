// Unit tests for the INSTANCES native/fallback boundary.
import test from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
let failNext = null;
const fakeNative = {
  instances: {
    list: async () => ({ ok: true, data: { activeId: 'alpha', instances: [] } }),
    get: async (id) => ({ ok: true, data: { id } }),
    create: async (req) => ({ ok: true, data: { id: 'alpha', ...req } }),
    update: async (id, patch) => ({ ok: true, data: { id, ...patch } }),
    rename: async (id, name) => ({ ok: true, data: { id, name } }),
    build: async (instanceId) => {
      calls.push(['instances.build', instanceId]);
      return { ok: true, data: { id: instanceId, status: 'READY' } };
    },
    delete: async (id) => ({ ok: true, data: { deleted: true, activeId: 'default', id } }),
    select: async (instanceId) => {
      calls.push(['instances.select', instanceId]);
      if (failNext) {
        const error = failNext;
        failNext = null;
        return { ok: false, error };
      }
      return { ok: true, data: { activeId: instanceId } };
    },
    mods: {
      list: async (instanceId) => ({ ok: true, data: { mods: [], instanceId } }),
      add: async (instanceId) => ({ ok: true, data: { instanceId } }),
      install: async (instanceId, source, projectId, version) => {
        calls.push(['instances.mods.install', instanceId, source, projectId, version]);
        return { ok: true, data: { instanceId, source, projectId, version } };
      },
      remove: async (instanceId, fileName) => ({ ok: true, data: { instanceId, fileName } }),
      toggle: async (instanceId, fileName, enabled) => {
        calls.push(['instances.mods.toggle', instanceId, fileName, enabled]);
        return { ok: true, data: { instanceId, fileName } };
      },
    },
    packs: {
      list: async (instanceId) => ({ ok: true, data: { packs: [], instanceId } }),
      add: async (instanceId) => ({ ok: true, data: { instanceId } }),
      install: async (instanceId, source, projectId, version) => {
        calls.push(['instances.packs.install', instanceId, source, projectId, version]);
        return { ok: true, data: { instanceId, source, projectId, version } };
      },
      remove: async (instanceId, fileName) => ({ ok: true, data: { instanceId, fileName } }),
      toggle: async (instanceId, fileName) => ({ ok: true, data: { instanceId, fileName } }),
      move: async (instanceId, fileName) => ({ ok: true, data: { instanceId, fileName } }),
    },
  },
};
globalThis.window = { HorizonNative: fakeNative };

const {
  buildFromDetail,
  buildFromSummary,
  createSingleFlight,
  describeInstanceError,
  instancesBackend,
  mapNativeEntries,
  mapNativeList,
  nativeInstancesApi,
  playTelemetry,
  updateEntriesFromResult,
} = await import('./bridge.js');

test('native instances backend is chosen only for an injected full bridge', () => {
  assert.equal(instancesBackend(null), 'local');
  assert.equal(instancesBackend({}), 'local');
  const mock = { [Symbol.for('horizon.native.mock.v2')]: true, ...fakeNative };
  assert.equal(instancesBackend(mock), 'local');
  assert.equal(instancesBackend({ instances: { list: async () => ({}) } }), 'local');
  assert.equal(instancesBackend(fakeNative), 'native');
});

test('instances.list maps summaries with honest mod/pack counts and activeId', () => {
  const mapped = mapNativeList({
    activeId: 'gamma',
    instances: [
      { id: 'alpha', name: 'alpha', mode: 'QUICK', status: 'NEEDS BUILD', modsCount: 2, packsCount: 1, active: false },
      { id: 'gamma', name: 'Gamma', mode: 'MAX', status: 'READY', modsCount: 0, packsCount: 0, active: true },
    ],
  });
  assert.equal(mapped.activeId, 'gamma');
  assert.equal(mapped.builds[0].status, 'NEEDS BUILD');
  assert.equal(mapped.builds[0].modsCount, 2);
  assert.equal(mapped.builds[0].packsCount, 2);
  assert.equal(mapped.builds[0].detailLoaded, false);
  assert.equal(mapped.builds[1].packsCount, 1);
  assert.equal(mapNativeList({ activeId: 'missing', instances: [] }).activeId, 'default');
});

test('instance detail maps physical files, keeps spaces and locks default pack', () => {
  const detail = buildFromDetail({
    id: 'alpha',
    name: 'Alpha',
    mode: 'QUICK',
    status: 'READY',
    active: true,
    mods: [
      { id: 'My Mod.jar', name: 'My Mod.jar', fileName: 'My Mod.jar', enabled: true, size: 12 },
      { id: 'Off.jar', name: 'Off.jar', fileName: 'Off.jar', enabled: false, size: 8 },
    ],
    packs: [
      { id: 'Pretty Pack.zip', name: 'Pretty Pack.zip', fileName: 'Pretty Pack.zip', enabled: true, size: 30 },
      { id: 'default', name: 'DEFAULT', locked: true, enabled: true },
    ],
  });
  assert.equal(detail.detailLoaded, true);
  assert.deepEqual(detail.mods.map((mod) => mod.id), ['My Mod.jar', 'Off.jar']);
  assert.equal(detail.mods[1].enabled, false);
  assert.deepEqual(detail.packs.map((pack) => pack.id), ['Pretty Pack.zip', 'default']);
  assert.equal(detail.packs[1].locked, true);
});

test('active instance drives PLAY telemetry (profile, mode, mods, packs)', () => {
  const build = buildFromDetail({
    id: 'max-build',
    name: 'MAX BUILD',
    mode: 'MAX',
    status: 'READY',
    mods: [{ id: 'a.jar', fileName: 'a.jar', enabled: true }, { id: 'b.jar', fileName: 'b.jar', enabled: false }],
    packs: [{ id: 'p.zip', fileName: 'p.zip', enabled: true }, { id: 'default', locked: true }],
  });
  const telemetry = playTelemetry(build);
  assert.equal(telemetry.profile, 'MAX BUILD');
  assert.equal(telemetry.mode, 'MAX');
  assert.equal(telemetry.modeLabel, 'MAX PERFORMANCE');
  assert.equal(telemetry.mods, 1);
  assert.equal(telemetry.packs, 2);
  assert.equal(telemetry.loadout, '1 MOD · 2 PACKS');
  const summary = buildFromSummary({ id: 'q', name: 'QUICK RUN', mode: 'QUICK', modsCount: 3, packsCount: 0 });
  assert.equal(playTelemetry(summary).loadout, '3 MODS · 1 PACK');
});

test('entries refreshed from mutation responses ignore missing/cancelled lists', () => {
  const base = buildFromDetail({ id: 'x', name: 'X', mods: [], packs: [] });
  const next = updateEntriesFromResult(base, { mods: [{ id: 'm.jar', fileName: 'm.jar', enabled: true }] }, 'mods');
  assert.deepEqual(next.mods.map((mod) => mod.id), ['m.jar']);
  assert.equal(updateEntriesFromResult(base, { cancelled: true }, 'mods'), base);
  const packs = mapNativeEntries([{ id: 'default', locked: true }], 'resourcepack');
  assert.equal(packs.length, 1);
  assert.equal(packs[0].locked, true);
});

test('error codes map to short mono HUD messages without alert boxes', () => {
  assert.match(describeInstanceError({ code: 'E_BUSY' }), /^E_BUSY \/\/ A GAME LAUNCH IS ACTIVE/);
  assert.match(describeInstanceError({ code: 'E_PROTECTED' }), /^E_PROTECTED \/\/ THE DEFAULT INSTANCE IS LOCKED/);
  assert.match(describeInstanceError({ code: 'E_CONFLICT' }), /^E_CONFLICT \/\/ /);
  assert.match(describeInstanceError({ code: 'E_NOT_FOUND' }), /^E_NOT_FOUND \/\/ /);
  assert.match(describeInstanceError({ code: 'E_UNSUPPORTED' }), /^E_UNSUPPORTED \/\/ /);
  assert.match(describeInstanceError({ code: 'E_FORMAT' }), /^E_FORMAT \/\/ /);
  assert.match(describeInstanceError({ code: 'E_VERIFY' }), /^E_VERIFY \/\/ /);
  assert.match(describeInstanceError({ code: 'E_NETWORK' }), /^E_NETWORK \/\/ /);
  assert.match(describeInstanceError({}), /^E_INSTANCE \/\/ /);
});

test('single-flight guard rejects overlapping operations with E_BUSY and always releases', async () => {
  const flight = createSingleFlight();
  let release;
  const first = flight.run(() => new Promise((resolve) => { release = resolve; }));
  assert.equal(flight.busy, true);
  const second = await flight.run(async () => ({ ok: true }));
  assert.equal(second.ok, false);
  assert.equal(second.error.code, 'E_BUSY');
  release({ ok: true, data: { activeId: 'alpha' } });
  assert.deepEqual(await first, { ok: true, data: { activeId: 'alpha' } });
  assert.equal(flight.busy, false);
  await assert.rejects(flight.run(async () => { throw new Error('boom'); }), /boom/);
  assert.equal(flight.busy, false);
  assert.equal((await flight.run(async () => ({ ok: true }))).ok, true);
});

test('native calls go through window.HorizonNative and surface bridge errors', async () => {
  calls.length = 0;
  const ok = await nativeInstancesApi.select('alpha');
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.data, { activeId: 'alpha' });
  assert.deepEqual(calls[0], ['instances.select', 'alpha']);
  const nested = await nativeInstancesApi.modsToggle('alpha', 'a.jar', false);
  assert.equal(nested.ok, true);
  assert.deepEqual(calls[1], ['instances.mods.toggle', 'alpha', 'a.jar', false]);
  const built = await nativeInstancesApi.build('alpha');
  assert.equal(built.ok, true);
  assert.equal(built.data.status, 'READY');
  assert.deepEqual(calls[2], ['instances.build', 'alpha']);
  const installedMod = await nativeInstancesApi.modsInstall('alpha', 'HORIZON', 'cool_mod', '1.0.0');
  assert.equal(installedMod.ok, true);
  assert.deepEqual(calls[3], ['instances.mods.install', 'alpha', 'HORIZON', 'cool_mod', '1.0.0']);
  const installedPack = await nativeInstancesApi.packsInstall('alpha', 'MODRINTH', 'r4GILswZ', '1.0.0');
  assert.equal(installedPack.ok, true);
  assert.deepEqual(calls[4], ['instances.packs.install', 'alpha', 'MODRINTH', 'r4GILswZ', '1.0.0']);
  failNext = { code: 'E_NOT_FOUND', message: 'Instance not found' };
  const failed = await nativeInstancesApi.select('ghost');
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'E_NOT_FOUND');
});
