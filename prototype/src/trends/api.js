// Trends transport: native bridge inside TrendsActivity, direct fetch + localStorage
// in a regular browser. The API base is configurable (Vite env + native config).
import {
  closeTrends,
  getNativeBridge,
  getTrendsConfig,
  isBrowserMock,
  isNativeBridge,
  trendsFetch,
  trendsJoin,
  trendsOpenExternal,
} from '../lib/native.js';
import {
  COMMENT_MAX,
  SAVED_STORAGE_KEY,
  buildCommentPayload,
  buildMediaPrefetchPayload,
  buildTrendingUrl,
  isNonceErrorCode,
  isValidClientId,
  normalizeCommentsResponse,
  normalizeNoncePurpose,
  normalizeNonceValue,
  normalizeSearchQuery,
  normalizeSeenItems,
  normalizeTrendingResponse,
  resolveApiBase,
  safeCollection,
  safeGenre,
  safeLang,
  safeSort,
  safeVersion,
  normalizeTag,
} from './model.js';

let cachedBase = null;
let configPromise = null;

export async function getApiBase() {
  if (cachedBase) return cachedBase;
  const envBase = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_TRENDS_API_URL : '';
  if (isNativeBridge()) {
    if (!configPromise) {
      configPromise = getTrendsConfig()
        .then((result) => (result.ok ? result.data?.apiBase : null))
        .catch(() => null);
    }
    const nativeBase = await configPromise;
    cachedBase = resolveApiBase(nativeBase, envBase);
    return cachedBase;
  }
  cachedBase = resolveApiBase(envBase);
  return cachedBase;
}

function timeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

async function nativeFetch({ path, query, method = 'GET', body }) {
  const result = await trendsFetch({ path, query, method, ...(body ? { body } : {}) });
  if (!result?.ok) throw { code: result?.error?.code || 'E_NETWORK' };
  return result.data?.data ?? result.data;
}

async function browserRequest(path, { method = 'GET', body, query, signal } = {}) {
  const base = await getApiBase();
  const params = new URLSearchParams();
  if (query && typeof query === 'object') {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
    }
  }
  const search = params.toString();
  let response;
  try {
    response = await fetch(`${base}${path}${search ? `?${search}` : ''}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: signal
        ? (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function'
            ? AbortSignal.any([timeoutSignal(6000), signal])
            : signal)
        : timeoutSignal(6000),
      credentials: 'omit',
    });
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) throw { code: 'E_ABORTED' };
    throw { code: 'E_NETWORK' };
  }
  if (!response.ok) {
    let code = `E_HTTP_${response.status}`;
    if (response.status === 403) {
      try {
        const payload = await response.json();
        const serverCode = typeof payload?.error === 'string' ? payload.error.trim().toUpperCase() : '';
        if (isNonceErrorCode(serverCode)) code = serverCode;
      } catch {
        // non-JSON error body: keep E_HTTP_403
      }
    }
    throw { code };
  }
  try {
    return await response.json();
  } catch {
    throw { code: 'E_API' };
  }
}

async function apiRequest(path, options = {}) {
  if (options.signal?.aborted) throw { code: 'E_ABORTED' };
  if (isNativeBridge()) {
    const result = await nativeFetch({ path, ...options });
    if (options.signal?.aborted) throw { code: 'E_ABORTED' };
    return result;
  }
  return browserRequest(path, options);
}

/** Fetch one page of /v1/trending. Throws { code } on failure. */
export async function fetchTrendingPage({
  limit,
  offset,
  sort = 'for_you',
  region = 'GLOBAL',
  genre = 'ALL',
  seed = '',
  excludeSeen = false,
  query = '',
  refresh = false,
  clientId,
  version = 'ANY',
  online = false,
  lang = 'ANY',
  tag = '',
  collection = '',
  signal,
}) {
  const pickedGenre = safeGenre(genre);
  const pickedQuery = normalizeSearchQuery(query);
  const payload = await apiRequest('/v1/trending', {
    query: {
      limit,
      offset,
      sort: safeSort(sort),
      region,
      ...(pickedGenre !== 'ALL' ? { genre: pickedGenre } : {}),
      ...(seed ? { seed } : {}),
      ...(excludeSeen ? { excludeSeen: '1' } : {}),
      ...(pickedQuery ? { query: pickedQuery } : {}),
      ...(refresh === true ? { refresh: '1' } : {}),
      ...(safeVersion(version) !== 'ANY' ? { version: safeVersion(version) } : {}),
      ...(online === true ? { online: '1' } : {}),
      ...(safeLang(lang) !== 'ANY' ? { lang: safeLang(lang).toLowerCase() } : {}),
      ...(normalizeTag(tag) ? { tag: normalizeTag(tag) } : {}),
      ...(safeCollection(collection) ? { collection: safeCollection(collection) } : {}),
      clientId,
    },
    ...(signal ? { signal } : {}),
  });
  const page = normalizeTrendingResponse(payload, { limit, offset });
  if (!page) throw { code: 'E_API' };
  return page;
}

/** Build the URL shown in diagnostics/tests (browser transport). */
export async function trendingUrlFor(options) {
  return buildTrendingUrl(await getApiBase(), options);
}

function threadPath(threadId, suffix = '') {
  const id = encodeURIComponent(String(threadId ?? '').trim());
  if (!id) throw { code: 'E_INVALID_ARGUMENT' };
  return `/v1/threads/${id}${suffix}`;
}

export async function postNotInterested(clientId, server, threadId = '') {
  const slug = server?.slug || server?.id;
  if (!slug) return { ok: false };
  await apiRequest('/v1/not-interested', {
    method: 'POST',
    body: { clientId, slug, ...(threadId ? { threadId } : {}) },
  });
  return { ok: true };
}

export async function resetProfile(clientId) {
  await apiRequest('/v1/profile/reset', { method: 'POST', body: { clientId } });
  return { ok: true };
}

export async function deleteProfileData(clientId) {
  const id = typeof clientId === 'string' ? clientId.trim() : '';
  if (!isValidClientId(id)) throw { code: 'E_INVALID_ARGUMENT' };
  await apiRequest('/v1/profile/delete', { method: 'POST', body: { clientId: id } });
  return { ok: true };
}

export async function postEvents(clientId, sessionId, events, nonce) {
  const batch = Array.isArray(events) ? events.slice(0, 50) : [];
  if (!clientId || !batch.length) return { ok: true, skipped: true };
  let nonceValue;
  if (nonce !== undefined) {
    nonceValue = normalizeNonceValue(nonce);
    if (!nonceValue) throw { code: 'E_INVALID_ARGUMENT' };
  }
  await apiRequest('/v1/events', {
    method: 'POST',
    body: { clientId, sessionId, events: batch, ...(nonceValue ? { nonce: nonceValue } : {}) },
  });
  return { ok: true, count: batch.length };
}

/** Best-effort native prefetch (posters always, next Telegram video only on Wi-Fi in Kotlin). */
export async function prefetchTrendsMedia({ posters = [], videos = [] } = {}) {
  if (isBrowserMock()) return { ok: true, skipped: true };
  const bridge = getNativeBridge();
  const fn = bridge?.trends?.mediaPrefetch;
  if (typeof fn !== 'function') return { ok: true, skipped: true };
  const payload = buildMediaPrefetchPayload(posters, videos);
  if (!payload.posters.length && !payload.videos.length) return { ok: true, skipped: true };
  try {
    const response = await fn(payload);
    if (response?.ok === false) return { ok: false, skipped: true };
    const data = response?.data ?? response;
    return { ok: true, accepted: Number(data?.accepted) || 0, payload };
  } catch {
    return { ok: true, skipped: true };
  }
}

export async function postSeen(clientId, items) {
  const normalized = normalizeSeenItems(items);
  if (!clientId || !normalized.length) return { ok: true, skipped: true };
  await apiRequest('/v1/seen', {
    method: 'POST',
    body: { clientId, items: normalized },
  });
  return { ok: true, count: normalized.length };
}

/** Fetch a one-time anti-abuse nonce: POST /v1/nonce {clientId, purpose}. */
export async function fetchNonce(clientId, purpose = 'any') {
  const id = typeof clientId === 'string' ? clientId.trim() : '';
  if (!isValidClientId(id)) throw { code: 'E_INVALID_ARGUMENT' };
  const picked = normalizeNoncePurpose(purpose);
  const payload = await apiRequest('/v1/nonce', {
    method: 'POST',
    body: { clientId: id, purpose: picked },
  });
  const nonce = normalizeNonceValue(payload?.nonce);
  if (!nonce) throw { code: 'E_API' };
  const ttl = Number(payload?.ttlSec);
  return {
    nonce,
    purpose: normalizeNoncePurpose(payload?.purpose || picked),
    expiresAt:
      typeof payload?.expiresAt === 'string' || typeof payload?.expiresAt === 'number'
        ? payload.expiresAt
        : null,
    ttlSec: Number.isFinite(ttl) ? ttl : null,
  };
}

/** Fetch a fresh single-use nonce right before an action; retry once on E_NONCE_*. */
export async function withNonce(clientId, purpose, action) {
  if (typeof action !== 'function') throw { code: 'E_INVALID_ARGUMENT' };
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { nonce } = await fetchNonce(clientId, purpose);
    try {
      return await action(nonce);
    } catch (error) {
      lastError = error;
      if (attempt === 0 && isNonceErrorCode(error?.code)) continue;
      throw error;
    }
  }
  throw lastError || { code: 'E_NONCE_FAILED' };
}

export async function requestLike(threadId, clientId, like) {
  const payload = await withNonce(clientId, 'like', (nonce) =>
    apiRequest(threadPath(threadId, '/like'), {
      method: 'POST',
      body: { clientId, ...(typeof like === 'boolean' ? { like } : {}), nonce },
    }),
  );
  const likes = Number(payload?.likes);
  if (!payload || !Number.isFinite(likes)) throw { code: 'E_API' };
  return {
    ok: true,
    likes: Math.max(0, Math.trunc(likes)),
    liked: payload.liked === true,
  };
}

function serverCommentsPath(slug, suffix = '') {
  const clean = String(slug ?? '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(clean)) throw { code: 'E_INVALID_ARGUMENT' };
  return `/v1/servers/${encodeURIComponent(clean)}${suffix}`;
}

export async function fetchServerComments(slug, limit = 50) {
  const payload = await apiRequest(serverCommentsPath(slug, '/comments'), {
    query: { limit },
  });
  const parsed = normalizeCommentsResponse(payload);
  if (!parsed) throw { code: 'E_API' };
  return parsed;
}

export async function postServerComment(slug, clientId, text, author = 'guest') {
  const built = buildCommentPayload(clientId, text, author);
  if (!built.ok) throw { code: built.code };
  const payload = await withNonce(clientId, 'comment', (nonce) =>
    apiRequest(serverCommentsPath(slug, '/comments'), {
      method: 'POST',
      body: { ...built.payload, nonce },
    }),
  );
  if (!payload || payload.ok === false) throw { code: 'E_API' };
  const parsed = normalizeCommentsResponse({ comments: [payload.comment], count: payload.count });
  if (!parsed || !parsed.comments.length) throw { code: 'E_API' };
  return { ok: true, comment: parsed.comments[0], count: parsed.count };
}

export async function fetchComments(threadId, limit = 50) {
  const payload = await apiRequest(threadPath(threadId, '/comments'), {
    query: { limit },
  });
  const parsed = normalizeCommentsResponse(payload);
  if (!parsed) throw { code: 'E_API' };
  return parsed;
}

export async function postComment(threadId, clientId, text, author = 'guest') {
  const built = buildCommentPayload(clientId, text, author);
  if (!built.ok) throw { code: built.code };
  const payload = await withNonce(clientId, 'comment', (nonce) =>
    apiRequest(threadPath(threadId, '/comments'), {
      method: 'POST',
      body: { ...built.payload, nonce },
    }),
  );
  if (!payload || payload.ok === false) throw { code: 'E_API' };
  const parsed = normalizeCommentsResponse({ comments: [payload.comment], count: payload.count });
  if (!parsed || !parsed.comments.length) throw { code: 'E_API' };
  return { ok: true, comment: parsed.comments[0], count: parsed.count };
}

export async function reportThread(threadId, clientId, reason = '') {
  const payload = await apiRequest(threadPath(threadId, '/report'), {
    method: 'POST',
    body: { clientId, ...(reason ? { reason: String(reason).slice(0, 120) } : {}) },
  });
  if (!payload || payload.ok === false) throw { code: 'E_API' };
  return { ok: true };
}

export const COMMENT_LIMIT = COMMENT_MAX;

/** Saved servers share the launcher's `horizon.servers` storage payload. */
export async function loadSavedPayload() {
  if (isNativeBridge()) {
    try {
      const response = await getNativeBridge().storage.get(SAVED_STORAGE_KEY);
      if (response?.ok) return response.data?.value ?? null;
    } catch {
      // fall through to null
    }
    return null;
  }
  try {
    const raw = window.localStorage.getItem(SAVED_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function saveSavedPayload(payload) {
  if (isNativeBridge()) {
    try {
      const response = await getNativeBridge().storage.set(SAVED_STORAGE_KEY, payload);
      return Boolean(response?.ok);
    } catch {
      return false;
    }
  }
  try {
    window.localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export async function requestJoin(server) {
  if (isNativeBridge()) {
    return trendsJoin(server);
  }
  return { ok: true, data: { demo: true } };
}

export async function requestOpenExternal(url) {
  if (isNativeBridge()) {
    return trendsOpenExternal(url);
  }
  const opened = window.open(url, '_blank', 'noopener,noreferrer');
  return { ok: true, data: { opened: Boolean(opened) } };
}

export async function requestClose() {
  if (isNativeBridge()) {
    return closeTrends();
  }
  window.close();
  if (!window.closed) window.location.assign('/');
  return { ok: true, data: { closed: true } };
}
