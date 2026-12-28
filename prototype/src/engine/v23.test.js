// v23: experimental shader toggles + mandatory first-run notice.
// Run: npm run test:unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ENGINE_SCHEMA,
  EXPERIMENTAL_SHADERS_NOTE,
  SHADER_DEFS,
  buildGameLaunchRequest,
  clampEngineForCapabilities,
  createDefaultEngine,
  effectiveShaders,
  normalizeEngine,
  toStoragePayload,
} from './model.js';
import {
  EXPERIMENTAL_NOTICE_KEY,
  acknowledgeExperimentalNotice,
  hasAcknowledgedExperimentalNotice,
} from '../experimentalNotice.js';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const screen = read('./EngineScreen.jsx');
const model = read('./model.js');
const engineCss = read('./engine.css');
const app = read('../App.jsx');
const notice = read('../ExperimentalNotice.jsx');
const noticeCss = read('../experimentalNotice.css');
const noticeModule = read('../experimentalNotice.js');
const mainActivity = read('../../../android/app/src/main/java/dev/horizonlauncher/app/MainActivity.kt');
const trendsActivity = read('../../../android/app/src/main/java/dev/horizonlauncher/app/TrendsActivity.kt');
const nativeBridge = read('../../../android/app/src/main/java/dev/horizonlauncher/app/bridge/NativeBridge.kt');
const bridgeShim = read('../../../android/app/src/main/assets/__horizon_native_bridge.js');

function fakeStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem(key) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem(key, value) {
      data[key] = String(value);
    },
    removeItem(key) {
      delete data[key];
    },
  };
}

test('v23 engine defaults have experimental shaders ON in an isolated block', () => {
  const a = createDefaultEngine();
  const b = createDefaultEngine();
  assert.equal(ENGINE_SCHEMA, 5);
  assert.deepEqual(a.shaders, { postProcessing: true, reflections: true, ao: true });
  a.shaders.ao = false;
  assert.equal(b.shaders.ao, true);
  assert.equal(SHADER_DEFS.length, 3);
  assert.ok(EXPERIMENTAL_SHADERS_NOTE.includes('EXPERIMENTAL'));
  assert.ok(EXPERIMENTAL_SHADERS_NOTE.includes('FPS'));
});

test('v1-v4 payloads migrate shader defaults ON; v5 normalizes strict booleans', () => {
  for (const v of [1, 2, 3, 4]) {
    const migrated = normalizeEngine({ v, settings: { backend: 'WGPU' } });
    assert.equal(migrated.backend, 'WGPU');
    assert.deepEqual(migrated.shaders, { postProcessing: true, reflections: true, ao: true });
  }
  const off = normalizeEngine({
    v: ENGINE_SCHEMA,
    settings: {
      shaders: { postProcessing: false, reflections: true, ao: false, evil: 'x' },
    },
  });
  assert.deepEqual(off.shaders, { postProcessing: false, reflections: true, ao: false });
  assert.equal('evil' in off.shaders, false);

  const garbage = normalizeEngine({
    v: ENGINE_SCHEMA,
    settings: { shaders: { postProcessing: 'false', reflections: 0, ao: null } },
  });
  assert.deepEqual(garbage.shaders, { postProcessing: true, reflections: true, ao: true });
  const arrayShaders = normalizeEngine({ v: ENGINE_SCHEMA, settings: { shaders: [false] } });
  assert.deepEqual(arrayShaders.shaders, { postProcessing: true, reflections: true, ao: true });
});

test('shader block round-trips through storage and clamps through capabilities', () => {
  const engine = createDefaultEngine();
  engine.shaders = { postProcessing: false, reflections: false, ao: true };
  const payload = toStoragePayload(engine);
  assert.equal(payload.v, 5);
  assert.deepEqual(normalizeEngine(JSON.stringify(payload)).shaders, engine.shaders);
  const clamped = clampEngineForCapabilities(engine, { engine: { msaa: ['OFF'] } });
  assert.deepEqual(clamped.shaders, engine.shaders);
  clamped.shaders.postProcessing = true;
  assert.equal(engine.shaders.postProcessing, false);
});

test('effective shaders and launch options map post/SSR/AO to booleans', () => {
  assert.deepEqual(effectiveShaders({ postProcessing: false, reflections: true, ao: true }), {
    postProcessing: false,
    reflections: false,
    ao: false,
  });
  assert.deepEqual(effectiveShaders({ postProcessing: true, reflections: false, ao: true }), {
    postProcessing: true,
    reflections: false,
    ao: true,
  });

  const defaults = buildGameLaunchRequest({ engine: createDefaultEngine(), capabilities: null });
  assert.deepEqual(
    {
      postProcessing: defaults.options.postProcessing,
      reflections: defaults.options.reflections,
      ao: defaults.options.ao,
    },
    { postProcessing: true, reflections: true, ao: true },
  );

  const engine = createDefaultEngine();
  engine.shaders = { postProcessing: false, reflections: true, ao: true };
  const off = buildGameLaunchRequest({ engine, capabilities: null });
  assert.equal(off.options.postProcessing, false);
  assert.equal(off.options.reflections, false);
  assert.equal(off.options.ao, false);

  engine.shaders = { postProcessing: true, reflections: false, ao: true };
  const partial = buildGameLaunchRequest({ engine, capabilities: null });
  assert.equal(partial.options.postProcessing, true);
  assert.equal(partial.options.reflections, false);
  assert.equal(partial.options.ao, true);
});

test('notice flag is mandatory until acknowledged and survives reloads', () => {
  const storage = fakeStorage();
  assert.equal(hasAcknowledgedExperimentalNotice(storage), false);
  assert.equal(hasAcknowledgedExperimentalNotice(null), false);
  assert.equal(acknowledgeExperimentalNotice(null), false);

  assert.equal(acknowledgeExperimentalNotice(storage), true);
  assert.ok(storage.data[EXPERIMENTAL_NOTICE_KEY]);
  assert.equal(hasAcknowledgedExperimentalNotice(storage), true);

  const corrupt = fakeStorage({ [EXPERIMENTAL_NOTICE_KEY]: '{broken' });
  assert.equal(hasAcknowledgedExperimentalNotice(corrupt), false);
  const legacyTrue = fakeStorage({ [EXPERIMENTAL_NOTICE_KEY]: 'true' });
  assert.equal(hasAcknowledgedExperimentalNotice(legacyTrue), true);

  const throwing = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('quota');
    },
  };
  assert.equal(hasAcknowledgedExperimentalNotice(throwing), false);
  assert.equal(acknowledgeExperimentalNotice(throwing), false);
});

test('notice component is a non-dismissible mandatory gate with 48px CONTINUE', () => {
  assert.ok(noticeModule.includes("rustdroid.experimentalNotice.v1"));
  assert.ok(notice.includes('role="alertdialog"'));
  assert.ok(notice.includes('aria-modal="true"'));
  assert.ok(notice.includes('EXPERIMENTAL'));
  assert.ok(notice.includes('SHADERS'));
  assert.ok(notice.includes('M3 (AgX/bloom/auto exposure)'));
  assert.ok(notice.includes('SSR'));
  assert.ok(notice.includes('ENGINE → RENDER SETTINGS'));
  assert.ok(notice.includes('I UNDERSTAND // CONTINUE'));
  assert.ok(notice.includes('ЭКСПЕРИМЕНТАЛЬНЫЕ ШЕЙДЕРЫ'));
  assert.ok(notice.includes("event.key === 'Escape'"));
  assert.ok(notice.includes('preventDefault'));
  assert.ok(notice.includes('window.__horizonOnBack = () => true'));
  assert.ok(notice.includes("onClick={onAcknowledge}"));
  // Only the confirm button dismisses the notice: no backdrop/onCancel/onClose handler.
  assert.equal(/onClick=\{\(.*\)\s*=>\s*onAcknowledge/.test(notice), false);
  assert.equal(/onCancel|onClose/.test(notice), false);
  assert.ok(noticeCss.includes('min-height: 48px'));
  assert.ok(noticeCss.includes('position: fixed'));
  assert.ok(noticeCss.includes('prefers-reduced-motion'));
  assert.ok(noticeCss.includes('clip-path'));
  assert.equal(/backdrop-filter/.test(noticeCss), false);
  for (const match of noticeCss.matchAll(/border-radius\s*:\s*([^;]+);/g)) {
    assert.equal(match[1].trim(), '0', 'notice keeps square corners');
  }
  assert.equal(/#[0-9a-fA-F]{3,8}|rgb\(/.test(noticeCss), false);
});

test('App gates the launcher on the notice flag and saves the acknowledgement', () => {
  assert.ok(app.includes("import ExperimentalNotice from './ExperimentalNotice.jsx'"));
  assert.ok(app.includes('hasAcknowledgedExperimentalNotice'));
  assert.ok(app.includes('acknowledgeExperimentalNotice'));
  assert.ok(app.includes('data-notice-acknowledged={noticeAcknowledged'));
  assert.ok(app.includes('{!noticeAcknowledged && ('));
  assert.ok(app.includes('<ExperimentalNotice onAcknowledge={handleExperimentalNotice}'));
  assert.ok(app.includes('onChangeShader={handleShaderChange}'));
  assert.ok(app.includes('handleExperimentalNotice'));
});

test('ENGINE render settings expose SHADERS // EXPERIMENTAL toggles and disabled SSR/AO', () => {
  for (const needed of [
    'SHADERS //',
    'EXPERIMENTAL',
    'ЭКСПЕРИМЕНТАЛЬНО',
    'SHADER_DEFS',
    'EXPERIMENTAL_SHADERS_NOTE',
    'REQUIRES POST-PROCESSING (M3)',
    'aria-pressed={value}',
    'disabled={disabled}',
    'onChange={onChange}',
  ]) {
    assert.ok(screen.includes(needed), `EngineScreen should include ${needed}`);
  }
  for (const needed of [
    'POST-PROCESSING (M3)',
    'SSR REFLECTIONS',
    'AMBIENT OCCLUSION',
    "id: 'postProcessing'",
    "id: 'reflections'",
    "id: 'ao'",
  ]) {
    assert.ok(model.includes(needed), `model should include ${needed}`);
  }
  assert.ok(engineCss.includes('.eng-toggle'));
  assert.ok(engineCss.includes('min-height: 48px'));
  assert.ok(engineCss.includes('width: 48px'));
  assert.ok(engineCss.includes('.eng-exp-badge'));
  assert.equal(/#[0-9a-fA-F]{3,8}|rgb\(/.test(engineCss), false);
});

test('notice makes sibling app content inert for focus/accessibility and mirrors ack to native', () => {
  assert.ok(notice.includes("setAttribute('inert', '')"));
  assert.ok(notice.includes("setAttribute('aria-hidden', 'true')"));
  assert.ok(notice.includes("removeAttribute('inert')"));
  assert.ok(noticeModule.includes('window.HorizonNative?.notice'));
  assert.ok(noticeModule.includes('syncExperimentalNoticeNative'));
  assert.ok(noticeModule.includes('resetExperimentalNoticeNative'));
  assert.ok(app.includes('syncExperimentalNoticeNative()'));
  assert.ok(app.includes('resetExperimentalNoticeNative()'));
});

test('native deep links and MINETHREADS are gated by the experimental-shaders acknowledgement', () => {
  assert.ok(mainActivity.includes('pendingDeepLinkSlug'));
  assert.ok(mainActivity.includes('ExperimentalNoticeGate.isAcknowledged(this)'));
  assert.ok(mainActivity.includes('pendingDeepLinkSlug = slug'));
  assert.ok(mainActivity.includes('flushPendingDeepLink'));
  assert.ok(trendsActivity.includes('ExperimentalNoticeGate.isAcknowledged(this)'));
  assert.ok(trendsActivity.includes('Intent(this, MainActivity::class.java)'));
  assert.ok(nativeBridge.includes('"notice.acknowledge"'));
  assert.ok(nativeBridge.includes('"notice.reset"'));
  assert.ok(nativeBridge.includes('onExperimentalNoticeAcknowledged'));
  assert.ok(bridgeShim.includes('notice.acknowledge'));
  assert.ok(bridgeShim.includes('notice.reset'));
});
