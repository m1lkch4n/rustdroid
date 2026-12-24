// RUSTDROID MineThreads — pure data model for the portrait short-video feed.
// No DOM, no fetch: everything here is unit-testable under `node --test`.
import {
  normalizeAddress,
  normalizeSavedServers,
  toSavedEntry,
} from '../servers/model.js';

export const DEFAULT_API_BASE = 'http://127.0.0.1:8790';
export const TRENDS_PAGE_LIMIT = 30;
export const SAVED_STORAGE_KEY = 'horizon.servers';
export const LIKED_STORAGE_KEY = 'rustdroid.trends.liked';
export const LIKED_MAX = 200;
export const CLIENT_ID_STORAGE_KEY = 'rustdroid.trends.client';
export const REGION_STORAGE_KEY = 'rustdroid.trends.region';
export const SORT_STORAGE_KEY = 'rustdroid.trends.sort';
export const SOUND_STORAGE_KEY = 'rustdroid.trends.sound';
export const GENRE_STORAGE_KEY = 'rustdroid.trends.genre';
export const SEEN_STORAGE_KEY = 'rustdroid.trends.seen';
export const PRELOAD_AHEAD = 2;
export const SEARCH_MIN_CHARS = 2;
export const CACHE_STORAGE_KEY = 'rustdroid.trends.cache';
export const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const CACHE_MAX_ITEMS = 30;
export const YOUTUBE_SIGNIN_MS = 7500;
export const EVENT_BATCH_MAX = 50;
export const EVENT_BATCH_FLUSH = 5;
export const TREND_GENRES = Object.freeze(['ALL', 'SMP', 'SURVIVAL', 'PVP', 'ANARCHY', 'PRIVATE', 'MINIGAMES', 'RPG', 'SKYBLOCK', 'MODDED', 'CREATIVE', 'HARDCORE', 'ROLEPLAY', 'TECH', 'OTHER']);
/** UI filter genres: ALL + 11 (legacy PRIVATE/TECH/OTHER remain valid in safeGenre). */
export const TREND_FILTER_GENRES = Object.freeze(['ALL', 'SMP', 'SURVIVAL', 'PVP', 'ANARCHY', 'MINIGAMES', 'ROLEPLAY', 'RPG', 'SKYBLOCK', 'MODDED', 'CREATIVE', 'HARDCORE']);
export const TREND_VERSIONS = Object.freeze(['ANY', '26.3', '26.4']);
export const TREND_LANGUAGES = Object.freeze(['ANY', 'RU', 'EN']);
export const TREND_COLLECTIONS = Object.freeze([
  { id: 'new', label: 'НОВЫЕ' },
  { id: 'friends', label: 'ДЛЯ ДРУЗЕЙ' },
  { id: 'vanilla', label: 'ВАНИЛЛА БЕЗ ДОНАТА' },
]);
export const VERSION_STORAGE_KEY = 'rustdroid.trends.version';
export const ONLINE_STORAGE_KEY = 'rustdroid.trends.online';
export const LANG_STORAGE_KEY = 'rustdroid.trends.lang';
export const TAG_STORAGE_KEY = 'rustdroid.trends.tag';
export const COLLECTION_STORAGE_KEY = 'rustdroid.trends.collection';
export const SEARCH_HISTORY_STORAGE_KEY = 'rustdroid.trends.search.history';
export const SEARCH_RECENT_STORAGE_KEY = 'rustdroid.trends.search.recent';
export const SEARCH_HISTORY_MAX = 8;
export const SEARCH_RECENT_MAX = 5;
export const TAG_MAX_CHARS = 24;
export const RESUME_STORAGE_KEY = 'rustdroid.trends.resume';
export const DATA_ATTRIBUTION = 'Data: Czech-Craft.eu';
export const TRENDS_ATTRIBUTION = 'RUSTDROID MineThreads';
export const SOURCE_ATTRIBUTION =
  'Data: Czech-Craft.eu · Modrinth · Minehut · Reddit · 2ch · Telegram · YouTube/TikTok embeds';
export const COMMENT_MAX = 280;
export const POLL_BASE_MS = 6000;
export const POLL_MIN_MS = 5000;
export const POLL_MAX_ERRORS = 3;
export const VIDEO_GRACE_MS = 1400;
export const VIDEO_WATCHDOG_MS = 13000;
export const TREND_SORTS = Object.freeze(['for_you', 'trending', 'new']);
export const TREND_SORT_LABELS = Object.freeze({
  for_you: 'FOR YOU',
  trending: 'TRENDING',
  new: 'NEW',
});
export const TREND_REGIONS = Object.freeze(['AUTO', 'EU', 'US', 'ASIA', 'RU', 'GLOBAL']);
export const THREAD_SOURCES = Object.freeze(['youtube', 'tiktok', 'telegram', 'reddit', '2ch']);

const MAX_ITEMS = 5000;
const MAX_THREADS = 300;
const MAX_TITLE = 300;
const MAX_EXCERPT = 600;
const MAX_COMMENTS = 100;
const EXTERNAL_HOSTS = ['youtube.com', 'youtu.be', 'tiktok.com', 't.me', 'reddit.com', '2ch.hk', 'discord.gg', 'discord.com'];
const SOURCE_HOSTS = {
  youtube: ['youtube.com', 'youtu.be'],
  tiktok: ['tiktok.com'],
  telegram: ['t.me'],
  reddit: ['reddit.com'],
  '2ch': ['2ch.hk'],
};
const SOURCE_FALLBACK_URL = {
  youtube: 'https://www.youtube.com/',
  tiktok: 'https://www.tiktok.com/',
  telegram: 'https://t.me/',
  reddit: 'https://www.reddit.com/',
  '2ch': 'https://2ch.hk/',
};

function clean(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function boundedInt(value, min, max) {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return null;
  const rounded = Math.trunc(number);
  if (rounded < min || rounded > max) return null;
  return rounded;
}

function hostMatches(hostname, hosts) {
  const host = String(hostname || '').toLowerCase();
  return hosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/** Accept only a plain http(s) base URL without query/hash/credentials. */
export function resolveApiBase(...candidates) {
  for (const candidate of candidates.flat()) {
    if (typeof candidate !== 'string') continue;
    const raw = candidate.trim().replace(/\/+$/, '');
    if (!raw) continue;
    if (!/^https?:\/\/[^\s/?#@]+(?:\/[^\s?#]*)?$/i.test(raw)) continue;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (!parsed.hostname) continue;
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    } catch {
      // try the next candidate
    }
  }
  return DEFAULT_API_BASE;
}

function clampInt(value, min, max, fallback) {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

export function normalizeSearchQuery(raw) {
  return clean(raw, 48);
}

export function isSearchQueryActive(query) {
  return normalizeSearchQuery(query).length >= SEARCH_MIN_CHARS;
}

export function safeSort(sort) {
  return TREND_SORTS.includes(sort) ? sort : 'for_you';
}

export function safeGenre(genre) {
  const upper = String(genre || '').toUpperCase();
  return TREND_GENRES.includes(upper) ? upper : 'ALL';
}

export function safeVersion(version) {
  const value = String(version ?? '').trim();
  return TREND_VERSIONS.includes(value) ? value : 'ANY';
}

export function safeLang(lang) {
  const upper = String(lang ?? '').toUpperCase();
  return TREND_LANGUAGES.includes(upper) ? upper : 'ANY';
}

export function safeCollection(collection) {
  const id = String(collection ?? '').trim().toLowerCase();
  return TREND_COLLECTIONS.some((entry) => entry.id === id) ? id : '';
}

export function normalizeTag(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/^#+/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .slice(0, TAG_MAX_CHARS);
}

export function parseSearchHistory(raw) {
  let value = raw;
  if (typeof value === 'string') {
    if (!value.trim()) return [];
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const query = normalizeSearchQuery(item);
    const key = query.toLowerCase();
    if (!isSearchQueryActive(query) || seen.has(key)) continue;
    seen.add(key);
    out.push(query);
    if (out.length >= SEARCH_HISTORY_MAX) break;
  }
  return out;
}

export function pushSearchHistory(list, query) {
  const cleanQuery = normalizeSearchQuery(query);
  if (!isSearchQueryActive(cleanQuery)) return parseSearchHistory(list);
  const existing = parseSearchHistory(list);
  return [cleanQuery, ...existing.filter((item) => item.toLowerCase() !== cleanQuery.toLowerCase())].slice(
    0,
    SEARCH_HISTORY_MAX,
  );
}

export function parseSearchRecent(raw) {
  let value = raw;
  if (typeof value === 'string') {
    if (!value.trim()) return [];
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const slug = clean(item.slug, 80);
    const name = clean(item.name, 80);
    const query = normalizeSearchQuery(item.query);
    if (!slug && !name) continue;
    const key = `${slug}:${query.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ slug, name, query });
    if (out.length >= SEARCH_RECENT_MAX) break;
  }
  return out;
}

export function pushSearchRecent(list, entry) {
  const existing = parseSearchRecent(list);
  if (!entry || typeof entry !== 'object') return existing;
  const cleanEntry = {
    slug: clean(entry.slug, 80),
    name: clean(entry.name, 80),
    query: normalizeSearchQuery(entry.query),
  };
  if (!cleanEntry.slug && !cleanEntry.name) return existing;
  const key = `${cleanEntry.slug}:${cleanEntry.query.toLowerCase()}`;
  return [cleanEntry, ...existing.filter((item) => `${item.slug}:${item.query.toLowerCase()}` !== key)].slice(0, SEARCH_RECENT_MAX);
}

export function normalizeDiscordInvite(raw) {
  const value = clean(raw, 200);
  if (!value) return '';
  if (/^[A-Za-z0-9-]{2,64}$/.test(value)) return value;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase();
    if (host !== 'discord.gg' && host !== 'discord.com' && host !== 'www.discord.com') return '';
    const segments = parsed.pathname.split('/').filter(Boolean);
    const code = host === 'discord.gg' ? segments[0] : segments[0] === 'invite' ? segments[1] : '';
    return code && /^[A-Za-z0-9-]{2,64}$/.test(code) ? code : '';
  } catch {
    return '';
  }
}

export function discordInviteUrl(invite) {
  const code = normalizeDiscordInvite(invite);
  return code ? `https://discord.gg/${code}` : '';
}

export function isWhitelistServer(server) {
  return Boolean(server) && (server.kind === 'WHITELIST' || (!server.address && Boolean(server.discordInvite || server.applyUrl)));
}

export function whitelistActionUrl(server) {
  if (!server) return '';
  const discord = discordInviteUrl(server.discordInvite);
  if (discord) return discord;
  return isAllowedExternalUrl(server.applyUrl) ? server.applyUrl : '';
}

export function safeRegion(region) {
  const upper = String(region || '').toUpperCase();
  return TREND_REGIONS.includes(upper) ? upper : 'AUTO';
}

/** Detect a concrete region from locale/timezone (used by REGION // AUTO). */
export function detectRegion({ language = '', timeZone = '' } = {}) {
  const lang = String(language || '').toLowerCase();
  const tz = String(timeZone || '').toLowerCase();
  if (lang.startsWith('ru')) return 'RU';
  if (lang.startsWith('en-us')) return 'US';
  if (tz.startsWith('europe/')) return 'EU';
  if (tz.startsWith('asia/')) return 'ASIA';
  return 'GLOBAL';
}

export function resolveRegion(selection, env = {}) {
  const picked = safeRegion(selection);
  return picked === 'AUTO' ? detectRegion(env) : picked;
}

export function nextRegion(current) {
  const index = TREND_REGIONS.indexOf(safeRegion(current));
  return TREND_REGIONS[(index + 1) % TREND_REGIONS.length];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidClientId(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

function randomUuid() {
  const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Read-or-create the anonymous client UUID (`rustdroid.trends.client`). */
export function ensureClientId(storage) {
  let existing = null;
  try {
    existing = storage?.getItem?.(CLIENT_ID_STORAGE_KEY) ?? null;
  } catch {
    existing = null;
  }
  if (isValidClientId(existing)) return existing;
  const generated = randomUuid();
  try {
    storage?.setItem?.(CLIENT_ID_STORAGE_KEY, generated);
  } catch {
    // storage unavailable: keep the in-memory id for this session
  }
  return generated;
}

/** Fresh random feed seed for each entry / refresh / filter change. */
export function createTrendSeed(random = Math.random, now = Date.now) {
  const t = Math.trunc(Number(now()) || 0).toString(36);
  const r = Math.trunc(Math.abs(Number(random()) || 0) * 0xffffffff).toString(36);
  return `${t}-${r}`.slice(0, 40);
}

export function buildTrendingQuery({
  limit = TRENDS_PAGE_LIMIT,
  offset = 0,
  sort = 'for_you',
  region = 'GLOBAL',
  genre = 'ALL',
  seed = '',
  excludeSeen = false,
  query = '',
  refresh = false,
  clientId = '',
  version = 'ANY',
  online = false,
  lang = 'ANY',
  tag = '',
  collection = '',
} = {}) {
  const safeLimit = clampInt(limit, 1, 60, TRENDS_PAGE_LIMIT);
  const safeOffset = clampInt(offset, 0, 100_000, 0);
  const params = new URLSearchParams();
  params.set('limit', String(safeLimit));
  params.set('offset', String(safeOffset));
  params.set('sort', safeSort(sort));
  params.set('region', safeRegion(region) === 'AUTO' ? 'GLOBAL' : safeRegion(region));
  const pickedGenre = safeGenre(genre);
  if (pickedGenre !== 'ALL') params.set('genre', pickedGenre);
  const safeSeed = clean(seed, 40);
  if (safeSeed) params.set('seed', safeSeed);
  if (excludeSeen === true) params.set('excludeSeen', '1');
  const safeQuery = normalizeSearchQuery(query);
  if (safeQuery) params.set('query', safeQuery);
  const pickedVersion = safeVersion(version);
  if (pickedVersion !== 'ANY') params.set('version', pickedVersion);
  if (online === true) params.set('online', '1');
  const pickedLang = safeLang(lang);
  if (pickedLang !== 'ANY') params.set('lang', pickedLang.toLowerCase());
  const pickedTag = normalizeTag(tag);
  if (pickedTag) params.set('tag', pickedTag);
  const pickedCollection = safeCollection(collection);
  if (pickedCollection) params.set('collection', pickedCollection);
  if (refresh === true) params.set('refresh', '1');
  if (isValidClientId(clientId)) params.set('clientId', clientId.trim());
  return params.toString();
}

export function buildTrendingUrl(base, options = {}) {
  const normalizedBase = resolveApiBase(base);
  return `${normalizedBase}/v1/trending?${buildTrendingQuery(options)}`;
}

export function isAllowedExternalUrl(raw) {
  if (typeof raw !== 'string' || !raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && hostMatches(parsed.hostname, EXTERNAL_HOSTS);
  } catch {
    return false;
  }
}

function isAllowedEmbedUrl(raw) {
  if (typeof raw !== 'string' || !raw) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    if (hostMatches(parsed.hostname, ['youtube.com', 'youtube-nocookie.com'])) {
      return parsed.pathname.startsWith('/embed/');
    }
    if (hostMatches(parsed.hostname, ['tiktok.com'])) {
      return parsed.pathname.startsWith('/embed/');
    }
    if (hostMatches(parsed.hostname, ['t.me', 'telegram.org'])) {
      return parsed.pathname.length > 1;
    }
    return false;
  } catch {
    return false;
  }
}

function isHttpsUrl(raw) {
  if (typeof raw !== 'string' || !raw) return false;
  try {
    return new URL(raw).protocol === 'https:';
  } catch {
    return false;
  }
}

function youtubeWatchUrl(videoId) {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export function youtubeEmbedSrc(thread, { muted = true, origin = '', autoplay = true } = {}) {
  const videoId = thread?.videoId || '';
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) return '';
  const base = `https://www.youtube.com/embed/${videoId}?autoplay=${autoplay ? 1 : 0}&mute=${muted ? 1 : 0}&playsinline=1&rel=0&modestbranding=1&enablejsapi=1`;
  return /^https?:\/\/[^\s/?#]+$/i.test(origin)
    ? `${base}&origin=${encodeURIComponent(origin)}`
    : base;
}

/** YouTube IFrame API postMessage command (also sent harmlessly to TikTok). */
const YOUTUBE_COMMANDS = new Set(['unMute', 'mute', 'pauseVideo', 'playVideo']);

export function youtubeCommand(func) {
  if (!YOUTUBE_COMMANDS.has(func)) return null;
  return JSON.stringify({ event: 'command', func, args: [] });
}

/**
 * Sound state machine: the first tap after a cold start always unmutes (the
 * browser needs a user gesture); later taps toggle mute -> unmute.
 */
export function toggleSoundState(current, unlocked) {
  if (!unlocked) return { soundOn: true, unlocked: true, value: '1' };
  const next = !current;
  return { soundOn: next, unlocked: true, value: next ? '1' : '0' };
}

function normalizeThumbnail(raw, source, videoId) {
  if (source === 'youtube') {
    const fallback = `https://i.ytimg.com/vi/${videoId}/hq720.jpg`;
    if (!isHttpsUrl(raw)) return fallback;
    try {
      const parsed = new URL(raw);
      const hostOk =
        parsed.hostname === 'i.ytimg.com' || parsed.hostname === 'img.youtube.com';
      return hostOk ? parsed.toString() : fallback;
    } catch {
      return fallback;
    }
  }
  if (isHttpsUrl(raw)) return raw.slice(0, 500);
  return '';
}

/** Safe Telegram media asset path: relative `/media/...` or absolute https URL. */
export function normalizeMediaPath(raw) {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value) return '';
  if (value.startsWith('https://')) {
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return '';
      return value.slice(0, 500);
    } catch {
      return '';
    }
  }
  if (
    value.startsWith('/media/') &&
    !value.startsWith('//') &&
    !value.includes('\\') &&
    !value.includes('/../') &&
    !/[\s\u0000-\u001f\u007f]/.test(value)
  ) {
    return value.slice(0, 300);
  }
  return '';
}

export function normMediaType(raw) {
  const value = clean(raw, 12).toLowerCase();
  return value === 'video' || value === 'photo' ? value : '';
}

/** Resolve a normalized media path against the Trends API base. */
/** v1.0 stage 2: media prefetch payload validation (mirrors Kotlin policy). */
export const MEDIA_PREFETCH_MAX = 6;
export const MEDIA_PREFETCH_VIDEO_MAX = 2;
const PREFETCH_POSTER_HOSTS = [
  'ytimg.com',
  'ggpht.com',
  'googleusercontent.com',
  'gstatic.com',
  'tiktokcdn.com',
  'tiktokcdn-us.com',
  'tiktokcdn-eu.com',
  'ttwstatic.com',
  'telegram-cdn.org',
  'telesco.pe',
  'telegram.org',
  'redditmedia.com',
  'redditstatic.com',
];

export function isLocalTrendsMediaUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text || text.length > 1000 || text.includes('..')) return false;
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return false;
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return false;
  const port = parsed.port ? Number(parsed.port) : 80;
  // Loopback only (8790 on device; dev mock may use another loopback port).
  if (!Number.isFinite(port) || port <= 0) return false;
  if (parsed.username || parsed.password) return false;
  return parsed.pathname.startsWith('/media/tg/');
}

export function isAllowedPrefetchPosterUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text || text.length > 1000) return false;
  if (isLocalTrendsMediaUrl(text)) return true;
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  return Boolean(host) && PREFETCH_POSTER_HOSTS.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/** Deduped, validated, capped prefetch payload sent to trends.mediaPrefetch. */
export function buildMediaPrefetchPayload(posters = [], videos = []) {
  const outPosters = [];
  const outVideos = [];
  const seen = new Set();
  const push = (list, value) => {
    if (seen.has(value)) return;
    seen.add(value);
    list.push(value);
  };
  // Reserve room for the next video first; posters fill the remaining slots.
  for (const raw of Array.isArray(videos) ? videos : []) {
    if (outVideos.length >= MEDIA_PREFETCH_VIDEO_MAX) break;
    const url = String(raw ?? '').trim();
    if (isLocalTrendsMediaUrl(url)) push(outVideos, url);
  }
  for (const raw of Array.isArray(posters) ? posters : []) {
    if (outPosters.length + outVideos.length >= MEDIA_PREFETCH_MAX) break;
    const url = String(raw ?? '').trim();
    if (isAllowedPrefetchPosterUrl(url)) push(outPosters, url);
  }
  return { posters: outPosters, videos: outVideos };
}

export function resolveApiAssetUrl(path, apiBase) {
  const safe = normalizeMediaPath(path);
  if (!safe) return '';
  if (safe.startsWith('https://')) return safe;
  return `${resolveApiBase(apiBase)}${safe}`;
}

export function telegramMediaKind(thread) {
  if (!thread || thread.source !== 'telegram') return '';
  if (thread.mediaType !== 'photo' && thread.videoUrl) return 'video';
  if (thread.posterUrl) return 'photo';
  if (isTelegramEmbedUrl(thread.embedUrl)) return 'embed';
  return 'text';
}

export function isTelegramEmbedUrl(raw) {
  if (typeof raw !== 'string' || !raw) return false;
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === 'https:' &&
      hostMatches(parsed.hostname, ['t.me', 'telegram.org']) &&
      parsed.pathname.length > 1
    );
  } catch {
    return false;
  }
}

/** Media threads (youtube/tiktok/telegram embed) can render in the full-bleed player. */
export function isEmbedThread(thread) {
  if (!thread) return false;
  if (thread.source === 'youtube' || thread.source === 'tiktok') return true;
  if (thread.source !== 'telegram') return false;
  const kind = telegramMediaKind(thread);
  return kind === 'video' || kind === 'photo' || kind === 'embed';
}

export function normalizeThread(raw, index = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = clean(raw.source, 16).toLowerCase() || 'youtube';
  if (!THREAD_SOURCES.includes(source)) return null;

  let videoId = clean(raw.videoId, 64);
  if (source === 'youtube') {
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) return null;
  } else if (videoId && !/^[A-Za-z0-9_-]{1,64}$/.test(videoId)) {
    videoId = '';
  }

  const rawEmbed = raw.embedUrl ?? raw.embed_url;
  let embedUrl = '';
  if (source === 'youtube') {
    const allowed = isAllowedEmbedUrl(rawEmbed);
    const hostOk = allowed && hostMatches(new URL(rawEmbed).hostname, ['youtube.com', 'youtube-nocookie.com']);
    embedUrl = hostOk
      ? rawEmbed
      : `https://www.youtube-nocookie.com/embed/${videoId}?rel=0&modestbranding=1`;
  } else if (source === 'tiktok') {
    if (isAllowedEmbedUrl(rawEmbed)) {
      embedUrl = rawEmbed;
    } else if (/^\d{6,25}$/.test(videoId)) {
      embedUrl = `https://www.tiktok.com/embed/v2/${videoId}`;
    }
  } else if (source === 'telegram') {
    if (isTelegramEmbedUrl(rawEmbed)) embedUrl = rawEmbed.slice(0, 500);
  }

  const videoUrl = source === 'telegram' ? normalizeMediaPath(raw.videoUrl ?? raw.video_url) : '';
  const posterUrl = source === 'telegram' ? normalizeMediaPath(raw.posterUrl ?? raw.poster_url) : '';
  const mediaType =
    source === 'telegram'
      ? normMediaType(raw.mediaType ?? raw.media_type) || (videoUrl ? 'video' : posterUrl ? 'photo' : '')
      : '';

  let url = '';
  if (source === 'youtube') {
    // External buttons always open the canonical watch URL (never an embed URL).
    url = youtubeWatchUrl(videoId);
  } else if (isAllowedExternalUrl(raw.url)) {
    try {
      const host = new URL(raw.url).hostname;
      if (hostMatches(host, SOURCE_HOSTS[source])) url = raw.url.slice(0, 500);
    } catch {
      url = '';
    }
  }
  if (!url && source === 'tiktok' && /^\d{6,25}$/.test(videoId)) {
    url = `https://www.tiktok.com/@_/video/${videoId}`;
  }
  if (!url) url = SOURCE_FALLBACK_URL[source];

  const id = clean(raw.id, 48) || clean(videoId, 48) || `${source}-${index}`;
  const status = clean(raw.status, 16) || 'approved';
  const likes = boundedInt(raw.likes, 0, 1_000_000_000) ?? 0;
  const commentsCount = boundedInt(raw.commentsCount, 0, 1_000_000_000) ?? 0;
  return {
    id,
    source,
    videoId,
    url,
    embedUrl,
    videoUrl,
    posterUrl,
    mediaType,
    title: clean(raw.title, MAX_TITLE) || clean(raw.excerpt, MAX_TITLE) || `${source.toUpperCase()} // THREAD`,
    author: clean(raw.author, 120),
    // No duration cap: long videos and multi-hour streams are allowed.
    durationSec: boundedInt(raw.durationSec, 0, 31_536_000),
    viewsText: clean(raw.viewsText, 48),
    publishedText: clean(raw.publishedText, 48),
    thumbnailUrl: normalizeThumbnail(raw.thumbnailUrl, source, videoId),
    excerpt: clean(raw.excerpt, MAX_EXCERPT),
    score: typeof raw.score === 'number' && Number.isFinite(raw.score) ? raw.score : 0,
    status,
    likes,
    liked: raw.liked === true,
    commentsCount,
  };
}

const YOUTUBE_ORIGINS = new Set([
  'https://www.youtube.com',
  'https://www.youtube-nocookie.com',
]);

function classifyPlayerState(raw) {
  const state = boundedInt(raw, -1, 5);
  if (state === 1) return { type: 'playing', state };
  if (state === 3) return { type: 'buffering', state };
  if (state === 0 || state === 2 || state === 5) return { type: 'stopped', state };
  return { type: 'ignored', state: state ?? -1 };
}

/** Parse YouTube IFrame API postMessage payloads from trusted origins only. */
/** Compact sign-in banner only for YouTube when playback never starts/errors. */
export function isYoutubeSigninBanner({
  source = '',
  playing = false,
  phase = 'loading',
  waitedMs = 0,
} = {}) {
  if (source !== 'youtube') return false;
  if (phase === 'error') return true;
  return playing !== true && Number(waitedMs) >= YOUTUBE_SIGNIN_MS;
}

export function classifyYoutubeMessage(origin, data) {
  if (!YOUTUBE_ORIGINS.has(String(origin || ''))) return { type: 'ignored' };
  let message = data;
  if (typeof data === 'string') {
    try {
      message = JSON.parse(data);
    } catch {
      return { type: 'ignored' };
    }
  }
  if (!message || typeof message !== 'object') return { type: 'ignored' };
  if (message.event === 'onReady') return { type: 'ready' };
  if (message.event === 'onError') {
    return { type: 'error', code: boundedInt(message.info, 0, 999) ?? 0 };
  }
  if (message.event === 'onStateChange') return classifyPlayerState(message.info);
  if (message.event === 'infoDelivery' && message.info && typeof message.info === 'object') {
    if (message.info.error || message.info.errorCode) {
      return { type: 'error', code: boundedInt(message.info.errorCode ?? message.info.error, 0, 999) ?? 0 };
    }
    if (message.info.playerState !== undefined) {
      const state = classifyPlayerState(message.info.playerState);
      const currentTime = typeof message.info.currentTime === 'number' && Number.isFinite(message.info.currentTime)
        ? Math.max(0, Math.min(86400, message.info.currentTime))
        : undefined;
      return currentTime === undefined ? state : { ...state, currentTime };
    }
  }
  return { type: 'ignored' };
}

/** Validate the persisted resume position (server slug + thread + feed mode). */
export function parseResume(raw) {
  let value = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return null;
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const slug = clean(value.slug, 100);
  if (!slug) return null;
  return {
    slug,
    threadId: clean(value.threadId, 120),
    sort: safeSort(value.sort),
    region: safeRegion(value.region),
    genre: safeGenre(value.genre),
    index: clampInt(value.index, 0, 100000, 0),
  };
}

export function buildResumeState({
  slug,
  threadId = '',
  sort = 'for_you',
  region = 'AUTO',
  genre = 'ALL',
  index = 0,
} = {}) {
  return parseResume({ slug, threadId, sort, region, genre, index });
}

export function findResumeIndex(items, slug, threadId = '') {
  const list = Array.isArray(items) ? items : [];
  const target = clean(slug, 100);
  if (!target) return -1;
  const wantedThread = clean(threadId, 120);
  if (wantedThread) {
    const exact = list.findIndex((item) => {
      if ((item.slug || item.id) !== target) return false;
      const thread = Array.isArray(item.threads) ? item.threads[0] : null;
      if (!thread) return false;
      return thread.id === wantedThread || threadKey(thread) === wantedThread;
    });
    if (exact >= 0) return exact;
  }
  return list.findIndex((item) => (item.slug || item.id) === target);
}

export function initialVideoState() {
  return { phase: 'loading', retry: 0 };
}

/** Loading/ready/fallback state machine for a single video iframe. */
export function reduceVideoState(state, action) {
  const current = state && typeof state === 'object' ? state : initialVideoState();
  switch (action?.type) {
    case 'reset':
      return { phase: 'loading', retry: 0 };
    case 'retry':
      return { phase: 'loading', retry: (current.retry || 0) + 1 };
    case 'ready':
    case 'buffering':
      return current.phase === 'error' ? current : { ...current, phase: 'ready' };
    case 'error':
      return { ...current, phase: 'error' };
    case 'watchdog':
      return current.phase === 'loading' ? { ...current, phase: 'error' } : current;
    default:
      return current;
  }
}

/** Local watch history key: server slug + thread (new thread on same server = new). */
export function seenThreadKey(server, thread) {
  const slug = server?.slug || server?.id || '';
  return `${slug}:${thread ? threadKey(thread) : 'none'}`;
}

export function parseSeenSet(raw) {
  let value = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return new Set();
    try {
      value = JSON.parse(raw);
    } catch {
      return new Set();
    }
  }
  if (!Array.isArray(value)) return new Set();
  const out = new Set();
  for (const entry of value.slice(-2000)) {
    const key = clean(entry, 160);
    if (key) out.add(key);
  }
  return out;
}

export function serializeSeenSet(set) {
  if (!set || typeof set[Symbol.iterator] !== 'function') return [];
  return [...set].filter((key) => typeof key === 'string' && key).slice(-2000);
}

export function isServerSeen(server, seenSet) {
  if (!server || !seenSet) return false;
  const slug = server.slug || server.id || '';
  const threads = prioritizedThreads(server);
  if (!threads.length) return seenSet.has(`${slug}:none`);
  return threads.every((thread) => seenSet.has(seenThreadKey(server, thread)));
}

export function filterSeenServers(items, seenSet) {
  const list = Array.isArray(items) ? items : [];
  if (!seenSet || seenSet.size === 0) return list;
  return list.filter((server) => !isServerSeen(server, seenSet));
}

/** Filter feed items; if every item was already watched, start a fresh cycle. */
export function filterSeenFeed(items, seenSet) {
  const list = Array.isArray(items) ? items : [];
  const fresh = filterSeenServers(list, seenSet);
  if (fresh.length > 0) return { items: fresh, cycled: false };
  if (list.length > 0 && list.every((server) => isServerSeen(server, seenSet))) {
    return { items: list, cycled: true };
  }
  return { items: fresh, cycled: false };
}

/** Preload window: indices of the next `ahead` cards after the active one. */
/** Stop fetching pages once a full fresh batch is collected or the feed ends. */
export function freshBatchReady({
  freshCount = 0,
  offset = 0,
  serverTotal = 0,
  pageLength = 0,
  minItems = TRENDS_PAGE_LIMIT,
} = {}) {
  return freshCount >= minItems || offset >= serverTotal || pageLength === 0;
}

/** New seen-cycle only after every page was scanned and nothing fresh remains. */
export function shouldStartNewCycle({
  freshCount = 0,
  offset = 0,
  serverTotal = 0,
  rawCount = 0,
} = {}) {
  return freshCount === 0 && rawCount > 0 && offset >= serverTotal;
}

export function preloadWindow(activeIndex, total, ahead = PRELOAD_AHEAD) {
  const indices = new Set();
  const count = Math.max(0, boundedInt(total, 0, 100000) ?? 0);
  const active = boundedInt(activeIndex, 0, 100000) ?? 0;
  for (let i = active + 1; i <= active + ahead && i < count; i += 1) indices.add(i);
  return indices;
}

/** Payload item for POST /v1/seen ({ slug|serverId, threadId? }). */
export function buildSeenItem(server, thread) {
  if (!server) return null;
  const slug = clean(server.slug, 80) || clean(server.id, 48);
  if (!slug) return null;
  const item = { slug };
  if (server.id != null && !server.slug) item.serverId = server.id;
  const threadId = thread ? clean(thread.id, 64) || threadKey(thread) : '';
  if (threadId) item.threadId = threadId;
  return item;
}

export function normalizeSeenItems(items) {
  if (!Array.isArray(items)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of items.slice(0, 100)) {
    if (!raw || typeof raw !== 'object') continue;
    const slug = clean(raw.slug, 80);
    const serverId = raw.serverId ?? raw.server_id;
    if (!slug && (serverId == null || serverId === '')) continue;
    const threadId = clean(raw.threadId ?? raw.thread_id, 64);
    const key = `${slug || serverId}:${threadId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const item = slug ? { slug } : { serverId };
    if (threadId) item.threadId = threadId;
    out.push(item);
  }
  return out;
}

/** Server-level comment counter: serverCommentsCount ?? commentsCount ?? thread fallback. */
/** Legacy thread-comments fallback only for missing/old server-comments endpoints. */
export function isCommentsFallbackCode(code) {
  return ['E_HTTP_404', 'E_HTTP_405', 'E_HTTP_400', 'E_API', 'E_UNSUPPORTED', 'E_INVALID_ARGUMENT'].includes(
    String(code || ''),
  );
}

export function serverCommentCount(server, thread = null) {
  const serverCount = server?.serverCommentsCount ?? server?.commentsCount;
  if (serverCount != null) return Math.max(0, Number(serverCount) || 0);
  return Math.max(0, Number(thread?.commentsCount) || 0);
}

export function onlineLabel(server) {
  const players = boundedInt(server?.players, 0, 1_000_000);
  const max = boundedInt(server?.maxPlayers, 0, 1_000_000);
  if (players == null && max == null) return '—';
  return `${players ?? '—'}/${max ?? '—'}`;
}

/** DOM virtualization: only prev/active/next cards (or active only in low mode). */
export function virtualWindowIndices(activeIndex, total, low = false) {
  const count = Math.max(0, boundedInt(total, 0, 100_000) ?? 0);
  const active = boundedInt(activeIndex, 0, 100_000) ?? 0;
  const indices = new Set();
  if (!count) return indices;
  if (active >= 0 && active < count) indices.add(active);
  if (!low) {
    if (active - 1 >= 0) indices.add(active - 1);
    if (active + 1 < count) indices.add(active + 1);
  }
  return indices;
}

export function progressRatio(clientX, rect) {
  if (!rect || !Number.isFinite(rect.width) || rect.width <= 0) return 0;
  const ratio = (Number(clientX) - rect.left) / rect.width;
  return Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0));
}

export function parseTrendCache(raw, now = Date.now()) {
  if (!raw) return null;
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const ts = Number(value.ts);
  if (!Number.isFinite(ts) || now - ts > CACHE_TTL_MS || ts - now > 60_000) return null;
  if (!Array.isArray(value.items) || !value.items.length) return null;
  const cards = [];
  const seenCards = new Set();
  for (const raw of value.items.slice(0, CACHE_MAX_ITEMS)) {
    const card = normalizeTrendServer(raw, cards.length);
    if (!card) continue;
    const thread = card.threads[0] || null;
    const id = clean(raw?.cardId, 160) || cardIdFor(card, thread);
    if (seenCards.has(id)) continue;
    seenCards.add(id);
    cards.push({
      ...card,
      cardId: id,
      cardKind: thread && isEmbedThread(thread) ? 'video' : 'server',
      threads: thread ? [thread] : [],
    });
  }
  if (!cards.length) return null;
  const total = Math.max(cards.length, boundedInt(value.total, 0, 100_000) ?? cards.length);
  return { items: cards, total, ts };
}

export function buildTrendCache(items, total, now = Date.now()) {
  const list = Array.isArray(items) ? items.slice(0, CACHE_MAX_ITEMS) : [];
  if (!list.length) return null;
  return { v: 1, items: list, total: Math.max(list.length, Number(total) || list.length), ts: now };
}

/** v46b one-time nonce helpers (server anti-abuse). */
export const NONCE_PURPOSES = Object.freeze(['join', 'like', 'comment', 'any']);

export function normalizeNoncePurpose(purpose) {
  const key = String(purpose ?? 'any').trim().toLowerCase();
  return NONCE_PURPOSES.includes(key) ? key : 'any';
}

export function normalizeNonceValue(nonce) {
  if (typeof nonce !== 'string') return '';
  const value = nonce.trim();
  if (!/^\S{8,512}$/.test(value)) return '';
  return value;
}

export function isNonceErrorCode(code) {
  return /^E_NONCE_[A-Z0-9_]+$/i.test(String(code ?? '').trim());
}

export function eventNeedsNonce(name) {
  const key = String(name ?? '').trim().toLowerCase();
  return key === 'join' || key === 'like' || key === 'comment';
}

export function noncePurposeForEvent(name) {
  const key = String(name ?? '').trim().toLowerCase();
  if (key === 'join' || key === 'like' || key === 'comment') return key;
  return 'any';
}

export function createEventId(random = Math.random, now = Date.now) {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
      return `ev-${globalThis.crypto.randomUUID()}`;
    }
  } catch {
    // fall through to deterministic-ish fallback
  }
  const t = Math.trunc(Number(now()) || 0).toString(36);
  const r = Math.trunc(Math.abs(Number(random()) || 0) * 0xffffffff).toString(36);
  return `ev-${t}-${r}`.slice(0, 64);
}

export function buildTelemetryEvent(name, extra = {}) {
  const event = clean(name, 32);
  if (!event) return null;
  const rawId = clean(extra?.eventId, 128);
  const built = { name: event, ts: Date.now(), ...extra };
  if (!built.eventId) built.eventId = createEventId();
  else built.eventId = rawId || built.eventId;
  return built;
}

export function takeEventBatch(queue, max = EVENT_BATCH_MAX) {
  if (!Array.isArray(queue) || !queue.length) return [];
  return queue.splice(0, max);
}

export const EVENT_QUEUE_STORAGE_KEY = 'rustdroid.trends.events.queue';
export const EVENT_QUEUE_MAX = 200;
export const EVENT_QUEUE_TTL_MS = 7 * 24 * 3600 * 1000;

/** Validate persisted telemetry queue entries; drops malformed/expired items. */
export function parseEventQueue(raw, now = Date.now()) {
  let value = raw;
  if (typeof value === 'string') {
    if (!value.trim()) return [];
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const out = [];
  const ids = new Set();
  const minTs = now - EVENT_QUEUE_TTL_MS;
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const name = clean(item.name, 32);
    const ts = Number(item.ts);
    const eventId = clean(item.eventId, 128);
    if (!name || !Number.isFinite(ts) || ts < minTs || ts > now + 300000) continue;
    if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(eventId) || ids.has(eventId)) continue;
    ids.add(eventId);
    out.push({ ...item, name, ts, eventId });
  }
  return out.slice(-EVENT_QUEUE_MAX);
}

export function serializeEventQueue(queue, now = Date.now()) {
  const normalized = parseEventQueue(Array.isArray(queue) ? queue : [], now);
  return JSON.stringify(normalized.slice(-EVENT_QUEUE_MAX));
}

export function threadKey(thread) {
  return `${thread?.source || 'thread'}:${thread?.id || thread?.videoId || '0'}`;
}

export function normalizeTrendServer(raw, index = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const name = clean(raw.name, 80);
  const displayAddress = clean(raw.address, 120);
  const discordInvite = normalizeDiscordInvite(raw.discordInvite);
  const applyUrl = isHttpsUrl(raw.applyUrl) ? raw.applyUrl.slice(0, 500) : '';
  const rawKind = clean(raw.kind, 16).toUpperCase();
  const kind =
    rawKind === 'WHITELIST' || rawKind === 'PUBLIC'
      ? rawKind
      : !displayAddress && (discordInvite || applyUrl)
        ? 'WHITELIST'
        : 'PUBLIC';
  if (!name && !displayAddress && !discordInvite && !applyUrl) return null;
  const threads = [];
  const seen = new Set();
  if (Array.isArray(raw.threads)) {
    for (const entry of raw.threads.slice(0, MAX_THREADS)) {
      const thread = normalizeThread(entry, threads.length);
      if (!thread) continue;
      const key = thread.id;
      if (seen.has(key)) continue;
      seen.add(key);
      threads.push(thread);
    }
  }
  const region = clean(raw.region, 12).toUpperCase();
  const version = clean(raw.version, 24);
  const online = raw.online === true;
  const serverComments = boundedInt(raw.serverCommentsCount, 0, 1_000_000_000);
  const aggregateComments = boundedInt(raw.commentsCount, 0, 1_000_000_000);
  const commentsTotal = boundedInt(raw.commentsTotal, 0, 1_000_000_000) ?? 0;
  const players = boundedInt(raw.players, 0, 1_000_000);
  const maxPlayers = boundedInt(raw.maxPlayers ?? raw.max_players, 0, 1_000_000);
  const reason = clean(raw.reason, 80);
  const reasonCode = clean(raw.reasonCode ?? raw.reason_code, 32).toUpperCase();
  const verified = raw.verified === true;
  const genres = Array.isArray(raw.genres)
    ? [...new Set(raw.genres.map((g) => safeGenre(g)).filter((g) => g !== 'ALL'))].slice(0, 10)
    : [];
  const members = boundedInt(raw.members, 0, 100_000_000);
  return {
    id: clean(raw.id, 48) || `t-${index}`,
    slug: clean(raw.slug, 80) || clean(raw.id, 48) || `server-${index}`,
    name: name || displayAddress || (discordInvite ? `DISCORD // ${discordInvite}` : 'WHITELIST SERVER'),
    address: displayAddress || (kind === 'WHITELIST' ? '' : name),
    votes: boundedInt(raw.votes, 0, 100_000_000) ?? 0,
    position: boundedInt(raw.position, 1, 10_000) ?? index + 1,
    source: clean(raw.source, 24) || 'CZECHCRAFT',
    attribution: clean(raw.attribution, 160) || DATA_ATTRIBUTION,
    region: TREND_REGIONS.includes(region) && region !== 'AUTO' ? region : '',
    version,
    online,
    players,
    maxPlayers,
    reason,
    reasonCode,
    verified,
    serverCommentsCount: serverComments,
    commentsCount: aggregateComments,
    commentsTotal,
    genres,
    kind,
    discordInvite,
    applyUrl,
    members,
    threads,
    demo: raw.demo === true,
  };
}

/** Parse `/v1/trending` JSON into a bounded, sanitized page. */
export function normalizeTrendingResponse(raw, fallback = {}) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!source) return null;
  const rawItems = Array.isArray(source.items) ? source.items.slice(0, MAX_ITEMS) : [];
  const items = [];
  const seen = new Set();
  rawItems.forEach((entry, index) => {
    const server = normalizeTrendServer(entry, index);
    if (!server) return;
    const key = server.slug || server.id;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(server);
  });
  if (!items.length && !Array.isArray(source.items)) return null;
  const providerAttribution = items.find((item) => item.attribution)?.attribution || DATA_ATTRIBUTION;
  return {
    items,
    total: Math.max(items.length, boundedInt(source.total, 0, 100_000) ?? items.length),
    limit: boundedInt(source.limit, 1, 60) ?? boundedInt(fallback.limit, 1, 60) ?? TRENDS_PAGE_LIMIT,
    offset: boundedInt(source.offset, 0, 100_000) ?? boundedInt(fallback.offset, 0, 100_000) ?? 0,
    attribution: clean(source.attribution, 160) || providerAttribution,
    providerAttribution,
    resolving: boundedInt(source.resolving, 0, 100_000) ?? 0,
    seed: clean(source.seed, 40),
    query: normalizeSearchQuery(source.query),
    suggestedQuery: normalizeSearchQuery(source.suggestedQuery ?? source.suggested_query ?? ''),
    refresh: source.refresh === true,
    enqueued: boundedInt(source.enqueued, 0, 100_000) ?? 0,
    seenExhausted: source.seenExhausted === true || source.seen_exhausted === true,
    personalized: source.personalized === true,
    serverSeen:
      source.personalized === true ||
      source.seenExhausted === true ||
      source.seen_exhausted === true,
    demo: source.demo === true,
  };
}

/** Decide whether the feed should schedule a soft background poll. */
export function planTrendsPoll({
  resolving = 0,
  errorCount = 0,
  hidden = false,
  lifecycle = true,
  demo = false,
  loading = false,
} = {}) {
  const queue = boundedInt(resolving, 0, 100_000) ?? 0;
  if (demo || hidden || !lifecycle || loading || queue <= 0 || errorCount >= POLL_MAX_ERRORS) {
    return { poll: false, delayMs: 0 };
  }
  return {
    poll: true,
    delayMs: Math.max(POLL_MIN_MS, POLL_BASE_MS + Math.max(0, errorCount) * 400),
  };
}

/** Find the active server by slug/id, else clamp to the nearest index. */
/** Poll merge position: stay at top after refresh unless the user navigated. */
export function resolvePollActiveIndex(items, activeSlug, prevIndex, atTop = false) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return 0;
  if (atTop) return 0;
  return resolveActiveIndex(list, activeSlug, prevIndex);
}

export function resolveActiveIndex(items, slug, fallbackIndex = 0) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return 0;
  const target = clean(slug, 160);
  let index = list.findIndex((item) => item.cardId && item.cardId === target);
  if (index < 0) index = list.findIndex((item) => (item.slug || item.id) === target);
  if (index >= 0) return index;
  return Math.min(Math.max(0, fallbackIndex), list.length - 1);
}

/** Deterministic per-video card id: slug::threadId (or slug::none). */
export function cardIdFor(server, thread = null) {
  const slug = clean(server?.slug, 80) || clean(server?.id, 48);
  if (!slug) return '';
  const picked =
    thread ||
    (Array.isArray(server?.threads) && server.threads.length ? server.threads[0] : null);
  const threadId = picked ? clean(picked.id, 64) || threadKey(picked) : '';
  return `${slug}::${threadId || 'none'}`;
}

export function cardKeyOf(item) {
  if (!item) return '';
  return clean(item.cardId, 160) || cardIdFor(item);
}

/**
 * v47 expand server feed items into one-video cards.
 * Each server contributes its first `limit` threads as a contiguous cluster
 * of cards. Remaining threads are round-robin interleaved across servers and
 * spread evenly into gaps after each cluster (never splitting a top cluster).
 * Deterministic for the same API order/seed.
 */
export function expandServersToCards(items, limit = 5) {
  const list = Array.isArray(items) ? items : [];
  const perServer = Math.max(1, boundedInt(limit, 1, 50) ?? 5);
  const clusters = [];
  for (const server of list) {
    if (!server || typeof server !== 'object') continue;
    const threads = prioritizedThreads(server);
    const topThreads = threads.slice(0, perServer);
    const rest = threads.slice(perServer);
    const makeCard = (thread) => ({
      ...server,
      threads: thread ? [thread] : [],
      cardId: cardIdFor(server, thread),
      cardKind: thread && isEmbedThread(thread) ? 'video' : 'server',
    });
    const top = topThreads.length ? topThreads.map(makeCard) : [makeCard(null)];
    clusters.push({ server, slug: server.slug || server.id, top, rest });
  }
  if (!clusters.length) return [];
  // Round-robin leftovers, max 2 in a row from one server while others have work.
  const sources = clusters
    .filter((cluster) => cluster.rest.length)
    .map((cluster) => ({ server: cluster.server, slug: cluster.slug, queue: [...cluster.rest] }));
  const leftover = [];
  let lastSlug = '';
  while (sources.some((source) => source.queue.length)) {
    // Round-robin one per server; prefer a different server than the previous card.
    let picked = sources.find(
      (source) => source.queue.length && source.slug !== lastSlug,
    );
    if (!picked) picked = sources.find((source) => source.queue.length);
    const thread = picked.queue.shift();
    leftover.push({
      ...picked.server,
      threads: [thread],
      cardId: cardIdFor(picked.server, thread),
      cardKind: isEmbedThread(thread) ? 'video' : 'server',
    });
    lastSlug = picked.slug;
  }
  // Spread leftovers evenly into gaps after clusters (tail gap when one cluster).
  const gapCount = clusters.length;
  const base = Math.floor(leftover.length / gapCount);
  const extra = leftover.length % gapCount;
  const chunks = [];
  let cursor = 0;
  for (let i = 0; i < gapCount; i += 1) {
    const size = base + (i < extra ? 1 : 0);
    chunks.push(leftover.slice(cursor, cursor + size));
    cursor += size;
  }
  const cards = [];
  const seen = new Set();
  const pushCard = (card) => {
    const key = card.cardId || cardIdFor(card);
    if (!key || seen.has(key)) return;
    seen.add(key);
    cards.push(card);
  };
  clusters.forEach((cluster, index) => {
    cluster.top.forEach(pushCard);
    chunks[index].forEach(pushCard);
  });
  return cards;
}

/**
 * Refresh a visible feed page without dropping already-loaded tail items or
 * the active card. New items from the server are prepended in server order.
 */
export function mergeResolvedPage(existing, page) {
  const prev = Array.isArray(existing) ? existing : [];
  const incoming = Array.isArray(page?.items) ? page.items : [];
  const seen = new Set();
  const items = [];
  for (const item of incoming) {
    const key = item.cardId || item.slug || item.id;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  for (const item of prev) {
    const key = item.cardId || item.slug || item.id;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  return {
    items,
    total: Math.max(items.length, page?.total ?? items.length),
  };
}

export function mergeTrendsPage(existing, page) {
  const out = Array.isArray(existing) ? [...existing] : [];
  const seen = new Set(out.map((item) => item.cardId || item.slug || item.id));
  let added = 0;
  for (const item of page?.items || []) {
    const key = item.cardId || item.slug || item.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    added += 1;
  }
  const total = Math.max(out.length, page?.total ?? out.length);
  return {
    items: out,
    added,
    total,
    // A fully-overlapping page (head shifted by a poll) must not lock the feed.
    hasMore: out.length < total,
  };
}

function demoThread(partial) {
  return normalizeThread({ status: 'approved', score: 1, ...partial });
}

function demoServer(partial) {
  return normalizeTrendServer({ attribution: 'OFFLINE DEMO // SAMPLE DATA', demo: true, ...partial });
}

/** Offline demo: honest HUD cards with one thread per source (marked DEMO). */
export const MOCK_TRENDING = Object.freeze({
  items: [
    demoServer({
      id: 'demo-1',
      slug: 'demo-cobblehaven',
      name: 'COBBLEHAVEN // DEMO',
      address: 'cobblehaven.demo:25565',
      votes: 4200,
      position: 1,
      source: 'DEMO',
      region: 'EU',
      threads: [
        demoThread({
          id: 'yt-demo-1',
          source: 'youtube',
          videoId: 'QC1pzw0Yt8s',
          title: 'Cobblehaven — spawn tour',
          author: 'DEMO CHANNEL',
          publishedText: '5 MO AGO',
          viewsText: '12K VIEWS',
          likes: 128,
          commentsCount: 14,
        }),
        demoThread({
          id: 'tg-demo-1',
          source: 'telegram',
          title: 'Cobblehaven weekly update',
          author: '@cobblehaven_demo',
          url: 'https://t.me/cobblehaven_demo/42',
          excerpt: 'New spawn district, winter event and server-side tweaks are live. Demo post.',
          likes: 31,
          commentsCount: 2,
        }),
      ],
    }),
    demoServer({
      id: 'demo-2',
      slug: 'demo-ashen-reach',
      name: 'ASHEN REACH // DEMO',
      address: 'ashen-reach.demo:25565',
      votes: 3100,
      position: 2,
      source: 'DEMO',
      region: 'US',
      threads: [
        demoThread({
          id: 'tt-demo-1',
          source: 'tiktok',
          videoId: '7300000000000000000',
          title: 'Ashen Reach PvP clutch',
          author: '@ashenreach.demo',
          url: 'https://www.tiktok.com/@ashenreach.demo/video/7300000000000000000',
          embedUrl: 'https://www.tiktok.com/embed/v2/7300000000000000000',
          excerpt: 'Ashen Reach PvP clutch // demo clip',
          likes: 204,
          commentsCount: 9,
        }),
      ],
    }),
    demoServer({
      id: 'demo-3',
      slug: 'demo-northgate',
      name: 'NORTHGATE // DEMO',
      address: 'northgate.demo:25565',
      votes: 1800,
      position: 3,
      source: 'DEMO',
      region: 'EU',
      threads: [
        demoThread({
          id: 'tg-demo-2',
          source: 'telegram',
          title: 'Northgate season 4 announcement',
          author: '@northgate_demo',
          url: 'https://t.me/northgate_demo/77',
          excerpt: 'Season 4 starts Friday — new map, custom loot tables and a fresh rank ladder. Demo post.',
          likes: 48,
          commentsCount: 5,
        }),
      ],
    }),
    demoServer({
      id: 'demo-4',
      slug: 'demo-redwood',
      name: 'REDWOOD SMP // DEMO',
      address: 'redwood.demo:25565',
      votes: 1200,
      position: 4,
      source: 'DEMO',
      region: 'US',
      threads: [
        demoThread({
          id: 'rd-demo-1',
          source: 'reddit',
          title: 'Redwood SMP — looking for builders for season 2',
          author: 'u/redwood_demo',
          url: 'https://www.reddit.com/r/Minecraft/comments/demo/redwood_smp/',
          excerpt: 'Whitelisted vanilla+ community, weekly events, active player base. Demo post.',
          likes: 76,
          commentsCount: 11,
        }),
      ],
    }),
    demoServer({
      id: 'demo-5',
      slug: 'demo-harbor',
      name: 'HARBOR 2CH // DEMO',
      address: 'harbor.demo:25565',
      votes: 940,
      position: 5,
      source: 'DEMO',
      region: 'RU',
      threads: [
        demoThread({
          id: 'dv-demo-1',
          source: '2ch',
          title: 'Harbor anon thread',
          author: 'Аноним',
          url: 'https://2ch.hk/mc/res/123456.html',
          excerpt: 'Обсуждение сервера Harbor: сборка, правила, набор игроков. Demo post.',
          likes: 19,
          commentsCount: 4,
        }),
      ],
    }),
  ],
  total: 5,
  limit: TRENDS_PAGE_LIMIT,
  offset: 0,
  attribution: 'OFFLINE DEMO // SAMPLE DATA',
  demo: true,
});

export function mockTrendingPage({
  limit = TRENDS_PAGE_LIMIT,
  offset = 0,
  sort = 'for_you',
} = {}) {
  const start = Math.max(0, boundedInt(offset, 0, 100_000) ?? 0);
  const size = Math.min(60, Math.max(1, boundedInt(limit, 1, 60) ?? TRENDS_PAGE_LIMIT));
  let items = [...MOCK_TRENDING.items];
  if (sort === 'trending') items.sort((a, b) => b.votes - a.votes);
  else if (sort === 'new') items.reverse();
  return {
    ...MOCK_TRENDING,
    items: start === 0 ? items.slice(0, size) : [],
    total: items.length,
    limit: size,
    offset: start,
    resolving: 0,
    demo: true,
  };
}

/** Media threads first (youtube/tiktok/telegram-embed); text only as fallback. */
export function prioritizedThreads(server) {
  const threads = Array.isArray(server?.threads) ? server.threads : [];
  const video = threads.filter((thread) => isEmbedThread(thread));
  return video.length ? video : threads;
}

export function pickPrimaryThread(server) {
  const threads = prioritizedThreads(server);
  if (!threads.length) return null;
  return [...threads].sort((a, b) => (b.score || 0) - (a.score || 0))[0];
}

export function primaryThread(server) {
  return pickPrimaryThread(server);
}

/** Replace the thread with matching id inside a server (immutable). */
export function updateServerThread(server, threadId, updater) {
  if (!server || !Array.isArray(server.threads)) return server;
  let changed = false;
  const threads = server.threads.map((thread) => {
    if (thread.id !== threadId) return thread;
    const next = updater(thread);
    if (next !== thread) changed = true;
    return next;
  });
  return changed ? { ...server, threads } : server;
}

/** Optimistic like toggle for a thread: flips `liked` and adjusts `likes`. */
export function applyLikeOptimistic(thread, like) {
  if (!thread) return thread;
  const nextLiked = typeof like === 'boolean' ? like : !thread.liked;
  if (nextLiked === thread.liked) return thread;
  const delta = nextLiked ? 1 : -1;
  return {
    ...thread,
    liked: nextLiked,
    likes: Math.max(0, (boundedInt(thread.likes, 0, 1_000_000_000) ?? 0) + delta),
  };
}

/** Apply an authoritative server like result (also used for rollback). */
export function applyLikeResult(thread, result) {
  if (!thread || !result) return thread;
  const likes = boundedInt(result.likes, 0, 1_000_000_000);
  return {
    ...thread,
    liked: result.liked === true,
    likes: likes ?? thread.likes ?? 0,
  };
}

/** Full description body for a thread (excerpt for social sources, '' for video). */
export function threadDescription(thread) {
  if (!thread) return '';
  const excerpt = clean(thread.excerpt, 2000);
  if (excerpt) return excerpt;
  if (isEmbedThread(thread)) return '';
  return clean(thread.title, 2000);
}

export function normalizeComment(raw, index = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const text = clean(raw.text, COMMENT_MAX);
  if (!text) return null;
  return {
    id: clean(raw.id, 64) || `c-${index}`,
    author: clean(raw.author, 24) || 'guest',
    text,
    createdAt: clean(raw.createdAt, 40),
  };
}

export function normalizeCommentsResponse(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!source || !Array.isArray(source.comments)) return null;
  const list = source.comments.slice(0, MAX_COMMENTS);
  const comments = [];
  const seen = new Set();
  list.forEach((entry, index) => {
    const comment = normalizeComment(entry, index);
    if (!comment || seen.has(comment.id)) return;
    seen.add(comment.id);
    comments.push(comment);
  });
  const count = Math.max(
    comments.length,
    boundedInt(source.count, 0, 1_000_000_000) ?? comments.length,
  );
  return { comments, count };
}

export function buildCommentPayload(clientId, text, author = 'guest') {
  const cleaned = String(text ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return { ok: false, code: 'E_EMPTY' };
  if (cleaned.length > COMMENT_MAX) return { ok: false, code: 'E_TOO_LONG' };
  const payload = { text: cleaned, author: clean(author, 24) || 'guest' };
  if (typeof clientId === 'string' && clientId) payload.clientId = clientId;
  return { ok: true, payload };
}

export function appendComment(list, comment, count) {
  const existing = Array.isArray(list) ? [...list] : [];
  const normalized = normalizeComment(comment, existing.length);
  if (normalized && !existing.some((item) => item.id === normalized.id)) {
    existing.push(normalized);
  }
  const nextCount = Math.max(
    existing.length,
    boundedInt(count, 0, 1_000_000_000) ?? existing.length,
  );
  return { comments: existing, count: nextCount };
}

export function votesLabel(votes) {
  const value = boundedInt(votes, 0, 100_000_000) ?? 0;
  return value.toLocaleString('en-US');
}

export function countLabel(count) {
  const value = boundedInt(count, 0, 1_000_000_000) ?? 0;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (value >= 10_000) return `${(value / 1000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(value);
}

/** Compact HUD metric: zero hides, 1200 -> 1.2K (v46 counters). */
export function metricLabel(count) {
  const value = boundedInt(count, 0, 1_000_000_000);
  if (value == null || value <= 0) return '';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(value);
}

/** v46 card meta line: version, online, first genre only. */
export function serverMetaLine(server) {
  if (!server) return '';
  const version = server.version ? `v${server.version}` : 'v—';
  const online = onlineLabel(server);
  const genre =
    Array.isArray(server.genres) && server.genres.length
      ? String(server.genres[0]).toUpperCase()
      : '';
  return [version, online && online !== '—' ? online : '', genre].filter(Boolean).join(' · ');
}

export const LONG_PRESS_MS = 500;
export const WHITELIST_STORAGE_KEY = 'rustdroid.trends.whitelist';

export function parseWhitelistOnly(value) {
  return value === true || value === '1' || value === 'true';
}

export function activeFilterCount({
  genre = 'ALL',
  regionPref = 'AUTO',
  whitelistOnly = false,
  version = 'ANY',
  onlineOnly = false,
  lang = 'ANY',
  tag = '',
  collection = '',
} = {}) {
  return (
    (safeGenre(genre) !== 'ALL' ? 1 : 0) +
    (safeRegion(regionPref) !== 'AUTO' ? 1 : 0) +
    (whitelistOnly ? 1 : 0) +
    (safeVersion(version) !== 'ANY' ? 1 : 0) +
    (onlineOnly ? 1 : 0) +
    (safeLang(lang) !== 'ANY' ? 1 : 0) +
    (normalizeTag(tag) ? 1 : 0) +
    (safeCollection(collection) ? 1 : 0)
  );
}

export function filterWhitelistServers(items, whitelistOnly = false) {
  if (!Array.isArray(items)) return [];
  if (!whitelistOnly) return items;
  return items.filter((item) => isWhitelistServer(item));
}

export function sourceOpenLabel(source) {
  const key = String(source || '').toLowerCase();
  if (key === 'youtube') return 'OPEN IN YOUTUBE';
  if (key === 'tiktok') return 'OPEN IN TIKTOK';
  if (key === 'telegram') return 'OPEN IN TELEGRAM';
  if (key === 'reddit') return 'OPEN REDDIT';
  if (key === '2ch') return 'OPEN 2CH';
  return 'OPEN SOURCE';
}

export function savedAddressSet(payload) {
  return new Set(normalizeSavedServers(payload).map((server) => server.address));
}

/** Canonical address key used to match trend rows with saved rows. */
export function savedKey(address) {
  return normalizeAddress(address) || clean(address, 120);
}

/** Add a trend server to the launcher's saved-servers payload (pure). */
export function addTrendToSaved(payload, server) {
  const current = normalizeSavedServers(payload);
  const entry = toSavedEntry(
    { name: server?.name, address: server?.address, online: false },
    current,
  );
  if (!entry) {
    const address = normalizeAddress(server?.address);
    const duplicate = address && current.some((item) => item.address === address);
    return {
      ok: false,
      code: duplicate ? 'E_DUPLICATE' : 'E_INVALID_ADDRESS',
      saved: current,
      payload: { v: 1, servers: current },
    };
  }
  const saved = [...current, entry];
  return { ok: true, saved, payload: { v: 1, servers: saved } };
}

/* ---------- v58: local liked-videos catalog (rustdroid.trends.liked) ---------- */

export function likedEntryKey(entry) {
  if (!entry || typeof entry !== 'object') return '';
  const slug = clean(entry.slug, 80);
  const threadId = clean(entry.threadId, 160);
  if (!slug) return '';
  return `${slug}::${threadId}`;
}

/** Normalize one liked-video catalog entry; null if it cannot be identified. */
export function normalizeLikedEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const slug = clean(raw.slug, 80);
  if (!slug) return null;
  const serverName = clean(raw.serverName, 120);
  const address = clean(raw.address, 120);
  const threadId = clean(raw.threadId, 160);
  const title = clean(raw.title, 300);
  if (!serverName && !address && !threadId && !title) return null;
  const discordInvite = normalizeDiscordInvite(raw.discordInvite);
  const applyUrl = isHttpsUrl(raw.applyUrl) ? String(raw.applyUrl).slice(0, 500) : '';
  const rawKind = clean(raw.kind, 16).toUpperCase();
  const kind =
    rawKind === 'WHITELIST' || rawKind === 'PUBLIC'
      ? rawKind
      : !address && (discordInvite || applyUrl)
        ? 'WHITELIST'
        : 'PUBLIC';
  const tsNumber = Number(raw.ts);
  const ts = Number.isFinite(tsNumber) && tsNumber > 0 ? Math.trunc(tsNumber) : 0;
  return {
    slug,
    serverName,
    address,
    kind,
    discordInvite,
    applyUrl,
    version: clean(raw.version, 24),
    threadId,
    title,
    source: clean(raw.source, 24).toLowerCase(),
    ts,
  };
}

/** Build a catalog entry from a feed server + thread (requires slug/threadId/title). */
export function likedEntryFrom(server, thread, ts = Date.now()) {
  if (!server || !thread) return null;
  const slug = clean(server.slug || server.id, 80);
  const threadId = clean(thread.id || thread.videoId, 160);
  const title = clean(thread.title, 300);
  if (!slug || !threadId || !title) return null;
  const stamp = Number.isFinite(Number(ts)) && Number(ts) > 0 ? Math.trunc(Number(ts)) : Date.now();
  return normalizeLikedEntry({
    slug,
    serverName: server.name,
    address: server.address,
    kind: server.kind,
    discordInvite: server.discordInvite,
    applyUrl: server.applyUrl,
    version: server.version,
    threadId,
    title,
    source: thread.source,
    ts: stamp,
  });
}

/** Parse localStorage/array catalog: safe JSON, dedupe slug+threadId, newest first, ≤200. */
export function parseLikedCatalog(raw) {
  let value = raw;
  if (typeof value === 'string') {
    if (!value.trim()) return [];
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) value = value.entries;
  if (!Array.isArray(value)) return [];
  const map = new Map();
  for (const item of value.slice(0, LIKED_MAX * 4)) {
    const entry = normalizeLikedEntry(item);
    if (!entry) continue;
    const key = likedEntryKey(entry);
    if (!key) continue;
    const prev = map.get(key);
    if (!prev || entry.ts >= prev.ts) map.set(key, entry);
  }
  return [...map.values()]
    .sort((a, b) => b.ts - a.ts)
    .slice(0, LIKED_MAX);
}

/** Add/update a liked entry: duplicate slug+threadId refreshes ts/title in place. */
export function addLikedEntry(catalog, entry, now = Date.now()) {
  const base = parseLikedCatalog(catalog);
  if (!entry || typeof entry !== 'object') return base;
  const stamp = Number.isFinite(Number(entry.ts)) && Number(entry.ts) > 0 ? Math.trunc(Number(entry.ts)) : Math.trunc(Number(now) || 0);
  const incoming = normalizeLikedEntry({ ...entry, ts: stamp });
  if (!incoming) return base;
  const key = likedEntryKey(incoming);
  const existing = base.find((item) => likedEntryKey(item) === key) || null;
  let nextEntry = incoming;
  if (existing) {
    nextEntry = { ...existing };
    for (const field of ['serverName', 'address', 'discordInvite', 'applyUrl', 'version', 'threadId', 'title', 'source']) {
      if (incoming[field]) nextEntry[field] = incoming[field];
    }
    if (incoming.address || incoming.discordInvite || incoming.applyUrl) nextEntry.kind = incoming.kind;
    else nextEntry.kind = existing.kind;
    nextEntry.ts = incoming.ts || existing.ts;
  }
  return [nextEntry, ...base.filter((item) => likedEntryKey(item) !== key)]
    .sort((a, b) => b.ts - a.ts)
    .slice(0, LIKED_MAX);
}

/** Remove by slug+threadId (or by entry object); returns a normalized catalog. */
export function removeLikedEntry(catalog, target, threadId) {
  const base = parseLikedCatalog(catalog);
  const slug = clean(typeof target === 'object' && target ? target.slug : target, 80);
  const tid = clean(typeof target === 'object' && target ? target.threadId : threadId, 160);
  if (!slug) return base;
  const key = `${slug}::${tid}`;
  return base.filter((item) => likedEntryKey(item) !== key);
}

/** Add feed threads returned with liked:true if they are not in the catalog yet. */
export function addLikedFromItems(catalog, items, now = Date.now()) {
  const base = parseLikedCatalog(catalog);
  const keys = new Set(base.map((item) => likedEntryKey(item)));
  const additions = [];
  for (const server of Array.isArray(items) ? items : []) {
    const threads = Array.isArray(server?.threads) ? server.threads : [];
    for (const thread of threads) {
      if (!thread || thread.liked !== true) continue;
      const entry = likedEntryFrom(server, thread, now);
      if (!entry) continue;
      const key = likedEntryKey(entry);
      if (!key || keys.has(key)) continue;
      keys.add(key);
      additions.push(entry);
    }
  }
  if (!additions.length) return base;
  return additions.reduce((acc, entry) => addLikedEntry(acc, entry, now), base);
}

/** Rebuild a minimal server object for JOIN/APPLY from a stored liked entry. */
export function likedEntryToServer(entry) {
  const normalized = normalizeLikedEntry(entry);
  if (!normalized) return null;
  return {
    id: normalized.slug,
    slug: normalized.slug,
    name: normalized.serverName || normalized.address || normalized.slug,
    address: normalized.address,
    kind: normalized.kind,
    discordInvite: normalized.discordInvite,
    applyUrl: normalized.applyUrl,
    version: normalized.version,
    threads: [],
  };
}

/** Whether a stored entry still has a usable JOIN/APPLY target. */
export function likedJoinAvailable(entry) {
  const server = likedEntryToServer(entry);
  if (!server) return false;
  if (isWhitelistServer(server)) return Boolean(whitelistActionUrl(server));
  return Boolean(buildJoinPayload(server));
}

/** YYYY-MM-DD label for a liked entry timestamp. */
export function likedDateLabel(ts) {
  const value = Number(ts);
  if (!Number.isFinite(value) || value <= 0) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

export function buildJoinPayload(server) {
  if (!server) return null;
  const name = clean(server.name, 48);
  const address = normalizeAddress(server.address) || clean(server.address, 120);
  if (!address) return null;
  return { name: name || address, address };
}

export function threadSummary(server) {
  const threads = Array.isArray(server?.threads) ? server.threads : [];
  if (!threads.length) return 'HUD CARD';
  const sources = [...new Set(threads.map((thread) => thread.source.toUpperCase()))];
  return `${threads.length} THREAD${threads.length === 1 ? '' : 'S'} · ${sources.join('/')}`;
}
