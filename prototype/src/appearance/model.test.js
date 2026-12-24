import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCENT_PRESETS,
  APPEARANCE_EXPORT_LIMIT_BYTES,
  createDefaultAppearance,
  createProfileId,
  contrastRatio,
  ensureContrast,
  normalizeAppearance,
  parseAppearanceImport,
  resolveAccent,
  resolveReducedMotion,
  sanitizeProfileName,
  toExportPayload,
  toStoragePayload,
} from './model.js';

test('defaults keep the current HUD look', () => {
  const appearance = createDefaultAppearance();
  assert.equal(appearance.accent, 'RUST');
  assert.equal(appearance.radius, 0);
  assert.equal(appearance.textScale, 100);
  assert.equal(appearance.density, 'REGULAR');
  assert.equal(appearance.animations, 'SYSTEM');
  assert.deepEqual(appearance.visibility, { status: true, engine: true, lastWorld: true });
});

test('broken JSON and non-object payloads fall back to defaults', () => {
  for (const raw of ['{not json', null, 42, '[]', [], '"text"']) {
    assert.deepEqual(normalizeAppearance(raw), createDefaultAppearance());
  }
});

test('unknown keys are dropped and numbers are clamped', () => {
  const appearance = normalizeAppearance({
    v: 1,
    settings: {
      accent: 'MOSS',
      radius: 999,
      textScale: -5,
      density: 'HUGE',
      animations: 'TURBO',
      visibility: { status: false, engine: 'yes', hacker: true },
      secret: 'drop me',
    },
  });
  assert.equal(appearance.accent, 'MOSS');
  assert.equal(appearance.radius, 12);
  assert.equal(appearance.textScale, 90);
  assert.equal(appearance.density, 'REGULAR');
  assert.equal(appearance.animations, 'SYSTEM');
  assert.deepEqual(appearance.visibility, { status: false, engine: true, lastWorld: true });
  assert.equal('secret' in appearance, false);
});

test('unknown schema version resets instead of migrating blindly', () => {
  assert.deepEqual(normalizeAppearance({ v: 3, settings: { accent: 'STEEL' } }), createDefaultAppearance());
});

test('accent hex is validated', () => {
  assert.equal(normalizeAppearance({ accentHex: '#a1b2c3' }).accentHex, '#a1b2c3');
  assert.equal(normalizeAppearance({ accentHex: 'red' }).accentHex, null);
  assert.equal(normalizeAppearance({ accentHex: '#fff' }).accentHex, null);
});

test('all preset accents meet AA contrast on the surface', () => {
  for (const [name, hex] of Object.entries(ACCENT_PRESETS)) {
    const ratio = contrastRatio(hex);
    assert.ok(ratio >= 4.5, `${name} contrast ${ratio.toFixed(2)}`);
  }
});

test('low-contrast custom accents are lifted to AA', () => {
  const appearance = { accent: 'CUSTOM', accentHex: '#101010' };
  const resolved = resolveAccent(appearance);
  assert.equal(resolved.adjusted, true);
  assert.ok(resolved.ratio >= 4.5);
  assert.notEqual(resolved.hex, '#101010');
});

test('ensureContrast leaves readable colours untouched', () => {
  const result = ensureContrast('#94adc7');
  assert.equal(result.adjusted, false);
  assert.equal(result.hex, '#94adc7');
});

test('storage payload is versioned and normalized', () => {
  const payload = toStoragePayload({ accent: 'STEEL', radius: 4 });
  assert.equal(payload.v, 1);
  assert.equal(payload.settings.accent, 'STEEL');
  assert.equal(payload.settings.radius, 4);
});

test('export/import roundtrip keeps settings and profile name', () => {
  const appearance = normalizeAppearance({ accent: 'CUSTOM', accentHex: '#e0b050', textScale: 110 });
  const exported = JSON.stringify(toExportPayload(appearance, ' my profile '));
  const result = parseAppearanceImport(exported);
  assert.equal(result.ok, true);
  assert.deepEqual(result.appearance, appearance);
  assert.equal(result.name, 'MY PROFILE');
});

test('import rejects oversized, broken and foreign files', () => {
  const huge = 'x'.repeat(APPEARANCE_EXPORT_LIMIT_BYTES + 1);
  assert.equal(parseAppearanceImport(huge).code, 'E_STORAGE');
  assert.equal(parseAppearanceImport('{oops').code, 'E_INVALID_ARGUMENT');
  assert.equal(parseAppearanceImport({ v: 1, kind: 'other', settings: {} }).code, 'E_INVALID_ARGUMENT');
  assert.equal(parseAppearanceImport({ v: 9, settings: {} }).code, 'E_UNSUPPORTED');
});

test('profile names and ids are sanitized', () => {
  assert.equal(sanitizeProfileName('  <b>Night</b> drive  '), 'B NIGHT /B DRIVE'.slice(0, 32));
  assert.equal(createProfileId('Night Drive', []), 'night-drive');
  assert.equal(createProfileId('Night Drive', ['night-drive']), 'night-drive-2');
});

test('reduced motion prefers an explicit choice over the system setting', () => {
  assert.equal(resolveReducedMotion('REDUCED', 'SYSTEM', false), true);
  assert.equal(resolveReducedMotion('SYSTEM', 'REDUCED', false), true);
  assert.equal(resolveReducedMotion('FULL', 'SYSTEM', true), false);
  assert.equal(resolveReducedMotion('SYSTEM', 'SYSTEM', true), true);
  assert.equal(resolveReducedMotion('SYSTEM', 'SYSTEM', false), false);
});
