import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchComments,
  fetchServerComments,
  fetchTrendingPage,
  postComment,
  postEvents,
  postServerComment,
  postNotInterested,
  postSeen,
  resetProfile,
  reportThread,
  requestLike,
  requestOpenExternal,
} from './api.js';

const CLIENT = '11111111-1111-4111-8111-111111111111';

function mockFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return handler(String(url), options);
  };
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

test('fetchTrendingPage sends sort/region/clientId query params', async () => {
  const mock = mockFetch(() =>
    jsonResponse({ items: [], total: 0, limit: 30, offset: 0 }),
  );
  try {
    const page = await fetchTrendingPage({
      limit: 30,
      offset: 0,
      sort: 'trending',
      region: 'RU',
      clientId: CLIENT,
    });
    assert.equal(page.items.length, 0);
    const url = new URL(mock.calls[0].url);
    assert.equal(url.pathname, '/v1/trending');
    assert.equal(url.searchParams.get('sort'), 'trending');
    assert.equal(url.searchParams.get('region'), 'RU');
    assert.equal(url.searchParams.get('clientId'), CLIENT);
  } finally {
    mock.restore();
  }
});

test('requestLike POSTs like toggle with nonce and surfaces HTTP errors for rollback', async () => {
  const mock = mockFetch((url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(options.method, 'POST');
    if (url.endsWith('/v1/nonce')) {
      assert.deepEqual(body, { clientId: CLIENT, purpose: 'like' });
      return jsonResponse({ nonce: 'nonce-like-0001', purpose: 'like', expiresAt: 999, ttlSec: 600 });
    }
    assert.equal(body.clientId, CLIENT);
    assert.equal(body.like, true);
    assert.equal(body.nonce, 'nonce-like-0001');
    return jsonResponse({ ok: true, likes: 7, liked: true });
  });
  try {
    const result = await requestLike('tt-1', CLIENT, true);
    assert.deepEqual(result, { ok: true, likes: 7, liked: true });
    assert.match(mock.calls[0].url, /\/v1\/nonce$/);
    assert.match(mock.calls[1].url, /\/v1\/threads\/tt-1\/like$/);
  } finally {
    mock.restore();
  }

  const failing = mockFetch((url) => {
    if (url.endsWith('/v1/nonce')) return jsonResponse({ nonce: 'nonce-like-0002' });
    return jsonResponse({ error: 'E_FAIL' }, 501);
  });
  try {
    await assert.rejects(() => requestLike('tt-1', CLIENT, true), (error) => {
      assert.equal(error.code, 'E_HTTP_501');
      return true;
    });
    assert.equal(failing.calls.length, 2);
  } finally {
    failing.restore();
  }
});

test('fetchTrendingPage sends query search parameter when provided', async () => {
  const mock = mockFetch(() =>
    jsonResponse({ items: [], total: 0, limit: 30, offset: 0, query: 'lunacy', seenExhausted: false }),
  );
  try {
    const page = await fetchTrendingPage({
      limit: 30,
      offset: 0,
      seed: 's1',
      query: 'lunacy',
      clientId: CLIENT,
    });
    const u = new URL(mock.calls[0].url);
    assert.equal(u.searchParams.get('query'), 'lunacy');
    assert.equal(u.searchParams.get('excludeSeen'), null);
    assert.equal(page.query, 'lunacy');
  } finally {
    mock.restore();
  }
});

test('comments GET/POST and report POST follow the contract', async () => {
  const mock = mockFetch((url, options) => {
    if (url.endsWith('/v1/nonce')) return jsonResponse({ nonce: 'nonce-comment-0001' });
    if (url.includes('/comments') && options.method === 'POST') {
      const body = JSON.parse(options.body);
      assert.equal(body.text, 'nice base');
      assert.equal(body.author, 'guest');
      assert.equal(body.clientId, CLIENT);
      assert.equal(body.nonce, 'nonce-comment-0001');
      return jsonResponse({
        ok: true,
        comment: { id: 'c-9', author: 'guest', text: 'nice base', createdAt: '2026-12-22T00:00:00Z' },
        count: 3,
      });
    }
    if (url.includes('/comments')) {
      return jsonResponse({
        comments: [{ id: 'c-1', author: 'guest', text: 'first', createdAt: '2026-12-22T00:00:00Z' }],
        count: 1,
      });
    }
    if (url.includes('/report')) {
      assert.equal(options.method, 'POST');
      return jsonResponse({ ok: true });
    }
    return jsonResponse({}, 404);
  });
  try {
    const list = await fetchComments('yt-1', 50);
    assert.equal(list.count, 1);
    const posted = await postComment('yt-1', CLIENT, 'nice base', 'guest');
    assert.equal(posted.comment.text, 'nice base');
    assert.equal(posted.count, 3);
    const reported = await reportThread('yt-1', CLIENT, 'user_report');
    assert.equal(reported.ok, true);
  } finally {
    mock.restore();
  }
});

test('requestOpenExternal passes a plain URL string to the native bridge', async () => {
  const calls = [];
  const previousWindow = globalThis.window;
  globalThis.window = {
    HorizonNative: {
      trends: {
        openExternal: (arg) => {
          calls.push(arg);
          return Promise.resolve({ ok: true, data: { opened: true } });
        },
      },
    },
  };
  try {
    const result = await requestOpenExternal('https://t.me/fenixcraft_cz/42');
    assert.equal(result.ok, true);
    assert.deepEqual(calls, ['https://t.me/fenixcraft_cz/42']);
    const young = await requestOpenExternal('https://www.youtube.com/watch?v=QC1pzw0Yt8s');
    assert.equal(young.ok, true);
    assert.deepEqual(calls[1], 'https://www.youtube.com/watch?v=QC1pzw0Yt8s');
    // Legacy object argument is unwrapped before reaching the bridge.
    const { trendsOpenExternal } = await import('../lib/native.js');
    await trendsOpenExternal({ url: 'https://2ch.hk/mc/res/1.html' });
    assert.equal(calls[2], 'https://2ch.hk/mc/res/1.html');
    assert.equal(typeof calls[0], 'string');
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test('fetchTrendingPage forwards seed/excludeSeen and postSeen batches items', async () => {
  const mock = mockFetch((url, options) => {
    if (url.includes('/v1/seen')) {
      assert.equal(options.method, 'POST');
      const body = JSON.parse(options.body);
      assert.equal(body.clientId, CLIENT);
      assert.deepEqual(body.items, [{ slug: 'lunacy', threadId: '45' }]);
      return jsonResponse({ ok: true, count: 1 });
    }
    return jsonResponse({ items: [], total: 0, limit: 30, offset: 0, seed: 's-1', seenExhausted: false, personalized: true });
  });
  try {
    const page = await fetchTrendingPage({
      limit: 30,
      offset: 0,
      sort: 'new',
      region: 'EU',
      genre: 'PVP',
      seed: 'seed-xyz',
      excludeSeen: true,
      clientId: CLIENT,
    });
    const u = new URL(mock.calls[0].url);
    assert.equal(u.searchParams.get('seed'), 'seed-xyz');
    assert.equal(u.searchParams.get('excludeSeen'), '1');
    assert.equal(page.seed, 's-1');
    assert.equal(page.serverSeen, true);
    const res = await postSeen(CLIENT, [{ slug: 'lunacy', threadId: '45' }]);
    assert.equal(res.ok, true);
    assert.equal(res.count, 1);
  } finally {
    mock.restore();
  }
});

test('v44 refresh=1 only sent when refresh requested', async () => {
  const mock = mockFetch(() => jsonResponse({ items: [], total: 0, refresh: true, resolving: 2, enqueued: 4 }));
  try {
    const page = await fetchTrendingPage({ limit: 30, offset: 0, seed: 's1', refresh: true, clientId: CLIENT });
    const u = new URL(mock.calls[0].url);
    assert.equal(u.searchParams.get('refresh'), '1');
    assert.equal(page.refresh, true);
    assert.equal(page.enqueued, 4);
    await fetchTrendingPage({ limit: 30, offset: 30, seed: 's1', clientId: CLIENT });
    assert.equal(new URL(mock.calls[1].url).searchParams.get('refresh'), null);
  } finally {
    mock.restore();
  }
});

test('v42 telemetry/profile endpoints: events batch, not-interested and profile reset payloads', async () => {
  const calls = [];
  const mock = mockFetch((url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    return jsonResponse({ ok: true });
  });
  try {
    const events = [{ name: 'impression', ts: 1 }, { name: 'like', ts: 2 }];
    const res = await postEvents(CLIENT, 'sess-1', events);
    assert.equal(res.ok, true);
    assert.equal(calls[0].url.endsWith('/v1/events'), true);
    assert.deepEqual(calls[0].body, { clientId: CLIENT, sessionId: 'sess-1', events });
    await postNotInterested(CLIENT, { slug: 'lunacy', id: 1 }, 'l45');
    assert.equal(calls[1].url.endsWith('/v1/not-interested'), true);
    assert.deepEqual(calls[1].body, { clientId: CLIENT, slug: 'lunacy', threadId: 'l45' });
    await resetProfile(CLIENT);
    assert.equal(calls[2].url.endsWith('/v1/profile/reset'), true);
    assert.deepEqual(calls[2].body, { clientId: CLIENT });
    const empty = await postEvents(CLIENT, 'sess-1', []);
    assert.equal(empty.skipped, true);
  } finally {
    mock.restore();
  }
});

test('haptic uses native bridge when available and is a safe no-op otherwise', async () => {
  const { haptic } = await import('../lib/native.js');
  const previousWindow = globalThis.window;
  let got = null;
  globalThis.window = { HorizonNative: { haptic: (type) => { got = type; } } };
  try {
    haptic('medium');
    assert.equal(got, 'medium');
    globalThis.window = {};
    haptic('light');
    assert.equal(got, 'medium');
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test('server comments: GET/POST /v1/servers/<slug>/comments and fallback thread endpoint', async () => {
  const calls = [];
  let nonceSeq = 0;
  const mock = mockFetch((url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    if (url.endsWith('/v1/nonce')) {
      nonceSeq += 1;
      return jsonResponse({ nonce: `nonce-srv-000${nonceSeq}`, purpose: 'comment' });
    }
    if (url.includes('/v1/servers/whitelist-lunacy/comments')) {
      if ((options.method || 'GET') === 'GET') {
        return jsonResponse({ comments: [{ id: 's1', author: 'guest', text: 'server thread', createdAt: '2026-12-22T00:00:00Z' }], count: 7 });
      }
      return jsonResponse({ ok: true, comment: { id: 's2', author: 'guest', text: 'new server comment', createdAt: '2026-12-22T00:01:00Z' }, count: 8 });
    }
    if (url.includes('/v1/servers/legacy-srv/comments')) {
      return jsonResponse({ error: 'E_NOT_FOUND' }, 404);
    }
    if (url.includes('/v1/servers/old-srv/comments')) {
      return jsonResponse({ unsupported: true });
    }
    if (url.includes('/v1/servers/busy-srv/comments')) {
      return jsonResponse({ error: 'E_RATE_LIMIT' }, 429);
    }
    if (url.includes('/v1/threads/t-legacy/comments')) {
      const body = options.body ? JSON.parse(options.body) : null;
      if (body) assert.equal(body.nonce, 'nonce-srv-0003');
      return jsonResponse({ comments: [{ id: 't1', author: 'guest', text: 'thread fallback', createdAt: '2026-12-22T00:00:00Z' }], count: 1, ...(body ? { ok: true, comment: { id: 't2', author: 'guest', text: body.text, createdAt: '2026-12-22T00:02:00Z' }, count: 2 } : {}) });
    }
    return jsonResponse({}, 404);
  });
  try {
    const list = await fetchServerComments('whitelist-lunacy', 50);
    assert.equal(list.count, 7);
    assert.equal(list.comments[0].text, 'server thread');
    assert.match(calls[0].url, /\/v1\/servers\/whitelist-lunacy\/comments\?limit=50$/);
    const posted = await postServerComment('whitelist-lunacy', CLIENT, 'new server comment', 'guest');
    assert.equal(posted.count, 8);
    const nonceCall = calls.find((c) => c.url.endsWith('/v1/nonce') && c.body?.purpose === 'comment');
    assert.ok(nonceCall);
    assert.deepEqual(nonceCall.body, { clientId: CLIENT, purpose: 'comment' });
    const serverPost = calls.find((c) => c.method === 'POST' && c.url.includes('/v1/servers/whitelist-lunacy/comments'));
    assert.deepEqual(serverPost.body, { text: 'new server comment', author: 'guest', clientId: CLIENT, nonce: 'nonce-srv-0001' });
    await assert.rejects(() => fetchServerComments('legacy-srv'), (e) => e.code === 'E_HTTP_404');
    await assert.rejects(() => postServerComment('legacy-srv', CLIENT, 'hi'), (e) => e.code === 'E_HTTP_404');
    await assert.rejects(() => fetchServerComments('busy-srv'), (e) => e.code === 'E_HTTP_429');
    await assert.rejects(() => fetchServerComments('old-srv'), (e) => e.code === 'E_API');
    await assert.rejects(() => fetchServerComments('bad slug'), (e) => e.code === 'E_INVALID_ARGUMENT');
    const legacyList = await fetchComments('t-legacy', 50);
    assert.equal(legacyList.comments[0].text, 'thread fallback');
    const legacyPost = await postComment('t-legacy', CLIENT, 'legacy reply', 'guest');
    assert.equal(legacyPost.count, 2);
  } finally {
    mock.restore();
  }
});
