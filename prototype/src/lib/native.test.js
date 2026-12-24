import test from 'node:test';
import assert from 'node:assert/strict';
import {
  argumentsSize,
  checkArgumentsLimit,
  isValidStorageKey,
  isWebViewUserAgent,
  sanitizeEventDetail,
  timeoutFor,
  WALLPAPER_PICK_TIMEOUT_MS,
  withTimeout,
} from './native.js';

test('storage keys stay inside the horizon namespace', () => {
  assert.equal(isValidStorageKey('horizon.engine'), true);
  assert.equal(isValidStorageKey('horizon.appearance'), true);
  assert.equal(isValidStorageKey('other.key'), false);
  assert.equal(isValidStorageKey('horizon.authToken'), false);
  assert.equal(isValidStorageKey('horizon.'), true);
  assert.equal(isValidStorageKey(42), false);
});

test('argument limits differ for storage and other methods', () => {
  const big = 'x'.repeat(20 * 1024);
  assert.ok(argumentsSize([big]) > 16 * 1024);
  assert.equal(checkArgumentsLimit('game.launch', [big])?.error.code, 'E_INVALID_ARGUMENT');
  assert.equal(checkArgumentsLimit('storage.set', ['horizon.engine', big]), null);
  const huge = 'x'.repeat(300 * 1024);
  assert.equal(checkArgumentsLimit('storage.set', ['horizon.engine', huge])?.error.code, 'E_INVALID_ARGUMENT');
});

test('per-method timeouts: wallpaper pick is long, everything else is 20 s', () => {
  assert.equal(timeoutFor('wallpaper.pick'), WALLPAPER_PICK_TIMEOUT_MS);
  assert.equal(WALLPAPER_PICK_TIMEOUT_MS, 600_000);
  assert.equal(timeoutFor('game.launch'), 20_000);
});

test('withTimeout resolves fast calls and rejects slow ones with E_TIMEOUT', async () => {
  await assert.doesNotReject(withTimeout(Promise.resolve('ok'), 50));
  await assert.rejects(withTimeout(new Promise(() => {}), 10), (error) => error.code === 'E_TIMEOUT');
});

test('late settlements after a timeout do not leak', async () => {
  let settle;
  const late = new Promise((resolve) => {
    settle = resolve;
  });
  await assert.rejects(withTimeout(late, 5), (error) => error.code === 'E_TIMEOUT');
  settle('late'); // must not throw an unhandled rejection
  await new Promise((resolve) => setTimeout(resolve, 1));
});

test('event payloads are bounded: strings <= 160 and depth limited', () => {
  const detail = sanitizeEventDetail({
    state: 'running',
    message: 'y'.repeat(500),
    nested: { list: Array.from({ length: 40 }, (_, i) => ({ i, text: 'z'.repeat(200) })) },
  });
  assert.equal(detail.message.length, 160);
  assert.equal(detail.nested.list.length, 32);
  assert.equal(detail.nested.list[0].text.length, 160);
});

test('WebView detection is a heuristic, not a browser check', () => {
  const webviewUa =
    'Mozilla/5.0 (Linux; Android 16; RMX3853 Build/BP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36';
  const desktopUa =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
  assert.equal(isWebViewUserAgent(webviewUa), true);
  assert.equal(isWebViewUserAgent(desktopUa), false);
  assert.equal(isWebViewUserAgent(undefined), false);
});
