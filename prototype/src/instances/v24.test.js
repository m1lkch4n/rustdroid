// v24: INSTANCES build UX — one-tap create, honest NEEDS BUILD start,
// working native instances.build, prominent mod/pack add actions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const screen = read('./InstancesScreen.jsx');
const css = read('./instances.css');
const app = read('../App.jsx');
const bridge = read('./bridge.js');
const native = read('../lib/native.js');
const shim = read(
  '../../../android/app/src/main/assets/__horizon_native_bridge.js',
);
const bridgeKt = read(
  '../../../android/app/src/main/java/dev/horizonlauncher/app/bridge/NativeBridge.kt',
);
const storeKt = read(
  '../../../android/app/src/main/java/dev/horizonlauncher/app/bridge/InstanceStore.kt',
);

test('list makes build creation obvious and explains the workflow', () => {
  assert.ok(screen.includes('+ CREATE NEW BUILD'));
  assert.ok(screen.includes('MOD PROFILES // CREATE ONE, ADD MODS &amp; PACKS, THEN BUILD AND LAUNCH FROM PLAY'));
  assert.ok(screen.includes('01 NAME · 02 MODE · 03 ADD MODS / PACKS · 04 BUILD · 05 LAUNCH FROM PLAY'));
  const createAt = screen.indexOf('+ CREATE NEW BUILD');
  const listAt = screen.indexOf('className="build-list"');
  assert.ok(createAt > 0 && listAt > createAt, 'create button sits above the build list');
});

test('editor exposes prominent add buttons, empty hints and a fixed action footer', () => {
  for (const text of [
    '+ ADD MOD',
    'BROWSE',
    '+ SELECT MODS',
    '+ ADD PACK',
    'NO MODS YET //',
    'NO CUSTOM PACKS YET //',
    'TAP BUILD TO MARK READY // THEN LAUNCH FROM PLAY',
    'SAVE CHANGES',
    'className="build-footer"',
    'LOADING BUILD ENTRIES…',
  ]) {
    assert.ok(screen.includes(text), `InstancesScreen should include ${text}`);
  }
  assert.equal(screen.includes('SAVE BUILD FIRST TO ADD MODS FROM STORAGE'), false);
  assert.equal(screen.includes('SAVE BUILD FIRST TO ADD PACKS FROM STORAGE'), false);
  for (const rule of [
    '.build-add',
    'min-height: 48px',
    '.build-footer',
    '.build-steps',
    '.build-note--empty',
  ]) {
    assert.ok(css.includes(rule), `instances.css should include ${rule}`);
  }
  assert.equal(/#[0-9a-fA-F]{3,8}|rgb\(/.test(css), false);
});

test('opening NEW auto-creates a build with a free name and immediately allows mods', () => {
  assert.ok(app.includes('nextBuildName(builds)'));
  assert.ok(app.includes("nativeInstancesApi.create({ name, mode: 'MAX' })"));
  assert.ok(app.includes('CREATED // ${detail.name} — ADD MODS / PACKS, THEN TAP BUILD'));
  assert.ok(app.includes("status: 'NEEDS BUILD'"));
});

test('native BUILD calls instances.build instead of reporting an unsupported bridge', () => {
  assert.ok(app.includes('nativeInstancesApi.build(build.id)'));
  assert.ok(app.includes('BUILD READY // ${detail.name} — LAUNCH FROM PLAY'));
  assert.equal(app.includes('BUILD NOT EXPOSED BY BRIDGE'), false);
  assert.ok(native.includes("callBridge('instances.build'"));
  assert.ok(bridge.includes('build: (instanceId) => buildInstance(instanceId)'));
  assert.ok(shim.includes('build: (instanceId) => call("instances.build", { instanceId })'));
  assert.ok(bridgeKt.includes('"instances.build"'));
  assert.ok(storeKt.includes('fun build(instanceId: String?): BridgeResult'));
  assert.ok(storeKt.includes('STATUS_NEEDS_BUILD, now, now'));
  assert.ok(storeKt.includes('record.status = STATUS_READY'));
});
