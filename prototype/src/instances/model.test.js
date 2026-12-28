// Unit tests for the INSTANCES (builds) model. Run: npm run test:unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INSTANCES_SCHEMA,
  createBuildId,
  createDefaultBuild,
  createDefaultBuilds,
  countBuildMods,
  countBuildPacks,
  migrateLegacyEngine,
  nextBuildName,
  normalizeBuild,
  normalizeBuilds,
  normalizeCatalogEntry,
  normalizeInstances,
  normalizeModList,
  normalizePackList,
  toStoragePayload,
  validateBuildName,
} from './model.js';

const mod = {
  id: 'terrain-rewrite',
  name: 'Terrain Rewrite',
  version: '1.3.0',
  kind: 'mod',
  source: 'horizon',
  enabled: true,
  installed: true,
};

test('default build is a real empty DEFAULT profile', () => {
  const a = createDefaultBuild();
  const b = createDefaultBuild();
  assert.equal(a.id, 'default');
  assert.equal(a.name, 'DEFAULT');
  assert.equal(a.mode, 'MAX');
  assert.deepEqual(a.mods, []);
  assert.deepEqual(
    a.packs.map((pack) => pack.id),
    ['default'],
  );
  assert.equal(a.status, 'READY');
  a.packs[0].enabled = false;
  assert.equal(b.packs[0].enabled, true);
  assert.equal(createDefaultBuilds().length, 1);
});

test('catalog entries validate ids, names, kinds and sources', () => {
  assert.equal(normalizeCatalogEntry(null), null);
  assert.equal(normalizeCatalogEntry({ id: '', name: 'X' }), null);
  assert.equal(normalizeCatalogEntry({ id: 'ok', name: '' }), null);
  assert.equal(normalizeCatalogEntry({ id: 'bad id', name: 'X' }), null);
  const entry = normalizeCatalogEntry({ id: 'shader-a', name: 'Shader A', kind: 'shaderpack', source: 'cdn' });
  assert.equal(entry.kind, 'shaderpack');
  assert.equal(entry.source, 'horizon');
  const local = normalizeCatalogEntry({ id: 'local-pack', name: 'Local', source: 'local' });
  assert.equal(local.source, 'local');
});

test('mod lists drop duplicates and broken entries', () => {
  const mods = normalizeModList([mod, { ...mod }, { id: 'x', name: 'X', kind: 'weird' }, 'nope']);
  assert.equal(mods.length, 2);
  assert.equal(mods[1].kind, 'mod');
  assert.deepEqual(normalizeModList(null), []);
});

test('pack stack keeps DEFAULT enabled and last', () => {
  const packs = normalizePackList([
    { id: 'hud', name: 'HUD', enabled: false },
    { id: 'default', name: 'Fake', enabled: false },
  ]);
  assert.deepEqual(
    packs.map((pack) => pack.id),
    ['hud', 'default'],
  );
  assert.equal(packs[1].locked, true);
  assert.equal(packs[1].enabled, true);
});

test('build normalization clamps modes and downgrades transient BUILDING', () => {
  const build = normalizeBuild({
    id: 'My-Build',
    name: '  My   Build ',
    mode: 'TURBO',
    status: 'BUILDING',
    mods: [mod],
    packs: [],
    updatedAt: -5,
  });
  assert.equal(build.id, 'my-build');
  assert.equal(build.name, 'My Build');
  assert.equal(build.mode, 'MAX');
  assert.equal(build.status, 'NEEDS BUILD');
  assert.equal(build.updatedAt, 0);
  assert.equal(build.mods.length, 1);
  assert.equal(build.packs.length, 1);
  assert.equal(normalizeBuild({ id: '', name: 'X' }), null);
});

test('build lists deduplicate ids and case-insensitive names', () => {
  const builds = normalizeBuilds([
    { id: 'a', name: 'Alpha' },
    { id: 'a', name: 'Other' },
    { id: 'b', name: 'alpha' },
    { id: 'c', name: 'Gamma' },
    null,
  ]);
  assert.deepEqual(
    builds.map((item) => item.id),
    ['a', 'c'],
  );
});

test('instances payload accepts array and {v, activeId, builds}', () => {
  assert.equal(normalizeInstances('not json'), null);
  assert.equal(normalizeInstances({ v: 9, builds: [] }), null);
  assert.equal(normalizeInstances({ v: 1 }), null);
  const array = normalizeInstances([{ id: 'a', name: 'A' }]);
  assert.equal(array.activeId, 'a');
  const payload = normalizeInstances({
    v: INSTANCES_SCHEMA,
    activeId: 'missing',
    builds: [{ id: 'a', name: 'A' }],
  });
  assert.equal(payload.activeId, 'a');
  const empty = normalizeInstances({ v: 1, builds: [] });
  assert.deepEqual(empty, { builds: [], activeId: null });
});

test('storage payload round-trips', () => {
  const builds = normalizeBuilds([createDefaultBuild(), { id: 'quick', name: 'QUICK', mode: 'QUICK', mods: [mod] }]);
  const payload = toStoragePayload(builds, 'quick');
  assert.equal(payload.v, INSTANCES_SCHEMA);
  const back = normalizeInstances(JSON.stringify(payload));
  assert.equal(back.activeId, 'quick');
  assert.deepEqual(back.builds, builds);
});

test('build names: required, safe characters, unique, self allowed', () => {
  const builds = [{ id: 'a', name: 'ALPHA' }];
  assert.equal(validateBuildName('', builds).ok, false);
  assert.equal(validateBuildName('bad/name', builds).code, 'E_INVALID');
  assert.equal(validateBuildName('alpha', builds).code, 'E_DUPLICATE');
  assert.equal(validateBuildName('alpha', builds, 'a').ok, true);
  const ok = validateBuildName('  Beta  ', builds);
  assert.equal(ok.ok, true);
  assert.equal(ok.name, 'Beta');
  assert.equal(validateBuildName('x'.repeat(40), builds).name.length, 32);
});

test('new builds get the next free auto-name', () => {
  assert.equal(nextBuildName([]), 'BUILD 1');
  assert.equal(nextBuildName([{ name: 'DEFAULT' }, { name: 'build 1' }]), 'BUILD 2');
  assert.equal(nextBuildName([{ name: 'Build 1' }, { name: 'BUILD 2' }]), 'BUILD 3');
});

test('build ids are slugs with collision suffixes', () => {
  assert.equal(createBuildId('My Build!'), 'my-build');
  assert.equal(createBuildId('My Build', ['my-build']), 'my-build-2');
  assert.equal(createBuildId('///'), 'build');
});

test('build counters include enabled entries and the base pack', () => {
  const build = normalizeBuild({
    id: 'b',
    name: 'B',
    mods: [mod, { ...mod, id: 'off', enabled: false }],
    packs: [{ id: 'hud', name: 'HUD', enabled: true }, { id: 'offPack', name: 'Off', enabled: false }],
  });
  assert.equal(countBuildMods(build), 1);
  assert.equal(countBuildPacks(build), 2); // hud + DEFAULT
});

test('legacy ENGINE v3 entries migrate once; v1/v2 demo lists do not', () => {
  assert.equal(migrateLegacyEngine({ v: 2, settings: { mods: { chunkCache: true } } }), null);
  assert.equal(migrateLegacyEngine({ v: 3, settings: { mods: [], packs: [] } }), null);
  const migrated = migrateLegacyEngine({
    v: 3,
    settings: { mods: [mod], packs: [{ id: 'hud', name: 'HUD', enabled: true }] },
  });
  assert.equal(migrated.mods.length, 1);
  assert.deepEqual(
    migrated.packs.map((pack) => pack.id),
    ['hud', 'default'],
  );
});
