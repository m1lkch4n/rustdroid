import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  eventNeedsNonce,
  isNonceErrorCode,
  noncePurposeForEvent,
  normalizeNoncePurpose,
  normalizeNonceValue,
} from './model.js';
import {
  fetchNonce,
  postComment,
  postEvents,
  postServerComment,
  requestLike,
  withNonce,
} from './api.js';

const CLIENT = '11111111-1111-4111-8111-111111111111';

function mockFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const entry = {
      url: String(url),
      method: options.method || 'GET',
      body: options.body ? JSON.parse(options.body) : null,
    };
    calls.push(entry);
    return handler(entry, calls.length);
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

test('v46b nonce model helpers: purposes, values, error codes, event routing', () => {
  assert.equal(normalizeNoncePurpose('like'), 'like');
  assert.equal(normalizeNoncePurpose('JOIN'), 'join');
  assert.equal(normalizeNoncePurpose('comment'), 'comment');
  assert.equal(normalizeNoncePurpose('any'), 'any');
  assert.equal(normalizeNoncePurpose('evil'), 'any');
  assert.equal(normalizeNoncePurpose(null), 'any');
  assert.equal(normalizeNonceValue('nonce-12345678'), 'nonce-12345678');
  assert.equal(normalizeNonceValue('  nonce-12345678  '), 'nonce-12345678');
  assert.equal(normalizeNonceValue(' short '), '');
  assert.equal(normalizeNonceValue('has space 12345'), '');
  assert.equal(normalizeNonceValue(null), '');
  assert.equal(normalizeNonceValue('x'.repeat(513)), '');
  assert.equal(isNonceErrorCode('E_NONCE_EXPIRED'), true);
  assert.equal(isNonceErrorCode('E_NONCE_USED'), true);
  assert.equal(isNonceErrorCode('E_NONCE_REQUIRED'), true);
  assert.equal(isNonceErrorCode('E_RATE_LIMITED'), false);
  assert.equal(isNonceErrorCode('E_HTTP_403'), false);
  assert.equal(eventNeedsNonce('join'), true);
  assert.equal(eventNeedsNonce('like'), true);
  assert.equal(eventNeedsNonce('comment'), true);
  assert.equal(eventNeedsNonce('impression'), false);
  assert.equal(eventNeedsNonce('save'), false);
  assert.equal(noncePurposeForEvent('join'), 'join');
  assert.equal(noncePurposeForEvent('like'), 'like');
  assert.equal(noncePurposeForEvent('comment'), 'comment');
  assert.equal(noncePurposeForEvent('watch'), 'any');
});

test('v46b fetchNonce: POST /v1/nonce payload, validation and error codes', async () => {
  const mock = mockFetch(() =>
    jsonResponse({ nonce: 'nonce-join-0001', purpose: 'join', expiresAt: '2026-12-23T12:00:00Z', ttlSec: 600 }),
  );
  try {
    const result = await fetchNonce(CLIENT, 'join');
    assert.equal(result.nonce, 'nonce-join-0001');
    assert.equal(result.purpose, 'join');
    assert.equal(result.expiresAt, '2026-12-23T12:00:00Z');
    assert.equal(result.ttlSec, 600);
    assert.equal(mock.calls.length, 1);
    assert.match(mock.calls[0].url, /\/v1\/nonce$/);
    assert.equal(mock.calls[0].method, 'POST');
    assert.deepEqual(mock.calls[0].body, { clientId: CLIENT, purpose: 'join' });
  } finally {
    mock.restore();
  }

  // invalid clientId fails before any network call
  const untouched = mockFetch(() => jsonResponse({}));
  try {
    await assert.rejects(() => fetchNonce('not-a-uuid', 'like'), (e) => e.code === 'E_INVALID_ARGUMENT');
    assert.equal(untouched.calls.length, 0);
  } finally {
    untouched.restore();
  }

  const unknown = mockFetch(() => jsonResponse({ nonce: 'nonce-any-0001', purpose: 'any' }));
  try {
    await fetchNonce(CLIENT, 'bogus');
    assert.deepEqual(unknown.calls[0].body, { clientId: CLIENT, purpose: 'any' });
  } finally {
    unknown.restore();
  }

  const malformed = mockFetch(() => jsonResponse({ nonce: 'x' }));
  try {
    await assert.rejects(() => fetchNonce(CLIENT, 'like'), (e) => e.code === 'E_API');
  } finally {
    malformed.restore();
  }

  const forbidden = mockFetch(() => jsonResponse({ error: 'E_NONCE_REQUIRED' }, 403));
  try {
    await assert.rejects(() => fetchNonce(CLIENT, 'like'), (e) => e.code === 'E_NONCE_REQUIRED');
  } finally {
    forbidden.restore();
  }
});

test('v46b requestLike: nonce in body, single retry on E_NONCE_*, none on rate limit', async () => {
  let nonceSeq = 0;
  let likeAttempt = 0;
  const mock = mockFetch((entry) => {
    if (entry.url.endsWith('/v1/nonce')) {
      nonceSeq += 1;
      assert.equal(entry.body.purpose, 'like');
      return jsonResponse({ nonce: `nonce-like-000${nonceSeq}`, purpose: 'like' });
    }
    assert.match(entry.url, /\/v1\/threads\/tt-1\/like$/);
    likeAttempt += 1;
    if (likeAttempt === 1) return jsonResponse({ error: 'E_NONCE_EXPIRED' }, 403);
    return jsonResponse({ ok: true, likes: 8, liked: true });
  });
  try {
    const result = await requestLike('tt-1', CLIENT, true);
    assert.deepEqual(result, { ok: true, likes: 8, liked: true });
    assert.equal(mock.calls.length, 4);
    assert.deepEqual(mock.calls.map((c) => c.url.replace(/^.*\/v1/, '/v1')), [
      '/v1/nonce',
      '/v1/threads/tt-1/like',
      '/v1/nonce',
      '/v1/threads/tt-1/like',
    ]);
    assert.equal(mock.calls[1].body.nonce, 'nonce-like-0001');
    assert.equal(mock.calls[3].body.nonce, 'nonce-like-0002');
    assert.notEqual(mock.calls[1].body.nonce, mock.calls[3].body.nonce);
  } finally {
    mock.restore();
  }

  // 403 E_RATE_LIMITED is not retried
  const limited = mockFetch((entry) => {
    if (entry.url.endsWith('/v1/nonce')) return jsonResponse({ nonce: 'nonce-like-0009' });
    return jsonResponse({ error: 'E_RATE_LIMITED' }, 403);
  });
  try {
    await assert.rejects(() => requestLike('tt-1', CLIENT, true), (e) => e.code === 'E_HTTP_403');
    assert.equal(limited.calls.length, 2);
  } finally {
    limited.restore();
  }

  // plain 403 (non-nonce error body) is not retried
  const plain403 = mockFetch((entry) => {
    if (entry.url.endsWith('/v1/nonce')) return jsonResponse({ nonce: 'nonce-like-0008' });
    return jsonResponse({ error: 'E_FORBIDDEN' }, 403);
  });
  try {
    await assert.rejects(() => requestLike('tt-1', CLIENT, true), (e) => e.code === 'E_HTTP_403');
    assert.equal(plain403.calls.length, 2);
  } finally {
    plain403.restore();
  }

  // second E_NONCE_* is surfaced, not looped forever
  const exhausted = mockFetch((entry) => {
    if (entry.url.endsWith('/v1/nonce')) return jsonResponse({ nonce: 'nonce-like-0007' });
    return jsonResponse({ error: 'E_NONCE_USED' }, 403);
  });
  try {
    await assert.rejects(() => requestLike('tt-1', CLIENT, true), (e) => e.code === 'E_NONCE_USED');
    assert.equal(exhausted.calls.length, 4);
  } finally {
    exhausted.restore();
  }
});

test('v46b comments: nonce on server/thread POST, retry on E_NONCE_USED, fallback gets a fresh nonce', async () => {
  let nonceSeq = 0;
  let serverAttempts = 0;
  const mock = mockFetch((entry) => {
    if (entry.url.endsWith('/v1/nonce')) {
      nonceSeq += 1;
      assert.equal(entry.body.purpose, 'comment');
      return jsonResponse({ nonce: `nonce-comment-000${nonceSeq}`, purpose: 'comment' });
    }
    if (entry.url.includes('/v1/servers/whitelist-lunacy/comments')) {
      serverAttempts += 1;
      if (serverAttempts === 1) return jsonResponse({ error: 'E_NONCE_USED' }, 403);
      return jsonResponse({
        ok: true,
        comment: { id: 'c-1', author: 'guest', text: entry.body.text, createdAt: '2026-12-23T10:00:00Z' },
        count: 4,
      });
    }
    if (entry.url.includes('/v1/threads/t-1/comments')) {
      return jsonResponse({
        ok: true,
        comment: { id: 'c-2', author: 'guest', text: entry.body.text, createdAt: '2026-12-23T10:01:00Z' },
        count: 2,
      });
    }
    if (entry.url.includes('/v1/servers/legacy-srv/comments')) {
      return jsonResponse({ error: 'E_NOT_FOUND' }, 404);
    }
    return jsonResponse({}, 404);
  });
  try {
    const first = await postServerComment('whitelist-lunacy', CLIENT, 'hello', 'guest');
    assert.equal(first.count, 4);
    const commentPosts = mock.calls.filter((c) => c.url.endsWith('/comments'));
    assert.equal(commentPosts.length, 2);
    assert.equal(commentPosts[0].body.nonce, 'nonce-comment-0001');
    assert.equal(commentPosts[1].body.nonce, 'nonce-comment-0002');
    assert.equal(commentPosts[0].body.clientId, CLIENT);
    assert.equal(commentPosts[0].body.text, 'hello');

    // legacy server 404 then thread fallback: each POST gets its own nonce
    await assert.rejects(() => postServerComment('legacy-srv', CLIENT, 'legacy reply', 'guest'), (e) => e.code === 'E_HTTP_404');
    const fallback = await postComment('t-1', CLIENT, 'legacy reply', 'guest');
    assert.equal(fallback.count, 2);
    const threadPosts = mock.calls.filter((c) => c.url.includes('/v1/threads/t-1/comments'));
    assert.equal(threadPosts.length, 1);
    assert.match(threadPosts[0].body.nonce, /^nonce-comment-/);
    const firstNonce = commentPosts[1].body.nonce;
    assert.notEqual(threadPosts[0].body.nonce, firstNonce);
  } finally {
    mock.restore();
  }
});

test('v46b postEvents: top-level nonce only for nonce-gated single-event batches', async () => {
  const mock = mockFetch(() => jsonResponse({ ok: true }));
  try {
    await postEvents(CLIENT, 'sess-1', [{ name: 'join', ts: 1 }], 'nonce-join-0001');
    assert.deepEqual(mock.calls[0].body, {
      clientId: CLIENT,
      sessionId: 'sess-1',
      events: [{ name: 'join', ts: 1 }],
      nonce: 'nonce-join-0001',
    });
    await postEvents(CLIENT, 'sess-1', [{ name: 'impression', ts: 2 }, { name: 'watch', ts: 3 }]);
    assert.deepEqual(mock.calls[1].body, {
      clientId: CLIENT,
      sessionId: 'sess-1',
      events: [{ name: 'impression', ts: 2 }, { name: 'watch', ts: 3 }],
    });
    assert.equal('nonce' in mock.calls[1].body, false);
    await assert.rejects(
      () => postEvents(CLIENT, 'sess-1', [{ name: 'like', ts: 4 }], ''),
      (e) => e.code === 'E_INVALID_ARGUMENT',
    );
  } finally {
    mock.restore();
  }
});

test('v46b withNonce: fetches immediately before action and does not swallow non-nonce errors', async () => {
  let n = 0;
  const mock = mockFetch(() => {
    n += 1;
    return jsonResponse({ nonce: `nonce-seq-000${n}`, purpose: 'join' });
  });
  try {
    const calls = [];
    await assert.rejects(
      () =>
        withNonce(CLIENT, 'join', async (nonce) => {
          calls.push(nonce);
          throw { code: 'E_HTTP_500' };
        }),
      (e) => e.code === 'E_HTTP_500',
    );
    assert.deepEqual(calls, ['nonce-seq-0001']);
    assert.equal(mock.calls.length, 1);
  } finally {
    mock.restore();
  }

  // nonce fetch failure propagates without retry
  const denied = mockFetch(() => jsonResponse({ error: 'E_FORBIDDEN' }, 403));
  try {
    await assert.rejects(() => withNonce(CLIENT, 'like', async () => {}), (e) => e.code === 'E_HTTP_403');
    assert.equal(denied.calls.length, 1);
  } finally {
    denied.restore();
  }
});

test('v46b wiring: screen routes join/like/comment events via nonce, rollback intact, Android allowlist', () => {
  const screen = readFileSync(new URL('./TrendsScreen.jsx', import.meta.url), 'utf8');
  const api = readFileSync(new URL('./api.js', import.meta.url), 'utf8');
  const backend = readFileSync(
    new URL('../../../android/app/src/main/java/dev/horizonlauncher/app/trends/TrendsBackend.kt', import.meta.url),
    'utf8',
  );
  assert.match(api, /export async function fetchNonce\(clientId, purpose = 'any'\)/);
  assert.match(api, /export async function withNonce\(clientId, purpose, action\)/);
  assert.match(api, /apiRequest\('\/v1\/nonce', \{\s*method: 'POST',\s*body: \{ clientId: id, purpose: picked \}/);
  assert.match(backend, /POST_PATHS = setOf\("\/v1\/seen", "\/v1\/events", "\/v1\/not-interested", "\/v1\/profile\/reset", "\/v1\/profile\/delete", "\/v1\/nonce"\)/);

  // nonce-gated events go one per POST with a top-level nonce; others batch
  assert.match(
    screen,
    /if \(eventNeedsNonce\(name\)\) \{\s*sendNonceEvent\(name, extra\)\.catch\(\(\) => \{\}\);\s*return;\s*\}/,
  );
  const sendStart = screen.indexOf('const sendNonceEvent = useCallback(');
  const sendEnd = screen.indexOf('const trackEvent = useCallback(', sendStart);
  const sendBlock = screen.slice(sendStart, sendEnd);
  assert.match(sendBlock, /withNonce\(clientId, noncePurposeForEvent\(name\), \(nonce\) =>\s*postEvents\(clientId, sessionIdRef\.current, \[event\], nonce\)/);

  // join awaits nonce event and aborts with JOIN FAILED before any join/open action
  const joinStart = screen.indexOf('const handleJoin = useCallback(');
  const joinEnd = screen.indexOf('const handleOpenExternal = useCallback(', joinStart);
  const joinBlock = screen.slice(joinStart, joinEnd);
  assert.match(joinBlock, /const sent = await sendNonceEvent\('join', joinExtra\);[\s\S]*?if \(!sent\.ok\) \{[\s\S]*?tr\('notif\.joinFailed', \{ code: sent\.error\?\.code \|\| 'E_NETWORK' \}\)[\s\S]*?return;\s*\}\s*\} else \{[\s\S]*?\}\s*if \(isWhitelistServer\(server\)\)/);

  // like event only after successful like; rollback restores original liked/likes
  const likeStart = screen.indexOf('const handleLike = useCallback(');
  const likeEnd = screen.indexOf('const handleReport = useCallback(', likeStart);
  const likeBlock = screen.slice(likeStart, likeEnd);
  assert.match(likeBlock, /applyLikeResult\(current, result\)\);[\s\S]*?if \(nextLiked && result\.liked !== false\) \{\s*trackEvent\('like'/);
  assert.match(likeBlock, /catch \(error\) \{[\s\S]*?liked: original\.liked,[\s\S]*?likes: original\.likes/);
  assert.match(likeBlock, /tr\('notif\.likeFailed', \{ code: error\?\.code \|\| 'E_NETWORK' \}\)/);

  // comment append only happens after a successful POST; failures show COMMENT FAILED
  const submitStart = screen.indexOf('const handleSubmitComment = useCallback(');
  const submitEnd = screen.indexOf('const handleLike = useCallback(', submitStart);
  const submitBlock = screen.slice(submitStart, submitEnd);
  const postIdx = submitBlock.indexOf('postServerComment(target.slug, clientId');
  const appendIdx = submitBlock.indexOf('appendComment(comments, result.comment, result.count)');
  assert.ok(postIdx > 0 && appendIdx > postIdx);
  assert.match(submitBlock, /tr\('notif\.commentFailed', \{ code \}\)/);
});
