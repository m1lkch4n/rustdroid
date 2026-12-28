import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const screen = readFileSync(new URL('./TrendsScreen.jsx', import.meta.url), 'utf8');
const client = readFileSync(
  new URL('../../../android/app/src/main/java/dev/horizonlauncher/app/trends/TrendsWebViewClient.kt', import.meta.url),
  'utf8',
);
const range = readFileSync(
  new URL('../../../android/app/src/main/java/dev/horizonlauncher/app/trends/TrendsMediaCache.kt', import.meta.url),
  'utf8',
);

test('cached Telegram photos re-check completeness so skeleton cannot stick', () => {
  assert.match(screen, /const photoRef = useRef\(null\)/);
  assert.match(screen, /ref=\{photoRef\}/);
  assert.match(screen, /img\.complete && img\.naturalWidth > 0\) setPhotoLoaded\(true\)/);
  assert.match(screen, /window\.setTimeout\(check, 120\)/);
});

test('cached Telegram video avoids WebResourceResponse 206 (served as full local 200)', () => {
  assert.match(range, /fun resolveFullLocal\(size: Long\): Plan/);
  assert.match(range, /Plan\(200, "OK", 0, total, null\)/);
  assert.match(client, /entry\.contentType\.startsWith\("video\/"/);
  assert.match(client, /TrendsMediaRange\.resolveFullLocal\(entry\.size\)/);
});
