// Unit tests for the ENGINE settings validator. Run: npm run test:unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ENGINE_CATEGORIES,
  ENGINE_SCHEMA,
  SETTINGS_GROUPS,
  buildGameLaunchRequest,
  clampEngineForCapabilities,
  createDefaultEngine,
  isEngineOptionSupported,
  normalizeEngine,
  resolveEngineCategory,
  toStoragePayload,
} from './model.js';

test('defaults are stable and isolated between calls', () => {
  const a = createDefaultEngine();
  const b = createDefaultEngine();
  assert.equal(a.backend, 'VULKAN');
  assert.equal(a.msaa, 'OFF');
  assert.equal(a.shaderCache, 'OFF');
  a.other.animations = 'REDUCED';
  assert.equal(b.other.animations, 'SYSTEM');
  assert.equal('mods' in a, false);
  assert.equal('packs' in a, false);
});

test('garbage input always falls back to defaults', () => {
  const expected = createDefaultEngine();
  for (const input of [null, undefined, 42, 'not json', '[]', [], { v: 99 }, { v: 2 }, { v: 2, settings: [] }]) {
    assert.deepEqual(normalizeEngine(input), expected);
  }
});

test('v1 payload migrates shaderCache ON to OFF', () => {
  const migrated = normalizeEngine({
    v: 1,
    settings: { backend: 'WGPU', shaderCache: 'ON', msaa: '4X' },
  });
  assert.equal(migrated.backend, 'WGPU');
  assert.equal(migrated.msaa, '4X');
  assert.equal(migrated.shaderCache, 'OFF');
});

test('v2/v3 preserve shaderCache and drop moved mod/pack lists', () => {
  const kept = normalizeEngine({ v: 2, settings: { shaderCache: 'ON' } });
  assert.equal(kept.shaderCache, 'ON');
  const v3 = normalizeEngine({
    v: 3,
    settings: {
      backend: 'WGPU',
      mods: [{ id: 'x', name: 'X' }],
      packs: [{ id: 'p', name: 'P' }],
    },
  });
  assert.equal(v3.backend, 'WGPU');
  assert.equal('mods' in v3, false);
  assert.equal('packs' in v3, false);
});

test('invalid enums are replaced, unknown keys dropped', () => {
  const engine = normalizeEngine({
    v: ENGINE_SCHEMA,
    settings: {
      backend: 'D3D12',
      mode: 'TURBO',
      present: 'MAILBOX',
      msaa: '8X',
      validation: 'MAYBE',
      other: { telemetry: 'CLOUD', animations: 'NOPE' },
      evil: { nested: true },
    },
  });
  assert.equal(engine.backend, 'VULKAN');
  assert.equal(engine.mode, 'BATCHED');
  assert.equal(engine.present, 'AUTO');
  assert.equal(engine.msaa, 'OFF');
  assert.equal(engine.validation, 'OFF');
  assert.equal(engine.other.telemetry, 'OFF');
  assert.equal(engine.other.animations, 'SYSTEM');
  assert.equal('evil' in engine, false);
});

test('storage payload round-trips through normalizeEngine', () => {
  const engine = createDefaultEngine();
  engine.backend = 'WGPU';
  engine.other.animations = 'REDUCED';
  const payload = toStoragePayload(engine);
  assert.equal(payload.v, ENGINE_SCHEMA);
  assert.deepEqual(normalizeEngine(JSON.stringify(payload)), engine);
});

test('engine catalog has three unique categories after the v16 split', () => {
  const ids = ENGINE_CATEGORIES.map((category) => category.id);
  assert.deepEqual(ids, ['render', 'interface', 'other']);
  assert.equal(new Set(ids).size, ids.length);
  for (const category of ENGINE_CATEGORIES) {
    assert.ok(category.label.length > 0);
    assert.ok(category.note.length > 0);
  }
  assert.equal(SETTINGS_GROUPS.length, 6);
});

test('deep links resolve surviving categories; moved tabs do not', () => {
  for (const category of ENGINE_CATEGORIES) {
    assert.equal(resolveEngineCategory(category.id), category.id);
  }
  assert.equal(resolveEngineCategory('settings'), 'render');
  assert.equal(resolveEngineCategory('other'), 'other');
  assert.equal(resolveEngineCategory('mods'), null);
  assert.equal(resolveEngineCategory('packs'), null);
  for (const invalid of [null, undefined, '', 'nope', 'render ', 42, {}]) {
    assert.equal(resolveEngineCategory(invalid), null);
  }
});


test('engine capabilities disable unsupported MSAA/shaderCache/validation', () => {
  const nativeCaps = {
    engine: { msaa: ['OFF'], shaderCache: false, validation: false },
  };
  assert.equal(isEngineOptionSupported('msaa', 'OFF', nativeCaps), true);
  assert.equal(isEngineOptionSupported('msaa', '2X', nativeCaps), false);
  assert.equal(isEngineOptionSupported('msaa', '4X', nativeCaps), false);
  assert.equal(isEngineOptionSupported('shaderCache', 'OFF', nativeCaps), true);
  assert.equal(isEngineOptionSupported('shaderCache', 'ON', nativeCaps), false);
  assert.equal(isEngineOptionSupported('validation', 'OFF', nativeCaps), true);
  assert.equal(isEngineOptionSupported('validation', 'ON', nativeCaps), false);
  assert.equal(isEngineOptionSupported('msaa', '4X', null), true);

  const clamped = clampEngineForCapabilities(
    { ...createDefaultEngine(), msaa: '4X', shaderCache: 'ON', validation: 'ON' },
    nativeCaps,
  );
  assert.equal(clamped.msaa, 'OFF');
  assert.equal(clamped.shaderCache, 'OFF');
  assert.equal(clamped.validation, 'OFF');

  const capable = {
    engine: { msaa: ['OFF', '2X', '4X'], shaderCache: true, validation: true },
  };
  const kept = clampEngineForCapabilities(
    { ...createDefaultEngine(), msaa: '4X', shaderCache: 'ON', validation: 'ON' },
    capable,
  );
  assert.equal(kept.msaa, '4X');
  assert.equal(kept.shaderCache, 'ON');
  assert.equal(kept.validation, 'ON');
});

test('game.launch request carries normalized selected server and supported options', () => {
  const caps = { engine: { msaa: ['OFF'], shaderCache: false, validation: false } };
  const engine = {
    ...createDefaultEngine(),
    backend: 'WGPU',
    msaa: '4X',
    shaderCache: 'ON',
    validation: 'ON',
  };
  const request = buildGameLaunchRequest({
    engine,
    capabilities: caps,
    serverAddress: 'PLAY.Example.org',
  });
  assert.deepEqual(request, {
    server: 'play.example.org:25565',
    options: {
      backend: 'WGPU',
      mode: 'BATCHED',
      present: 'AUTO',
      msaa: 'OFF',
      shaderCache: false,
      validation: false,
      postProcessing: true,
      reflections: true,
      ao: true,
    },
  });
  const explicitPort = buildGameLaunchRequest({
    engine: createDefaultEngine(),
    capabilities: caps,
    serverAddress: 'mc.example.org:25570',
    browserMock: true,
    activeBuildId: 'default',
  });
  assert.equal(explicitPort.server, 'mc.example.org:25570');
  assert.equal(explicitPort.instanceId, 'default');
  const noServer = buildGameLaunchRequest({
    engine: createDefaultEngine(),
    capabilities: caps,
    serverAddress: 'bad address',
  });
  assert.equal('server' in noServer, false);
});
