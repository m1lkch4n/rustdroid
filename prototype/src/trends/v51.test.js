import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SEARCH_HISTORY_MAX,
  SEARCH_RECENT_MAX,
  TREND_COLLECTIONS,
  TREND_FILTER_GENRES,
  TREND_LANGUAGES,
  TREND_VERSIONS,
  activeFilterCount,
  buildTelemetryEvent,
  buildTrendingQuery,
  buildTrendingUrl,
  normalizeSearchQuery,
  normalizeTag,
  normalizeTrendingResponse,
  parseSearchHistory,
  parseSearchRecent,
  pushSearchHistory,
  pushSearchRecent,
  safeCollection,
  safeGenre,
  safeLang,
  safeVersion,
} from './model.js';
import { deleteProfileData, fetchTrendingPage } from './api.js';

const CLIENT = '11111111-1111-4111-8111-111111111111';

function mockFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return handler(String(url), options);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}
const jsonResponse = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('v51 filters: 12 genres, version/online/lang/tag/collection query params + count + legacy genre', () => {
  assert.equal(TREND_FILTER_GENRES.length, 12);
  assert.deepEqual([...TREND_FILTER_GENRES].slice(0, 3), ['ALL', 'SMP', 'SURVIVAL']);
  assert.ok(TREND_FILTER_GENRES.includes('ROLEPLAY'));
  assert.equal(safeGenre('PRIVATE'), 'PRIVATE'); // old stored values stay valid
  assert.equal(safeGenre('tech'), 'TECH');
  assert.equal(safeVersion('26.4'), '26.4');
  assert.equal(safeVersion('1.0'), 'ANY');
  assert.equal(safeLang('en'), 'EN');
  assert.equal(safeLang('de'), 'ANY');
  assert.equal(safeCollection('friends'), 'friends');
  assert.equal(safeCollection('bad'), '');
  assert.equal(normalizeTag('  #SkyBlock  '), 'skyblock');
  assert.equal(normalizeTag('x'.repeat(40)).length, 24);
  assert.deepEqual(
    TREND_COLLECTIONS.map((c) => c.id),
    ['new', 'friends', 'vanilla'],
  );
  assert.deepEqual([...TREND_VERSIONS], ['ANY', '26.3', '26.4']);
  assert.deepEqual([...TREND_LANGUAGES], ['ANY', 'RU', 'EN']);

  const qs = buildTrendingQuery({
    limit: 30,
    offset: 0,
    sort: 'new',
    region: 'EU',
    genre: 'PVP',
    version: '26.3',
    online: true,
    lang: 'RU',
    tag: 'skyblock',
    collection: 'friends',
    seed: 's1',
    clientId: CLIENT,
  });
  const params = new URLSearchParams(qs);
  assert.equal(params.get('version'), '26.3');
  assert.equal(params.get('online'), '1');
  assert.equal(params.get('lang'), 'ru');
  assert.equal(params.get('tag'), 'skyblock');
  assert.equal(params.get('collection'), 'friends');
  assert.equal(params.get('genre'), 'PVP');
  const plain = new URLSearchParams(buildTrendingQuery({ limit: 30, offset: 0 }));
  for (const key of ['version', 'online', 'lang', 'tag', 'collection']) assert.equal(plain.get(key), null);
  assert.match(buildTrendingUrl('http://127.0.0.1:8790', { collection: 'vanilla', online: true }), /collection=vanilla/);
  assert.equal(activeFilterCount({}), 0);
  assert.equal(
    activeFilterCount({ genre: 'SMP', regionPref: 'EU', whitelistOnly: true, version: '26.4', onlineOnly: true, lang: 'EN', tag: 'pvp', collection: 'new' }),
    8,
  );
});

test('v51 search helpers: empty/special/emoji safe, history/recent limits, suggestedQuery', () => {
  assert.equal(normalizeSearchQuery('   '), '');
  assert.equal(normalizeSearchQuery('x'.repeat(80)).length, 48);
  assert.equal(normalizeSearchQuery('\u0000\n  lunacy\t'), 'lunacy');
  const emoji = normalizeSearchQuery('🔥 <b>lunacy</b>');
  assert.equal(emoji, '🔥 <b>lunacy</b>');
  assert.equal(normalizeSearchQuery('😀😀'), '😀😀');

  let history = [];
  for (let i = 0; i < 12; i += 1) history = pushSearchHistory(history, `query ${i}`);
  assert.equal(history.length, SEARCH_HISTORY_MAX);
  assert.equal(history[0], 'query 11');
  history = pushSearchHistory(history, 'QUERY 5');
  assert.equal(history[0], 'QUERY 5');
  assert.equal(history.filter((q) => q.toLowerCase() === 'query 5').length, 1);
  assert.deepEqual(parseSearchHistory('bad'), []);
  assert.deepEqual(parseSearchHistory(JSON.stringify(history)), history);
  // blank/short queries never enter history
  assert.deepEqual(pushSearchHistory(history, ' '), history);
  assert.equal(parseSearchHistory(JSON.stringify(['a', 'ok query', 'ok query', '  ok query  '])).length, 1);

  let recent = [];
  for (let i = 0; i < 8; i += 1) recent = pushSearchRecent(recent, { slug: `s${i}`, name: `Server ${i}`, query: `q${i}` });
  assert.equal(recent.length, SEARCH_RECENT_MAX);
  assert.equal(recent[0].slug, 's7');
  recent = pushSearchRecent(recent, { slug: 's3', name: 'Server 3', query: 'q3' });
  assert.equal(recent[0].slug, 's3');
  assert.equal(recent.filter((r) => r.slug === 's3').length, 1);
  assert.deepEqual(parseSearchRecent('nope'), []);

  const page = normalizeTrendingResponse({
    items: [],
    total: 0,
    query: 'lunaci',
    suggestedQuery: '  lunacy  ',
  });
  assert.equal(page.suggestedQuery, 'lunacy');
  const snake = normalizeTrendingResponse({ items: [], total: 0, suggested_query: 'ktyfcz' });
  assert.equal(snake.suggestedQuery, 'ktyfcz');
  assert.equal(normalizeTrendingResponse({ items: [], total: 0 }).suggestedQuery, '');
});

test('v51 api: trending forwards new query params + abort signal; deleteProfileData endpoint', async () => {
  const mock = mockFetch((url, options) => {
    if (url.includes('/v1/profile/delete')) return jsonResponse({ ok: true });
    return jsonResponse({ items: [], total: 0, suggestedQuery: 'lunacy', query: 'lunaci' });
  });
  try {
    const controller = new AbortController();
    const page = await fetchTrendingPage({
      limit: 30,
      offset: 0,
      version: '26.4',
      online: true,
      lang: 'en',
      tag: 'pvp',
      collection: 'vanilla',
      query: 'lunaci',
      clientId: CLIENT,
      signal: controller.signal,
    });
    const u = new URL(mock.calls[0].url);
    assert.equal(u.searchParams.get('version'), '26.4');
    assert.equal(u.searchParams.get('online'), '1');
    assert.equal(u.searchParams.get('lang'), 'en');
    assert.equal(u.searchParams.get('tag'), 'pvp');
    assert.equal(u.searchParams.get('collection'), 'vanilla');
    assert.ok(mock.calls[0].options.signal);
    if (typeof AbortSignal.any === 'function') {
      controller.abort();
      assert.equal(mock.calls[0].options.signal.aborted, true);
    }
    assert.equal(page.suggestedQuery, 'lunacy');

    await deleteProfileData(CLIENT);
    assert.equal(new URL(mock.calls[1].url).pathname, '/v1/profile/delete');
    assert.equal(mock.calls[1].options.method, 'POST');
    assert.deepEqual(JSON.parse(mock.calls[1].options.body), { clientId: CLIENT });
    await assert.rejects(() => deleteProfileData('not-uuid'), (e) => e.code === 'E_INVALID_ARGUMENT');
  } finally {
    mock.restore();
  }
  // Abort before request -> E_ABORTED, no fetch call
  const untouched = mockFetch(() => jsonResponse({ items: [], total: 0 }));
  try {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () => fetchTrendingPage({ limit: 30, offset: 0, clientId: CLIENT, signal: controller.signal }),
      (e) => e.code === 'E_ABORTED',
    );
    assert.equal(untouched.calls.length, 0);
  } finally {
    untouched.restore();
  }
});

test('v51 telemetry/UI wiring: search events, watch pct thresholds, player_error, history/recent panel, delete data, allowlist', () => {
  const screen = readFileSync(new URL('./TrendsScreen.jsx', import.meta.url), 'utf8');
  const backend = readFileSync(
    new URL('../../../android/app/src/main/java/dev/horizonlauncher/app/trends/TrendsBackend.kt', import.meta.url),
    'utf8',
  );
  const api = readFileSync(new URL('./api.js', import.meta.url), 'utf8');

  // search success/empty events, dedup by query+results
  assert.match(screen, /if \(merged\.items\.length\) trackEvent\('search', \{ query: searchQuery, results: merged\.items\.length \}\);/);
  assert.match(screen, /else trackEvent\('search_empty', \{ query: searchQuery, results: 0 \}\);/);
  assert.match(screen, /const emitKey = `\$\{searchQuery\.toLowerCase\(\)\}\|\$\{merged\.items\.length\}`;/);
  assert.match(screen, /if \(searchEmitRef\.current !== emitKey\)/);
  // search history/recent persisted and shown when query empty
  assert.match(screen, /writeStorage\(SEARCH_HISTORY_STORAGE_KEY, JSON\.stringify\(nextHistory\)\)/);
  assert.match(screen, /writeStorage\(SEARCH_RECENT_STORAGE_KEY, JSON\.stringify\(nextRecent\)\)/);
  assert.match(screen, /!searchActive \? \(/);
  assert.match(screen, /tr\('search\.clearHistory'\)/);
  assert.match(screen, /tr\('search\.didYouMean', \{ query: suggestedQuery \}\)/);
  assert.match(screen, /onClick=\{\(\) => runSearch\(suggestedQuery\)\}/);
  // debounce 300 + abort controller + ignore stale generation
  assert.match(screen, /\}, 300\);/);
  assert.match(screen, /new AbortController\(\)/);
  assert.match(screen, /const signal = abortController\?\.signal;/);
  assert.match(screen, /feedAbortRef\.current\?\.abort\(\)/);
  assert.match(screen, /if \(gen !== feedGenRef\.current \|\| signal\?\.aborted\) return \{ cycled: false \};/);
  assert.match(screen, /if \(!isSearchQueryActive\(normalized\)\) \{/);
  // filter sheet controls
  for (const key of ['filter.version', 'filter.onlineOnly', 'filter.language', 'filter.freeTag', 'filter.collections', 'filter.reset']) {
    assert.ok(screen.includes(key), `filter UI key ${key}`);
  }
  assert.match(screen, /TREND_FILTER_GENRES\.map/);
  assert.match(screen, /TREND_COLLECTIONS\.map/);
  // watch thresholds 25/50/75/100 once per card + reset
  for (const pct of [25, 50, 75, 100]) assert.ok(screen.includes(`pct: ${pct}`));
  assert.match(screen, /pctSentRef\.current = new Set\(\);/);
  assert.match(screen, /onEvent\?\.\('watch', \{[\s\S]*?pct: step\.pct/);
  // player_error dedup + sources
  assert.match(screen, /onEvent\?\.\('player_error', \{/);
  assert.match(screen, /playerErrorsRef\.current\.has\(safeCode\)/);
  assert.match(screen, /emitPlayerError\(result\.code \?\? 'youtube_error'\)/);
  assert.match(screen, /emitPlayerError\(videoRef\.current\?\.error\?\.code \?\? 'native_error'\)/);
  assert.match(screen, /emitPlayerError\('photo_error'\)/);
  assert.match(screen, /emitPlayerError\('timeout'\)/);
  // delete data: two-step confirm + API + local cleanup + new clientId
  assert.match(screen, /tr\('info\.deleteMyData'\)/);
  assert.match(screen, /tr\('info\.confirmDelete'\)/);
  assert.match(screen, /await deleteProfileData\(clientId\)/);
  assert.match(screen, /window\.localStorage\.removeItem\(CLIENT_ID_STORAGE_KEY\)/);
  assert.match(screen, /const nextClientId = ensureClientId/);
  assert.match(screen, /tr\('notif\.dataDeleted'\)/);
  assert.match(api, /export async function deleteProfileData\(clientId\)/);
  assert.match(backend, /"\/v1\/profile\/delete"/);
  // telemetry eventId from v48 retained for new event types
  const ev = buildTelemetryEvent('search', { query: 'lunacy', results: 3 });
  assert.equal(ev.name, 'search');
  assert.ok(ev.eventId);
  const err = buildTelemetryEvent('player_error', { source: 'youtube', code: 150 });
  assert.equal(err.name, 'player_error');
});
