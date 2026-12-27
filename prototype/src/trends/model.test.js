import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import {
  CLIENT_ID_STORAGE_KEY,
  COMMENT_MAX,
  DEFAULT_API_BASE,
  GENRE_STORAGE_KEY,
  PRELOAD_AHEAD,
  SEEN_STORAGE_KEY,
  filterSeenFeed,
  freshBatchReady,
  shouldStartNewCycle,
  filterSeenServers,
  isServerSeen,
  parseSeenSet,
  preloadWindow,
  seenThreadKey,
  serializeSeenSet,
  VIDEO_WATCHDOG_MS,
  classifyYoutubeMessage,
  initialVideoState,
  reduceVideoState,
  POLL_BASE_MS,
  RESUME_STORAGE_KEY,
  VIDEO_GRACE_MS,
  CACHE_STORAGE_KEY,
  CACHE_TTL_MS,
  EVENT_BATCH_FLUSH,
  POLL_MIN_MS,
  buildResumeState,
  buildTelemetryEvent,
  buildTrendCache,
  findResumeIndex,
  parseTrendCache,
  progressRatio,
  takeEventBatch,
  virtualWindowIndices,
  onlineLabel,
  serverCommentCount,
  isCommentsFallbackCode,
  mergeResolvedPage,
  parseResume,
  planTrendsPoll,
  resolveActiveIndex,
  resolvePollActiveIndex,
  SOUND_STORAGE_KEY,
  TREND_GENRES,
  MOCK_TRENDING,
  REGION_STORAGE_KEY,
  addTrendToSaved,
  buildCommentPayload,
  buildJoinPayload,
  buildTrendingUrl,
  buildSeenItem,
  createTrendSeed,
  detectRegion,
  discordInviteUrl,
  ensureClientId,
  SEARCH_MIN_CHARS,
  isAllowedExternalUrl,
  isEmbedThread,
  isSearchQueryActive,
  isYoutubeSigninBanner,
  YOUTUBE_SIGNIN_MS,
  isWhitelistServer,
  isValidClientId,
  mergeTrendsPage,
  mockTrendingPage,
  nextRegion,
  normalizeCommentsResponse,
  normalizeMediaPath,
  normalizeSearchQuery,
  normalizeSeenItems,
  normalizeThread,
  normalizeTrendingResponse,
  resolveApiAssetUrl,
  telegramMediaKind,
  pickPrimaryThread,
  prioritizedThreads,
  isTelegramEmbedUrl,
  primaryThread,
  resolveApiBase,
  resolveRegion,
  safeGenre,
  savedAddressSet,
  savedKey,
  applyLikeOptimistic,
  applyLikeResult,
  appendComment,
  threadDescription,
  toggleSoundState,
  updateServerThread,
  whitelistActionUrl,
  youtubeCommand,
  youtubeEmbedSrc,
} from './model.js';

const rawServer = {
  id: 1,
  slug: 'fenixcraft-cz',
  name: 'FenixCraft.cz 1.21.11 - 26.3',
  address: 'play.fenixcraft.cz',
  votes: 14786,
  position: 1,
  source: 'CZECHCRAFT',
  attribution: 'Data: Czech-Craft.eu',
  threads: [
    {
      id: 2,
      source: 'youtube',
      videoId: 'QC1pzw0Yt8s',
      url: 'https://www.youtube.com/watch?v=QC1pzw0Yt8s',
      embedUrl: 'https://www.youtube-nocookie.com/embed/QC1pzw0Yt8s?rel=0&modestbranding=1',
      title: 'Minecraft LIVE CZ',
      author: 'Ektvy',
      viewsText: '0 просмотров',
      publishedText: '5 мес. назад',
      thumbnailUrl: 'https://i.ytimg.com/vi/QC1pzw0Yt8s/hq720.jpg',
      score: 0.95,
      status: 'approved',
      likes: 5,
      liked: false,
      commentsCount: 2,
    },
  ],
};

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    map,
  };
}

test('search query: URL param, normalization/echo and active threshold', () => {
  assert.equal(SEARCH_MIN_CHARS, 2);
  assert.equal(normalizeSearchQuery('  lunacy   smp '), 'lunacy smp');
  assert.equal(isSearchQueryActive('a'), false);
  assert.equal(isSearchQueryActive('lu'), true);
  assert.equal(isSearchQueryActive('  '), false);
  const url = new URL(buildTrendingUrl('http://127.0.0.1:8790', {
    limit: 30,
    offset: 0,
    seed: 's1',
    query: '  lunacy smp ',
    clientId: '11111111-1111-4111-8111-111111111111',
  }));
  assert.equal(url.searchParams.get('query'), 'lunacy smp');
  assert.equal(url.searchParams.get('excludeSeen'), null);
  const page = normalizeTrendingResponse({ items: [], total: 0, query: 'lunacy', seenExhausted: false });
  assert.equal(page.query, 'lunacy');
  assert.equal(page.seenExhausted, false);
  assert.equal(page.serverSeen, false);
  assert.equal(normalizeTrendingResponse({ items: [] }).query, '');
});

test('v44 refresh query/normalize and poll position preservation', () => {
  const url = new URL(buildTrendingUrl('http://127.0.0.1:8790', { limit: 30, offset: 0, seed: 's2', refresh: true }));
  assert.equal(url.searchParams.get('refresh'), '1');
  assert.doesNotMatch(buildTrendingUrl('http://127.0.0.1:8790', { limit: 30 }), /refresh=/);
  const page = normalizeTrendingResponse({ items: [], total: 0, refresh: true, resolving: 3, enqueued: 5 });
  assert.equal(page.refresh, true);
  assert.equal(page.resolving, 3);
  assert.equal(page.enqueued, 5);
  const items = [{ slug: 'new' }, { slug: 'active' }, { slug: 'old' }];
  // At top after refresh: stay at 01/N even if new head items arrived.
  assert.equal(resolvePollActiveIndex(items, 'active', 0, true), 0);
  // User swiped deeper: preserve the same active item at its shifted index.
  assert.equal(resolvePollActiveIndex(items, 'active', 1, false), 1);
  assert.equal(resolvePollActiveIndex([...items, { slug: 'tail' }], 'old', 2, false), 2);
  assert.equal(resolvePollActiveIndex([{ slug: 'x' }, ...items], 'old', 2, false), 3);
  const css = readFileSync(new URL('./trends.css', import.meta.url), 'utf8');
  assert.match(css, /\.trends-root \.trend-rail\s*\{[^}]*50svh - 28\.125vw \+ 60px/s);
});

test('feed seed: random per session/refresh, passed with excludeSeen, stable pagination query', () => {
  let t = 1000;
  const rnd = () => 0.25;
  const a = createTrendSeed(rnd, () => t);
  const b = createTrendSeed(rnd, () => t + 1);
  assert.notEqual(a, b);
  assert.match(a, /^[a-z0-9]+-[a-z0-9]+$/);
  const url = buildTrendingUrl('http://127.0.0.1:8790', {
    limit: 30,
    offset: 60,
    sort: 'trending',
    region: 'EU',
    genre: 'PVP',
    seed: a,
    excludeSeen: true,
    clientId: '11111111-1111-4111-8111-111111111111',
  });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('seed'), a);
  assert.equal(parsed.searchParams.get('excludeSeen'), '1');
  assert.equal(parsed.searchParams.get('offset'), '60');
  assert.equal(parsed.searchParams.get('genre'), 'PVP');
  assert.doesNotMatch(buildTrendingUrl('http://127.0.0.1:8790', { limit: 30 }), /seed=|excludeSeen/);
});

test('normalize server seen fields: seed/seenExhausted/personalized + POST /v1/seen payload', () => {
  const page = normalizeTrendingResponse({
    items: [],
    total: 0,
    resolving: 0,
    seed: 'abc-123',
    seenExhausted: true,
    personalized: true,
  });
  assert.equal(page.seed, 'abc-123');
  assert.equal(page.seenExhausted, true);
  assert.equal(page.personalized, true);
  assert.equal(page.serverSeen, true);
  const old = normalizeTrendingResponse({ items: [rawServer], total: 1 });
  assert.equal(old.seenExhausted, false);
  assert.equal(old.serverSeen, false);
  assert.equal(normalizeTrendingResponse({ items: [], seen_exhausted: true }).seenExhausted, true);

  const item = buildSeenItem({ slug: 'lunacy', id: 5 }, { id: '45' });
  assert.deepEqual(item, { slug: 'lunacy', threadId: '45' });
  assert.deepEqual(buildSeenItem({ slug: 'whitelist-lunacy' }, null), { slug: 'whitelist-lunacy' });
  assert.equal(buildSeenItem(null, null), null);
  const normalized = normalizeSeenItems([
    { slug: 'a', threadId: 't1' },
    { slug: 'a', threadId: 't1' },
    { serverId: 7 },
    { slug: '' },
    { slug: 'b', thread_id: 't2' },
  ]);
  assert.deepEqual(normalized, [{ slug: 'a', threadId: 't1' }, { serverId: 7 }, { slug: 'b', threadId: 't2' }]);
});

test('API base: configurable, validated, defaults to local loopback', () => {
  assert.equal(resolveApiBase(), DEFAULT_API_BASE);
  assert.equal(resolveApiBase('http://192.168.1.5:8790/'), 'http://192.168.1.5:8790');
  assert.equal(resolveApiBase('https://trends.example.com/api/'), 'https://trends.example.com/api');
  assert.equal(resolveApiBase('javascript:alert(1)'), DEFAULT_API_BASE);
  assert.equal(resolveApiBase('http://127.0.0.1:8790/?q=1'), DEFAULT_API_BASE);
  assert.equal(resolveApiBase('', null, 'http://localhost:9000'), 'http://localhost:9000');
});

test('trending URL encodes limit/offset/sort/region/clientId with bounds', () => {
  assert.equal(
    buildTrendingUrl('http://127.0.0.1:8790', { limit: 30, offset: 0 }),
    'http://127.0.0.1:8790/v1/trending?limit=30&offset=0&sort=for_you&region=GLOBAL',
  );
  assert.equal(
    buildTrendingUrl('http://127.0.0.1:8790/', { limit: 999, offset: -5 }),
    'http://127.0.0.1:8790/v1/trending?limit=60&offset=0&sort=for_you&region=GLOBAL',
  );
  const cid = '11111111-1111-4111-8111-111111111111';
  const url = buildTrendingUrl('http://127.0.0.1:8790', {
    sort: 'trending',
    region: 'RU',
    clientId: cid,
    limit: 30,
    offset: 30,
  });
  assert.match(url, /sort=trending/);
  assert.match(url, /region=RU/);
  assert.match(url, new RegExp(`clientId=${cid}`));
  const bad = buildTrendingUrl('http://127.0.0.1:8790', { sort: 'evil', region: 'MARS', clientId: 'x' });
  assert.match(bad, /sort=for_you/);
  assert.match(bad, /region=GLOBAL/);
  assert.doesNotMatch(bad, /clientId=/);
});

test('parses the /v1/trending contract and sanitizes fields', () => {
  const page = normalizeTrendingResponse({
    items: [{ ...rawServer, region: 'eu' }],
    total: 60,
    limit: 30,
    offset: 0,
    attribution: 'Data: Czech-Craft.eu',
  });
  assert.equal(page.items.length, 1);
  assert.equal(page.total, 60);
  assert.equal(page.region, undefined);
  assert.equal(page.attribution, 'Data: Czech-Craft.eu');
  const server = page.items[0];
  assert.equal(server.region, 'EU');
  assert.equal(server.address, 'play.fenixcraft.cz');
  assert.equal(server.votes, 14786);
  assert.equal(server.position, 1);
  assert.equal(server.threads.length, 1);
  assert.equal(server.threads[0].videoId, 'QC1pzw0Yt8s');
  assert.equal(server.threads[0].likes, 5);
  assert.equal(server.threads[0].liked, false);
  assert.equal(server.threads[0].commentsCount, 2);
  assert.equal(
    server.threads[0].embedUrl,
    'https://www.youtube-nocookie.com/embed/QC1pzw0Yt8s?rel=0&modestbranding=1',
  );
});

test('multi-source threads: youtube/tiktok/telegram/reddit/2ch normalize safely', () => {
  const noVideo = normalizeThread({ id: 'rd-1', source: 'reddit', title: 'Post', excerpt: 'Body', url: 'https://www.reddit.com/r/x/comments/1/', likes: 3 });
  assert.equal(noVideo.source, 'reddit');
  assert.equal(noVideo.videoId, '');
  assert.equal(noVideo.embedUrl, '');
  assert.equal(noVideo.url, 'https://www.reddit.com/r/x/comments/1/');
  assert.equal(noVideo.excerpt, 'Body');

  const tiktok = normalizeThread({
    id: 'tt-1',
    source: 'tiktok',
    videoId: '7300000000000000000',
    embedUrl: 'https://www.tiktok.com/embed/v2/7300000000000000000',
    url: 'https://www.tiktok.com/@demo/video/7300000000000000000',
    thumbnailUrl: 'https://p16-sign.tiktokcdn.com/thumb.jpg',
  });
  assert.equal(tiktok.source, 'tiktok');
  assert.equal(tiktok.embedUrl, 'https://www.tiktok.com/embed/v2/7300000000000000000');
  assert.equal(tiktok.thumbnailUrl, 'https://p16-sign.tiktokcdn.com/thumb.jpg');
  const tiktokNoEmbed = normalizeThread({ source: 'tiktok', videoId: 'abc', url: 'https://www.tiktok.com/@a/video/1' });
  assert.equal(tiktokNoEmbed.embedUrl, '');
  assert.equal(tiktokNoEmbed.url, 'https://www.tiktok.com/@a/video/1');

  const tg = normalizeThread({ id: 'tg-1', source: 'telegram', author: '@chan', url: 'https://t.me/chan/5', excerpt: 'Hi', title: 'TG' });
  assert.equal(tg.source, 'telegram');
  assert.equal(tg.videoId, '');
  assert.equal(tg.url, 'https://t.me/chan/5');

  const dv = normalizeThread({ id: 'dv-1', source: '2ch', url: 'https://2ch.hk/b/res/1.html', excerpt: 'Анон' });
  assert.equal(dv.source, '2ch');
  assert.equal(dv.url, 'https://2ch.hk/b/res/1.html');

  assert.equal(normalizeThread({ source: 'myspace', videoId: 'abcdefgh' }), null);
  assert.equal(normalizeThread({ source: 'youtube', videoId: 'bad id!' }), null);
  const evil = normalizeThread({
    source: 'reddit',
    url: 'https://evil.example/post',
    thumbnailUrl: 'http://evil.example/x.jpg',
  });
  assert.equal(evil.url, 'https://www.reddit.com/');
  assert.equal(evil.thumbnailUrl, '');
});

test('rejects non-youtube / unsafe embed + thumbnail URLs and rebuilds them', () => {
  const thread = normalizeThread({
    source: 'youtube',
    videoId: 'abcdefgh',
    embedUrl: 'https://evil.example/embed/abcdefgh',
    url: 'javascript:alert(1)',
    thumbnailUrl: 'http://evil.example/x.jpg',
  });
  assert.equal(thread.embedUrl, 'https://www.youtube-nocookie.com/embed/abcdefgh?rel=0&modestbranding=1');
  assert.equal(thread.url, 'https://www.youtube.com/watch?v=abcdefgh');
  assert.equal(thread.thumbnailUrl, 'https://i.ytimg.com/vi/abcdefgh/hq720.jpg');
  assert.equal(
    youtubeEmbedSrc(thread),
    'https://www.youtube.com/embed/abcdefgh?autoplay=1&mute=1&playsinline=1&rel=0&modestbranding=1&enablejsapi=1',
  );
  assert.equal(
    youtubeEmbedSrc(thread, { muted: false }),
    'https://www.youtube.com/embed/abcdefgh?autoplay=1&mute=0&playsinline=1&rel=0&modestbranding=1&enablejsapi=1',
  );
  // Even if the API sends an embed URL, external buttons get the canonical watch URL.
  const fromEmbed = normalizeThread({
    source: 'youtube',
    videoId: 'abcdefgh',
    url: 'https://www.youtube.com/embed/abcdefgh',
  });
  assert.equal(fromEmbed.url, 'https://www.youtube.com/watch?v=abcdefgh');
  assert.equal(isAllowedExternalUrl(fromEmbed.url), true);
});

test('sound: first tap unmutes, next tap mutes; postMessage commands + storage key', () => {
  assert.equal(SOUND_STORAGE_KEY, 'rustdroid.trends.sound');
  const first = toggleSoundState(false, false);
  assert.deepEqual(first, { soundOn: true, unlocked: true, value: '1' });
  const off = toggleSoundState(true, true);
  assert.deepEqual(off, { soundOn: false, unlocked: true, value: '0' });
  const on = toggleSoundState(false, true);
  assert.deepEqual(on, { soundOn: true, unlocked: true, value: '1' });
  assert.equal(
    youtubeCommand('unMute'),
    JSON.stringify({ event: 'command', func: 'unMute', args: [] }),
  );
  assert.equal(youtubeCommand('mute'), '{"event":"command","func":"mute","args":[]}');
  assert.equal(youtubeCommand('pauseVideo'), '{"event":"command","func":"pauseVideo","args":[]}');
  assert.equal(youtubeCommand('playVideo'), '{"event":"command","func":"playVideo","args":[]}');
  assert.equal(youtubeCommand('play'), null);
});

test('transparent touch hit-layer sits above iframe and below action controls', () => {
  const css = readFileSync(new URL('./trends.css', import.meta.url), 'utf8');
  assert.match(css, /\.trend-frame\s*\{[^}]*pointer-events:\s*none/s);
  assert.match(css, /\.trends-root \.trend-media__hit\s*\{[^}]*z-index:\s*3/s);
  assert.match(css, /\.trends-root \.trend-media__hit\s*\{[^}]*touch-action:\s*pan-y/s);
  assert.match(css, /\.trend-frame-open\s*\{[^}]*z-index:\s*6/s);
  const screen = readFileSync(new URL('./TrendsScreen.jsx', import.meta.url), 'utf8');
  assert.match(screen, /className="trend-media__hit"/);
  assert.match(screen, /youtubeCommand\(nextPaused \? 'pauseVideo' : 'playVideo'\)/);
});

test('video threads win over text threads for paging and primary pick', () => {
  const server = normalizeTrendingResponse({
    items: [
      {
        id: 9,
        slug: 'mixed',
        name: 'Mixed',
        address: 'mixed.example',
        threads: [
          { id: 'tg', source: 'telegram', title: 'Text post', url: 'https://t.me/a/1', score: 9 },
          { id: 'rd', source: 'reddit', title: 'Reddit post', url: 'https://www.reddit.com/r/x/', score: 8 },
          { id: 'yt', source: 'youtube', videoId: 'abcdefgh', title: 'Video', score: 1 },
          { id: 'tt', source: 'tiktok', videoId: '7300000000000000000', url: 'https://www.tiktok.com/@a/video/7300000000000000000', score: 2 },
        ],
      },
      {
        id: 10,
        slug: 'text-only',
        name: 'Text only',
        address: 'text.example',
        threads: [
          { id: 'tg2', source: 'telegram', title: 'Only post', url: 'https://t.me/b/2', score: 1 },
        ],
      },
    ],
  }).items;
  const mixed = server[0];
  assert.deepEqual(prioritizedThreads(mixed).map((t) => t.source), ['youtube', 'tiktok']);
  assert.equal(pickPrimaryThread(mixed).source, 'tiktok');
  assert.equal(primaryThread(mixed).id, 'tt');
  const textOnly = server[1];
  assert.deepEqual(prioritizedThreads(textOnly).map((t) => t.source), ['telegram']);
  assert.equal(pickPrimaryThread(textOnly).source, 'telegram');
  assert.deepEqual(prioritizedThreads({ threads: [] }), []);
  assert.equal(pickPrimaryThread({ threads: [] }), null);
});

test('YouTube IFrame API messages: onError/onReady/onStateChange/infoDelivery', () => {
  assert.deepEqual(classifyYoutubeMessage('https://www.youtube.com', { event: 'onReady' }), { type: 'ready' });
  assert.deepEqual(
    classifyYoutubeMessage('https://www.youtube.com', JSON.stringify({ event: 'onError', info: 150 })),
    { type: 'error', code: 150 },
  );
  assert.deepEqual(classifyYoutubeMessage('https://www.youtube-nocookie.com', { event: 'onError', info: 101 }), { type: 'error', code: 101 });
  assert.deepEqual(classifyYoutubeMessage('https://www.youtube.com', { event: 'onStateChange', info: 1 }), { type: 'playing', state: 1 });
  assert.deepEqual(classifyYoutubeMessage('https://www.youtube.com', { event: 'onStateChange', info: 3 }), { type: 'buffering', state: 3 });
  assert.deepEqual(classifyYoutubeMessage('https://www.youtube.com', { event: 'onStateChange', info: 0 }), { type: 'stopped', state: 0 });
  assert.deepEqual(
    classifyYoutubeMessage('https://www.youtube.com', { event: 'infoDelivery', info: { playerState: 1 } }),
    { type: 'playing', state: 1 },
  );
  assert.deepEqual(
    classifyYoutubeMessage('https://www.youtube.com', { event: 'infoDelivery', info: { errorCode: 100 } }),
    { type: 'error', code: 100 },
  );
  assert.deepEqual(classifyYoutubeMessage('https://evil.example', { event: 'onError', info: 150 }), { type: 'ignored' });
  assert.deepEqual(classifyYoutubeMessage('https://www.youtube.com', 'not-json'), { type: 'ignored' });
});

test('video loading state machine: ready/watchdog/fallback/retry/reset', () => {
  assert.equal(VIDEO_WATCHDOG_MS >= 12000 && VIDEO_WATCHDOG_MS <= 15000, true);
  const start = initialVideoState();
  assert.deepEqual(start, { phase: 'loading', retry: 0 });
  assert.equal(reduceVideoState(start, { type: 'ready' }).phase, 'ready');
  assert.equal(reduceVideoState(start, { type: 'watchdog' }).phase, 'error');
  assert.equal(reduceVideoState(start, { type: 'error' }).phase, 'error');
  const errored = reduceVideoState(start, { type: 'error' });
  assert.equal(reduceVideoState(errored, { type: 'ready' }).phase, 'error');
  const retried = reduceVideoState(errored, { type: 'retry' });
  assert.deepEqual(retried, { phase: 'loading', retry: 1 });
  assert.equal(reduceVideoState(retried, { type: 'ready' }).phase, 'ready');
  assert.deepEqual(reduceVideoState(retried, { type: 'reset' }), { phase: 'loading', retry: 0 });
});

test('video iframe shows by onLoad/grace without waiting for postMessage', () => {
  assert.equal(VIDEO_GRACE_MS >= 1200 && VIDEO_GRACE_MS <= 1500, true);
  const start = initialVideoState();
  // onLoad or grace timer dispatches {type:'ready'} with no postMessage at all.
  const ready = reduceVideoState(start, { type: 'ready' });
  assert.equal(ready.phase, 'ready');
  assert.equal(reduceVideoState(ready, { type: 'watchdog' }).phase, 'ready');
  assert.equal(VIDEO_WATCHDOG_MS >= 12000 && VIDEO_WATCHDOG_MS <= 15000, true);
});

test('resume: save/parse, slug on first/third page, missing slug fallback, sort/region reset', () => {
  assert.equal(RESUME_STORAGE_KEY, 'rustdroid.trends.resume');
  const saved = buildResumeState({
    slug: 'server-45',
    threadId: 'youtube:abc',
    sort: 'trending',
    region: 'EU',
    genre: 'PVP',
    index: 44,
  });
  assert.deepEqual(saved, {
    slug: 'server-45',
    threadId: 'youtube:abc',
    sort: 'trending',
    region: 'EU',
    genre: 'PVP',
    index: 44,
  });
  assert.deepEqual(parseResume(JSON.stringify(saved)), saved);
  assert.equal(parseResume('not-json'), null);
  assert.equal(parseResume({ slug: '' }), null);
  assert.equal(parseResume({ slug: 'x', sort: 'bad', region: 'MARS' }).sort, 'for_you');
  assert.equal(parseResume({ slug: 'x', sort: 'bad', region: 'MARS' }).region, 'AUTO');

  const make = (start, count) =>
    Array.from({ length: count }, (_, i) => ({
      id: start + i,
      slug: `server-${start + i}`,
      name: `Server ${start + i}`,
      address: `s${start + i}.example`,
      threads: [],
    }));
  const page1 = normalizeTrendingResponse({ items: make(0, 30), total: 120, limit: 30, offset: 0 });
  // Found on the first page.
  assert.equal(findResumeIndex(page1.items, 'server-12'), 12);
  // Found after loading the third page (offsets 0 + 30 + 60).
  const pages = [...page1.items, ...make(30, 30), ...make(60, 30)];
  assert.equal(findResumeIndex(pages, 'server-45'), 45);
  // Slug vanished: -1 and closest valid index is used without an error.
  assert.equal(findResumeIndex(pages, 'gone-slug'), -1);
  assert.equal(resolveActiveIndex(pages, 'gone-slug', 44), 44);
  assert.equal(resolveActiveIndex(pages, 'gone-slug', 9999), pages.length - 1);
  // User changed sort/region: resume is cleared and index starts from 0.
  assert.equal(parseResume(''), null);
  assert.equal(resolveActiveIndex(page1.items, '', 0), 0);
});

test('genre query param, storage key and validation', () => {
  assert.equal(GENRE_STORAGE_KEY, 'rustdroid.trends.genre');
  assert.equal(TREND_GENRES[0], 'ALL');
  assert.equal(TREND_GENRES.includes('PVP'), true);
  assert.equal(safeGenre('pvp'), 'PVP');
  assert.equal(safeGenre('nope'), 'ALL');
  const all = buildTrendingUrl('http://127.0.0.1:8790', { sort: 'for_you', region: 'EU', genre: 'ALL' });
  assert.doesNotMatch(all, /genre=/);
  const pvp = buildTrendingUrl('http://127.0.0.1:8790', { sort: 'for_you', region: 'EU', genre: 'pvp' });
  assert.match(pvp, /genre=PVP/);
  const resume = parseResume(JSON.stringify({ slug: 'x', sort: 'new', region: 'RU', genre: 'modded', index: 3 }));
  assert.equal(resume.genre, 'MODDED');
  assert.equal(resume.sort, 'new');
  assert.equal(resume.region, 'RU');
  assert.equal(parseResume({ slug: 'x', genre: 'bad' }).genre, 'ALL');
});

test('whitelist servers normalize Discord/apply fields and genre tags', () => {
  const page = normalizeTrendingResponse({
    items: [
      {
        id: 77,
        slug: 'wl-server',
        name: 'WL Network',
        kind: 'WHITELIST',
        discordInvite: 'https://discord.gg/abc123',
        members: 2500,
        genres: ['smp', 'PVP', 'bad', 'SMP'],
        source: 'CZECHCRAFT',
        threads: [],
      },
      {
        id: 78,
        slug: 'wl-no-address',
        name: 'Discord Only',
        discordInvite: 'https://discord.com/invite/xyz-9',
        applyUrl: 'https://apply.example/form',
        threads: [],
      },
    ],
    total: 2,
  });
  const wl = page.items[0];
  assert.equal(wl.kind, 'WHITELIST');
  assert.equal(wl.address, '');
  assert.equal(wl.discordInvite, 'abc123');
  assert.equal(wl.members, 2500);
  assert.deepEqual(wl.genres, ['SMP', 'PVP']);
  assert.equal(isWhitelistServer(wl), true);
  assert.equal(whitelistActionUrl(wl), 'https://discord.gg/abc123');
  assert.equal(discordInviteUrl('https://discord.com/invite/xyz-9'), 'https://discord.gg/xyz-9');
  assert.equal(discordInviteUrl('xyz-9'), 'https://discord.gg/xyz-9');
  assert.equal(discordInviteUrl('javascript:alert(1)'), '');

  const implicit = page.items[1];
  assert.equal(implicit.kind, 'WHITELIST');
  assert.equal(implicit.discordInvite, 'xyz-9');
  assert.equal(whitelistActionUrl(implicit), 'https://discord.gg/xyz-9');
  assert.equal(isAllowedExternalUrl('https://discord.gg/abc123'), true);
  assert.equal(isAllowedExternalUrl('https://discord.com/invite/abc123'), true);
  assert.equal(isAllowedExternalUrl('https://discord.gg.evil.example/abc'), false);
});

test('seen history: save/filter by server+thread, new thread is new, auto-cycle', () => {
  const make = (slug, threadId = '') => ({
    slug,
    id: slug,
    name: slug,
    address: `${slug}.example`,
    threads: threadId
      ? [{ id: threadId, source: 'youtube', videoId: 'abcdefgh', url: 'https://www.youtube.com/watch?v=abcdefgh', title: 'v', author: '', thumbnailUrl: '', embedUrl: '', likes: 0, liked: false, commentsCount: 0 }]
      : [],
  });
  const a = make('a', 't1');
  const b = make('b', 't2');
  const c = make('c', 't3');
  const keyA = seenThreadKey(a, a.threads[0]);
  assert.equal(keyA, 'a:youtube:t1');
  const seen = parseSeenSet(JSON.stringify([keyA]));
  assert.equal(seen.has(keyA), true);
  assert.equal(isServerSeen(a, seen), true);
  assert.equal(isServerSeen(b, seen), false);
  assert.deepEqual(filterSeenServers([a, b, c], seen).map((s) => s.slug), ['b', 'c']);
  assert.deepEqual(serializeSeenSet(seen), [keyA]);
  // Same server, different thread => not seen yet.
  const a2 = make('a', 't9');
  assert.equal(isServerSeen(a2, seen), false);
  assert.equal(filterSeenServers([a2], seen).length, 1);
  // All seen -> fresh cycle keeps list and flags cycled.
  const allSeen = new Set([keyA, seenThreadKey(b, b.threads[0]), seenThreadKey(c, c.threads[0])]);
  const cycle = filterSeenFeed([a, b, c], allSeen);
  assert.equal(cycle.cycled, true);
  assert.equal(cycle.items.length, 3);
  assert.equal(parseSeenSet('bad-json').size, 0);
  assert.equal(SEEN_STORAGE_KEY, 'rustdroid.trends.seen');
});

test('fresh batch: 60 seen of 170 yields next 30 new; all seen triggers cycle only after exhaustion', () => {
  const make = (i) => ({
    id: i,
    slug: `srv-${i}`,
    name: `Srv ${i}`,
    address: `s${i}.example`,
    threads: [
      { id: `t${i}`, source: 'youtube', videoId: 'abcdefgh', url: 'https://www.youtube.com/watch?v=abcdefgh', title: 'v', author: '', thumbnailUrl: '', embedUrl: '', likes: 0, liked: false, commentsCount: 0 },
    ],
  });
  const all = Array.from({ length: 170 }, (_, i) => make(i));
  const seen = new Set();
  for (let i = 0; i < 60; i += 1) seen.add(seenThreadKey(all[i], all[i].threads[0]));
  // Simulate loadInitial loop with min 30 fresh.
  let offset = 0;
  let fresh = [];
  let rawCount = 0;
  let pages = 0;
  let serverTotal = 170;
  while (pages < 10) {
    const pageItems = all.slice(offset, offset + 30);
    rawCount += pageItems.length;
    fresh = [...fresh, ...filterSeenServers(pageItems, seen)];
    offset += 30;
    pages += 1;
    if (freshBatchReady({ freshCount: fresh.length, offset, serverTotal, pageLength: pageItems.length })) break;
  }
  assert.equal(pages, 3);
  assert.equal(fresh.length, 30);
  assert.equal(fresh[0].slug, 'srv-60');
  assert.equal(fresh[29].slug, 'srv-89');
  assert.equal(fresh.some((s) => seen.has(seenThreadKey(s, s.threads[0]))), false);

  // Refresh progression: mark those 30 seen and fetch the next batch without cycling.
  for (const s of fresh) seen.add(seenThreadKey(s, s.threads[0]));
  offset = 0;
  fresh = [];
  let cycle = false;
  while (offset < serverTotal) {
    const pageItems = all.slice(offset, offset + 30);
    fresh = [...fresh, ...filterSeenServers(pageItems, seen)];
    offset += 30;
    if (freshBatchReady({ freshCount: fresh.length, offset, serverTotal, pageLength: pageItems.length })) break;
    if (shouldStartNewCycle({ freshCount: fresh.length, offset, serverTotal, rawCount })) cycle = true;
  }
  assert.equal(fresh[0].slug, 'srv-90');
  assert.equal(cycle, false);

  // All seen: cycle only after scanning all pages (offset >= 170).
  const allSeen = new Set(all.map((s) => seenThreadKey(s, s.threads[0])));
  offset = 0;
  fresh = [];
  cycle = false;
  while (offset < 170) {
    const pageItems = all.slice(offset, offset + 30);
    fresh = [...fresh, ...filterSeenServers(pageItems, allSeen)];
    offset += 30;
    if (freshBatchReady({ freshCount: fresh.length, offset, serverTotal: 170, pageLength: pageItems.length })) break;
    if (shouldStartNewCycle({ freshCount: fresh.length, offset, serverTotal: 170, rawCount: 170 })) cycle = true;
  }
  // freshBatchReady stops when offset>=total even with 0 fresh; cycle condition then true.
  assert.equal(fresh.length, 0);
  assert.equal(offset >= 170, true);
  assert.equal(shouldStartNewCycle({ freshCount: 0, offset, serverTotal: 170, rawCount: 170 }), true);
  // Mid-scan (not exhausted) never cycles.
  assert.equal(shouldStartNewCycle({ freshCount: 0, offset: 90, serverTotal: 170, rawCount: 170 }), false);
});

test('preload window keeps active + next 2 and frees older cards', () => {
  assert.equal(PRELOAD_AHEAD, 2);
  assert.deepEqual([...preloadWindow(0, 10)], [1, 2]);
  assert.deepEqual([...preloadWindow(3, 10)], [4, 5]);
  assert.deepEqual([...preloadWindow(8, 10)], [9]);
  assert.deepEqual([...preloadWindow(9, 10)], []);
  assert.equal(preloadWindow(0, 10).has(0), false);
  assert.equal(preloadWindow(4, 10).has(3), false);
});

test('long videos and streams are not filtered or clamped (42900s+)', () => {
  const long = normalizeThread({ source: 'youtube', videoId: 'abcdefgh', durationSec: 42900, title: '12h stream' });
  assert.equal(long.durationSec, 42900);
  const longer = normalizeThread({ source: 'youtube', videoId: 'abcdefgh', durationSec: 129600, title: '36h stream' });
  assert.equal(longer.durationSec, 129600);
  const page = normalizeTrendingResponse({ items: [{ ...rawServer, threads: [{ ...rawServer.threads[0], durationSec: 42900 }] }], total: 1 });
  assert.equal(page.items[0].threads[0].durationSec, 42900);
});

test('telegram embed threads are media; text-only telegram stays SourceCard fallback', () => {
  const embed = normalizeThread({
    id: 'tg-embed-1',
    source: 'telegram',
    url: 'https://t.me/lunacy_smp/101',
    embedUrl: 'https://t.me/lunacy_smp/101?embed=1&mode=tme',
    title: 'Lunacy clip',
    author: '@lunacy_smp',
    thumbnailUrl: '',
  });
  assert.equal(embed.embedUrl, 'https://t.me/lunacy_smp/101?embed=1&mode=tme');
  assert.equal(isTelegramEmbedUrl(embed.embedUrl), true);
  assert.equal(isEmbedThread(embed), true);
  // embed_url snake_case alias from the API is accepted too.
  const snake = normalizeThread({
    source: 'telegram',
    url: 'https://t.me/lunacy_smp/102',
    embed_url: 'https://t.me/lunacy_smp/102?embed=1&mode=tme',
    title: 'Snake clip',
  });
  assert.equal(snake.embedUrl, 'https://t.me/lunacy_smp/102?embed=1&mode=tme');
  assert.equal(isEmbedThread(snake), true);
  // Unsafe / non-telegram embed URLs are dropped.
  const evil = normalizeThread({
    source: 'telegram',
    url: 'https://t.me/lunacy_smp/103',
    embedUrl: 'https://evil.example/embed',
    title: 'Bio',
  });
  assert.equal(evil.embedUrl, '');
  assert.equal(isEmbedThread(evil), false);
  const bio = normalizeThread({
    id: 'tg-bio',
    source: 'telegram',
    url: 'https://t.me/lunacy_smp/200',
    title: 'Text post',
  });
  assert.equal(bio.embedUrl, '');
  assert.equal(isEmbedThread(bio), false);
  assert.equal(threadDescription(bio), 'Text post');
  // Priority: telegram-embed beats text threads; text-only telegram is kept as fallback.
  const server = normalizeTrendingResponse({
    items: [
      {
        id: 1,
        slug: 'whitelist-lunacy',
        name: 'Lunacy',
        kind: 'WHITELIST',
        genres: ['PRIVATE'],
        threads: [
          { id: 'bio', source: 'telegram', url: 'https://t.me/lunacy_smp/200', title: 'Bio' },
          { id: 'embed', source: 'telegram', url: 'https://t.me/lunacy_smp/101', embedUrl: 'https://t.me/lunacy_smp/101?embed=1&mode=tme', title: 'Clip' },
          { id: 'rd', source: 'reddit', url: 'https://www.reddit.com/r/x/', title: 'Reddit post' },
        ],
      },
    ],
    total: 1,
  }).items[0];
  assert.deepEqual(prioritizedThreads(server).map((t) => t.id), ['embed']);
  assert.equal(pickPrimaryThread(server).id, 'embed');
  const textOnly = normalizeTrendingResponse({
    items: [{ id: 2, slug: 'bio-srv', name: 'Bio', threads: [{ id: 'only', source: 'telegram', url: 'https://t.me/a/1', title: 'Only bio' }] }],
    total: 1,
  }).items[0];
  assert.deepEqual(prioritizedThreads(textOnly).map((t) => t.id), ['only']);
  assert.equal(isEmbedThread(prioritizedThreads(textOnly)[0]), false);
});

test('sprint A helpers: 3-card virtual window, low mode, progress ratio, cache TTL, telemetry batch, online/reason fields', () => {
  assert.deepEqual([...virtualWindowIndices(0, 10)].sort((a, b) => a - b), [0, 1]);
  assert.deepEqual([...virtualWindowIndices(4, 10)].sort((a, b) => a - b), [3, 4, 5]);
  assert.deepEqual([...virtualWindowIndices(9, 10)].sort((a, b) => a - b), [8, 9]);
  assert.deepEqual([...virtualWindowIndices(4, 10, true)], [4]);
  assert.equal(virtualWindowIndices(0, 0).size, 0);

  assert.equal(progressRatio(150, { left: 0, width: 300 }), 0.5);
  assert.equal(progressRatio(-10, { left: 0, width: 300 }), 0);
  assert.equal(progressRatio(500, { left: 0, width: 300 }), 1);
  assert.equal(progressRatio(10, null), 0);

  const now = 1_800_000_000_000;
  const cache = buildTrendCache([rawServer, { ...rawServer, slug: 'x' }], 42, now);
  assert.equal(cache.items.length, 2);
  assert.equal(cache.total, 42);
  const parsed = parseTrendCache(JSON.stringify(cache), now + 1000);
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.total, 42);
  assert.equal(parseTrendCache(cache, now + CACHE_TTL_MS + 1), null);
  assert.equal(parseTrendCache('bad', now), null);
  assert.equal(CACHE_STORAGE_KEY, 'rustdroid.trends.cache');

  const ev = buildTelemetryEvent('impression', { slug: 'a', position: 1 });
  assert.equal(ev.name, 'impression');
  assert.equal(ev.slug, 'a');
  assert.equal(buildTelemetryEvent('', {}), null);
  const queue = Array.from({ length: 57 }, (_, i) => buildTelemetryEvent('watch', { i }));
  assert.equal(takeEventBatch(queue, 50).length, 50);
  assert.equal(queue.length, 7);
  assert.equal(EVENT_BATCH_FLUSH, 5);
  assert.equal(POLL_BASE_MS, 6000);
  assert.equal(POLL_MIN_MS, 5000);

  const server = normalizeTrendingResponse({
    items: [{ ...rawServer, version: '26.3', online: true, players: 142, maxPlayers: 200, reason: 'Trending in EU', reasonCode: 'trending_eu', verified: true }],
    total: 1,
  }).items[0];
  assert.equal(server.version, '26.3');
  assert.equal(server.online, true);
  assert.equal(onlineLabel(server), '142/200');
  assert.equal(onlineLabel({}), '—');
  assert.equal(server.reason, 'Trending in EU');
  assert.equal(server.reasonCode, 'TRENDING_EU');
  assert.equal(server.verified, true);

  const screen = readFileSync(new URL('./TrendsScreen.jsx', import.meta.url), 'utf8');
  assert.match(screen, /window\.__trendsPerf/);
  assert.match(screen, /className="trend-spacer"/);
  assert.match(screen, /className="trend-progress"/);
  assert.match(screen, /className="trend-skeleton-veil"/);
  assert.match(screen, /tr\('sound\.mutedHint'\)/);
  const css2 = readFileSync(new URL('./trends.css', import.meta.url), 'utf8');
  assert.match(css2, /\.trend-spacer\s*\{[^}]*height:\s*100svh/s);
  assert.match(css2, /\.trend-like-burst\s*\{/);
  assert.match(css2, /@media \(min-width: 600px\)/);
  assert.match(css2, /trend-sort__btn::after/);
  assert.match(css2, /trend-sheet-spring/);
});

test('normalizeThread keeps all 62 media threads and media contain/backdrop CSS is present', () => {
  const threads = Array.from({ length: 62 }, (_, i) => ({
    id: `l${i}`,
    source: 'telegram',
    url: `https://t.me/lunacy_smp/${i + 1}`,
    videoUrl: i % 2 === 0 ? `/media/tg/lunacy_smp/${i + 1}` : '',
    posterUrl: `/media/tg/lunacy_smp/${i + 1}/poster`,
    mediaType: i % 2 === 0 ? 'video' : 'photo',
    title: `Lunacy ${i + 1}`,
    author: '@lunacy_smp',
  }));
  const server = normalizeTrendingResponse({
    items: [
      {
        id: 1,
        slug: 'whitelist-lunacy',
        name: 'Lunacy SMP',
        kind: 'WHITELIST',
        genres: ['PRIVATE'],
        discordInvite: 'https://discord.gg/lunacy',
        threads,
      },
    ],
    total: 1,
  }).items[0];
  assert.equal(server.threads.length, 62);
  assert.equal(server.threads[61].id, 'l61');
  assert.equal(server.threads[61].mediaType, 'photo');
  const mediaThreads = prioritizedThreads(server);
  assert.equal(mediaThreads.length, 62);
  assert.equal(mediaThreads[61].title, 'Lunacy 62');
  // Pager cursor wraps across all 62 threads.
  assert.equal((61 + 1) % mediaThreads.length, 0);
  assert.equal((0 - 1 + mediaThreads.length) % mediaThreads.length, 61);

  const css = readFileSync(new URL('./trends.css', import.meta.url), 'utf8');
  assert.match(css, /\.trend-media-backdrop\s*\{[^}]*filter:\s*none/s);
  assert.doesNotMatch(css, /filter:\s*blur\(28px\)/);
  assert.match(css, /\.trend-native-media\s*\{[^}]*object-fit:\s*contain/s);
  assert.match(css, /\.trend-poster__img\s*\{[^}]*object-fit:\s*contain/s);
  assert.match(css, /\.trend-frame--youtube,\s*\n\.trend-frame--telegram\s*\{[^}]*height:\s*56\.25vw/s);
  assert.match(css, /\.trend-frame--tiktok\s*\{[^}]*height:\s*100svh/s);
  const screen = readFileSync(new URL('./TrendsScreen.jsx', import.meta.url), 'utf8');
  assert.match(screen, /className="trend-media-backdrop"/);
  assert.match(screen, /backdropStyle/);
});

test('telegram native media: video/photo URLs resolve against API base, unsafe dropped, fallback chain', () => {
  assert.equal(resolveApiAssetUrl('/media/tg/lunacy_smp/45', 'http://127.0.0.1:8791'), 'http://127.0.0.1:8791/media/tg/lunacy_smp/45');
  assert.equal(resolveApiAssetUrl('/media/tg/lunacy_smp/45/poster', ''), 'http://127.0.0.1:8790/media/tg/lunacy_smp/45/poster');
  assert.equal(resolveApiAssetUrl('https://cdn.example/v.mp4', 'http://127.0.0.1:8790'), 'https://cdn.example/v.mp4');
  assert.equal(normalizeMediaPath('//evil.example/x'), '');
  assert.equal(normalizeMediaPath('javascript:alert(1)'), '');
  assert.equal(normalizeMediaPath('/etc/passwd'), '');
  assert.equal(normalizeMediaPath('http://127.0.0.1:8790/x'), '');
  assert.equal(normalizeMediaPath('/media/a/../b'), '');
  assert.equal(resolveApiAssetUrl('javascript:alert(1)', 'http://127.0.0.1:8790'), '');

  const video = normalizeThread({
    id: 'tg-v',
    source: 'telegram',
    url: 'https://t.me/lunacy_smp/45',
    videoUrl: '/media/tg/lunacy_smp/45',
    posterUrl: '/media/tg/lunacy_smp/45/poster',
    mediaType: 'video',
    title: 'Clip',
  });
  assert.equal(video.videoUrl, '/media/tg/lunacy_smp/45');
  assert.equal(video.posterUrl, '/media/tg/lunacy_smp/45/poster');
  assert.equal(video.mediaType, 'video');
  assert.equal(telegramMediaKind(video), 'video');
  assert.equal(isEmbedThread(video), true);

  const photo = normalizeThread({
    id: 'tg-p',
    source: 'telegram',
    url: 'https://t.me/lunacy_smp/46',
    videoUrl: '',
    posterUrl: '/media/tg/lunacy_smp/46/poster',
    mediaType: 'photo',
    title: 'Photo',
  });
  assert.equal(telegramMediaKind(photo), 'photo');
  assert.equal(isEmbedThread(photo), true);

  const fallbackPhoto = normalizeThread({
    id: 'tg-p2',
    source: 'telegram',
    url: 'https://t.me/lunacy_smp/47',
    videoUrl: 'javascript:alert(1)',
    posterUrl: '/media/tg/lunacy_smp/47/poster',
  });
  assert.equal(fallbackPhoto.videoUrl, '');
  assert.equal(fallbackPhoto.mediaType, 'photo');
  assert.equal(telegramMediaKind(fallbackPhoto), 'photo');

  const legacyEmbed = normalizeThread({
    id: 'tg-e',
    source: 'telegram',
    url: 'https://t.me/lunacy_smp/48',
    embedUrl: 'https://t.me/lunacy_smp/48?embed=1&mode=tme',
  });
  assert.equal(telegramMediaKind(legacyEmbed), 'embed');
  const textOnly = normalizeThread({ id: 'tg-t', source: 'telegram', url: 'https://t.me/lunacy_smp/49', title: 'Bio' });
  assert.equal(telegramMediaKind(textOnly), 'text');
  assert.equal(isEmbedThread(textOnly), false);

  const mixed = normalizeTrendingResponse({
    items: [
      {
        id: 3,
        slug: 'mixed',
        name: 'Mixed',
        threads: [
          { id: 'tg-text', source: 'telegram', url: 'https://t.me/a/1', title: 'Bio' },
          { id: 'tg-video', source: 'telegram', url: 'https://t.me/a/2', videoUrl: '/media/tg/a/2', posterUrl: '/media/tg/a/2/poster', mediaType: 'video', title: 'Vid' },
        ],
      },
    ],
    total: 1,
  }).items[0];
  assert.deepEqual(prioritizedThreads(mixed).map((t) => t.id), ['tg-video']);
});

test('server comments count fallback chain and legacy fallback classification', () => {
  const server = normalizeTrendingResponse({
    items: [{ ...rawServer, serverCommentsCount: 7, commentsCount: 5, commentsTotal: 9 }],
    total: 1,
  }).items[0];
  assert.equal(server.serverCommentsCount, 7);
  assert.equal(server.commentsCount, 5);
  assert.equal(server.commentsTotal, 9);
  assert.equal(serverCommentCount(server, server.threads[0]), 7);
  const aggregateOnly = normalizeTrendingResponse({ items: [{ ...rawServer, commentsCount: 4 }], total: 1 }).items[0];
  assert.equal(serverCommentCount(aggregateOnly, aggregateOnly.threads[0]), 4);
  const threadOnly = normalizeTrendingResponse({ items: [rawServer], total: 1 }).items[0];
  assert.equal(threadOnly.serverCommentsCount, null);
  assert.equal(threadOnly.commentsCount, null);
  assert.equal(serverCommentCount(threadOnly, threadOnly.threads[0]), 2);
  assert.equal(serverCommentCount({}, null), 0);
  assert.equal(isCommentsFallbackCode('E_HTTP_404'), true);
  assert.equal(isCommentsFallbackCode('E_API'), true);
  assert.equal(isCommentsFallbackCode('E_HTTP_429'), false);
  assert.equal(isCommentsFallbackCode('E_NETWORK'), false);
});

test('v45 YouTube sign-in banner watchdog: waiting/playing/error/other sources', () => {
  assert.equal(YOUTUBE_SIGNIN_MS >= 7000 && YOUTUBE_SIGNIN_MS <= 8000, true);
  assert.equal(isYoutubeSigninBanner({ source: 'youtube', playing: false, phase: 'ready', waitedMs: 1000 }), false);
  assert.equal(isYoutubeSigninBanner({ source: 'youtube', playing: false, phase: 'ready', waitedMs: YOUTUBE_SIGNIN_MS }), true);
  assert.equal(isYoutubeSigninBanner({ source: 'youtube', playing: true, phase: 'ready', waitedMs: 9000 }), false);
  assert.equal(isYoutubeSigninBanner({ source: 'youtube', playing: false, phase: 'error', waitedMs: 0 }), true);
  assert.equal(isYoutubeSigninBanner({ source: 'tiktok', playing: false, phase: 'error', waitedMs: 9000 }), false);
  assert.equal(isYoutubeSigninBanner({ source: 'telegram', playing: false, phase: 'error', waitedMs: 9000 }), false);
  const yt = normalizeThread({ source: 'youtube', videoId: 'abcdefgh', url: 'https://www.youtube.com/watch?v=abcdefgh' });
  assert.equal(isAllowedExternalUrl(yt.url), true);
  assert.equal(yt.url, 'https://www.youtube.com/watch?v=abcdefgh');
  const css = readFileSync(new URL('./trends.css', import.meta.url), 'utf8');
  assert.match(css, /\.trend-yt-banner\s*\{[^}]*pointer-events:\s*none/s);
  assert.match(css, /\.trend-yt-banner__btn\s*\{[^}]*min-height:\s*48px/s);
  const screen = readFileSync(new URL('./TrendsScreen.jsx', import.meta.url), 'utf8');
  assert.match(screen, /tr\('video\.signInRequired'\)/);
  assert.match(screen, /tr\('video\.signInHint'\)/);
  assert.match(screen, /setYtPlaybackLive\(true\)/);
});

test('description body: social threads expose full excerpt/title, video is source-side', () => {
  const tg = normalizeThread({
    source: 'telegram',
    title: 'Weekly update',
    excerpt: '  Full   post body  ',
    url: 'https://t.me/chan/1',
  });
  assert.equal(threadDescription(tg), 'Full post body');
  const rd = normalizeThread({ source: 'reddit', title: 'Recruiting builders', url: 'https://www.reddit.com/r/x/' });
  assert.equal(threadDescription(rd), 'Recruiting builders');
  const dv = normalizeThread({ source: '2ch', title: 'Anon thread', excerpt: 'Текст поста', url: 'https://2ch.hk/b/res/1.html' });
  assert.equal(threadDescription(dv), 'Текст поста');
  const yt = normalizeThread({ source: 'youtube', videoId: 'abcdefgh', title: 'Video', excerpt: '' });
  assert.equal(threadDescription(yt), '');
  assert.equal(threadDescription(null), '');
});

test('external URL allowlist: youtube/tiktok/t.me/reddit/2ch only over https', () => {
  assert.equal(isAllowedExternalUrl('https://www.youtube.com/watch?v=QC1pzw0Yt8s'), true);
  assert.equal(isAllowedExternalUrl('https://youtu.be/QC1pzw0Yt8s'), true);
  assert.equal(isAllowedExternalUrl('https://www.tiktok.com/@a/video/1'), true);
  assert.equal(isAllowedExternalUrl('https://t.me/chan/5'), true);
  assert.equal(isAllowedExternalUrl('https://www.reddit.com/r/x/comments/1/'), true);
  assert.equal(isAllowedExternalUrl('https://2ch.hk/b/res/1.html'), true);
  assert.equal(isAllowedExternalUrl('https://youtube.com.evil.example/watch'), false);
  assert.equal(isAllowedExternalUrl('http://www.youtube.com/watch?v=x'), false);
  assert.equal(isAllowedExternalUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedExternalUrl('https://evil.example/'), false);
  assert.equal(isAllowedExternalUrl(''), false);
});

test('invalid payload returns null; empty items list is a valid empty page', () => {
  assert.equal(normalizeTrendingResponse(null), null);
  assert.equal(normalizeTrendingResponse('nope'), null);
  assert.equal(normalizeTrendingResponse({ nope: true }), null);
  const empty = normalizeTrendingResponse({ items: [], total: 0, limit: 30, offset: 0 });
  assert.deepEqual(empty.items, []);
  assert.equal(empty.total, 0);
});

test('parses resolving queue and plans/stops the soft poll', () => {
  const page = normalizeTrendingResponse({ items: [rawServer], total: 42, limit: 30, offset: 0, resolving: 7 });
  assert.equal(page.resolving, 7);
  assert.equal(page.total, 42);
  assert.equal(normalizeTrendingResponse({ items: [] }).resolving, 0);
  assert.equal(normalizeTrendingResponse({ items: [], resolving: -3 }).resolving, 0);

  assert.deepEqual(planTrendsPoll({ resolving: 3 }), { poll: true, delayMs: POLL_BASE_MS });
  assert.equal(planTrendsPoll({ resolving: 3 }).delayMs >= 2000, true);
  assert.equal(planTrendsPoll({ resolving: 3, errorCount: 1 }).delayMs, POLL_BASE_MS + 400);
  assert.deepEqual(planTrendsPoll({ resolving: 0 }), { poll: false, delayMs: 0 });
  assert.deepEqual(planTrendsPoll({ resolving: 3, errorCount: 3 }), { poll: false, delayMs: 0 });
  assert.deepEqual(planTrendsPoll({ resolving: 3, hidden: true }), { poll: false, delayMs: 0 });
  assert.deepEqual(planTrendsPoll({ resolving: 3, lifecycle: false }), { poll: false, delayMs: 0 });
  assert.deepEqual(planTrendsPoll({ resolving: 3, demo: true }), { poll: false, delayMs: 0 });
  assert.deepEqual(planTrendsPoll({ resolving: 3, loading: true }), { poll: false, delayMs: 0 });
});

test('pagination survives live head inserts, duplicate windows and >200 items', () => {
  const make = (id, prefix = 's') => ({
    id,
    slug: `${prefix}-${id}`,
    name: `${prefix} ${id}`,
    address: `${prefix}${id}.example`,
    threads: [],
  });
  const makePage = (start, count, prefix, total, offset) =>
    normalizeTrendingResponse({
      items: Array.from({ length: count }, (_, i) => make(start + i, prefix)),
      total,
      limit: count,
      offset,
    });
  // >200 items must not be truncated by normalizeTrendingResponse.
  const big = normalizeTrendingResponse({
    items: Array.from({ length: 260 }, (_, i) => make(i)),
    total: 260,
    limit: 260,
    offset: 0,
  });
  assert.equal(big.items.length, 260);

  // Server has 120 old items; client loads first 30.
  const oldAll = Array.from({ length: 120 }, (_, i) => make(i));
  const first = makePage(0, 30, 's', 120, 0);
  let items = mergeTrendsPage([], first).items;
  let total = 120;
  let offset = 30;
  let hasMore = items.length < total;
  assert.equal(hasMore, true);

  // Poll adds 10 new items at the head while old 120 stay; total becomes 130.
  const newAll = Array.from({ length: 10 }, (_, i) => make(1000 + i, 'new'));
  const polled = mergeResolvedPage(items, { items: newAll, total: 130 });
  items = polled.items;
  total = polled.total;
  hasMore = items.length < total;
  assert.equal(items.length, 40);
  assert.equal(hasMore, true);

  const serverAll = [...newAll, ...oldAll];
  let requests = 0;
  let duplicateRetries = 0;
  while (hasMore && requests < 12) {
    // Simulate a server window shifted by the 10 new head items.
    const window = serverAll.slice(offset, offset + 30).map((item, i) => {
      // normalizeTrendingResponse expects raw objects; ids/slugs survive.
      return { ...item };
    });
    const page = normalizeTrendingResponse({
      items: window,
      total,
      limit: 30,
      offset,
    });
    // First attempt deliberately returns a duplicate window once.
    if (requests === 0) {
      const dupPage = normalizeTrendingResponse({
        items: items.slice(0, 30),
        total,
        limit: 30,
        offset,
      });
      const dupMerged = mergeTrendsPage(items, dupPage);
      assert.equal(dupMerged.added, 0);
      assert.equal(dupMerged.hasMore, true);
      assert.equal(dupMerged.items.length, items.length);
      duplicateRetries += 1;
    }
    const merged = mergeTrendsPage(items, page);
    items = merged.items;
    total = merged.total;
    hasMore = merged.hasMore;
    offset += 30;
    requests += 1;
  }
  assert.equal(hasMore, false);
  assert.equal(items.length, 130);
  assert.equal(new Set(items.map((item) => item.slug)).size, 130);
  assert.equal(duplicateRetries, 1);
  assert.equal(items.some((item) => item.slug === 'new-1000'), true);
  assert.equal(items.some((item) => item.slug === 's-119'), true);
});

test('soft refresh merge keeps loaded tail and lets caller keep active id', () => {
  const make = (slug) => ({ slug, id: slug, name: slug, address: `${slug}.example`, threads: [] });
  const existing = [make('a'), make('b'), make('c')];
  const incoming = [make('new'), make('a'), make('b')];
  const merged = mergeResolvedPage(existing, { items: incoming, total: 5 });
  assert.deepEqual(merged.items.map((i) => i.slug), ['new', 'a', 'b', 'c']);
  assert.equal(merged.total, 5);
  const activeSlug = 'b';
  assert.equal(resolveActiveIndex(merged.items, activeSlug, 1), 2);
  const gone = mergeResolvedPage(existing, { items: [make('x')], total: 1 });
  assert.equal(gone.items.map((i) => i.slug).join(','), 'x,a,b,c');
  // If the active server vanished entirely, stay on the nearest valid index.
  assert.equal(resolveActiveIndex([make('x')], activeSlug, 2), 0);
  assert.equal(resolveActiveIndex([make('x'), make('y'), make('z')], activeSlug, 2), 2);
});

test('pagination merges pages, dedupes slugs and stops at total', () => {
  const p1 = normalizeTrendingResponse({ items: [rawServer], total: 2, limit: 1, offset: 0 });
  const second = { ...rawServer, id: 2, slug: 'therapie-cz', name: 'Therapie.cz' };
  const p2 = normalizeTrendingResponse({ items: [rawServer, second], total: 2, limit: 1, offset: 1 });
  const merged = mergeTrendsPage(p1.items, p2);
  assert.equal(merged.items.length, 2);
  assert.equal(merged.items[1].slug, 'therapie-cz');
  assert.equal(merged.hasMore, false);
  const more = mergeTrendsPage(p1.items, {
    ...p2,
    items: normalizeTrendingResponse({ items: [second], total: 5 }).items,
    total: 5,
  });
  assert.equal(more.hasMore, true);
});

test('SAVE is idempotent and works against the launcher payload', () => {
  const server = normalizeTrendingResponse({ items: [rawServer], total: 1 }).items[0];
  const first = addTrendToSaved(null, server);
  assert.equal(first.ok, true);
  assert.equal(first.saved.length, 1);
  assert.equal(first.saved[0].address, 'play.fenixcraft.cz:25565');
  assert.equal(savedKey(server.address), 'play.fenixcraft.cz:25565');
  assert.equal(savedAddressSet(first.payload).has('play.fenixcraft.cz:25565'), true);
  const second = addTrendToSaved(first.payload, server);
  assert.equal(second.ok, false);
  assert.equal(second.code, 'E_DUPLICATE');
  assert.equal(second.saved.length, 1);
  const invalid = addTrendToSaved(first.payload, { name: 'BAD', address: 'bad add ress' });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'E_INVALID_ADDRESS');
});

test('INFO/join data: primary thread and join payload normalize address', () => {
  const server = normalizeTrendingResponse({ items: [rawServer], total: 1 }).items[0];
  assert.equal(primaryThread(server).videoId, 'QC1pzw0Yt8s');
  assert.equal(primaryThread({ ...server, threads: [] }), null);
  assert.deepEqual(buildJoinPayload(server), {
    name: 'FenixCraft.cz 1.21.11 - 26.3',
    address: 'play.fenixcraft.cz:25565',
  });
  assert.equal(buildJoinPayload({ name: 'x', address: '' }), null);
});

test('region: AUTO detection from locale/timezone + cycle + storage key', () => {
  assert.equal(detectRegion({ language: 'ru-RU', timeZone: 'Europe/Moscow' }), 'RU');
  assert.equal(detectRegion({ language: 'en-US', timeZone: 'America/New_York' }), 'US');
  assert.equal(detectRegion({ language: 'de-DE', timeZone: 'Europe/Berlin' }), 'EU');
  assert.equal(detectRegion({ language: 'ja-JP', timeZone: 'Asia/Tokyo' }), 'ASIA');
  assert.equal(detectRegion({ language: 'pt-BR', timeZone: 'America/Sao_Paulo' }), 'GLOBAL');
  assert.equal(resolveRegion('AUTO', { language: 'ru-RU', timeZone: 'Europe/Moscow' }), 'RU');
  assert.equal(resolveRegion('US', { language: 'ru-RU', timeZone: 'Europe/Moscow' }), 'US');
  assert.equal(nextRegion('AUTO'), 'EU');
  assert.equal(nextRegion('EU'), 'US');
  assert.equal(nextRegion('US'), 'ASIA');
  assert.equal(nextRegion('ASIA'), 'RU');
  assert.equal(nextRegion('RU'), 'GLOBAL');
  assert.equal(nextRegion('GLOBAL'), 'AUTO');
  assert.equal(REGION_STORAGE_KEY, 'rustdroid.trends.region');
});

test('clientId is a persisted uuid in rustdroid.trends.client', () => {
  const storage = memoryStorage();
  const first = ensureClientId(storage);
  assert.equal(isValidClientId(first), true);
  assert.equal(storage.getItem(CLIENT_ID_STORAGE_KEY), first);
  assert.equal(ensureClientId(storage), first);
  storage.setItem(CLIENT_ID_STORAGE_KEY, 'not-a-uuid');
  const regenerated = ensureClientId(storage);
  assert.equal(isValidClientId(regenerated), true);
  assert.notEqual(regenerated, 'not-a-uuid');
  assert.equal(isValidClientId(ensureClientId(null)), true);
});

test('like toggle is optimistic and can roll back to the original state', () => {
  const server = normalizeTrendingResponse({ items: [rawServer], total: 1 }).items[0];
  const thread = server.threads[0];
  const liked = applyLikeOptimistic(thread, undefined);
  assert.equal(liked.liked, true);
  assert.equal(liked.likes, 6);
  const updated = updateServerThread(server, thread.id, () => liked);
  assert.equal(updated.threads[0].liked, true);
  // Server error: revert both liked and counter.
  const rolledBack = { ...liked, liked: thread.liked, likes: thread.likes };
  const reverted = updateServerThread(updated, thread.id, () => rolledBack);
  assert.equal(reverted.threads[0].liked, false);
  assert.equal(reverted.threads[0].likes, 5);
  // Authoritative server result overrides the optimistic guess.
  const synced = applyLikeResult(liked, { liked: true, likes: 41 });
  assert.equal(synced.likes, 41);
  assert.equal(synced.liked, true);
  const unliked = applyLikeOptimistic({ ...thread, liked: true, likes: 1 }, false);
  assert.equal(unliked.likes, 0);
  assert.equal(unliked.liked, false);
});

test('comments: payload validation, normalization and append', () => {
  const built = buildCommentPayload('11111111-1111-4111-8111-111111111111', '  hello   world ', 'guest');
  assert.equal(built.ok, true);
  assert.equal(built.payload.text, 'hello world');
  assert.equal(built.payload.author, 'guest');
  assert.equal(buildCommentPayload('', '', 'guest').ok, false);
  assert.equal(buildCommentPayload('', 'x'.repeat(COMMENT_MAX + 1), 'guest').code, 'E_TOO_LONG');
  const normalized = normalizeCommentsResponse({
    comments: [{ id: 'c1', author: 'guest', text: 'first', createdAt: '2026-01-01T00:00:00Z' }],
    count: 1,
  });
  assert.equal(normalized.count, 1);
  const appended = appendComment(
    normalized.comments,
    { id: 'c2', author: 'guest', text: 'second', createdAt: '2026-01-01T00:01:00Z' },
    2,
  );
  assert.equal(appended.comments.length, 2);
  assert.equal(appended.count, 2);
  const duped = appendComment(appended.comments, { ...appended.comments[1] }, 2);
  assert.equal(duped.comments.length, 2);
});

test('sort switch: mock feed reorders and keeps OFFLINE DEMO multi-source', () => {
  const forYou = mockTrendingPage({ limit: 30, offset: 0, sort: 'for_you' });
  const trending = mockTrendingPage({ limit: 30, offset: 0, sort: 'trending' });
  const fresh = mockTrendingPage({ limit: 30, offset: 0, sort: 'new' });
  assert.equal(forYou.demo, true);
  assert.equal(forYou.attribution, 'OFFLINE DEMO // SAMPLE DATA');
  assert.equal(forYou.items.length, 5);
  assert.deepEqual(trending.items.map((item) => item.votes), [4200, 3100, 1800, 1200, 940]);
  assert.deepEqual(fresh.items.map((item) => item.slug), [...forYou.items].reverse().map((item) => item.slug));
  const sources = new Set(forYou.items.flatMap((item) => item.threads.map((thread) => thread.source)));
  for (const source of ['youtube', 'tiktok', 'telegram', 'reddit', '2ch']) {
    assert.equal(sources.has(source), true, `missing demo source ${source}`);
  }
  assert.equal(forYou.items.some((item) => item.threads.length > 1), true);
  assert.equal(MOCK_TRENDING.items.every((item) => item.demo === true), true);
  const next = mockTrendingPage({ limit: 30, offset: 30 });
  assert.deepEqual(next.items, []);
});
