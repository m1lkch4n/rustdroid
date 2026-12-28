import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MEDIA_PREFETCH_MAX,
  buildMediaPrefetchPayload,
  isAllowedPrefetchPosterUrl,
  isLocalTrendsMediaUrl,
} from './model.js';
import { prefetchTrendsMedia } from './api.js';

const LOCAL_VIDEO = 'http://127.0.0.1:8790/media/tg/lunacy/45';
const LOCAL_POSTER = 'http://127.0.0.1:8790/media/tg/lunacy/45/poster';
const YT_POSTER = 'https://i.ytimg.com/vi/abcdefghijk/hq720.jpg';

test('stage2 prefetch validation: local /media/tg only, allowed https posters', () => {
  assert.equal(isLocalTrendsMediaUrl(LOCAL_VIDEO), true);
  assert.equal(isLocalTrendsMediaUrl(LOCAL_POSTER), true);
  assert.equal(isLocalTrendsMediaUrl('http://127.0.0.1:8790/media/other/1'), false);
  assert.equal(isLocalTrendsMediaUrl('http://127.0.0.1:8790/media/tg/../secret'), false);
  assert.equal(isLocalTrendsMediaUrl('http://10.0.0.2:8790/media/tg/a/1'), false);
  assert.equal(isLocalTrendsMediaUrl('https://127.0.0.1:8790/media/tg/a/1'), false);
  assert.equal(isAllowedPrefetchPosterUrl(YT_POSTER), true);
  assert.equal(isAllowedPrefetchPosterUrl('https://cdn.tiktokcdn.com/poster.jpg'), true);
  assert.equal(isAllowedPrefetchPosterUrl(LOCAL_POSTER), true);
  assert.equal(isAllowedPrefetchPosterUrl('https://evil.example/poster.jpg'), false);
  assert.equal(isAllowedPrefetchPosterUrl('http://i.ytimg.com/vi/x/hq.jpg'), false);
  assert.equal(isAllowedPrefetchPosterUrl('https://user:pass@i.ytimg.com/x.jpg'), false);
});

test('stage2 prefetch payload: dedupe, caps (6 total, 2 videos), drops invalid', () => {
  const posters = [
    LOCAL_POSTER,
    YT_POSTER,
    YT_POSTER,
    'https://evil.example/a.jpg',
    'https://cdn.tiktokcdn.com/1.jpg',
    'https://cdn.tiktokcdn.com/2.jpg',
    'https://cdn.tiktokcdn.com/3.jpg',
    'https://cdn.tiktokcdn.com/4.jpg',
  ];
  const videos = [
    LOCAL_VIDEO,
    'http://127.0.0.1:8790/media/tg/lunacy/46',
    'http://127.0.0.1:8790/media/tg/lunacy/47',
    'https://evil.example/video.mp4',
    LOCAL_VIDEO,
  ];
  const payload = buildMediaPrefetchPayload(posters, videos);
  assert.equal(payload.posters.length + payload.videos.length <= MEDIA_PREFETCH_MAX, true);
  assert.equal(payload.posters.length + payload.videos.length, 6);
  assert.equal(payload.videos.length, 2);
  assert.equal(new Set([...payload.posters, ...payload.videos]).size, 6);
  assert.ok(payload.posters.includes(YT_POSTER));
  assert.ok(payload.posters.includes(LOCAL_POSTER));
  assert.ok(payload.videos.every((u) => isLocalTrendsMediaUrl(u)));
});

test('stage2 prefetchTrendsMedia calls native bridge only, silent no-op in browser', async () => {
  const previous = globalThis.window;
  try {
    globalThis.window = {};
    let called = 0;
    globalThis.window.HorizonNative = {
      trends: {
        mediaPrefetch: () => {
          called += 1;
          return Promise.resolve({ ok: true, data: { accepted: 1 } });
        },
      },
    };
    const res = await prefetchTrendsMedia({
      posters: [LOCAL_POSTER, 'https://evil.example/x.jpg'],
      videos: [LOCAL_VIDEO],
    });
    assert.equal(called, 1);
    assert.equal(res.ok, true);
    assert.equal(res.accepted, 1);
    assert.deepEqual(res.payload, { posters: [LOCAL_POSTER], videos: [LOCAL_VIDEO] });

    globalThis.window = {};
    const noBridge = await prefetchTrendsMedia({ posters: [LOCAL_POSTER], videos: [LOCAL_VIDEO] });
    assert.equal(noBridge.skipped, true);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

test('stage2 TrendsScreen requests neighbour posters and only next card Telegram video', () => {
  const screen = readFileSync(new URL('./TrendsScreen.jsx', import.meta.url), 'utf8');
  assert.match(screen, /prefetchTrendsMedia/);
  assert.match(screen, /\[items\[activeIndex - 1\], items\[activeIndex\], items\[activeIndex \+ 1\]\]/);
  assert.match(screen, /const nextThread = items\[activeIndex \+ 1\]\?\.threads\?\.\[0\]/);
  assert.match(screen, /telegramMediaKind\(nextThread\) === 'video'/);
  assert.match(screen, /if \(!lifecycleActive \|\| status !== 'ready' \|\| !items\.length\) return;/);
  assert.doesNotMatch(screen, /videos\.push\([^)]*activeThread/);
  assert.match(screen, /EVENT_QUEUE_MAX,/);
  const css = readFileSync(new URL('./trends.css', import.meta.url), 'utf8');
  assert.match(css, /\.trends-root \.trend-restart \{[^}]*pointer-events: auto/s);
  const api = readFileSync(new URL('./api.js', import.meta.url), 'utf8');
  assert.match(api, /if \(isBrowserMock\(\)\) return \{ ok: true, skipped: true \}/);
});
