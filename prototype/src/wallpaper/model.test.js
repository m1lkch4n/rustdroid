// Unit tests for wallpaper settings validation. Run: npm run test:unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WALLPAPER_MAX_BYTES,
  clampDim,
  createDefaultWallpaper,
  normalizeWallpaper,
  toStoragePayload,
  validateWallpaperFile,
} from './model.js';

test('defaults: hidden, fill, 35% dim', () => {
  assert.deepEqual(createDefaultWallpaper(), { enabled: false, fit: 'FILL', dim: 35 });
});

test('garbage input falls back to defaults', () => {
  const expected = createDefaultWallpaper();
  for (const input of [null, undefined, 1, 'nope', '[]', [], { v: 2, settings: {} }]) {
    assert.deepEqual(normalizeWallpaper(input), expected);
  }
});

test('valid payload is normalized field by field', () => {
  const wallpaper = normalizeWallpaper({
    v: 1,
    settings: { enabled: true, fit: 'FIT', dim: 60, extra: 'dropped' },
  });
  assert.deepEqual(wallpaper, { enabled: true, fit: 'FIT', dim: 60 });
});

test('bare settings object is accepted for forward compatibility', () => {
  assert.deepEqual(normalizeWallpaper({ fit: 'FIT', dim: 10 }), {
    enabled: false,
    fit: 'FIT',
    dim: 10,
  });
});

test('invalid enums fall back, dim is clamped and rounded', () => {
  assert.equal(normalizeWallpaper({ v: 1, settings: { fit: 'STRETCH' } }).fit, 'FILL');
  assert.equal(normalizeWallpaper({ v: 1, settings: { dim: -20 } }).dim, 0);
  assert.equal(normalizeWallpaper({ v: 1, settings: { dim: 400 } }).dim, 85);
  assert.equal(normalizeWallpaper({ v: 1, settings: { dim: 41.6 } }).dim, 42);
  assert.equal(clampDim('nope'), 35);
});

test('storage payload round-trips', () => {
  const wallpaper = { enabled: true, fit: 'FIT', dim: 55 };
  const payload = toStoragePayload(wallpaper);
  assert.equal(payload.v, 1);
  assert.deepEqual(normalizeWallpaper(JSON.stringify(payload)), wallpaper);
});

test('file validation: image and video pass', () => {
  assert.deepEqual(validateWallpaperFile({ type: 'image/png', size: 1024 }), {
    ok: true,
    kind: 'image',
  });
  assert.deepEqual(validateWallpaperFile({ type: 'video/mp4', size: 2048 }), {
    ok: true,
    kind: 'video',
  });
});

test('file validation: type, empty and size limit', () => {
  assert.equal(validateWallpaperFile({ type: 'text/plain', size: 10 }).code, 'E_MEDIA');
  assert.equal(validateWallpaperFile({ type: 'image/png', size: 0 }).code, 'E_MEDIA');
  assert.equal(validateWallpaperFile(null).code, 'E_MEDIA');
  assert.equal(
    validateWallpaperFile({ type: 'image/png', size: WALLPAPER_MAX_BYTES + 1 }).code,
    'E_MEDIA',
  );
  assert.equal(
    validateWallpaperFile({ type: 'image/png', size: WALLPAPER_MAX_BYTES }).ok,
    true,
  );
});
