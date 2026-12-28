// v25: Horizon-compatible content mods (.hmod in horizon-mods/ with
// horizon-mods.txt switches), validated resource packs (pack.mcmeta) and
// catalog search/install from the Horizon registry + Modrinth.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const screen = read('./InstancesScreen.jsx');
const bridge = read('./bridge.js');
const native = read('../lib/native.js');
const app = read('../App.jsx');
const shim = read('../../../android/app/src/main/assets/__horizon_native_bridge.js');
const bridgeKt = read('../../../android/app/src/main/java/dev/horizonlauncher/app/bridge/NativeBridge.kt');
const storeKt = read('../../../android/app/src/main/java/dev/horizonlauncher/app/bridge/InstanceStore.kt');
const catalogKt = read('../../../android/app/src/main/java/dev/horizonlauncher/app/bridge/ModCatalog.kt');
const validatorKt = read('../../../android/app/src/main/java/dev/horizonlauncher/app/bridge/ArchiveValidator.kt');

test('INSTANCES exposes local file add + catalog browse for mods and packs', () => {
  for (const text of [
    '+ ADD MOD',
    '+ ADD PACK',
    'BROWSE',
    'BROWSE HORIZON MODS',
    'BROWSE RESOURCE PACKS',
    'HORIZON REGISTRY // CONTENT .HMOD INSTALLS DIRECTLY // NATIVE MODS NEED A COMPILE SERVICE',
    'MODRINTH + HORIZON REGISTRY // 26.3 ZIP PACKS // SHA-512 / SHA-256 CHECKED BEFORE INSTALL',
    'NO COMPILE',
    'INSTALLED',
    'ADD A .HMOD OR BROWSE HORIZON',
    'ADD A .ZIP OR BROWSE MODRINTH',
    'ENABLED · .HMOD',
  ]) {
    assert.ok(screen.includes(text), `InstancesScreen should include ${text}`);
  }
  assert.equal(screen.includes('.JAR'), false);
  assert.ok(app.includes('handleNativeModInstall'));
  assert.ok(app.includes('handleNativePackInstall'));
});

test('bridge and native shim wire catalog search and checked catalog installs', () => {
  assert.ok(shim.includes('mods: Object.freeze({'));
  assert.ok(shim.includes('catalog: (params = {}) => call("mods.catalog"'));
  assert.ok(shim.includes('"instances.mods.install": 180_000'));
  assert.ok(shim.includes('"instances.packs.install": 180_000'));
  assert.ok(native.includes("callBridge('mods.catalog'"));
  assert.ok(native.includes("callBridge(\n    'instances.mods.install'"));
  assert.ok(native.includes("callBridge(\n    'instances.packs.install'"));
  assert.ok(bridge.includes("E_FORMAT: 'NOT A VALID HORIZON MOD (.HMOD) OR RESOURCE PACK (.ZIP + PACK.MCMETA)'"));
  assert.ok(bridge.includes('modsInstall:'));
  assert.ok(bridge.includes('packsInstall:'));
  assert.ok(bridgeKt.includes('"mods.catalog"'));
  assert.ok(bridgeKt.includes('"instances.mods.install"'));
  assert.ok(bridgeKt.includes('"instances.packs.install"'));
  assert.ok(bridgeKt.includes('ModCatalog('));
});

test('native storage and validation follow Horizon formats', () => {
  assert.ok(storeKt.includes('private const val DIR_MODS = "horizon-mods"'));
  assert.ok(storeKt.includes('private const val DIR_MODS_DISABLED = "horizon-mods-disabled"'));
  assert.ok(storeKt.includes('HORIZON_MODS_TXT = "horizon-mods.txt"'));
  assert.ok(storeKt.includes('HMOD_NAME'));
  assert.ok(storeKt.includes('.hmod'));
  assert.ok(storeKt.includes('ArchiveValidator.validateContentMod'));
  assert.ok(storeKt.includes('ArchiveValidator.validateResourcePack'));
  assert.ok(storeKt.includes('setModEnabled(gameDir, modId, true)'));
  assert.ok(validatorKt.includes('horizon-native.json'));
  assert.ok(validatorKt.includes('horizon-mod.toml'));
  assert.ok(validatorKt.includes('pack.mcmeta'));
  assert.ok(catalogKt.includes('https://horizon-rust.github.io/horizon-mods/index.json'));
  assert.ok(catalogKt.includes('https://api.modrinth.com/v2'));
  assert.ok(catalogKt.includes('NATIVE // NEEDS COMPILE SERVICE'));
  assert.ok(catalogKt.includes('https://cdn.modrinth.com/data/'));
  assert.ok(catalogKt.includes('https://github.com/horizon-rust/horizon-mods/releases/download/'));
});
