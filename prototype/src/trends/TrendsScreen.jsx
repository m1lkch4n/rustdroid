// RUSTDROID MineThreads — portrait short-video HUD feed. No-Box: hairline frame,
// 45° cuts, kinetic display type + mono telemetry, orange signal accent.
// Data: Czech-Craft.eu · Modrinth · Minehut · Reddit · 2ch · Telegram ·
// YouTube/TikTok official embeds via the local RUSTDROID MineThreads API.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  COMMENT_MAX,
  DATA_ATTRIBUTION,
  COLLECTION_STORAGE_KEY,
  CLIENT_ID_STORAGE_KEY,
  GENRE_STORAGE_KEY,
  LANG_STORAGE_KEY,
  LONG_PRESS_MS,
  ONLINE_STORAGE_KEY,
  SEARCH_HISTORY_STORAGE_KEY,
  SEARCH_RECENT_STORAGE_KEY,
  TAG_MAX_CHARS,
  TAG_STORAGE_KEY,
  TREND_COLLECTIONS,
  TREND_FILTER_GENRES,
  TREND_LANGUAGES,
  TREND_VERSIONS,
  VERSION_STORAGE_KEY,
  POLL_MAX_ERRORS,
  PRELOAD_AHEAD,
  REGION_STORAGE_KEY,
  RESUME_STORAGE_KEY,
  SEEN_STORAGE_KEY,
  SOUND_STORAGE_KEY,
  SORT_STORAGE_KEY,
  SOURCE_ATTRIBUTION,
  TREND_GENRES,
  TREND_REGIONS,
  TREND_SORTS,
  TREND_SORT_LABELS,
  TRENDS_ATTRIBUTION,
  TRENDS_PAGE_LIMIT,
  VIDEO_GRACE_MS,
  VIDEO_WATCHDOG_MS,
  WHITELIST_STORAGE_KEY,
  YOUTUBE_SIGNIN_MS,
  activeFilterCount,
  LIKED_STORAGE_KEY,
  addLikedEntry,
  addLikedFromItems,
  likedDateLabel,
  likedEntryFrom,
  likedEntryKey,
  likedEntryToServer,
  likedJoinAvailable,
  parseLikedCatalog,
  removeLikedEntry,
  appendComment,
  applyLikeOptimistic,
  applyLikeResult,
  buildCommentPayload,
  buildJoinPayload,
  EVENT_BATCH_FLUSH,
  EVENT_QUEUE_MAX,
  EVENT_QUEUE_STORAGE_KEY,
  CACHE_STORAGE_KEY,
  buildResumeState,
  buildSeenItem,
  buildTelemetryEvent,
  buildTrendCache,
  cardKeyOf,
  classifyYoutubeMessage,
  countLabel,
  createTrendSeed,
  isSearchQueryActive,
  ensureClientId,
  eventNeedsNonce,
  expandServersToCards,
  filterSeenServers,
  filterWhitelistServers,
  findResumeIndex,
  freshBatchReady,
  initialVideoState,
  isAllowedExternalUrl,
  isCommentsFallbackCode,
  isEmbedThread,
  isYoutubeSigninBanner,
  onlineLabel,
  serverCommentCount,
  resolveApiAssetUrl,
  isWhitelistServer,
  mergeResolvedPage,
  mergeTrendsPage,
  metricLabel,
  mockTrendingPage,
  nextRegion,
  noncePurposeForEvent,
  normalizeComment,
  normalizeSearchQuery,
  normalizeTag,
  parseSearchHistory,
  parseSearchRecent,
  parseEventQueue,
  parseResume,
  parseSeenSet,
  parseTrendCache,
  parseWhitelistOnly,
  pickPrimaryThread,
  resolvePollActiveIndex,
  virtualWindowIndices,
  planTrendsPoll,
  progressRatio,
  preloadWindow,
  reduceVideoState,
  prioritizedThreads,
  resolveActiveIndex,
  pushSearchHistory,
  pushSearchRecent,
  resolveRegion,
  safeCollection,
  safeGenre,
  safeLang,
  safeVersion,
  safeRegion,
  safeSort,
  shouldStartNewCycle,
  seenThreadKey,
  sourceOpenLabel,
  serverMetaLine,
  threadDescription,
  serializeEventQueue,
  serializeSeenSet,
  takeEventBatch,
  telegramMediaKind,
  threadKey,
  toggleSoundState,
  whitelistActionUrl,
  updateServerThread,
  votesLabel,
  youtubeCommand,
  youtubeEmbedSrc,
} from './model.js';
import { haptic } from '../lib/native.js';
import {
  fetchComments,
  fetchServerComments,
  fetchTrendingPage,
  getApiBase,
  prefetchTrendsMedia,
  deleteProfileData,
  postEvents,
  postNotInterested,
  postSeen,
  resetProfile,
  postComment,
  postServerComment,
  reportThread,
  requestClose,
  requestJoin,
  requestLike,
  requestOpenExternal,
  withNonce,
} from './api.js';
import './trends.css';
import { LOCALE_STORAGE_KEY, normalizeLocale, resolveLocale, setDocumentLocale, t } from './i18n.js';

// Interactive states are defined in trends.css: :focus-visible ring, :hover
// (fine pointers only), :active pressed feedback and :disabled/aria-disabled.

const EMBED_SOURCES = new Set(['youtube', 'tiktok', 'telegram']);
const WATCH_THRESHOLDS = [
  { pct: 25, ratio: 0.25 },
  { pct: 50, ratio: 0.5 },
  { pct: 75, ratio: 0.75 },
  { pct: 100, ratio: 0.98 },
];

function readStorage(key, fallback = '') {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore blocked storage
  }
}

function hashServerSlug() {
  try {
    const match = /(?:^#|&)server=([A-Za-z0-9._-]{1,80})/.exec(
      typeof window !== 'undefined' ? window.location.hash || '' : '',
    );
    return match ? match[1] : '';
  } catch {
    return '';
  }
}

function browserEnv() {
  const language = typeof navigator !== 'undefined' ? navigator.language || '' : '';
  let timeZone = '';
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    timeZone = '';
  }
  return { language, timeZone };
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

const initials = (name) =>
  String(name || '?')
    .replace(/[^a-z0-9]/gi, '')
    .slice(0, 2)
    .toUpperCase() || '?';

function commentTime(createdAt) {
  if (!createdAt) return 'NOW';
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return String(createdAt).slice(0, 16);
  return date.toISOString().slice(0, 16).replace('T', ' ');
}

function Icon({ name }) {
  const paths = {
    join: <path d="M10 4h8v16h-8M4 12h11M12 8l4 4-4 4" />,
    liked: (
      <>
        <path d="M10 19.5S3.5 15.6 3.5 10.4A3.7 3.7 0 0 1 10 7.9a3.7 3.7 0 0 1 6.5 2.5C16.5 15.6 10 19.5 10 19.5z" />
        <path d="M18.5 6h2.5M18.5 10h2.5M18.5 14h2.5" />
      </>
    ),
    info: (
      <>
        <path d="M12 4a8 8 0 1 0 0 16a8 8 0 0 0 0-16z" />
        <path d="M12 11v5M12 7.6v.4" />
      </>
    ),
    external: <path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" />,
    refresh: <path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" />,
    search: <><circle cx="10.5" cy="10.5" r="6" /><path d="m15 15 5 5" /></>,
    sound: (
      <>
        <path d="M4 9h3l4-4v14l-4-4H4z" />
        <path d="M15 9a4 4 0 0 1 0 6M17.5 6.5a7.5 7.5 0 0 1 0 11" />
      </>
    ),
    muted: (
      <>
        <path d="M4 9h3l4-4v14l-4-4H4z" />
        <path d="m15 9 6 6M21 9l-6 6" />
      </>
    ),
    youtube: <path d="M8 6v12l10-6z" />,
    play: <path d="M9 6v12l9-6z" />,
    heart: <path d="M12 20s-7-4.4-7-9.5A3.9 3.9 0 0 1 12 8a3.9 3.9 0 0 1 7 2.5C19 15.6 12 20 12 20z" />,
    comment: <path d="M5 5h14v10H9l-4 4z" />,
    share: <path d="M15 5l5 5-5 5M20 10H10a5 5 0 0 0-5 5v3" />,
    flag: <path d="M7 4v16M7 5h10l-2 4 2 4H7" />,
    back: <path d="M15 5 8 12l7 7" />,
    prev: <path d="M14 5 7 12l7 7" />,
    next: <path d="M10 5l7 7-7 7" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    copy: <path d="M8 8h10v12H8zM5 4h10v2" />,
    filter: <path d="M4 6h16M7 12h10M10 18h4" />,
    more: (
      <>
        <circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
        <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
        <circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
      </>
    ),
  };
  return (
    <svg className="trend-ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {paths[name]}
    </svg>
  );
}

function HudCard({ tr }) {
  return (
    <div className="trend-hudcard" aria-hidden="true">
      <span className="trend-hudcard__mono">{tr('hud.noVideo')}</span>
      <span className="trend-hudcard__tag">{tr('hud.cardTag')}</span>
      <span className="trend-hudcard__mark">{tr('hud.brandMark')}</span>
    </div>
  );
}

const SOURCE_LABEL_KEYS = {
  youtube: 'common.openYoutube',
  tiktok: 'common.openTiktok',
  telegram: 'common.openTelegram',
  reddit: 'common.openReddit',
  '2ch': 'common.open2ch',
};
const COLLECTION_LABEL_KEYS = {
  new: 'filter.collection.new',
  friends: 'filter.collection.friends',
  vanilla: 'filter.collection.vanilla',
};
function sourceLabel(tr, source) {
  return tr(SOURCE_LABEL_KEYS[source] || 'common.openSource');
}

function SourceCard({ thread }) {
  return (
    <div className={`trend-sourcecard trend-sourcecard--${thread.source}`}>
      <span className="trend-sourcecard__mono" aria-hidden="true">
        {thread.source.slice(0, 2).toUpperCase()}
      </span>
      <h3 className="trend-sourcecard__title">{thread.title}</h3>
    </div>
  );
}

function TrendSlot({
  server,
  thread,
  index,
  total,
  active,
  reduceMotion,
  lifecycleActive,
  playingKey,
  soundOn,
  preload,
  apiBase,
  onEvent,
  onPlay,
  onJoin,
  onInfo,
  onLike,
  onComments,
  onShare,
  onOpenExternal,
  onMenu,
  tr,
  slotRef,
}) {
  const frameRef = useRef(null);
  const videoRef = useRef(null);
  const frameLoadedRef = useRef(false);
  const frameSignaledRef = useRef(false);
  const suppressClickRef = useRef(false);
  const graceTimerRef = useRef(0);
  const [player, setPlayer] = useState(() => initialVideoState());
  const [paused, setPaused] = useState(false);
  const [burstKey, setBurstKey] = useState(0);
  const [progress, setProgress] = useState(0);
  const [photoLoaded, setPhotoLoaded] = useState(false);
  const photoRef = useRef(null);
  const [ytPlaybackLive, setYtPlaybackLive] = useState(false);
  const [ytWaited, setYtWaited] = useState(false);
  const [speedHeld, setSpeedHeld] = useState(false);
  const [canRestart, setCanRestart] = useState(false);
  const lastTapRef = useRef(0);
  const tapTimerRef = useRef(0);
  const burstTimerRef = useRef(0);
  const scrubbingRef = useRef(false);
  const longPressRef = useRef({ timer: 0, fired: false, speed: false, x: 0, y: 0 });
  const completeRef = useRef(false);
  const lastTimeRef = useRef(0);
  const pctSentRef = useRef(new Set());
  const startedAtRef = useRef(Date.now());
  const playerErrorsRef = useRef(new Set());
  const dispatchPlayer = useCallback((action) => {
    setPlayer((prev) => reduceVideoState(prev, action));
  }, []);
  const clearLoadTimer = useCallback(() => {
    if (graceTimerRef.current) {
      window.clearTimeout(graceTimerRef.current);
      graceTimerRef.current = 0;
    }
  }, []);
  const emitPlayerError = useCallback(
    (code) => {
      if (!thread) return;
      const safeCode = String(code ?? 'error').slice(0, 32);
      if (playerErrorsRef.current.has(safeCode)) return;
      playerErrorsRef.current.add(safeCode);
      onEvent?.('player_error', {
        slug: server.slug || server.id,
        threadId: thread.id,
        source: thread.source || 'unknown',
        code: safeCode,
      });
    },
    [onEvent, server, thread],
  );
  const key = thread ? threadKey(thread) : '';
  const telegramKind = thread ? telegramMediaKind(thread) : '';
  const isTelegramVideo = telegramKind === 'video';
  const isTelegramPhoto = telegramKind === 'photo';
  const resolvedVideoUrl = isTelegramVideo ? resolveApiAssetUrl(thread.videoUrl, apiBase) : '';
  const resolvedPosterUrl = thread ? resolveApiAssetUrl(thread.posterUrl, apiBase) : '';
  const posterImageUrl = thread?.thumbnailUrl || resolvedPosterUrl;
  const backdropStyle = posterImageUrl
    ? {
        backgroundImage: `linear-gradient(rgba(8, 9, 12, 0.68), rgba(8, 9, 12, 0.82)), url(${JSON.stringify(posterImageUrl)})`,
      }
    : undefined;
  const isEmbeddable = Boolean(
    thread &&
      isEmbedThread(thread) &&
      (thread.source === 'youtube'
        ? youtubeEmbedSrc(thread)
        : telegramKind === 'embed' || thread.source !== 'telegram'
          ? thread.embedUrl
          : ''),
  );
  const isPlayable = isEmbeddable || isTelegramVideo;
  const isPlaying = Boolean(
    thread && active && lifecycleActive && isPlayable && playingKey === key,
  );
  const isYouTubeActive = Boolean(thread?.source === 'youtube' && isPlaying);
  const pageOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const embedSrc = !thread
    ? ''
    : thread.source === 'youtube'
      ? youtubeEmbedSrc(thread, { muted: !soundOn, origin: pageOrigin })
      : thread.source === 'tiktok' &&
          soundOn &&
          thread.embedUrl &&
          !thread.embedUrl.includes('music_info=1')
        ? `${thread.embedUrl}${thread.embedUrl.includes('?') ? '&' : '?'}music_info=1`
        : thread.embedUrl;
  const preloadSrc = !thread
    ? ''
    : thread.source === 'youtube'
      ? youtubeEmbedSrc(thread, { muted: true, origin: pageOrigin, autoplay: false })
      : thread.embedUrl;
  const isPosterMedia = isEmbeddable || isTelegramVideo || isTelegramPhoto;
  const showYtBanner = isYouTubeActive && isYoutubeSigninBanner({
    source: 'youtube',
    playing: ytPlaybackLive,
    phase: player.phase,
    waitedMs: ytWaited ? YOUTUBE_SIGNIN_MS : 0,
  });
  const showOpenFallback = thread && thread.source === 'tiktok' && !isEmbeddable;

  // Fresh player state whenever the card/thread becomes active or is left.
  useEffect(() => {
    clearLoadTimer();
    frameLoadedRef.current = false;
    frameSignaledRef.current = false;
    suppressClickRef.current = false;
    setPaused(false);
    setProgress(0);
    setPhotoLoaded(false);
    setYtPlaybackLive(false);
    setYtWaited(false);
    setSpeedHeld(false);
    setCanRestart(false);
    longPressRef.current.fired = false;
    longPressRef.current.speed = false;
    completeRef.current = false;
    lastTimeRef.current = 0;
    pctSentRef.current = new Set();
    startedAtRef.current = Date.now();
    playerErrorsRef.current = new Set();
    window.clearTimeout(tapTimerRef.current);
    window.clearTimeout(burstTimerRef.current);
    dispatchPlayer({ type: 'reset' });
  }, [active, key, clearLoadTimer, dispatchPlayer]);

  useEffect(
    () => () => {
      window.clearTimeout(tapTimerRef.current);
      window.clearTimeout(burstTimerRef.current);
      window.clearTimeout(longPressRef.current.timer);
    },
    [],
  );

  // A retry must reset the load flags without wiping the incremented key.
  useEffect(() => {
    clearLoadTimer();
    frameLoadedRef.current = false;
    frameSignaledRef.current = false;
  }, [active, key, player.retry, clearLoadTimer]);

  // Cached Telegram photos can finish loading before React's onLoad handler
  // is wired (or before the reset effect above runs). Re-check completeness
  // after mount/retry so the loading skeleton never stays forever.
  useEffect(() => {
    if (!isTelegramPhoto || !active || player.phase === 'error') return undefined;
    const check = () => {
      const img = photoRef.current;
      if (img && img.complete && img.naturalWidth > 0) setPhotoLoaded(true);
    };
    check();
    const timer = window.setTimeout(check, 120);
    return () => window.clearTimeout(timer);
  }, [isTelegramPhoto, active, player.phase, player.retry, key]);

  useEffect(() => () => clearLoadTimer(), [clearLoadTimer]);

  // postMessage is an OPTIONAL fast path / error source; onLoad is the main ready signal.
  useEffect(() => {
    if (!isPlaying || !thread) return undefined;
    const onMessage = (event) => {
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) return;
      const result = classifyYoutubeMessage(event.origin, event.data);
      if (result.type === 'playing' || result.type === 'buffering') {
        // A sign-in/bot-check overlay can still report playerState=1. Only
        // treat playback as live once the player clock actually advances.
        if (typeof result.currentTime === 'number' && result.currentTime > 0.25) {
          setYtPlaybackLive(true);
        }
        frameSignaledRef.current = true;
        clearLoadTimer();
        dispatchPlayer({ type: 'ready' });
      } else if (result.type === 'ready') {
        frameSignaledRef.current = true;
        clearLoadTimer();
        dispatchPlayer({ type: 'ready' });
      } else if (result.type === 'error') {
        clearLoadTimer();
        emitPlayerError(result.code ?? 'youtube_error');
        dispatchPlayer({ type: 'error' });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [isPlaying, thread, key, clearLoadTimer, dispatchPlayer, emitPlayerError]);

  // Grace timer (~1.4s after mount): show the iframe even if WebView suppresses onLoad/postMessage.
  useEffect(() => {
    if (!isPlaying || player.phase !== 'loading') return undefined;
    const timer = window.setTimeout(() => {
      dispatchPlayer({ type: 'ready' });
    }, VIDEO_GRACE_MS);
    graceTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (graceTimerRef.current === timer) graceTimerRef.current = 0;
    };
  }, [isPlaying, player.phase, player.retry, key, dispatchPlayer]);

  // Watchdog only covers a network/block failure where iframe onLoad never fired.
  useEffect(() => {
    if (!isPlaying) return undefined;
    const timer = window.setTimeout(() => {
      if (!frameLoadedRef.current && !frameSignaledRef.current) {
        emitPlayerError('timeout');
        dispatchPlayer({ type: 'error' });
      }
    }, VIDEO_WATCHDOG_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, key, player.retry, dispatchPlayer, emitPlayerError]);

  // YouTube sign-in/bot-check watchdog: if playback never starts in ~7.5s.
  useEffect(() => {
    if (isYouTubeActive !== true) return undefined;
    const timer = window.setTimeout(() => setYtWaited(true), YOUTUBE_SIGNIN_MS);
    return () => window.clearTimeout(timer);
  }, [isYouTubeActive, key, player.retry]);

  const handleFrameLoad = () => {
    frameLoadedRef.current = true;
    clearLoadTimer();
    dispatchPlayer({ type: 'ready' });
  };

  const handleNativeReady = () => {
    if (!isTelegramVideo) return;
    frameLoadedRef.current = true;
    clearLoadTimer();
    dispatchPlayer({ type: 'ready' });
  };

  // Native <video> sound follows global SOUND without reloading the page.
  useEffect(() => {
    if (!isTelegramVideo) return undefined;
    const video = videoRef.current;
    if (!video) return undefined;
    video.muted = !soundOn;
    if (soundOn && isPlaying && player.phase === 'ready' && video.paused && !paused) {
      video.play().catch(() => {});
    }
    return undefined;
  }, [soundOn, isTelegramVideo, isPlaying, player.phase, player.retry, paused]);

  const handleRetry = () => {
    clearLoadTimer();
    frameLoadedRef.current = false;
    frameSignaledRef.current = false;
    setYtPlaybackLive(false);
    setYtWaited(false);
    dispatchPlayer({ type: 'retry' });
  };

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const ratio = Math.max(0, Math.min(1, video.currentTime / video.duration));
    setProgress(ratio);
    setCanRestart(video.currentTime > 1 || video.paused || video.ended);
    const now = Date.now();
    for (const step of WATCH_THRESHOLDS) {
      if (ratio >= step.ratio && !pctSentRef.current.has(step.pct)) {
        pctSentRef.current.add(step.pct);
        onEvent?.('watch', {
          slug: server.slug || server.id,
          threadId: thread?.id,
          pct: step.pct,
          watchMs: Math.max(0, now - startedAtRef.current),
        });
      }
    }
    if (ratio >= 0.95 && !completeRef.current) {
      completeRef.current = true;
      onEvent?.('complete', {
        slug: server.slug || server.id,
        threadId: thread?.id,
        percent: Math.round(ratio * 100),
      });
    }
    if (completeRef.current && lastTimeRef.current > video.duration * 0.8 && video.currentTime < 0.5) {
      onEvent?.('loop', { slug: server.slug || server.id, threadId: thread?.id });
      completeRef.current = false;
    }
    lastTimeRef.current = video.currentTime;
  };

  const seekVideoAt = (event) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const ratio = progressRatio(event.clientX, event.currentTarget.getBoundingClientRect());
    video.currentTime = ratio * video.duration;
    setProgress(ratio);
  };

  const handleSingleMediaTap = () => {
    if (isTelegramVideo) {
      const video = videoRef.current;
      if (!video || player.phase !== 'ready') return;
      if (video.paused) {
        setPaused(false);
        video.play().catch(() => {});
      } else {
        setPaused(true);
        video.pause();
      }
      return;
    }
    if (!isPlaying || player.phase !== 'ready' || thread?.source === 'telegram') return;
    const nextPaused = !paused;
    setPaused(nextPaused);
    try {
      frameRef.current?.contentWindow?.postMessage(
        youtubeCommand(nextPaused ? 'pauseVideo' : 'playVideo'),
        '*',
      );
    } catch {
      // cross-origin iframe without JS API (TikTok): visual state only
    }
  };

  const handleMediaTap = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (longPressRef.current.fired) {
      longPressRef.current.fired = false;
      return;
    }
    const now = Date.now();
    if (lastTapRef.current && now - lastTapRef.current < 250) {
      window.clearTimeout(tapTimerRef.current);
      tapTimerRef.current = 0;
      lastTapRef.current = 0;
      if (thread && !thread.liked) onLike(server, thread);
      haptic('medium');
      if (!reduceMotion) {
        setBurstKey((value) => value + 1);
        window.clearTimeout(burstTimerRef.current);
        burstTimerRef.current = window.setTimeout(() => setBurstKey(0), 280);
      }
      return;
    }
    lastTapRef.current = now;
    window.clearTimeout(tapTimerRef.current);
    tapTimerRef.current = window.setTimeout(() => {
      tapTimerRef.current = 0;
      lastTapRef.current = 0;
      handleSingleMediaTap();
    }, 240);
  };

  // v46 gestures: hold on native Telegram video = 2x speed, hold elsewhere = action menu.
  const cancelLongPressTimer = () => {
    const lp = longPressRef.current;
    if (lp.timer) {
      window.clearTimeout(lp.timer);
      lp.timer = 0;
    }
  };
  const releaseSpeed = () => {
    const lp = longPressRef.current;
    if (lp.speed) {
      lp.speed = false;
      if (videoRef.current) videoRef.current.playbackRate = 1;
      setSpeedHeld(false);
    }
  };
  const handleHitPointerDown = (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const lp = longPressRef.current;
    cancelLongPressTimer();
    releaseSpeed();
    lp.fired = false;
    lp.x = event.clientX;
    lp.y = event.clientY;
    lp.timer = window.setTimeout(() => {
      lp.timer = 0;
      lp.fired = true;
      if (isTelegramVideo && videoRef.current) {
        lp.speed = true;
        videoRef.current.playbackRate = 2;
        setSpeedHeld(true);
        haptic('medium');
      } else {
        haptic('light');
        onMenu?.(server, thread);
      }
    }, LONG_PRESS_MS);
  };
  const handleHitPointerMove = (event) => {
    const lp = longPressRef.current;
    if (!lp.timer && !lp.speed) return;
    if (Math.hypot(event.clientX - lp.x, event.clientY - lp.y) > 10) {
      cancelLongPressTimer();
      releaseSpeed();
    }
  };
  const handleHitPointerEnd = () => {
    cancelLongPressTimer();
    releaseSpeed();
  };
  const handleRestart = () => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = 0;
    video.playbackRate = 1;
    setProgress(0);
    setCanRestart(false);
    setPaused(false);
    video.play().catch(() => {});
    haptic('light');
  };

  // Unmute/mute the live iframe via the YouTube IFrame API postMessage bridge.
  useEffect(() => {
    if (
      !isPlaying ||
      !thread ||
      !EMBED_SOURCES.has(thread.source) ||
      thread.source === 'telegram' ||
      player.phase === 'error'
    ) {
      return undefined;
    }
    const send = () => {
      try {
        frameRef.current?.contentWindow?.postMessage(
          youtubeCommand(soundOn ? 'unMute' : 'mute'),
          '*',
        );
      } catch {
        // iframe may not be ready yet; the retries below handle it
      }
    };
    send();
    const timers = [window.setTimeout(send, 650), window.setTimeout(send, 1600)];
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [isPlaying, soundOn, key, player.phase, player.retry]);

  const likeCount = thread?.likes ?? 0;
  const commentCount = serverCommentCount(server, thread);
  const liked = Boolean(thread?.liked);
  const openAria = sourceLabel(tr, thread?.source);
  const sourceOpenKey =
    thread?.source === 'youtube'
      ? 'YOUTUBE'
      : thread?.source === 'tiktok'
        ? 'TIKTOK'
        : thread?.source === 'telegram'
          ? 'TELEGRAM'
          : 'SOURCE';
  const whitelist = isWhitelistServer(server);
  const likeText = metricLabel(likeCount);
  const commentText = metricLabel(commentCount);
  const badgeText = whitelist ? 'WHITELIST' : server.verified ? 'VERIFIED' : '';
  const metaLine = serverMetaLine(server);

  return (
    <article
      className={`trend-slot${active ? ' is-active' : ''}`}
      ref={slotRef}
      data-card-id={server.cardId || undefined}
      data-thread-id={thread?.id || undefined}
      aria-label={`Trending #${server.position}: ${server.name}${thread?.title ? ` — ${thread.title}` : ''}`}
      aria-current={active ? 'true' : undefined}
    >
      <div className="trend-grid" aria-hidden="true" />
      <div className="trend-slot__inner">
        <div className={`trend-stage${thread ? '' : ' trend-stage--hud'}`}>
          {!thread ? (
            <HudCard tr={tr} />
          ) : isPosterMedia ? (
            <>
              <div className="trend-poster">
                <div className="trend-media-backdrop" style={backdropStyle} aria-hidden="true" />
                {posterImageUrl ? (
                  <img
                    className="trend-poster__img"
                    src={posterImageUrl}
                    alt=""
                    loading={active || preload ? 'eager' : 'lazy'}
                    decoding="async"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <div className="trend-poster__fallback" aria-hidden="true">
                    <span className="trend-poster__fallback-mono">
                      {thread.source.toUpperCase()}
                    </span>
                    <span>{initials(thread.author || server.name)}</span>
                  </div>
                )}
                <div className="trend-poster__scrim" aria-hidden="true" />
                {!isPlaying && isPlayable ? (
                  <button
                    type="button"
                    className="trend-play"
                    onClick={() => onPlay(key)}
                    aria-label={tr('common.playMuted', { title: thread.title })}
                    title={tr('common.playMutedTitle')}
                  >
                    <Icon name="play" />
                  </button>
                ) : null}
                {!isPlaying && showOpenFallback ? (
                  <button
                    type="button"
                    className="trend-play trend-play--open"
                    onClick={() => onOpenExternal(thread.url, 'TIKTOK')}
                    aria-label={tr('common.openTiktok')}
                    title={tr('common.openTiktok')}
                  >
                    <Icon name="external" />
                  </button>
                ) : null}
              </div>

              {isTelegramPhoto && active && player.phase !== 'error' ? (
                <>
                  <div
                    className="trend-media-backdrop trend-media-backdrop--active"
                    style={backdropStyle}
                    aria-hidden="true"
                  />
                  <img
                    key={`photo:${key}:r${player.retry}`}
                    ref={photoRef}
                    className="trend-native-media trend-native-photo"
                    src={resolvedPosterUrl}
                    alt={thread.title}
                    loading="eager"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onLoad={() => setPhotoLoaded(true)}
                    onError={() => { emitPlayerError('photo_error'); dispatchPlayer({ type: 'error' }); }}
                  />
                </>
              ) : null}

              {isTelegramPhoto && active && !photoLoaded && player.phase !== 'error' ? (
                <>
                  <div className="trend-skeleton-veil" aria-hidden="true" />
                  <div className="trend-loading" role="status" aria-label={tr('common.loadingPhoto')}>
                    <span className="trend-skeleton" aria-hidden="true" />
                  </div>
                </>
              ) : null}

              {isTelegramVideo && isPlaying && player.phase !== 'error' ? (
                <>
                  <div
                    className="trend-media-backdrop trend-media-backdrop--active"
                    style={backdropStyle}
                    aria-hidden="true"
                  />
                  <video
                    key={`video:${key}:r${player.retry}`}
                    ref={videoRef}
                    className={`trend-native-media trend-native-video${player.phase === 'ready' ? ' is-ready' : ''}`}
                    src={resolvedVideoUrl}
                    poster={resolvedPosterUrl || undefined}
                    playsInline
                    autoPlay
                    loop
                    muted={!soundOn}
                    preload="auto"
                    referrerPolicy="strict-origin-when-cross-origin"
                    onLoadedData={handleNativeReady}
                    onCanPlay={handleNativeReady}
                    onPlay={() => {
                      setPaused(false);
                      if (videoRef.current) setCanRestart(videoRef.current.currentTime > 1);
                    }}
                    onPause={() => {
                      setPaused(true);
                      setCanRestart(true);
                    }}
                    onTimeUpdate={handleTimeUpdate}
                    onError={() => { emitPlayerError(videoRef.current?.error?.code ?? 'native_error'); dispatchPlayer({ type: 'error' }); }}
                  />
                </>
              ) : null}

              {isEmbeddable && isPlaying && player.phase !== 'error' ? (
                <iframe
                  key={`${key}:${thread.source}:${thread.source === 'youtube' ? (soundOn ? 's1' : 's0') : 's0'}:r${player.retry}`}
                  ref={frameRef}
                  className={`trend-frame trend-frame--${thread.source}${player.phase === 'ready' ? ' is-ready' : ''}`}
                  src={embedSrc}
                  title={thread.title}
                  loading="lazy"
                  referrerPolicy="strict-origin-when-cross-origin"
                  allow="autoplay; encrypted-media; picture-in-picture"
                  onLoad={handleFrameLoad}
                />
              ) : null}

              {(isEmbeddable || isTelegramVideo) && isPlaying && player.phase !== 'error' ? (
                <>
                  <button
                    type="button"
                    className="trend-media__hit"
                    onClick={handleMediaTap}
                    onPointerDown={handleHitPointerDown}
                    onPointerMove={handleHitPointerMove}
                    onPointerUp={handleHitPointerEnd}
                    onPointerCancel={handleHitPointerEnd}
                    onPointerLeave={handleHitPointerEnd}
                    onContextMenu={(event) => event.preventDefault()}
                    aria-label={paused ? tr('common.playVideo') : tr('common.pauseVideo')}
                    title={paused ? tr('common.play') : tr('common.pause')}
                  />
                  {player.phase === 'loading' ? (
                    <>
                      <div className="trend-skeleton-veil" aria-hidden="true" />
                      <div className="trend-loading" role="status" aria-label={tr('common.loadingMedia')}>
                        <span className="trend-skeleton" aria-hidden="true" />
                      </div>
                    </>
                  ) : null}
                </>
              ) : null}

              {speedHeld ? (
                <span className="trend-speed" role="status">{tr('video.speed2x')}</span>
              ) : null}

              {burstKey > 0 ? (
                <span className="trend-like-burst" key={burstKey} aria-hidden="true">
                  <Icon name="heart" />
                </span>
              ) : null}

              {(((isEmbeddable && thread.source !== 'youtube') || isTelegramVideo) &&
                isPlaying &&
                player.phase === 'error') ||
              (isTelegramPhoto && active && player.phase === 'error') ? (
                <div className="trend-fallback" role="alert">
                  <p className="trend-fallback__label">
                    {isTelegramPhoto ? tr('video.photoUnavailable') : tr('video.unavailable')}
                  </p>
                  <div className="trend-fallback__actions">
                    <button
                      type="button"
                      className="trend-fallback__btn"
                      onClick={handleRetry}
                      aria-label={tr('common.retryMedia')}
                      title={tr('common.retry')}
                    >
                      <span>{tr('common.retry')}</span>
                    </button>
                    <button
                      type="button"
                      className="trend-fallback__btn trend-fallback__btn--accent"
                      onClick={() => onOpenExternal(thread.url, sourceOpenKey)}
                      aria-label={sourceLabel(tr, thread.source)}
                      title={sourceLabel(tr, thread.source)}
                    >
                      <Icon name="external" />
                      <span>{sourceLabel(tr, thread.source)}</span>
                    </button>
                  </div>
                </div>
              ) : null}

              {showYtBanner ? (
                <div className="trend-yt-banner" role="status">
                  <p className="trend-yt-banner__text">
                    {tr('video.signInRequired')}
                  </p>
                  <p className="trend-yt-banner__hint">{tr('video.signInHint')}</p>
                  <div className="trend-yt-banner__actions">
                    <button
                      type="button"
                      className="trend-yt-banner__btn"
                      onClick={handleRetry}
                      aria-label={tr('common.retryYoutube')}
                    >
                      {tr('common.retry')}
                    </button>
                    <button
                      type="button"
                      className="trend-yt-banner__btn trend-yt-banner__btn--accent"
                      onClick={() => onOpenExternal(thread.url, 'YOUTUBE')}
                      aria-label={tr('common.openYoutube')}
                      title={tr('common.openYoutube')}
                    >
                      <Icon name="external" />
                      <span>{tr('common.openYoutube')}</span>
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <SourceCard thread={thread} />
          )}

        </div>
      </div>

      <div className="trend-actions" role="toolbar" aria-label={tr('common.cardActions')}>
        <button
          type="button"
          className="trend-card-act trend-card-act--open"
          disabled={!thread || !isAllowedExternalUrl(thread.url)}
          onClick={() => thread && onOpenExternal(thread.url, sourceOpenKey)}
          aria-label={openAria}
          title={openAria}
        >
          <Icon name="external" />
          <span>{thread ? sourceLabel(tr, thread.source) : tr('common.open')}</span>
        </button>
        <button
          type="button"
          className="trend-card-act"
          onClick={() => onMenu?.(server, thread)}
          aria-haspopup="dialog"
          aria-label={tr('common.more')}
          title={tr('common.more')}
        >
          <Icon name="more" />
        </button>
      </div>

      <div className="trend-rail" role="toolbar" aria-label={tr('common.videoActions')} aria-orientation="vertical">
        <button
          type="button"
          className={`trend-act trend-act--like${liked ? ' is-liked' : ''}`}
          aria-pressed={liked}
          disabled={!thread}
          onClick={() => onLike(server, thread)}
          aria-label={likeText ? tr('common.likeAriaCount', { count: likeText }) : tr('common.likeAria')}
          title={tr('common.like')}
        >
          <Icon name="heart" />
          {likeText ? <span className="trend-act__count">{likeText}</span> : null}
        </button>
        <span className="trend-rail__tick" aria-hidden="true" />
        <button
          type="button"
          className="trend-act"
          disabled={!thread}
          onClick={() => onComments(server, thread)}
          aria-label={commentText ? tr('common.commentsAriaCount', { count: commentText }) : tr('common.commentsAria')}
          title={tr('common.comments')}
        >
          <Icon name="comment" />
          {commentText ? <span className="trend-act__count">{commentText}</span> : null}
        </button>

        <button
          type="button"
          className="trend-act"
          onClick={() => onShare(server, thread)}
          aria-label={tr('common.share')}
          title={tr('common.share')}
        >
          <Icon name="share" />
        </button>
      </div>

      <div className="trend-bottom">
        {isTelegramVideo && isPlaying && player.phase !== 'error' ? (
          <div
            className="trend-progress"
            role="slider"
            aria-label={tr('common.videoProgress')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
            onPointerDown={(event) => {
              scrubbingRef.current = true;
              try {
                event.currentTarget.setPointerCapture?.(event.pointerId);
              } catch {
                // ignore
              }
              seekVideoAt(event);
            }}
            onPointerMove={(event) => {
              if (scrubbingRef.current) seekVideoAt(event);
            }}
            onPointerUp={(event) => {
              scrubbingRef.current = false;
              seekVideoAt(event);
            }}
            onPointerCancel={() => {
              scrubbingRef.current = false;
            }}
          >
            <span
              className="trend-progress__fill"
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>
        ) : null}

        {isTelegramVideo && isPlaying && player.phase === 'ready' && canRestart ? (
          <button
            type="button"
            className="trend-restart"
            onClick={handleRestart}
            aria-label={tr('common.restartAria')}
            title={tr('video.restart')}
          >
            <Icon name="refresh" />
            <span>{tr('video.restart')}</span>
          </button>
        ) : null}

        <div className="trend-meta">
          <div className="trend-meta__head">
            <h2 className="trend-name">{server.name}</h2>
            {badgeText ? (
              <span className={`trend-badge${whitelist ? ' trend-badge--whitelist' : ' trend-badge--verified'}`}>
                {badgeText}
              </span>
            ) : null}
          </div>
          <p className="trend-addr">{metaLine}</p>
        </div>
        <button
          type="button"
          className="trend-join"
          onClick={() => onJoin(server)}
          aria-label={whitelist ? tr('common.applyDiscordAria') : tr('common.joinServer')}
          title={whitelist ? tr('common.applyOpenDiscord') : tr('common.join')}
        >
          <Icon name={whitelist ? 'external' : 'join'} />
          <span>{whitelist ? tr('common.applyOpenDiscord') : tr('common.join')}</span>
        </button>
      </div>
      <span className="trend-counter" aria-hidden="true">
        {String(index + 1).padStart(2, '0')} / {String(total).padStart(2, '0')}
      </span>
    </article>
  );
}

function FilterSheet({
  tr,
  genre,
  regionPref,
  region,
  whitelistOnly,
  version,
  onlineOnly,
  lang,
  tag,
  collection,
  activeCount,
  onGenre,
  onRegion,
  onWhitelist,
  onVersion,
  onOnline,
  onLang,
  onTag,
  onCollection,
  onResetFilters,
  onClose,
}) {
  const closeRef = useRef(null);
  const [tagDraft, setTagDraft] = useState('');
  useEffect(() => {
    closeRef.current?.focus();
  }, []);
  const addTag = () => {
    const next = normalizeTag(tagDraft);
    if (!next) return;
    onTag(next);
    setTagDraft('');
  };
  return (
    <div className="trend-sheet trend-sheet--genre trend-sheet--filter" role="presentation">
      <button
        type="button"
        className="trend-sheet__backdrop"
        aria-label={tr('filter.close')}
        onClick={onClose}
      />
      <section
        className="trend-sheet__panel trend-sheet__panel--genre"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trend-filter-title"
      >
        <header className="trend-sheet__head">
          <div>
            <p className="trend-kicker">{tr('filter.kicker')}</p>
            <h2 id="trend-filter-title" className="trend-sheet__title trend-sheet__title--thread">
              {tr('filter.title', { state: activeCount > 0 ? tr('filter.active', { count: activeCount }) : tr('filter.allServers') })}
            </h2>
          </div>
          <button
            type="button"
            className="trend-sheet__close"
            ref={closeRef}
            onClick={onClose}
            aria-label={tr('filter.close')}
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="trend-filter__group" role="group" aria-label={tr('filter.genreGroup')}>
          <p className="trend-sheet__label">{tr('filter.genre', { value: genre })}</p>
          <div className="trend-genres">
            {TREND_FILTER_GENRES.map((option) => (
              <button
                key={option}
                type="button"
                className={`trend-genre-btn${genre === option ? ' is-active' : ''}`}
                aria-pressed={genre === option}
                onClick={() => onGenre(option)}
              >
                {option}
              </button>
            ))}
          </div>
        </div>
        <div className="trend-filter__group" role="group" aria-label={tr('filter.versionGroup')}>
          <p className="trend-sheet__label">{tr('filter.version', { value: version })}</p>
          <div className="trend-genres">
            {TREND_VERSIONS.map((option) => (
              <button
                key={option}
                type="button"
                className={`trend-genre-btn${version === option ? ' is-active' : ''}`}
                aria-pressed={version === option}
                onClick={() => onVersion(option)}
              >
                {option === 'ANY' ? tr('filter.anyVersion') : option}
              </button>
            ))}
          </div>
        </div>
        <div className="trend-filter__group" role="group" aria-label={tr('filter.onlineGroup')}>
          <p className="trend-sheet__label">{tr('filter.online')}</p>
          <button
            type="button"
            className={`trend-genre-btn trend-filter__toggle${onlineOnly ? ' is-active' : ''}`}
            aria-pressed={onlineOnly}
            onClick={() => onOnline(!onlineOnly)}
          >
            {tr('filter.onlineOnly', { state: onlineOnly ? 'ON' : 'OFF' })}
          </button>
        </div>
        <div className="trend-filter__group" role="group" aria-label={tr('filter.regionGroup')}>
          <p className="trend-sheet__label">
            {tr('filter.region', { value: `${regionPref}${regionPref === 'AUTO' ? ` · ${region}` : ''}` })}
          </p>
          <div className="trend-genres">
            {TREND_REGIONS.map((option) => (
              <button
                key={option}
                type="button"
                className={`trend-genre-btn${regionPref === option ? ' is-active' : ''}`}
                aria-pressed={regionPref === option}
                onClick={() => onRegion(option)}
              >
                {option}
              </button>
            ))}
          </div>
        </div>
        <div className="trend-filter__group" role="group" aria-label={tr('filter.languageGroup')}>
          <p className="trend-sheet__label">{tr('filter.language', { value: lang })}</p>
          <div className="trend-genres">
            {TREND_LANGUAGES.map((option) => (
              <button
                key={option}
                type="button"
                className={`trend-genre-btn${lang === option ? ' is-active' : ''}`}
                aria-pressed={lang === option}
                onClick={() => onLang(option)}
              >
                {option}
              </button>
            ))}
          </div>
        </div>
        <div className="trend-filter__group" role="group" aria-label={tr('filter.tagGroup')}>
          <p className="trend-sheet__label">{tr('filter.freeTag', { value: tag || tr('filter.any') })}</p>
          <div className="trend-filter__row">
            <input
              className="trend-filter__input"
              type="text"
              value={tagDraft}
              maxLength={TAG_MAX_CHARS}
              placeholder={tr('filter.tagPlaceholder')}
              aria-label={tr('filter.tagAria')}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setTagDraft(event.target.value.slice(0, TAG_MAX_CHARS))}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  addTag();
                }
              }}
            />
            <button
              type="button"
              className="trend-genre-btn trend-filter__toggle"
              onClick={addTag}
              disabled={!normalizeTag(tagDraft)}
            >
              {tr('filter.addTag')}
            </button>
          </div>
          {tag ? (
            <button
              type="button"
              className="trend-genre-btn is-active trend-tag-chip"
              onClick={() => onTag('')}
              aria-label={tr('filter.removeTag', { tag })}
            >
              #{tag} ×
            </button>
          ) : null}
        </div>
        <div className="trend-filter__group" role="group" aria-label={tr('filter.collectionsGroup')}>
          <p className="trend-sheet__label">{tr('filter.collections')}</p>
          <div className="trend-genres">
            {TREND_COLLECTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`trend-genre-btn${collection === item.id ? ' is-active' : ''}`}
                aria-pressed={collection === item.id}
                onClick={() => onCollection(item.id)}
              >
                {tr(COLLECTION_LABEL_KEYS[item.id] || 'filter.collections')}
              </button>
            ))}
          </div>
        </div>
        <div className="trend-filter__group" role="group" aria-label={tr('filter.whitelistGroup')}>
          <p className="trend-sheet__label">{tr('filter.whitelistLabel')}</p>
          <button
            type="button"
            className={`trend-genre-btn trend-filter__toggle${whitelistOnly ? ' is-active' : ''}`}
            aria-pressed={whitelistOnly}
            onClick={() => onWhitelist(!whitelistOnly)}
          >
            {tr('filter.whitelistOnly', { state: whitelistOnly ? 'ON' : 'OFF' })}
          </button>
        </div>
        <div className="trend-sheet__actions">
          <button type="button" className="trend-btn" onClick={onResetFilters}>
            <span>{tr('filter.reset')}</span>
          </button>
          <button type="button" className="trend-btn trend-btn--accent" onClick={onClose}>
            <span>{tr('common.done')}</span>
          </button>
        </div>
      </section>
    </div>
  );
}

function ActionMenu({
  tr,
  server,
  thread,
  liked,
  reportBusy,
  onClose,
  onLike,
  onInfo,
  onNotInterested,
  onReport,
  onReset,
}) {
  const closeRef = useRef(null);
  useEffect(() => {
    closeRef.current?.focus();
  }, [server?.slug]);
  if (!server) return null;
  return (
    <div className="trend-sheet trend-sheet--menu" role="presentation">
      <button
        type="button"
        className="trend-sheet__backdrop"
        aria-label={tr('action.menuClose')}
        onClick={onClose}
      />
      <section
        className="trend-sheet__panel trend-sheet__panel--menu"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trend-menu-title"
      >
        <header className="trend-sheet__head">
          <div>
            <p className="trend-kicker">{tr('action.title', { name: server.name })}</p>
            <h2 id="trend-menu-title" className="trend-sheet__title trend-sheet__title--thread">
              {thread ? thread.title : server.name}
            </h2>
          </div>
          <button
            type="button"
            className="trend-sheet__close"
            ref={closeRef}
            onClick={onClose}
            aria-label={tr('action.menuClose')}
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="trend-menu">
          {thread ? (
            <button
              type="button"
              className={`trend-btn${liked ? ' is-active' : ''}`}
              aria-pressed={liked}
              onClick={() => {
                onLike(server, thread);
                onClose();
              }}
            >
              <Icon name="heart" />
              <span>{liked ? tr('action.unlike') : tr('action.like')}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="trend-btn"
            onClick={() => {
              onClose();
              onInfo(server);
            }}
          >
            <Icon name="info" />
            <span>{tr('common.info')}</span>
          </button>
          <button
            type="button"
            className="trend-btn"
            onClick={() => {
              onNotInterested(server);
              onClose();
            }}
          >
            <Icon name="close" />
            <span>{tr('common.notInterested')}</span>
          </button>
          <button
            type="button"
            className="trend-btn"
            disabled={reportBusy || !thread}
            onClick={() => {
              onReport(server, thread);
              onClose();
            }}
          >
            <Icon name="flag" />
            <span>{reportBusy ? tr('info.reporting') : tr('common.report')}</span>
          </button>
          <button
            type="button"
            className="trend-btn"
            onClick={() => {
              onReset();
              onClose();
            }}
          >
            <Icon name="refresh" />
            <span>{tr('info.resetRecommendations')}</span>
          </button>
        </div>
      </section>
    </div>
  );
}

function DescriptionSheet({ tr, server, thread, onClose, onOpenExternal }) {
  const closeRef = useRef(null);
  useEffect(() => {
    closeRef.current?.focus();
  }, [thread?.id]);
  if (!server || !thread) return null;
  const body = threadDescription(thread);
  const label = sourceLabel(tr, thread.source);
  return (
    <div className="trend-sheet trend-sheet--desc" role="presentation">
      <button
        type="button"
        className="trend-sheet__backdrop"
        aria-label={tr('info.closeDescription')}
        onClick={onClose}
      />
      <section
        className="trend-sheet__panel trend-sheet__panel--desc"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trend-desc-title"
      >
        <header className="trend-sheet__head">
          <div>
            <p className="trend-kicker">
              {tr('info.describeKicker', { source: thread.source.toUpperCase(), author: thread.author || server.name })}
            </p>
            <h2 id="trend-desc-title" className="trend-sheet__title trend-sheet__title--thread">
              {thread.title}
            </h2>
          </div>
          <button
            type="button"
            className="trend-sheet__close"
            ref={closeRef}
            onClick={onClose}
            aria-label={tr('info.closeDescription')}
          >
            <Icon name="close" />
          </button>
        </header>

        <p className="trend-sheet__attr">
          {server.name} · {server.address} · {votesLabel(server.votes)} VOTES
        </p>
        {(thread.viewsText || thread.publishedText) && (
          <p className="trend-sheet__attr">
            {[thread.author, thread.viewsText, thread.publishedText].filter(Boolean).join(' · ')}
          </p>
        )}
        <p className="trend-desc__full">
          {body ||
            (isEmbedThread(thread)
              ? 'ОПИСАНИЕ НА СТОРОНЕ ИСТОЧНИКА — ОТКРОЙТЕ ВИДЕО ПО КНОПКЕ НИЖЕ.'
              : 'ОПИСАНИЕ НЕДОСТУПНО.')}
        </p>
        <div className="trend-desc__meta">
          <span>{tr('sheet.likes', { count: countLabel(thread.likes) })}</span>
          <span>{tr('sheet.comments', { count: countLabel(thread.commentsCount) })}</span>
        </div>
        <div className="trend-sheet__actions">
          <button
            type="button"
            className="trend-btn trend-btn--accent"
            disabled={!isAllowedExternalUrl(thread.url)}
            onClick={() => onOpenExternal(thread.url, thread.source.toUpperCase())}
          >
            <Icon name="external" />
            <span>{label}</span>
          </button>
        </div>
      </section>
    </div>
  );
}

function LikedSheet({ tr, entries, onClose, onJoin, onRemove }) {
  const closeRef = useRef(null);
  useEffect(() => {
    closeRef.current?.focus();
  }, []);
  return (
    <div className="trend-sheet trend-sheet--liked" role="presentation">
      <button
        type="button"
        className="trend-sheet__backdrop"
        aria-label={tr('liked.close')}
        onClick={onClose}
      />
      <section
        className="trend-sheet__panel trend-sheet__panel--liked"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trend-liked-title"
      >
        <header className="trend-sheet__head">
          <div>
            <p className="trend-kicker">{tr('liked.kicker')}</p>
            <h2 id="trend-liked-title" className="trend-sheet__title">
              {tr('liked.heading', { count: entries.length })}
            </h2>
          </div>
          <button
            type="button"
            className="trend-sheet__close"
            ref={closeRef}
            onClick={onClose}
            aria-label={tr('liked.close')}
          >
            <Icon name="close" />
          </button>
        </header>

        {entries.length === 0 ? (
          <p className="trend-sheet__empty trend-liked__empty">{tr('liked.empty')}</p>
        ) : (
          <ul className="trend-liked__list" role="list" aria-label={tr('liked.listAria')}>
            {entries.map((entry) => {
              const key = `${entry.slug}::${entry.threadId}`;
              const server = likedEntryToServer(entry);
              const whitelist = isWhitelistServer(server);
              const canJoin = likedJoinAvailable(entry);
              const date = likedDateLabel(entry.ts);
              const source = String(entry.source || '').toUpperCase() || tr('liked.video');
              const meta = date ? `${source} · ${date}` : source;
              return (
                <li key={key} className="trend-liked__item">
                  <div className="trend-liked__main">
                    <span className="trend-liked__server">
                      {entry.serverName || entry.address || entry.slug}
                    </span>
                    <span className="trend-liked__title">
                      {entry.title || tr('liked.untitled')}
                    </span>
                    <span className="trend-liked__meta">{meta}</span>
                  </div>
                  <div className="trend-liked__actions">
                    {canJoin && server ? (
                      <button
                        type="button"
                        className="trend-btn trend-btn--accent trend-liked__join"
                        onClick={() => onJoin(server)}
                      >
                        <Icon name={whitelist ? 'external' : 'join'} />
                        <span>
                          {whitelist ? tr('common.applyOpenDiscord') : tr('common.join')}
                        </span>
                      </button>
                    ) : (
                      <span className="trend-liked__unavailable">{tr('liked.unavailable')}</span>
                    )}
                    <button
                      type="button"
                      className="trend-btn trend-liked__remove"
                      onClick={() => onRemove(entry)}
                    >
                      <span>{tr('liked.remove')}</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function InfoSheet({
  tr,
  locale,
  onLocale,
  server,
  onClose,
  onJoin,
  onOpenExternal,
  onCopy,
  onReport,
  reportBusy,
  onNotInterested,
  onResetProfile,
  onDeleteProfile,
}) {
  const closeRef = useRef(null);
  const [deleteArmed, setDeleteArmed] = useState(false);
  useEffect(() => {
    closeRef.current?.focus();
  }, [server]);
  useEffect(() => {
    setDeleteArmed(false);
  }, [server?.slug]);
  if (!server) return null;
  const threads = prioritizedThreads(server);
  const whitelist = isWhitelistServer(server);
  const genres = Array.isArray(server.genres) ? server.genres : [];
  return (
    <div className="trend-sheet" role="presentation">
      <button
        type="button"
        className="trend-sheet__backdrop"
        aria-label={tr('info.close')}
        onClick={onClose}
      />
      <section
        className="trend-sheet__panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trend-sheet-title"
      >
        <header className="trend-sheet__head">
          <div>
            <p className="trend-kicker">{tr('info.kicker', { pos: server.position })}</p>
            <h2 id="trend-sheet-title" className="trend-sheet__title">
              {server.name}
            </h2>
          </div>
          <button
            type="button"
            className="trend-sheet__close"
            ref={closeRef}
            onClick={onClose}
        aria-label={tr('info.close')}
          >
            <Icon name="close" />
          </button>
        </header>

        <dl className="trend-sheet__data">
          <div>
            <dt>{tr('info.address')}</dt>
            <dd>{server.address || (whitelist ? tr('info.applyDiscord') : '—')}</dd>
          </div>
          <div>
            <dt>{tr('info.votes')}</dt>
            <dd>{votesLabel(server.votes)}</dd>
          </div>
          <div>
            <dt>{tr('info.position')}</dt>
            <dd>#{server.position}</dd>
          </div>
          <div>
            <dt>{tr('info.source')}</dt>
            <dd>{server.source}</dd>
          </div>
          <div>
            <dt>{tr('info.version')}</dt>
            <dd>{server.version || '—'}</dd>
          </div>
          <div>
            <dt>{tr('info.online')}</dt>
            <dd>{onlineLabel(server)}</dd>
          </div>
          <div>
            <dt>{tr('info.comments')}</dt>
            <dd>{countLabel(serverCommentCount(server, threads[0] || null))}</dd>
          </div>
          {server.reasonCode || server.reason ? (
            <div>
              <dt>{tr('info.recommended')}</dt>
              <dd>{server.reasonCode || server.reason}</dd>
            </div>
          ) : null}
          {server.verified ? (
            <div>
              <dt>{tr('info.trust')}</dt>
              <dd>{tr('info.verified')}</dd>
            </div>
          ) : null}
          {server.members != null ? (
            <div>
              <dt>{tr('info.members')}</dt>
              <dd>{countLabel(server.members)}</dd>
            </div>
          ) : null}
          {whitelist ? (
            <div>
              <dt>{tr('info.access')}</dt>
              <dd>{tr('info.accessWhitelist')}</dd>
            </div>
          ) : null}
        </dl>

        {genres.length > 0 ? (
          <div className="trend-sheet__genres" aria-label={tr('info.genresAria')}>
            {genres.map((item) => (
              <span key={item} className="trend-genre-tag">{item}</span>
            ))}
          </div>
        ) : null}

        {threads.some((item) => item.source === 'youtube') ? (
          <p className="trend-sheet__attr">{tr('info.youtubeHint')}</p>
        ) : null}
        <p className="trend-sheet__attr">{server.attribution || DATA_ATTRIBUTION}</p>

        <div className="trend-sheet__threads">
          <p className="trend-sheet__label">{tr('info.threads', { count: threads.length })}</p>
          {threads.length === 0 ? (
            <p className="trend-sheet__empty">{tr('info.noThreads')}</p>
          ) : (
            <ul className="trend-sheet__list" role="list">
              {threads.map((thread) => (
                <li key={thread.id} className="trend-sheet__item">
                  <span className="trend-sheet__item-main">
                    <span className="trend-sheet__item-title">
                      <span className="trend-sheet__src">{thread.source.toUpperCase()}</span>{' '}
                      {thread.title}
                    </span>
                    <span className="trend-sheet__item-meta">
                      {thread.author || thread.source.toUpperCase()}
                      {thread.viewsText ? ` · ${thread.viewsText}` : ''}
                      {thread.publishedText ? ` · ${thread.publishedText}` : ''}
                    </span>
                    <span className="trend-sheet__item-desc">
                      {threadDescription(thread) || tr('info.descUnavailable')}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="trend-sheet__open"
                    disabled={!isAllowedExternalUrl(thread.url)}
                    onClick={() => onOpenExternal(thread.url, thread.source.toUpperCase())}
                  >
                    OPEN
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="trend-sheet__actions">
          {server.address ? (
            <button type="button" className="trend-btn" onClick={() => onCopy(server.address)}>
              <Icon name="copy" />
              <span>{tr('common.copyIp')}</span>
            </button>
          ) : null}
          <button type="button" className="trend-btn trend-btn--accent" onClick={() => onJoin(server)}>
            <Icon name={whitelist ? 'external' : 'join'} />
            <span>{whitelist ? tr('common.openDiscord') : tr('common.join')}</span>
          </button>
        </div>

        <div className="trend-filter__group" role="group" aria-label={tr('info.languageAria')}>
          <p className="trend-sheet__label">{tr('info.addLanguage')}</p>
          <div className="trend-genres">
            {['ru', 'en'].map((option) => (
              <button
                key={option}
                type="button"
                className={`trend-genre-btn${locale === option ? ' is-active' : ''}`}
                aria-pressed={locale === option}
                onClick={() => onLocale?.(option)}
              >
                {option.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        <div className="trend-sheet__report">
          <button
            type="button"
            className="trend-report-btn"
            onClick={() => onNotInterested?.(server)}
          >
            <Icon name="close" />
            <span>{tr('info.notInterested')}</span>
          </button>
          <button
            type="button"
            className="trend-report-btn"
            onClick={() => onResetProfile?.()}
          >
            <Icon name="refresh" />
            <span>{tr('info.resetRecommendations')}</span>
          </button>
          <button
            type="button"
            className={`trend-report-btn trend-filter__toggle${deleteArmed ? ' is-armed' : ''}`}
            aria-pressed={deleteArmed}
            onClick={() => {
              if (!deleteArmed) {
                setDeleteArmed(true);
                return;
              }
              setDeleteArmed(false);
              onDeleteProfile?.();
            }}
          >
            <Icon name="close" />
            <span>{deleteArmed ? tr('info.confirmDelete') : tr('info.deleteMyData')}</span>
          </button>
          <button
            type="button"
            className="trend-report-btn"
            disabled={reportBusy || threads.length === 0}
            onClick={() => {
              const thread = pickPrimaryThread(server) || threads[0];
              if (thread) onReport(server, thread);
            }}
          >
            <Icon name="flag" />
            <span>{reportBusy ? tr('info.reporting') : tr('info.reportThread')}</span>
          </button>
        </div>
      </section>
    </div>
  );
}

function CommentsSheet({
  tr,
  server,
  thread,
  comments,
  count,
  status,
  error,
  text,
  onText,
  onSubmit,
  sending,
  postError,
  onClose,
  onRetry,
}) {
  const closeRef = useRef(null);
  useEffect(() => {
    closeRef.current?.focus();
  }, [thread?.id]);
  if (!thread) return null;
  const canPost = Boolean(text.trim()) && !sending;
  return (
    <div className="trend-sheet trend-sheet--comments" role="presentation">
      <button
        type="button"
        className="trend-sheet__backdrop"
        aria-label={tr('comments.close')}
        onClick={onClose}
      />
      <section
        className="trend-sheet__panel trend-sheet__panel--comments"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trend-comments-title"
      >
        <header className="trend-sheet__head">
          <div>
            <p className="trend-kicker">
              {tr('comments.kicker', { count })}
            </p>
            <h2 id="trend-comments-title" className="trend-sheet__title trend-sheet__title--thread">
              {server?.name || thread.title}
            </h2>
          </div>
          <button
            type="button"
            className="trend-sheet__close"
            ref={closeRef}
            onClick={onClose}
            aria-label={tr('comments.close')}
          >
            <Icon name="close" />
          </button>
        </header>

        <div className="trend-comments" role="list" aria-label={tr('comments.aria', { name: server?.name || tr('comments.thread') })}>
          {status === 'loading' ? (
            <p className="trend-sheet__empty" role="status">{tr('comments.loading')}</p>
          ) : status === 'error' ? (
            <div className="trend-comments__error" role="alert">
              <p className="trend-sheet__empty">{tr('comments.offline', { code: error || 'E_NETWORK' })}</p>
              <button type="button" className="trend-btn" onClick={onRetry}>
                {tr('common.retry')}
              </button>
            </div>
          ) : comments.length === 0 ? (
            <p className="trend-sheet__empty">{tr('comments.empty')}</p>
          ) : (
            <ul className="trend-comments__list" role="list">
              {comments.map((comment) => (
                <li key={comment.id} className="trend-comment" role="listitem">
                  <div className="trend-comment__head">
                    <span className="trend-comment__author">{comment.author}</span>
                    <time className="trend-comment__time" dateTime={comment.createdAt || undefined}>
                      {commentTime(comment.createdAt)}
                    </time>
                  </div>
                  <p className="trend-comment__text">{comment.text}</p>
                </li>
              ))}
            </ul>
          )}
        </div>

        <form
          className="trend-comment-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (canPost) onSubmit();
          }}
        >
          <label className="trend-comment-form__label" htmlFor="trend-comment-input">
            {tr('comments.guestLabel', { max: COMMENT_MAX })}
          </label>
          <textarea
            id="trend-comment-input"
            className="trend-comment-form__input"
            value={text}
            maxLength={COMMENT_MAX}
            rows={2}
            placeholder={tr('comments.placeholder')}
            onChange={(event) => onText(event.target.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && canPost) {
                event.preventDefault();
                onSubmit();
              }
            }}
          />
          <div className="trend-comment-form__row">
            <span className="trend-comment-form__count" aria-live="polite">
              {text.length}/{COMMENT_MAX}
            </span>
            <button type="submit" className="trend-btn trend-btn--accent" disabled={!canPost}>
              {sending ? tr('comments.posting') : tr('comments.post')}
            </button>
          </div>
          {postError ? (
            <p className="trend-comment-form__error" role="alert">
              {tr('comments.failed', { code: postError })}
            </p>
          ) : null}
        </form>
      </section>
    </div>
  );
}


export default function TrendsScreen() {
  const reduceMotion = useReducedMotion();
  const [locale, setLocale] = useState(() =>
    resolveLocale({
      stored: readStorage(LOCALE_STORAGE_KEY, ''),
      navigatorLanguage: (typeof navigator !== 'undefined' ? navigator.language : '') || '',
    }),
  );
  const tr = useCallback((key, vars) => t(locale, key, vars), [locale]);
  const handleLocale = useCallback((next) => {
    const safe = normalizeLocale(next);
    if (!safe) return;
    setLocale(safe);
    writeStorage(LOCALE_STORAGE_KEY, safe);
    setDocumentLocale(safe);
  }, []);
  useEffect(() => {
    setDocumentLocale(locale);
    writeStorage(LOCALE_STORAGE_KEY, locale);
  }, [locale]);
  const env = useMemo(() => browserEnv(), []);
  const [clientId, setClientId] = useState(() => ensureClientId(typeof window === 'undefined' ? null : window.localStorage));
  const initialResume = useMemo(
    () => parseResume(readStorage(RESUME_STORAGE_KEY, '')),
    [],
  );
  const [sort, setSort] = useState(() =>
    safeSort(initialResume?.sort ?? readStorage(SORT_STORAGE_KEY, 'for_you')),
  );
  const [regionPref, setRegionPref] = useState(() =>
    safeRegion(initialResume?.region ?? readStorage(REGION_STORAGE_KEY, 'AUTO')),
  );
  const [seenExhausted, setSeenExhausted] = useState(false);
  const [cacheMode, setCacheMode] = useState(false);
  const [perfLow, setPerfLow] = useState(false);
  const [soundOnboarded, setSoundOnboarded] = useState(() => readStorage('rustdroid.trends.sound.onboarded', '0') === '1');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const searchActive = isSearchQueryActive(searchQuery);
  const [genre, setGenre] = useState(() =>
    safeGenre(initialResume?.genre ?? readStorage(GENRE_STORAGE_KEY, 'ALL')),
  );
  const [genreOpen, setGenreOpen] = useState(false);
  const [likedOpen, setLikedOpen] = useState(false);
  const [likedCatalog, setLikedCatalog] = useState(() =>
    parseLikedCatalog(readStorage(LIKED_STORAGE_KEY, '')),
  );
  const [whitelistOnly, setWhitelistOnly] = useState(() =>
    parseWhitelistOnly(readStorage(WHITELIST_STORAGE_KEY, '0')),
  );
  const [version, setVersion] = useState(() => safeVersion(readStorage(VERSION_STORAGE_KEY, 'ANY')));
  const [onlineOnly, setOnlineOnly] = useState(() => readStorage(ONLINE_STORAGE_KEY, '0') === '1');
  const [lang, setLang] = useState(() => safeLang(readStorage(LANG_STORAGE_KEY, 'ANY')));
  const [tag, setTag] = useState(() => normalizeTag(readStorage(TAG_STORAGE_KEY, '')));
  const [collection, setCollection] = useState(() => safeCollection(readStorage(COLLECTION_STORAGE_KEY, '')));
  const [searchHistory, setSearchHistory] = useState(() =>
    parseSearchHistory(readStorage(SEARCH_HISTORY_STORAGE_KEY, '')),
  );
  const [searchRecent, setSearchRecent] = useState(() =>
    parseSearchRecent(readStorage(SEARCH_RECENT_STORAGE_KEY, '')),
  );
  const [suggestedQuery, setSuggestedQuery] = useState('');
  const [menuSlug, setMenuSlug] = useState(null);
  const region = useMemo(() => resolveRegion(regionPref, env), [regionPref, env]);
  const filterQuery = useMemo(
    () => ({ version: safeVersion(version), online: onlineOnly, lang: safeLang(lang), tag: normalizeTag(tag), collection: safeCollection(collection) }),
    [version, onlineOnly, lang, tag, collection],
  );
  const filterCount = activeFilterCount({ genre, regionPref, whitelistOnly, ...filterQuery, onlineOnly });

  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [status, setStatus] = useState('loading');
  const [searchError, setSearchError] = useState('');
  const [demo, setDemo] = useState(false);
  const [resolving, setResolving] = useState(0);
  const [pollTick, setPollTick] = useState(0);
  const [attribution, setAttribution] = useState(DATA_ATTRIBUTION);
  const [activeIndex, setActiveIndex] = useState(0);
  const [infoSlug, setInfoSlug] = useState(null);
  const [commentsTarget, setCommentsTarget] = useState(null);
  const [describeTarget, setDescribeTarget] = useState(null);
  const [comments, setComments] = useState([]);
  const [commentsCount, setCommentsCount] = useState(0);
  const [commentsStatus, setCommentsStatus] = useState('ready');
  const [commentsError, setCommentsError] = useState(null);
  const [commentText, setCommentText] = useState('');
  const [commentSending, setCommentSending] = useState(false);
  const [commentPostError, setCommentPostError] = useState(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [note, setNote] = useState(null);
  const [playingKey, setPlayingKey] = useState(null);
  const [lifecycleActive, setLifecycleActive] = useState(true);
  const [soundOn, setSoundOn] = useState(false);
  const [resumeReady, setResumeReady] = useState(false);
  const [apiBase, setApiBase] = useState('');

  useEffect(() => {
    let cancelled = false;
    getApiBase()
      .then((base) => {
        if (!cancelled && base) setApiBase(base);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  const soundUnlockedRef = useRef(false);

  useEffect(() => {
    document.title = 'RUSTDROID // MINETHREADS';
  }, []);

  const feedRef = useRef(null);
  const slotRefs = useRef([]);
  const loadingMoreRef = useRef(false);
  const noteTimerRef = useRef(0);
  const resetTimerRef = useRef(0);
  const pollErrorsRef = useRef(0);
  const pollInFlightRef = useRef(false);
  const loadOffsetRef = useRef(TRENDS_PAGE_LIMIT);
  const feedGenRef = useRef(0);
  const feedAbortRef = useRef(null);
  const searchEmitRef = useRef('');
  const searchHistoryRef = useRef([]);
  const searchRecentRef = useRef([]);
  const searchHistoryRefValue = () => searchHistoryRef.current;
  const searchRecentRefValue = () => searchRecentRef.current;
  const refreshOnceRef = useRef(false);
  const infoSlugRef = useRef(null);
  const likedOpenRef = useRef(false);
  const likedCatalogRef = useRef([]);
  const commentsTargetRef = useRef(null);
  const commentsModeRef = useRef('server');
  const describeTargetRef = useRef(null);
  const genreOpenRef = useRef(false);
  const whitelistRef = useRef(whitelistOnly);
  const demoRef = useRef(false);
  const itemsRef = useRef([]);
  const hasMoreRef = useRef(false);
  const totalRef = useRef(0);
  const activeIndexRef = useRef(0);
  const seenRef = useRef(null);
  const seedRef = useRef(createTrendSeed());
  const serverSeenRef = useRef(false);
  const seenQueueRef = useRef([]);
  const seenFlushTimerRef = useRef(0);
  const seenSendingRef = useRef(false);
  const searchOpenRef = useRef(false);
  const searchInputRef = useRef(null);
  const searchDebounceRef = useRef(0);
  if (seenRef.current === null) {
    seenRef.current = parseSeenSet(readStorage(SEEN_STORAGE_KEY, ''));
  }
  const resumePendingRef = useRef(initialResume);
  const resumeReadyRef = useRef(false);
  const serverTotalRef = useRef(0);
  const deepLinkRef = useRef(hashServerSlug() ? { slug: hashServerSlug(), threadId: '' } : null);
  const saveResumeRef = useRef(null);

  infoSlugRef.current = infoSlug;
  likedOpenRef.current = likedOpen;
  likedCatalogRef.current = likedCatalog;
  commentsTargetRef.current = commentsTarget;
  describeTargetRef.current = describeTarget;
  genreOpenRef.current = genreOpen;
  whitelistRef.current = whitelistOnly;
  searchOpenRef.current = searchOpen;
  demoRef.current = demo;
  itemsRef.current = items;
  hasMoreRef.current = hasMore;
  totalRef.current = total;
  activeIndexRef.current = activeIndex;
  searchHistoryRef.current = searchHistory;
  searchRecentRef.current = searchRecent;

  const showNote = useCallback((text, tone = 'info') => {
    setNote({ text, tone });
    window.clearTimeout(noteTimerRef.current);
    noteTimerRef.current = window.setTimeout(() => setNote(null), 2600);
  }, []);

  const persistLiked = useCallback((next) => {
    const safe = parseLikedCatalog(next);
    likedCatalogRef.current = safe;
    setLikedCatalog(safe);
    writeStorage(LIKED_STORAGE_KEY, JSON.stringify(safe));
  }, []);

  // Adopt threads the server already reports as liked:true (no toast, no re-timestamp).
  useEffect(() => {
    if (!items.length) return;
    const current = likedCatalogRef.current;
    const next = addLikedFromItems(current, items);
    if (next.length !== current.length) persistLiked(next);
  }, [items, persistLiked]);

  const flushSeenQueue = useCallback(async () => {
    if (seenSendingRef.current || !seenQueueRef.current.length) return;
    const batch = seenQueueRef.current.splice(0, 100);
    seenSendingRef.current = true;
    try {
      await postSeen(clientId, batch);
    } catch {
      // quiet: local seen remains the fallback
    } finally {
      seenSendingRef.current = false;
      if (seenQueueRef.current.length) {
        window.clearTimeout(seenFlushTimerRef.current);
        seenFlushTimerRef.current = window.setTimeout(() => {
          flushSeenQueue();
        }, 600);
      }
    }
  }, [clientId]);

  const queueServerSeen = useCallback(
    (server, thread) => {
      if (demoRef.current) return;
      const item = buildSeenItem(server, thread);
      if (!item) return;
      seenQueueRef.current.push(item);
      window.clearTimeout(seenFlushTimerRef.current);
      seenFlushTimerRef.current = window.setTimeout(() => {
        flushSeenQueue();
      }, 600);
    },
    [flushSeenQueue],
  );

  const sessionIdRef = useRef(createTrendSeed());
  const initialEventQueueRef = useRef(null);
  if (initialEventQueueRef.current === null) {
    initialEventQueueRef.current = parseEventQueue(
      readStorage(EVENT_QUEUE_STORAGE_KEY, ''),
    );
  }
  const eventQueueRef = useRef(initialEventQueueRef.current);
  const eventsTimerRef = useRef(0);
  const eventsSendingRef = useRef(false);
  const eventsRetryRef = useRef(0);
  const flushEventsRef = useRef(null);
  const prevWatchRef = useRef(null);
  const watchStartRef = useRef(0);

  const persistEventQueue = useCallback(() => {
    writeStorage(EVENT_QUEUE_STORAGE_KEY, serializeEventQueue(eventQueueRef.current));
  }, []);

  const flushEvents = useCallback(async () => {
    window.clearTimeout(eventsTimerRef.current);
    eventsTimerRef.current = 0;
    if (eventsSendingRef.current || !eventQueueRef.current.length) return;
    const batch = eventQueueRef.current.slice(0, 50);
    if (!batch.length) return;
    eventsSendingRef.current = true;
    try {
      await postEvents(clientId, sessionIdRef.current, batch);
      const sent = new Set(batch.map((event) => event.eventId));
      eventQueueRef.current = eventQueueRef.current.filter(
        (event) => !sent.has(event.eventId),
      );
      eventsRetryRef.current = 0;
      persistEventQueue();
    } catch {
      // Keep the in-memory batch (with stable eventId) and retry later; on
      // failure the persisted queue already contains it.
      eventsRetryRef.current = Math.min(eventsRetryRef.current + 1, 5);
    } finally {
      eventsSendingRef.current = false;
      persistEventQueue();
      if (eventQueueRef.current.length >= EVENT_BATCH_FLUSH) flushEvents();
      else if (eventQueueRef.current.length) {
        const delay = Math.min(30000, 2000 * 2 ** Math.max(0, eventsRetryRef.current - 1));
        eventsTimerRef.current = window.setTimeout(() => {
          flushEvents();
        }, delay);
      }
    }
  }, [clientId, persistEventQueue]);
  flushEventsRef.current = flushEvents;

  const sendNonceEvent = useCallback(
    async (name, extra = {}) => {
      const event = buildTelemetryEvent(name, extra);
      if (!event) return { ok: true, skipped: true };
      try {
        await withNonce(clientId, noncePurposeForEvent(name), (nonce) =>
          postEvents(clientId, sessionIdRef.current, [event], nonce),
        );
        return { ok: true };
      } catch (error) {
        return { ok: false, error };
      }
    },
    [clientId],
  );

  const trackEvent = useCallback(
    (name, extra = {}) => {
      // join/like/comment events are nonce-gated: one event per POST /v1/events
      // with a top-level nonce; regular telemetry batches stay nonce-free.
      if (eventNeedsNonce(name)) {
        sendNonceEvent(name, extra).catch(() => {});
        return;
      }
      const event = buildTelemetryEvent(name, extra);
      if (!event) return;
      eventQueueRef.current.push(event);
      if (eventQueueRef.current.length > EVENT_QUEUE_MAX) {
        eventQueueRef.current = eventQueueRef.current.slice(-EVENT_QUEUE_MAX);
      }
      persistEventQueue();
      if (eventQueueRef.current.length >= EVENT_BATCH_FLUSH) flushEvents();
      else if (!eventsTimerRef.current) {
        eventsTimerRef.current = window.setTimeout(() => {
          flushEvents();
        }, 2000);
      }
    },
    [flushEvents, persistEventQueue, sendNonceEvent],
  );

  const setItemsSynced = useCallback((updater) => {
    setItems((prev) => {
      const raw = typeof updater === 'function' ? updater(prev) : updater;
      const next = whitelistRef.current ? filterWhitelistServers(raw, true) : raw;
      itemsRef.current = next;
      return next;
    });
  }, []);

  const patchServerThread = useCallback(
    (slug, threadId, updater) => {
      setItemsSynced((prev) =>
        prev.map((server) =>
          server.slug === slug ? updateServerThread(server, threadId, updater) : server,
        ),
      );
    },
    [setItemsSynced],
  );

  const setThreadCommentsCount = useCallback(
    (slug, threadId, nextCount) => {
      const safeCount = Math.max(0, nextCount);
      setItemsSynced((prev) =>
        prev.map((server) => {
          if (server.slug !== slug) return server;
          const updated = {
            ...server,
            serverCommentsCount: safeCount,
            commentsCount: safeCount,
          };
          return updateServerThread(updated, threadId, (thread) => ({
            ...thread,
            commentsCount: safeCount,
          }));
        }),
      );
    },
    [setItemsSynced],
  );

  const loadPage = useCallback(
    async (offset, { append = false } = {}) => {
      // Always fetch fresh pages: a live poll shifts server offsets, so a stale
      // in-memory page cache would return duplicates and stall pagination.
      const page = await fetchTrendingPage({
        limit: TRENDS_PAGE_LIMIT,
        offset,
        sort,
        region,
        genre,
        seed: seedRef.current,
        excludeSeen: !searchActive,
        ...(searchActive ? { query: searchQuery } : {}),
        ...filterQuery,
        clientId,
      });
      setResolving(page.resolving ?? 0);
      const pageCards = expandServersToCards(page.items);
      const merged = append
        ? mergeTrendsPage(itemsRef.current, { ...page, items: pageCards })
        : mergeTrendsPage([], { ...page, items: pageCards });
      setItemsSynced(merged.items);
      setTotal(merged.items.length);
      totalRef.current = merged.items.length;
      const limit = page.limit || TRENDS_PAGE_LIMIT;
      const nextOffset = offset + limit;
      serverTotalRef.current = Math.max(serverTotalRef.current, page.total || 0);
      loadOffsetRef.current = nextOffset;
      const more = nextOffset < serverTotalRef.current;
      setHasMore(more);
      hasMoreRef.current = more;
      if (!append) {
        setAttribution(page.providerAttribution || page.attribution || DATA_ATTRIBUTION);
        setDemo(false);
        setStatus(merged.items.length ? 'ready' : 'empty');
      }
    },
    [clientId, filterQuery, genre, region, searchActive, searchQuery, setItemsSynced, sort],
  );

  const resetFeedPosition = useCallback(() => {
    if (feedRef.current) feedRef.current.scrollTop = 0;
    setActiveIndex(0);
    activeIndexRef.current = 0;
    // Scroll-snap may re-snap to the previously visible card after the list
    // reorders; pin the feed to the top once the new layout has settled.
    window.clearTimeout(resetTimerRef.current);
    resetTimerRef.current = window.setTimeout(() => {
      if (feedRef.current) feedRef.current.scrollTop = 0;
      setActiveIndex(0);
      activeIndexRef.current = 0;
    }, 90);
  }, []);

  const scrollToCardIndex = useCallback((idx) => {
    const safe = Math.max(0, idx);
    setActiveIndex(safe);
    activeIndexRef.current = safe;
    const jump = () => {
      if (feedRef.current) feedRef.current.scrollTop = safe * (feedRef.current.clientHeight || 1);
    };
    jump();
    window.requestAnimationFrame(jump);
    window.setTimeout(jump, 150);
  }, []);

  const restoreResumePosition = useCallback(
    async (resume, gen) => {
      let collected = itemsRef.current;
      let index = findResumeIndex(collected, resume.slug, resume.threadId || '');
      let pagesLoaded = 1;
      // Deep-linked server/thread may live beyond the first page: fetch up to 14 more pages.
      while (index < 0 && hasMoreRef.current && pagesLoaded < 15) {
        const offset = loadOffsetRef.current;
        let page;
        try {
          page = await fetchTrendingPage({
            limit: TRENDS_PAGE_LIMIT,
            offset,
            sort,
            region,
            genre,
            seed: seedRef.current,
            excludeSeen: !searchActive,
            ...(searchActive ? { query: searchQuery } : {}),
            ...filterQuery,
            clientId,
          });
        } catch {
          break;
        }
        if (gen !== feedGenRef.current) return false;
        const limit = page.limit || TRENDS_PAGE_LIMIT;
        const nextOffset = offset + limit;
        const pageCards = expandServersToCards(page.items);
        const merged = mergeTrendsPage(collected, { ...page, items: pageCards });
        collected = merged.items;
        serverTotalRef.current = Math.max(serverTotalRef.current, page.total || 0);
        loadOffsetRef.current = nextOffset;
        itemsRef.current = collected;
        setItemsSynced(collected);
        setTotal(collected.length);
        totalRef.current = collected.length;
        setResolving(page.resolving ?? 0);
        const more = nextOffset < serverTotalRef.current;
        setHasMore(more);
        hasMoreRef.current = more;
        pagesLoaded += 1;
        index = findResumeIndex(collected, resume.slug, resume.threadId || '');
        if (merged.added === 0 && index < 0 && nextOffset >= serverTotalRef.current) break;
      }
      if (gen !== feedGenRef.current) return false;
      const items = itemsRef.current;
      if (!items.length) return false;
      const fallback = Math.max(0, Math.min(resume.index || 0, items.length - 1));
      const targetIndex = index >= 0 ? index : resolveActiveIndex(items, resume.slug, fallback);
      window.clearTimeout(resetTimerRef.current);
      scrollToCardIndex(targetIndex);
      return true;
    },
    [clientId, filterQuery, genre, region, scrollToCardIndex, searchActive, searchQuery, setItemsSynced, sort],
  );

  const loadInitial = useCallback(async () => {
    feedGenRef.current += 1;
    feedAbortRef.current?.abort();
    const abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    feedAbortRef.current = abortController;
    const signal = abortController?.signal;
    pollErrorsRef.current = 0;
    setSearchError('');
    setSuggestedQuery('');
    setResolving(0);
    loadOffsetRef.current = TRENDS_PAGE_LIMIT;
    setStatus('loading');
    setSearchError('');
    setCommentsTarget(null);
    setDescribeTarget(null);
    setInfoSlug(null);
    setMenuSlug(null);
    setLikedOpen(false);
    setSeenExhausted(false);
    setPlayingKey(null);
    resetFeedPosition();
    const gen = feedGenRef.current;
    const isRefresh = refreshOnceRef.current;
    refreshOnceRef.current = false;
    try {
      let offset = 0;
      let rawServers = [];
      let freshCards = [];
      let serverTotal = 0;
      let resolvingValue = 0;
      let attributionValue = DATA_ATTRIBUTION;
      let pagesLoaded = 0;
      let serverSeenMode = false;
      let exhaustedSeen = false;
      let suggestedValue = '';
      // Collect at least one full batch of unseen cards (or scan the whole feed).
      while (pagesLoaded < 60) {
        const page = await fetchTrendingPage({
          limit: TRENDS_PAGE_LIMIT,
          offset,
          sort,
          region,
          genre,
          seed: seedRef.current,
          excludeSeen: !searchActive,
          ...(searchActive ? { query: searchQuery } : {}),
          ...(isRefresh && pagesLoaded === 0 ? { refresh: true } : {}),
          ...filterQuery,
          clientId,
          signal,
        });
        if (gen !== feedGenRef.current || signal?.aborted) return { cycled: false };
        if (page.suggestedQuery) suggestedValue = page.suggestedQuery;
        serverTotal = Math.max(serverTotal, page.total || 0);
        resolvingValue = Math.max(
          resolvingValue,
          page.resolving ?? 0,
          isRefresh && pagesLoaded === 0 ? page.enqueued ?? 0 : 0,
        );
        attributionValue = page.providerAttribution || page.attribution || DATA_ATTRIBUTION;
        rawServers = mergeTrendsPage(rawServers, page).items;
        if (!searchActive && page.serverSeen) serverSeenMode = true;
        if (!searchActive && page.seenExhausted) exhaustedSeen = true;
        const pageCards = expandServersToCards(page.items);
        const freshPage = searchActive || page.serverSeen
          ? pageCards
          : filterSeenServers(pageCards, seenRef.current);
        freshCards = mergeTrendsPage(freshCards, { items: freshPage }).items;
        const limit = page.limit || TRENDS_PAGE_LIMIT;
        offset += limit;
        pagesLoaded += 1;
        if (
          freshBatchReady({
            freshCount: freshCards.length,
            offset,
            serverTotal,
            pageLength: page.items.length,
          })
        ) {
          break;
        }
      }
      let shownCards = freshCards;
      let cycled = false;
      let nextOffset = offset;
      serverSeenRef.current = serverSeenMode;
      if (
        !searchActive &&
        !serverSeenMode &&
        shouldStartNewCycle({
          freshCount: freshCards.length,
          offset,
          serverTotal,
          rawCount: rawServers.length,
        })
      ) {
        // Every page was scanned and every card watched: start a new cycle from head.
        seenRef.current = new Set();
        writeStorage(SEEN_STORAGE_KEY, '');
        shownCards = expandServersToCards(rawServers).slice(0, TRENDS_PAGE_LIMIT);
        nextOffset = TRENDS_PAGE_LIMIT;
        cycled = true;
      }
      if (whitelistOnly) shownCards = filterWhitelistServers(shownCards, true);
      const merged = mergeTrendsPage([], { items: shownCards });
      setItemsSynced(merged.items);
      setTotal(merged.items.length);
      totalRef.current = merged.items.length;
      serverTotalRef.current = serverTotal;
      const more = !whitelistOnly && nextOffset < serverTotal;
      setHasMore(more);
      hasMoreRef.current = more;
      loadOffsetRef.current = Math.max(TRENDS_PAGE_LIMIT, nextOffset);
      setResolving(resolvingValue);
      setAttribution(attributionValue);
      setDemo(false);
      setStatus(merged.items.length ? 'ready' : 'empty');
      setCacheMode(false);
      if (searchActive) {
        setSuggestedQuery(suggestedValue && suggestedValue.toLowerCase() !== searchQuery.toLowerCase() ? suggestedValue : '');
        const nextHistory = pushSearchHistory(searchHistoryRefValue(), searchQuery);
        writeStorage(SEARCH_HISTORY_STORAGE_KEY, JSON.stringify(nextHistory));
        searchHistoryRef.current = nextHistory;
        setSearchHistory(nextHistory);
        if (merged.items.length) {
          const first = merged.items[0];
          const nextRecent = pushSearchRecent(searchRecentRefValue(), {
            slug: first.slug || first.id,
            name: first.name,
            query: searchQuery,
          });
          writeStorage(SEARCH_RECENT_STORAGE_KEY, JSON.stringify(nextRecent));
          searchRecentRef.current = nextRecent;
          setSearchRecent(nextRecent);
        }
        const emitKey = `${searchQuery.toLowerCase()}|${merged.items.length}`;
        if (searchEmitRef.current !== emitKey) {
          searchEmitRef.current = emitKey;
          if (merged.items.length) trackEvent('search', { query: searchQuery, results: merged.items.length });
          else trackEvent('search_empty', { query: searchQuery, results: 0 });
        }
      } else {
        setSuggestedQuery('');
      }
      if (!searchActive && merged.items.length) {
        const cached = buildTrendCache(merged.items, merged.items.length);
        if (cached) writeStorage(CACHE_STORAGE_KEY, JSON.stringify(cached));
      }
      setSeenExhausted(Boolean(!searchActive && serverSeenMode && exhaustedSeen && merged.items.length === 0));
      resetFeedPosition();
      const pending = deepLinkRef.current || resumePendingRef.current;
      deepLinkRef.current = null;
      resumePendingRef.current = null;
      resumeReadyRef.current = true;
      setResumeReady(true);
      if (pending?.slug) {
        const idx = findResumeIndex(merged.items, pending.slug, pending.threadId || '');
        deepLinkRef.current = null;
        if (idx >= 0) {
          window.setTimeout(() => scrollToCardIndex(idx), 170);
        } else if (more) {
          await restoreResumePosition(
            { slug: pending.slug, threadId: pending.threadId || '', index: 0 },
            gen,
          );
        }
      }
      return { cycled };
    } catch (error) {
      if (gen !== feedGenRef.current) return { cycled: false };
      if (error?.code === 'E_ABORTED' || signal?.aborted) return { cycled: false };
      if (searchActive) {
        setSuggestedQuery('');
        // A failed search must never show demo/mock cards as results.
        const code = error?.code || 'E_NETWORK';
        setItemsSynced([]);
        setTotal(0);
        totalRef.current = 0;
        serverTotalRef.current = 0;
        setHasMore(false);
        hasMoreRef.current = false;
        setDemo(false);
        setCacheMode(false);
        setResolving(0);
        setStatus('error');
        setSearchError(code);
        resetFeedPosition();
        resumePendingRef.current = null;
        resumeReadyRef.current = true;
        setResumeReady(true);
        showNote(tr('notif.searchFailed', { code }));
        return { cycled: false };
      }
      const cached = parseTrendCache(readStorage(CACHE_STORAGE_KEY, ''));
      if (cached && !searchActive) {
        setItemsSynced(cached.items);
        setTotal(cached.items.length);
        totalRef.current = cached.items.length;
        serverTotalRef.current = 0;
        setHasMore(false);
        hasMoreRef.current = false;
        setDemo(false);
        setCacheMode(true);
        setResolving(0);
        setSeenExhausted(false);
        setAttribution('OFFLINE CACHE // FEED');
        setStatus('ready');
        resetFeedPosition();
        resumePendingRef.current = null;
        resumeReadyRef.current = true;
        setResumeReady(true);
        showNote(tr('notif.offlineCache', { count: cached.items.length }));
        return { cycled: false };
      }
      const page = mockTrendingPage({ limit: TRENDS_PAGE_LIMIT, offset: 0, sort });
      const demoCards = expandServersToCards(page.items);
      setItemsSynced(demoCards);
      setTotal(demoCards.length);
      totalRef.current = demoCards.length;
      serverTotalRef.current = 0;
      setHasMore(false);
      hasMoreRef.current = false;
      setDemo(true);
      setResolving(0);
      setAttribution(page.attribution);
      setStatus('demo');
      resetFeedPosition();
      resumePendingRef.current = null;
      resumeReadyRef.current = true;
      setResumeReady(true);
      showNote(tr('notif.offlineDemo', { code: error?.code || 'E_NETWORK' }));
      return { cycled: false };
    }
  }, [clientId, filterQuery, genre, region, regionPref, resetFeedPosition, restoreResumePosition, scrollToCardIndex, searchActive, searchQuery, setItemsSynced, showNote, sort, trackEvent, whitelistOnly]);

  useEffect(() => {
    loadInitial();
  }, [loadInitial]);

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || demoRef.current || !hasMoreRef.current) return;
    loadingMoreRef.current = true;
    try {
      let collected = itemsRef.current;
      let addedCards = 0;
      let serverTotal = serverTotalRef.current;
      let resolvingValue = resolving;
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const offset = loadOffsetRef.current;
        const gen = feedGenRef.current;
        const page = await fetchTrendingPage({
          limit: TRENDS_PAGE_LIMIT,
          offset,
          sort,
          region,
          genre,
          seed: seedRef.current,
          excludeSeen: !searchActive,
          ...(searchActive ? { query: searchQuery } : {}),
          ...filterQuery,
          clientId,
          signal: feedAbortRef.current?.signal,
        });
        if (gen !== feedGenRef.current || feedAbortRef.current?.signal?.aborted) return;
        if (!searchActive && page.serverSeen) serverSeenRef.current = true;
        const useServerSeen = searchActive || page.serverSeen || serverSeenRef.current;
        const pageCards = expandServersToCards(page.items);
        const freshPage = useServerSeen
          ? pageCards
          : filterSeenServers(pageCards, seenRef.current);
        const merged = mergeTrendsPage(collected, { ...page, items: freshPage });
        collected = merged.items;
        itemsRef.current = collected;
        addedCards += merged.added;
        const limit = page.limit || TRENDS_PAGE_LIMIT;
        const nextOffset = offset + limit;
        loadOffsetRef.current = nextOffset;
        serverTotal = Math.max(serverTotal, page.total || 0);
        serverTotalRef.current = serverTotal;
        resolvingValue = page.resolving ?? resolvingValue;
        setItemsSynced(collected);
        setTotal(collected.length);
        totalRef.current = collected.length;
        const exhausted =
          (!searchActive && page.seenExhausted === true) ||
          page.items.length === 0 ||
          nextOffset >= serverTotal;
        const more = !exhausted && nextOffset < serverTotal;
        setHasMore(more);
        hasMoreRef.current = more;
        if (addedCards >= TRENDS_PAGE_LIMIT || exhausted) break;
        // Continue fetching until a full fresh batch (30 cards) is collected or feed ends.
      }
      setResolving(resolvingValue);
    } catch (error) {
      showNote(tr('notif.loadMoreFailed', { code: error?.code || 'E_NETWORK' }));
    } finally {
      loadingMoreRef.current = false;
    }
  }, [clientId, filterQuery, genre, region, resolving, searchActive, searchQuery, setItemsSynced, showNote, sort]);

  useEffect(() => {
    const setPerf = (options = {}) => setPerfLow(Boolean(options?.low));
    window.__trendsPerf = setPerf;
    return () => {
      if (window.__trendsPerf === setPerf) delete window.__trendsPerf;
    };
  }, []);

  useEffect(() => {
    const flush = () => {
      flushEvents();
    };
    const onVisibility = () => {
      if (document.hidden) flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      flush();
    };
  }, [flushEvents]);

  // Lifecycle: native host calls __trendsLifecycle(false) on pause/stop so
  // video iframes unmount and the WebView stops burning battery.
  useEffect(() => {
    const setActive = (value) => {
      const next = Boolean(value);
      if (!next) {
        if (resumeReadyRef.current) saveResumeRef.current?.();
        flushEventsRef.current?.();
      }
      setLifecycleActive(next);
    };
    window.__trendsLifecycle = setActive;
    const onVisibility = () => {
      if (document.hidden) {
        if (resumeReadyRef.current) saveResumeRef.current?.();
        flushEventsRef.current?.();
      }
      setLifecycleActive(!document.hidden);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (window.__trendsLifecycle === setActive) delete window.__trendsLifecycle;
    };
  }, []);

  const closeSheet = useCallback(() => setInfoSlug(null), []);
  const closeComments = useCallback(() => {
    setCommentsTarget(null);
    setCommentPostError(null);
    setCommentSending(false);
  }, []);

  useEffect(() => {
    const back = () => {
      if (likedOpenRef.current) {
        setLikedOpen(false);
        return true;
      }
      if (commentsTargetRef.current) {
        setCommentsTarget(null);
        return true;
      }
      if (describeTargetRef.current) {
        setDescribeTarget(null);
        return true;
      }
      if (infoSlugRef.current) {
        setInfoSlug(null);
        return true;
      }
      if (genreOpenRef.current) {
        setGenreOpen(false);
        return true;
      }
      if (searchOpenRef.current) {
        window.clearTimeout(searchDebounceRef.current);
        setSearchOpen(false);
        setSearchInput('');
        setSearchQuery('');
        return true;
      }
      return false;
    };
    window.__trendsBack = back;
    return () => {
      if (window.__trendsBack === back) delete window.__trendsBack;
    };
  }, []);

  const goTo = useCallback(
    (index) => {
      const next = Math.max(0, Math.min(Math.max(0, total - 1), index));
      const slot = slotRefs.current[next];
      if (slot && typeof slot.scrollIntoView === 'function') {
        slot.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      } else if (feedRef.current) {
        feedRef.current.scrollTop = next * feedRef.current.clientHeight;
      }
      setActiveIndex(next);
    },
    [reduceMotion, total],
  );

  useEffect(() => {
    const onKey = (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const sheetOpen = Boolean(
        likedOpenRef.current ||
          commentsTargetRef.current ||
          describeTargetRef.current ||
          infoSlugRef.current ||
          genreOpenRef.current ||
          searchOpenRef.current,
      );
      if (event.key === 'Escape' && sheetOpen) {
        event.preventDefault();
        if (likedOpenRef.current) setLikedOpen(false);
        else if (commentsTargetRef.current) setCommentsTarget(null);
        else if (describeTargetRef.current) setDescribeTarget(null);
        else if (infoSlugRef.current) setInfoSlug(null);
        else if (genreOpenRef.current) setGenreOpen(false);
        else {
          window.clearTimeout(searchDebounceRef.current);
          setSearchOpen(false);
          setSearchInput('');
          setSearchQuery('');
        }
        return;
      }
      const tag = event.target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (sheetOpen) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        requestClose();
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'PageDown' || event.key === ' ') {
        event.preventDefault();
        goTo(activeIndex + 1);
      } else if (event.key === 'ArrowUp' || event.key === 'PageUp') {
        event.preventDefault();
        goTo(activeIndex - 1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        goTo(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        goTo(Math.max(0, total - 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeIndex, goTo, total]);

  // Track the snapped slot + prefetch the next page near the end.
  const rafRef = useRef(0);
  const onFeedScroll = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = 0;
      const feed = feedRef.current;
      if (!feed) return;
      const height = feed.clientHeight || 1;
      const next = Math.max(0, Math.min(itemsRef.current.length - 1, Math.round(feed.scrollTop / height)));
      if (next !== activeIndexRef.current) haptic('light');
      setActiveIndex((prev) => (prev === next ? prev : next));
      if (next >= itemsRef.current.length - 3) loadMore();
    });
  }, [loadMore]);

  useEffect(() => () => window.cancelAnimationFrame(rafRef.current), []);

  useEffect(() => {
    if (activeIndex >= items.length - 3) loadMore();
  }, [activeIndex, items.length, loadMore]);

  const activeServer = items[activeIndex] || null;

  const currentThreadFor = useCallback((server) => {
    if (!server) return null;
    if (Array.isArray(server.threads) && server.threads.length) return server.threads[0];
    const threads = prioritizedThreads(server);
    return threads[0] || pickPrimaryThread(server);
  }, []);

  const applyPollPage = useCallback(
    (page) => {
      const prevItems = itemsRef.current;
      const prevIndex = activeIndexRef.current;
      const prevActive = prevItems[prevIndex] || prevItems[0] || null;
      const activeCardKey = prevActive ? cardKeyOf(prevActive) : null;
      if (!searchActive && page.serverSeen) serverSeenRef.current = true;
      const incomingCards = expandServersToCards(page.items);
      const unseenIncoming = (searchActive || page.serverSeen || serverSeenRef.current)
        ? incomingCards
        : filterSeenServers(incomingCards, seenRef.current);
      const merged = mergeResolvedPage(prevItems, { ...page, items: unseenIncoming });
      const feed = feedRef.current;
      const atTop = prevIndex === 0 && (!feed || feed.scrollTop <= 2);
      const nextIndex = resolvePollActiveIndex(merged.items, activeCardKey, prevIndex, atTop);
      setItemsSynced(merged.items);
      setTotal(merged.items.length);
      totalRef.current = merged.items.length;
      serverTotalRef.current = Math.max(serverTotalRef.current, page.total || 0);
      const nextHasMore = loadOffsetRef.current < serverTotalRef.current;
      setHasMore(nextHasMore);
      hasMoreRef.current = nextHasMore;
      setAttribution((prev) => page.providerAttribution || page.attribution || prev);
      setDemo(false);
      setResolving(page.resolving ?? 0);
      setStatus(merged.items.length ? 'ready' : 'empty');
      setActiveIndex(nextIndex);
      activeIndexRef.current = nextIndex;
      window.requestAnimationFrame(() => {
        if (!feedRef.current) return;
        const targetTop = atTop ? 0 : nextIndex * (feedRef.current.clientHeight || 1);
        if (Math.abs(feedRef.current.scrollTop - targetTop) > 1) {
          feedRef.current.scrollTop = targetTop;
        }
      });
    },
    [searchActive, setItemsSynced],
  );

  // Soft background poll while the server reports videos in its resolver queue.
  const overlayOpen = Boolean(infoSlug || commentsTarget || describeTarget || genreOpen || menuSlug || likedOpen);
  useEffect(() => {
    if (overlayOpen) return undefined;
    const plan = planTrendsPoll({
      resolving,
      errorCount: pollErrorsRef.current,
      hidden: typeof document !== 'undefined' && document.hidden,
      lifecycle: lifecycleActive,
      demo,
      loading: status === 'loading',
    });
    if (!plan.poll) return undefined;
    let cancelled = false;
    const gen = feedGenRef.current;
    const timer = window.setTimeout(async () => {
      if (cancelled || gen !== feedGenRef.current) return;
      if (pollInFlightRef.current) {
        setPollTick((n) => n + 1);
        return;
      }
      pollInFlightRef.current = true;
      try {
        const page = await fetchTrendingPage({
          limit: TRENDS_PAGE_LIMIT,
          offset: 0,
          sort,
          region,
          genre,
          seed: seedRef.current,
          excludeSeen: !searchActive,
          ...(searchActive ? { query: searchQuery } : {}),
          ...filterQuery,
          clientId,
          signal: feedAbortRef.current?.signal,
        });
        if (cancelled || gen !== feedGenRef.current || feedAbortRef.current?.signal?.aborted) return;
        pollErrorsRef.current = 0;
        applyPollPage(page);
        setPollTick((n) => n + 1);
      } catch {
        if (cancelled || gen !== feedGenRef.current) return;
        pollErrorsRef.current += 1;
        if (pollErrorsRef.current >= POLL_MAX_ERRORS) setResolving(0);
        setPollTick((n) => n + 1);
      } finally {
        pollInFlightRef.current = false;
      }
    }, plan.delayMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    resolving,
    status,
    demo,
    lifecycleActive,
    sort,
    region,
    genre,
    filterQuery,
    clientId,
    searchActive,
    searchQuery,
    overlayOpen,
    pollTick,
    applyPollPage,
  ]);

  const saveResumeNow = useCallback(() => {
    if (!resumeReadyRef.current) return;
    const list = itemsRef.current;
    const server = list[activeIndexRef.current];
    if (!server) return;
    const slug = server.slug || server.id;
    const thread = currentThreadFor(server);
    const state = buildResumeState({
      slug,
      threadId: thread ? threadKey(thread) : '',
      sort,
      region: regionPref,
      genre,
      index: activeIndexRef.current,
    });
    if (state) writeStorage(RESUME_STORAGE_KEY, JSON.stringify(state));
  }, [currentThreadFor, genre, regionPref, sort]);
  saveResumeRef.current = saveResumeNow;

  // Throttled save on swipe/thread/feed updates + flush on hide/pagehide/unmount.
  useEffect(() => {
    if (!resumeReady) return undefined;
    const timer = window.setTimeout(saveResumeNow, 300);
    return () => window.clearTimeout(timer);
  }, [resumeReady, activeIndex, sort, regionPref, genre, items, saveResumeNow]);

  useEffect(() => {
    const flush = () => {
      if (resumeReadyRef.current) saveResumeNow();
    };
    const onVisibility = () => {
      if (document.hidden) flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      flush();
    };
  }, [saveResumeNow]);

  const handleRefresh = useCallback(async () => {
    if (status === 'loading') return;
    const server = itemsRef.current[activeIndexRef.current];
    if (server && !searchActive) {
      const thread = currentThreadFor(server);
      const key = seenThreadKey(server, thread);
      if (!seenRef.current.has(key)) {
        const next = new Set(seenRef.current);
        next.add(key);
        seenRef.current = next;
        writeStorage(SEEN_STORAGE_KEY, JSON.stringify(serializeSeenSet(next)));
      }
      queueServerSeen(server, thread);
    }
    seedRef.current = createTrendSeed();
    refreshOnceRef.current = true;
    const result = await loadInitial();
    if (result?.cycled) showNote(tr('notif.feedRefreshedCycle'));
    else showNote(tr('notif.feedRefreshed'));
  }, [currentThreadFor, loadInitial, queueServerSeen, searchActive, showNote, status]);

  const handleNotInterested = useCallback(
    (server) => {
      if (!server) return;
      const slug = server.slug || server.id;
      const threads = prioritizedThreads(server);
      const threadKeys = threads.length ? threads.map((t) => seenThreadKey(server, t)) : [seenThreadKey(server, null)];
      const nextSeen = new Set(seenRef.current);
      for (const key of threadKeys) nextSeen.add(key);
      seenRef.current = nextSeen;
      writeStorage(SEEN_STORAGE_KEY, JSON.stringify(serializeSeenSet(nextSeen)));
      const thread = currentThreadFor(server);
      if (!demoRef.current) {
        postNotInterested(clientId, server, thread?.id || '').catch(() => {});
      }
      trackEvent('not_interested', { slug, threadId: thread?.id || undefined });
      flushEvents();
      const prev = itemsRef.current;
      const removedIndex = prev.findIndex((item) => (item.slug || item.id) === slug);
      // Hiding a server removes every card (top5 + leftover) of that server.
      const nextItems = prev.filter((item) => (item.slug || item.id) !== slug);
      setItemsSynced(nextItems);
      setTotal(nextItems.length);
      totalRef.current = nextItems.length;
      setInfoSlug(null);
      setMenuSlug(null);
      if (removedIndex >= 0) {
        const nextIndex = Math.min(removedIndex, Math.max(0, nextItems.length - 1));
        setActiveIndex(nextIndex);
        activeIndexRef.current = nextIndex;
        window.requestAnimationFrame(() => {
          if (feedRef.current) feedRef.current.scrollTop = nextIndex * (feedRef.current.clientHeight || 1);
        });
        if (!nextItems.length) setStatus('empty');
      }
      showNote(tr('notif.hiddenNotInterested'));
    },
    [clientId, currentThreadFor, showNote, trackEvent, flushEvents],
  );

  const handleResetProfile = useCallback(async () => {
    if (!demoRef.current) {
      try {
        await resetProfile(clientId);
      } catch {
        // local reset still applies
      }
    }
    seenRef.current = new Set();
    writeStorage(SEEN_STORAGE_KEY, '');
    setSeenExhausted(false);
    serverSeenRef.current = false;
    seedRef.current = createTrendSeed();
    setInfoSlug(null);
    setMenuSlug(null);
    setLikedOpen(false);
    await loadInitial();
    showNote(tr('notif.recommendationsReset'));
  }, [clientId, loadInitial, showNote]);

  const handleDeleteProfile = useCallback(async () => {
    try {
      await deleteProfileData(clientId);
    } catch (error) {
      showNote(tr('notif.deleteFailed', { code: error?.code || 'E_NETWORK' }), 'warn');
      return;
    }
    seenRef.current = new Set();
    writeStorage(SEEN_STORAGE_KEY, '');
    writeStorage(CACHE_STORAGE_KEY, '');
    writeStorage(SEARCH_HISTORY_STORAGE_KEY, '[]');
    writeStorage(SEARCH_RECENT_STORAGE_KEY, '[]');
    persistLiked([]);
    try {
      window.localStorage.removeItem(RESUME_STORAGE_KEY);
      window.localStorage.removeItem(CLIENT_ID_STORAGE_KEY);
    } catch {
      // storage blocked
    }
    const nextClientId = ensureClientId(typeof window === 'undefined' ? null : window.localStorage);
    setClientId(nextClientId);
    searchHistoryRef.current = [];
    searchRecentRef.current = [];
    setSearchHistory([]);
    setSearchRecent([]);
    setSuggestedQuery('');
    setSeenExhausted(false);
    serverSeenRef.current = false;
    seedRef.current = createTrendSeed();
    setInfoSlug(null);
    setMenuSlug(null);
    setLikedOpen(false);
    await loadInitial();
    showNote(tr('notif.dataDeleted'));
  }, [clientId, loadInitial, persistLiked, showNote]);

  const activeThread = currentThreadFor(activeServer);
  const activeKey = activeThread ? threadKey(activeThread) : null;
  const preloadIndices = preloadWindow(activeIndex, items.length, PRELOAD_AHEAD);
  const visibleWindow = virtualWindowIndices(activeIndex, items.length, perfLow);

  // v1.0 stage 2: ask native to prefetch neighbour posters (always) and the next
  // card's Telegram video (Kotlin prefetcher downloads video only on Wi-Fi).
  useEffect(() => {
    if (!lifecycleActive || status !== 'ready' || !items.length) return;
    const cards = [items[activeIndex - 1], items[activeIndex], items[activeIndex + 1]].filter(Boolean);
    const posters = [];
    for (const card of cards) {
      const thread = card.threads && card.threads[0];
      if (!thread) continue;
      if (thread.thumbnailUrl) posters.push(thread.thumbnailUrl);
      if (thread.posterUrl) {
        const resolved = resolveApiAssetUrl(thread.posterUrl, apiBase);
        if (resolved) posters.push(resolved);
      }
    }
    const nextThread = items[activeIndex + 1]?.threads?.[0] || null;
    const videos = [];
    if (nextThread && telegramMediaKind(nextThread) === 'video' && nextThread.videoUrl) {
      const resolved = resolveApiAssetUrl(nextThread.videoUrl, apiBase);
      if (resolved) videos.push(resolved);
    }
    prefetchTrendsMedia({ posters, videos }).catch(() => {});
  }, [activeIndex, items, lifecycleActive, status, apiBase]);

  useEffect(() => {
    if (!activeServer || status === 'loading' || searchActive) return;
    const prev = prevWatchRef.current;
    if (prev) {
      const watchMs = Math.max(0, Date.now() - watchStartRef.current);
      trackEvent('watch', { slug: prev.slug, threadId: prev.threadId || undefined, watchMs });
      if (watchMs < 1500) trackEvent('skip', { slug: prev.slug, threadId: prev.threadId || undefined, watchMs });
      flushEvents();
    }
    prevWatchRef.current = { slug: activeServer.slug || activeServer.id, threadId: activeThread?.id || '' };
    watchStartRef.current = Date.now();
    trackEvent('impression', {
      slug: activeServer.slug || activeServer.id,
      threadId: activeThread?.id || undefined,
      position: activeIndex + 1,
    });
  }, [activeIndex, activeKey, activeServer?.slug, status, searchActive, trackEvent, flushEvents, activeThread]);

  useEffect(() => {
    if (!activeServer || !activeKey || playingKey !== activeKey) return;
    trackEvent('play_start', {
      slug: activeServer.slug || activeServer.id,
      threadId: activeThread?.id || undefined,
    });
  }, [playingKey, activeKey, activeServer, activeThread, trackEvent]);

  // Mark the active card as seen after ~1s of watch time.
  useEffect(() => {
    if (!activeServer || status === 'loading' || demo || searchActive) return undefined;
    const timer = window.setTimeout(() => {
      const server = itemsRef.current[activeIndexRef.current];
      if (!server) return;
      const thread = currentThreadFor(server);
      const key = seenThreadKey(server, thread);
      if (!seenRef.current.has(key)) {
        const next = new Set(seenRef.current);
        next.add(key);
        seenRef.current = next;
        writeStorage(SEEN_STORAGE_KEY, JSON.stringify(serializeSeenSet(next)));
      }
      queueServerSeen(server, thread);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [activeIndex, activeKey, status, demo, searchActive, currentThreadFor, queueServerSeen]);
  const activeCanSound = Boolean(
    activeThread &&
      (activeThread.source === 'youtube' ||
        (activeThread.source === 'tiktok' && activeThread.embedUrl) ||
        (activeThread.source === 'telegram' && telegramMediaKind(activeThread) === 'video')),
  );
  // Autoplay YouTube + Telegram embed cards; TikTok starts on the poster and
  // waits for an explicit PLAY tap before mounting the embed iframe.
  const activeAutoplay = Boolean(
    activeThread &&
      ((activeThread.source === 'youtube' && youtubeEmbedSrc(activeThread)) ||
        (activeThread.source === 'telegram' &&
          (telegramMediaKind(activeThread) === 'video' ||
            telegramMediaKind(activeThread) === 'embed'))),
  );

  // Muted autoplay only for the active card, never in reduced-motion / paused.
  useEffect(() => {
    if (reduceMotion || !lifecycleActive || !activeAutoplay) {
      setPlayingKey(null);
      return undefined;
    }
    const timer = window.setTimeout(() => setPlayingKey(activeKey), 600);
    return () => window.clearTimeout(timer);
  }, [activeIndex, activeKey, activeAutoplay, reduceMotion, lifecycleActive]);

  useEffect(
    () => () => {
      window.clearTimeout(noteTimerRef.current);
      window.clearTimeout(resetTimerRef.current);
      window.clearTimeout(seenFlushTimerRef.current);
      window.clearTimeout(eventsTimerRef.current);
    },
    [],
  );

  // Fetch comments when the bottom sheet opens (demo items answer locally).
  const loadComments = useCallback(async (slug, threadId) => {
    setCommentsStatus('loading');
    setCommentsError(null);
    commentsModeRef.current = 'server';
    const server = itemsRef.current.find((item) => item.slug === slug);
    const thread = server?.threads?.find((item) => item.id === threadId);
    if (demoRef.current) {
      setComments([]);
      setCommentsCount(serverCommentCount(server, thread));
      setCommentsStatus('ready');
      return;
    }
    try {
      const result = await fetchServerComments(slug, 50);
      setComments(result.comments);
      setCommentsCount(result.count);
      setCommentsStatus('ready');
    } catch (error) {
      const code = error?.code || 'E_NETWORK';
      if (isCommentsFallbackCode(code)) {
        try {
          const result = await fetchComments(threadId, 50);
          commentsModeRef.current = 'thread';
          setComments(result.comments);
          setCommentsCount(result.count);
          setCommentsStatus('ready');
          return;
        } catch (fallbackError) {
          setCommentsError(fallbackError?.code || code);
          setCommentsStatus('error');
          return;
        }
      }
      setCommentsError(code);
      setCommentsStatus('error');
    }
  }, []);

  const handleOpenComments = useCallback(
    (server, thread) => {
      if (!thread) return;
      setCommentsTarget({ cardKey: cardKeyOf(server), slug: server.slug, threadId: thread.id, title: thread.title, source: thread.source });
      setCommentText('');
      setCommentPostError(null);
      setCommentSending(false);
      loadComments(server.slug, thread.id);
    },
    [loadComments],
  );

  const handleRetryComments = useCallback(() => {
    const target = commentsTargetRef.current;
    if (target) loadComments(target.slug, target.threadId);
  }, [loadComments]);

  const handleSubmitComment = useCallback(async () => {
    const target = commentsTargetRef.current;
    if (!target || commentSending) return;
    const built = buildCommentPayload(clientId, commentText, 'guest');
    if (!built.ok) {
      setCommentPostError(built.code);
      return;
    }
    setCommentSending(true);
    setCommentPostError(null);
    if (demoRef.current) {
      const local = normalizeComment({
        id: `local-${Date.now()}`,
        author: 'guest',
        text: built.payload.text,
        createdAt: new Date().toISOString(),
      });
      const next = appendComment(comments, local, commentsCount + 1);
      setComments(next.comments);
      setCommentsCount(next.count);
      setThreadCommentsCount(target.slug, target.threadId, next.count);
      setCommentText('');
      setCommentSending(false);
      trackEvent('comment', { slug: target.slug, threadId: target.threadId });
      showNote(tr('notif.commentPostedDemo'));
      return;
    }
    try {
      let result;
      if (commentsModeRef.current === 'thread') {
        result = await postComment(target.threadId, clientId, built.payload.text, 'guest');
      } else {
        try {
          result = await postServerComment(target.slug, clientId, built.payload.text, 'guest');
        } catch (serverError) {
          if (!isCommentsFallbackCode(serverError?.code)) throw serverError;
          result = await postComment(target.threadId, clientId, built.payload.text, 'guest');
          commentsModeRef.current = 'thread';
        }
      }
      const next = appendComment(comments, result.comment, result.count);
      setComments(next.comments);
      setCommentsCount(next.count);
      setThreadCommentsCount(target.slug, target.threadId, next.count);
      setCommentText('');
      trackEvent('comment', { slug: target.slug, threadId: target.threadId });
      showNote(tr('notif.commentPosted'));
    } catch (error) {
      const code = error?.code || 'E_NETWORK';
      setCommentPostError(code);
      showNote(tr('notif.commentFailed', { code }), 'warn');
    } finally {
      setCommentSending(false);
    }
  }, [clientId, commentSending, commentText, comments, commentsCount, setThreadCommentsCount, showNote, trackEvent]);

  const handleLike = useCallback(
    async (server, thread) => {
      if (!thread) return;
      const slug = server.slug || server.id;
      const threadId = thread.id || thread.videoId || '';
      const original = { likes: thread.likes ?? 0, liked: Boolean(thread.liked) };
      const nextLiked = !original.liked;
      const baseEntry = likedEntryFrom(server, thread);
      const originalEntry = likedCatalogRef.current.find(
        (item) => item.slug === slug && item.threadId === threadId,
      ) || null;
      patchServerThread(slug, thread.id, (current) => applyLikeOptimistic(current, nextLiked));
      if (nextLiked) {
        if (baseEntry) persistLiked(addLikedEntry(likedCatalogRef.current, baseEntry));
      } else {
        persistLiked(removeLikedEntry(likedCatalogRef.current, slug, threadId));
      }
      haptic('light');
      if (demoRef.current) {
        if (nextLiked) trackEvent('like', { slug, threadId: thread.id });
        showNote(nextLiked ? tr('notif.likedDemo') : tr('notif.unlikedDemo'));
        return;
      }
      try {
        const result = await requestLike(thread.id, clientId, nextLiked);
        patchServerThread(slug, thread.id, (current) => applyLikeResult(current, result));
        if (nextLiked && result.liked !== false) {
          trackEvent('like', { slug, threadId: thread.id });
        }
        if (result.liked === true) {
          if (baseEntry) {
            const current = likedCatalogRef.current;
            const key = likedEntryKey(baseEntry);
            if (!current.some((item) => likedEntryKey(item) === key)) {
              persistLiked(addLikedEntry(current, { ...baseEntry, ts: Date.now() }));
            }
          }
        } else {
          persistLiked(removeLikedEntry(likedCatalogRef.current, slug, threadId));
        }
      } catch (error) {
        patchServerThread(slug, thread.id, (current) => ({
          ...current,
          liked: original.liked,
          likes: original.likes,
        }));
        let current = likedCatalogRef.current;
        if (nextLiked) {
          current = removeLikedEntry(current, slug, threadId);
        } else if (originalEntry) {
          current = addLikedEntry(current, originalEntry);
        }
        persistLiked(current);
        showNote(tr('notif.likeFailed', { code: error?.code || 'E_NETWORK' }), 'warn');
      }
    },
    [clientId, patchServerThread, persistLiked, showNote, trackEvent],
  );

  const handleRemoveLiked = useCallback(
    (entry) => {
      if (!entry) return;
      const server = itemsRef.current.find((item) => item.slug === entry.slug);
      const thread = server?.threads?.find((item) => item.id === entry.threadId);
      if (server && thread && thread.liked) {
        handleLike(server, thread);
        return;
      }
      persistLiked(removeLikedEntry(likedCatalogRef.current, entry.slug, entry.threadId));
      showNote(tr('notif.likedRemoved'));
    },
    [handleLike, persistLiked, showNote],
  );

  const handleReport = useCallback(
    async (server, thread) => {
      if (!thread) return;
      if (demoRef.current) {
        showNote(tr('notif.reportedDemo'));
        return;
      }
      setReportBusy(true);
      try {
        await reportThread(thread.id, clientId, 'user_report');
        trackEvent('report', { slug: server.slug || server.id, threadId: thread.id });
        showNote(tr('notif.reported'));
      } catch (error) {
        showNote(tr('notif.reportFailed', { code: error?.code || 'E_NETWORK' }), 'warn');
      } finally {
        setReportBusy(false);
      }
    },
    [clientId, showNote],
  );

  const handleJoin = useCallback(
    async (server) => {
      haptic('medium');
      const joinExtra = { slug: server.slug || server.id, whitelist: isWhitelistServer(server) };
      if (!demoRef.current) {
        const sent = await sendNonceEvent('join', joinExtra);
        if (!sent.ok) {
          showNote(tr('notif.joinFailed', { code: sent.error?.code || 'E_NETWORK' }), 'warn');
          return;
        }
      } else {
        trackEvent('join', joinExtra);
      }
      if (isWhitelistServer(server)) {
        const url = whitelistActionUrl(server);
        if (!url) {
          showNote(tr('notif.applyNoDiscord'), 'warn');
          return;
        }
        try {
          const result = await requestOpenExternal(url);
          if (!result?.ok) showNote(tr('notif.discordOpenFailed'), 'warn');
        } catch {
          showNote(tr('notif.discordOpenFailed'), 'warn');
        }
        return;
      }
      const join = buildJoinPayload(server);
      if (!join) {
        showNote(tr('notif.joinInvalidAddress'), 'warn');
        return;
      }
      if (!demoRef.current) {
        const result = await requestJoin(join);
        if (result?.ok) {
          showNote(tr('notif.joinLauncher', { name: join.name }));
          return;
        }
        showNote(tr('notif.joinFailed', { code: result?.error?.code || 'E_JOIN' }), 'warn');
        return;
      }
      showNote(tr('notif.joinDemo', { address: join.address }));
    },
    [sendNonceEvent, showNote, trackEvent],
  );

  const handleOpenExternal = useCallback(
    async (url, label = 'LINK') => {
      if (!isAllowedExternalUrl(url)) {
        showNote(tr('notif.linkBlocked', { label }), 'warn');
        return;
      }
      try {
        const result = await requestOpenExternal(url);
        if (!result?.ok) showNote(tr('notif.openFailed', { label }), 'warn');
      } catch {
        showNote(tr('notif.openFailed', { label }), 'warn');
      }
    },
    [showNote],
  );

  const copyText = useCallback(
    async (value, label = null) => {
      const safeLabel = label || tr('notif.copiedLabel');
      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(value);
          copied = true;
        }
      } catch {
        copied = false;
      }
      if (!copied) {
        try {
          const area = document.createElement('textarea');
          area.value = value;
          area.setAttribute('readonly', '');
          area.style.position = 'fixed';
          area.style.opacity = '0';
          document.body.appendChild(area);
          area.select();
          copied = document.execCommand('copy');
          area.remove();
        } catch {
          copied = false;
        }
      }
      if (copied) {
        showNote(tr('notif.copied', { label: safeLabel, value }));
        return true;
      }
      showNote(tr('notif.copyFailed'), 'warn');
      return false;
    },
    [showNote],
  );

  const handleShare = useCallback(
    (server, thread) => {
      const target = thread?.url && isAllowedExternalUrl(thread.url) ? thread.url : server.address;
      trackEvent('share', { slug: server.slug || server.id, threadId: thread?.id || undefined });
      copyText(target, tr('notif.copiedLabel'));
    },
    [copyText, trackEvent],
  );

  const handleCopy = useCallback((value) => copyText(value, tr('notif.copiedLabel')), [copyText, tr]);

  const handleToggleSound = useCallback(() => {
    const next = toggleSoundState(soundOn, soundUnlockedRef.current);
    soundUnlockedRef.current = next.unlocked;
    setSoundOn(next.soundOn);
    writeStorage(SOUND_STORAGE_KEY, next.value);
    if (!soundOnboarded) {
      setSoundOnboarded(true);
      writeStorage('rustdroid.trends.sound.onboarded', '1');
    }
    haptic('light');
    if (next.soundOn) trackEvent('sound_on');
  }, [soundOn, soundOnboarded, trackEvent]);

  const clearResume = useCallback(() => {
    resumePendingRef.current = null;
    try {
      window.localStorage.removeItem(RESUME_STORAGE_KEY);
    } catch {
      // storage blocked
    }
  }, []);

  const handleSort = useCallback(
    (nextSort) => {
      const safe = safeSort(nextSort);
      seedRef.current = createTrendSeed();
      clearResume();
      writeStorage(SORT_STORAGE_KEY, safe);
      setSort(safe);
    },
    [clearResume],
  );

  const handleGenreSelect = useCallback(
    (nextGenre) => {
      const safe = safeGenre(nextGenre);
      if (safe === genre) return;
      seedRef.current = createTrendSeed();
      clearResume();
      writeStorage(GENRE_STORAGE_KEY, safe);
      setGenre(safe);
    },
    [clearResume, genre],
  );

  const handleRegionSelect = useCallback(
    (nextRegionValue) => {
      const safe = safeRegion(nextRegionValue);
      if (safe === regionPref) return;
      seedRef.current = createTrendSeed();
      clearResume();
      writeStorage(REGION_STORAGE_KEY, safe);
      setRegionPref(safe);
    },
    [clearResume, regionPref],
  );

  const handleWhitelistToggle = useCallback(
    (nextValue) => {
      const next = Boolean(nextValue);
      if (next === whitelistRef.current) return;
      whitelistRef.current = next;
      seedRef.current = createTrendSeed();
      clearResume();
      writeStorage(WHITELIST_STORAGE_KEY, next ? '1' : '0');
      setWhitelistOnly(next);
    },
    [clearResume],
  );

  const resetFilters = useCallback(() => {
    seedRef.current = createTrendSeed();
    clearResume();
    writeStorage(GENRE_STORAGE_KEY, 'ALL');
    writeStorage(REGION_STORAGE_KEY, 'AUTO');
    writeStorage(WHITELIST_STORAGE_KEY, '0');
    writeStorage(VERSION_STORAGE_KEY, 'ANY');
    writeStorage(ONLINE_STORAGE_KEY, '0');
    writeStorage(LANG_STORAGE_KEY, 'ANY');
    writeStorage(TAG_STORAGE_KEY, '');
    writeStorage(COLLECTION_STORAGE_KEY, '');
    whitelistRef.current = false;
    setGenre('ALL');
    setRegionPref('AUTO');
    setWhitelistOnly(false);
    setVersion('ANY');
    setOnlineOnly(false);
    setLang('ANY');
    setTag('');
    setCollection('');
  }, [clearResume]);

  const handleVersionSelect = useCallback((value) => {
    const safe = safeVersion(value);
    if (safe === version) return;
    seedRef.current = createTrendSeed();
    clearResume();
    writeStorage(VERSION_STORAGE_KEY, safe);
    setVersion(safe);
  }, [clearResume, version]);

  const handleOnlineToggle = useCallback((value) => {
    const next = Boolean(value);
    if (next === onlineOnly) return;
    seedRef.current = createTrendSeed();
    clearResume();
    writeStorage(ONLINE_STORAGE_KEY, next ? '1' : '0');
    setOnlineOnly(next);
  }, [clearResume, onlineOnly]);

  const handleLangSelect = useCallback((value) => {
    const safe = safeLang(value);
    if (safe === lang) return;
    seedRef.current = createTrendSeed();
    clearResume();
    writeStorage(LANG_STORAGE_KEY, safe);
    setLang(safe);
  }, [clearResume, lang]);

  const handleTagChange = useCallback((value) => {
    const safe = value ? normalizeTag(value) : '';
    if (safe === tag) return;
    seedRef.current = createTrendSeed();
    clearResume();
    writeStorage(TAG_STORAGE_KEY, safe);
    setTag(safe);
  }, [clearResume, tag]);

  const handleCollectionSelect = useCallback((value) => {
    const safe = safeCollection(value);
    const next = safe === collection ? '' : safe;
    seedRef.current = createTrendSeed();
    clearResume();
    writeStorage(COLLECTION_STORAGE_KEY, next);
    setCollection(next);
  }, [clearResume, collection]);

  const applySearchNow = useCallback(() => {
    window.clearTimeout(searchDebounceRef.current);
    const next = normalizeSearchQuery(searchInput);
    if (!isSearchQueryActive(next)) {
      setSearchQuery('');
      return;
    }
    searchEmitRef.current = '';
    setSearchQuery(next);
  }, [searchInput]);

  const runSearch = useCallback((value) => {
    const next = normalizeSearchQuery(value);
    searchEmitRef.current = '';
    setSearchInput(next);
    setSearchQuery(isSearchQueryActive(next) ? next : '');
  }, []);

  const clearSearchHistory = useCallback(() => {
    setSearchHistory([]);
    writeStorage(SEARCH_HISTORY_STORAGE_KEY, '[]');
  }, []);

  const clearSearch = useCallback(() => {
    window.clearTimeout(searchDebounceRef.current);
    searchEmitRef.current = '';
    setSearchInput('');
    setSearchQuery('');
    setSuggestedQuery('');
  }, []);

  const closeSearch = useCallback(() => {
    window.clearTimeout(searchDebounceRef.current);
    searchEmitRef.current = '';
    setSearchOpen(false);
    setSearchInput('');
    setSearchQuery('');
    setSuggestedQuery('');
  }, []);

  const toggleSearch = useCallback(() => {
    if (searchOpenRef.current) closeSearch();
    else setSearchOpen(true);
  }, [closeSearch]);

  useEffect(() => {
    if (!searchOpen) return undefined;
    window.clearTimeout(searchDebounceRef.current);
    const next = normalizeSearchQuery(searchInput);
    if (!isSearchQueryActive(next)) {
      if (searchQuery) setSearchQuery('');
      return undefined;
    }
    if (next === searchQuery) return undefined;
    searchDebounceRef.current = window.setTimeout(() => {
      searchEmitRef.current = '';
      setSearchQuery(next);
    }, 300);
    return () => window.clearTimeout(searchDebounceRef.current);
  }, [searchInput, searchOpen, searchQuery]);

  useEffect(() => {
    const openServer = async (slug) => {
      const target = String(slug || '').trim();
      if (!target) return false;
      deepLinkRef.current = { slug: target, threadId: '' };
      const idx = findResumeIndex(itemsRef.current, target, '');
      if (idx >= 0) {
        deepLinkRef.current = null;
        scrollToCardIndex(idx);
        return true;
      }
      if (status === 'ready' && hasMoreRef.current) {
        const found = await restoreResumePosition(
          { slug: target, threadId: '', index: 0 },
          feedGenRef.current,
        );
        if (found) deepLinkRef.current = null;
        return Boolean(found);
      }
      return false;
    };
    const openSearch = (query) => {
      closeSearch();
      setSearchOpen(true);
      setSearchInput(String(query || '').slice(0, 48));
    };
    window.__trendsOpenServer = openServer;
    window.__trendsOpenSearch = openSearch;
    return () => {
      if (window.__trendsOpenServer === openServer) delete window.__trendsOpenServer;
      if (window.__trendsOpenSearch === openSearch) delete window.__trendsOpenSearch;
    };
  }, [closeSearch, restoreResumePosition, scrollToCardIndex, status]);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  const infoServer = infoSlug ? items.find((server) => cardKeyOf(server) === infoSlug || server.slug === infoSlug) : null;
  const commentsServer = commentsTarget
    ? items.find(
        (server) =>
          (commentsTarget.cardKey && cardKeyOf(server) === commentsTarget.cardKey) ||
          server.slug === commentsTarget.slug,
      ) || null
    : null;
  const commentsThread = commentsTarget
    ? commentsServer?.threads?.find((thread) => thread.id === commentsTarget.threadId) || {
        id: commentsTarget.threadId,
        title: commentsTarget.title,
        source: commentsTarget.source,
      }
    : null;
  const describeServer = describeTarget
    ? items.find(
        (server) =>
          (describeTarget.cardKey && cardKeyOf(server) === describeTarget.cardKey) ||
          server.slug === describeTarget.slug,
      ) || null
    : null;
  const describeThread = describeTarget
    ? describeServer?.threads?.find((thread) => thread.id === describeTarget.threadId) || null
    : null;
  const menuServer = menuSlug
    ? items.find((server) => cardKeyOf(server) === menuSlug || server.slug === menuSlug) || null
    : null;
  const menuThread = menuServer ? currentThreadFor(menuServer) : null;

  const footerText = `${cacheMode ? `${tr('footer.offlineCache')} · ` : demo ? `${tr('footer.offlineDemo')} · ` : ''}${tr('footer.attribution')}`;

  return (
    <div className={`trends-root${reduceMotion ? ' is-reduced' : ''}${perfLow ? ' is-low' : ''}`} data-mode={demo ? 'demo' : cacheMode ? 'cache' : 'live'} data-search={searchActive ? 'true' : undefined}>
      <header className="trend-topbar">
        <div className="trend-brand">
          <span className="trend-brand__mark" aria-hidden="true" />
          <span className="trend-brand__title">
            MINETHREADS
          </span>
          <span className={`trend-chip${demo || cacheMode ? ' trend-chip--demo' : ''}`}>
            {cacheMode ? tr('state.chipCache') : demo ? tr('state.chipDemo') : tr('state.chipLive')}
          </span>
        </div>
        <div className="trend-topbar__right">
          <span className="trend-home" aria-hidden="true">
            {items.length
              ? `${String(Math.min(activeIndex + 1, items.length)).padStart(2, '0')} / ${String(items.length).padStart(2, '0')}${hasMore ? '+' : ''}`
              : '-- / --'}
          </span>
          <button
            type="button"
            className={`trend-search-btn${searchOpen ? ' is-active' : ''}`}
            onClick={toggleSearch}
            aria-label={searchOpen ? tr('search.close') : tr('search.aria')}
            aria-pressed={searchOpen}
            title={tr('common.search')}
          >
            <Icon name="search" />
          </button>
          <button
            type="button"
            className="trend-refresh"
            onClick={handleRefresh}
            disabled={status === 'loading'}
            aria-label={tr('top.refresh')}
            title={tr('common.refresh')}
          >
            <Icon name="refresh" />
          </button>
          <button
            type="button"
            className={`trend-liked-btn${likedCatalog.length ? ' has-liked' : ''}${likedOpen ? ' is-open' : ''}`}
            aria-haspopup="dialog"
            aria-expanded={likedOpen}
            aria-label={
              likedCatalog.length
                ? tr('liked.openAriaCount', { count: likedCatalog.length })
                : tr('liked.openAria')
            }
            title={tr('liked.openAria')}
            onClick={() => setLikedOpen((open) => !open)}
          >
            <Icon name="liked" />
            {likedCatalog.length > 0 ? (
              <span className="trend-liked-btn__count" aria-hidden="true">
                {likedCatalog.length}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            className={`trend-sound${soundOn ? ' is-on' : ''}`}
            aria-pressed={soundOn}
            aria-label={soundOn ? tr('sound.muteAria') : tr('sound.unmuteAria')}
            title={soundOn ? tr('sound.on') : tr('sound.off')}
            disabled={!activeCanSound}
            onClick={handleToggleSound}
          >
            <Icon name={soundOn ? 'sound' : 'muted'} />
          </button>
          <button
            type="button"
            className="trend-back"
            onClick={() => {
              if (likedOpen) setLikedOpen(false);
              else if (commentsTarget) setCommentsTarget(null);
              else if (describeTarget) setDescribeTarget(null);
              else if (infoSlug) setInfoSlug(null);
              else if (menuSlug) setMenuSlug(null);
              else if (genreOpen) setGenreOpen(false);
              else if (searchOpen) closeSearch();
              else requestClose();
            }}
            aria-label={tr('common.esc')}
            title={tr('common.esc')}
          >
            <Icon name="close" />
          </button>
        </div>
      </header>

      {searchOpen ? (
        <>
          <div className="trend-searchbar" role="search">
            <input
              ref={searchInputRef}
              className="trend-searchbar__input"
              type="search"
              value={searchInput}
              maxLength={48}
              placeholder={tr('search.placeholder')}
              aria-label={tr('search.aria')}
              enterKeyHint="search"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                const value = event.target.value.slice(0, 48);
                setSearchInput(value);
                const normalized = normalizeSearchQuery(value);
                if (!isSearchQueryActive(normalized)) {
                  setSearchQuery('');
                  setSuggestedQuery('');
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  applySearchNow();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  closeSearch();
                }
              }}
            />
            <button
              type="button"
              className="trend-searchbar__btn"
              onClick={() => {
                if (searchInput || searchQuery) clearSearch();
                else closeSearch();
              }}
              aria-label={searchInput || searchQuery ? tr('search.clear') : tr('search.close')}
              title={searchInput || searchQuery ? tr('common.clear') : tr('common.close')}
            >
              <Icon name="close" />
            </button>
          </div>
          {suggestedQuery && suggestedQuery.toLowerCase() !== searchQuery.toLowerCase() ? (
            <button
              type="button"
              className="trend-suggest"
              onClick={() => runSearch(suggestedQuery)}
            >
              {tr('search.didYouMean', { query: suggestedQuery })}
            </button>
          ) : null}
          {!searchActive ? (
            <div className="trend-search-panel" role="region" aria-label={tr('search.suggestionsAria')}>
              {searchHistory.length ? (
                <section className="trend-search-panel__group" aria-label={tr('search.historyAria')}>
                  <div className="trend-search-panel__head">
                    <p className="trend-search-panel__title">{tr('search.history')}</p>
                    <button type="button" className="trend-search-panel__clear" onClick={clearSearchHistory}>
                      {tr('search.clearHistory')}
                    </button>
                  </div>
                  <div className="trend-search-panel__chips">
                    {searchHistory.map((item) => (
                      <button
                        key={item}
                        type="button"
                        className="trend-genre-btn"
                        onClick={() => runSearch(item)}
                      >
                        {item}
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}
              {searchRecent.length ? (
                <section className="trend-search-panel__group" aria-label={tr('search.recentAria')}>
                  <p className="trend-search-panel__title">{tr('search.recent')}</p>
                  <div className="trend-search-panel__chips">
                    {searchRecent.map((item) => (
                      <button
                        key={`${item.slug}:${item.query}`}
                        type="button"
                        className="trend-genre-btn"
                        onClick={() => runSearch(item.query || item.name)}
                      >
                        {item.name || item.slug}
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}
              {!searchHistory.length && !searchRecent.length ? (
                <p className="trend-search-panel__hint">{tr('search.hint')}</p>
              ) : null}
            </div>
          ) : null}
        </>
      ) : (
      <div className="trend-controls" role="toolbar" aria-label={tr('controls.label')}>
        <div className="trend-sort" role="group" aria-label={tr('sort.label')}>
          {TREND_SORTS.map((option) => (
            <button
              key={option}
              type="button"
              className={`trend-sort__btn${sort === option ? ' is-active' : ''}`}
              aria-pressed={sort === option}
              onClick={() => handleSort(option)}
            >
              {tr(`sort.${option === 'for_you' ? 'forYou' : option}`)}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={`trend-filter-btn${filterCount > 0 ? ' has-active' : ''}`}
          aria-haspopup="dialog"
          aria-expanded={genreOpen}
          onClick={() => setGenreOpen(true)}
          aria-label={filterCount > 0 ? tr('filter.feedAriaActive', { count: filterCount }) : tr('filter.feedAria')}
          title={tr('filter.feedTitle')}
        >
          <Icon name="filter" />
          <span>{tr('common.filter')}</span>
          {filterCount > 0 ? (
            <span className="trend-filter-btn__count">{filterCount}</span>
          ) : null}
        </button>
        {resolving > 0 && (
          <span
            className="trend-sync"
            role="status"
            aria-live="polite"
            title={tr('state.resolvingTitle', { count: resolving, plural: resolving === 1 ? '' : 's' })}
          >
            <span className="trend-sync__dot" aria-hidden="true" />
            <span>{tr('state.resolving', { count: resolving })}</span>
          </span>
        )}
      </div>

      )}

      {status === 'loading' ? (
        <div className="trends-state" role="status">
          <p className="trends-state__kicker">RUSTDROID // MINETHREADS</p>
          <p className="trends-state__title">{tr('state.loading')}</p>
          <p className="trends-state__text">
            {searchActive
              ? tr('state.query', { query: searchQuery })
              : tr('state.request', { sort: tr(`sort.${sort === 'for_you' ? 'forYou' : sort}`), region, genre: genre !== 'ALL' ? ` // ${genre}` : '' })}
          </p>
        </div>
      ) : status === 'error' ? (
        <div className="trends-state" role="alert">
          <p className="trends-state__kicker">RUSTDROID // MINETHREADS</p>
          <p className="trends-state__title">{tr('search.failed', { query: searchQuery })}</p>
          <p className="trends-state__text">{tr('search.networkError', { code: searchError })}</p>
          <button
            type="button"
            className="trend-btn trend-btn--accent"
            onClick={() => loadInitial()}
          >
            RETRY
          </button>
          {searchActive ? (
            <button type="button" className="trend-btn" onClick={closeSearch}>
              CLOSE SEARCH
            </button>
          ) : null}
        </div>
      ) : status === 'empty' ? (
        <div className="trends-state" role="status">
          <p className="trends-state__kicker">RUSTDROID // MINETHREADS</p>
          {searchActive ? (
            <>
              <p className="trends-state__title">{tr('search.noResults', { query: searchQuery })}</p>
              <p className="trends-state__text">{tr('search.noResultsHint')}</p>
              <button type="button" className="trend-btn trend-btn--accent" onClick={closeSearch}>
                CLOSE SEARCH
              </button>
            </>
          ) : seenExhausted ? (
            <>
              <p className="trends-state__title">{tr('state.noNewVideos')}</p>
              <p className="trends-state__text">{tr('state.noNewVideosHint')}</p>
              <button
                type="button"
                className="trend-btn trend-btn--accent"
                onClick={handleRefresh}
              >
                REFRESH
              </button>
            </>
          ) : resolving > 0 ? (
            <>
              <p className="trends-state__title">{tr('state.searchingVideos', { count: resolving })}</p>
              <p className="trends-state__text">{tr('state.searchingVideosHint', { count: resolving })}</p>
            </>
          ) : (
            <>
              <p className="trends-state__title">{tr('state.noTrending')}</p>
              <p className="trends-state__text">{tr('state.noTrendingHint')}</p>
              <button type="button" className="trend-btn trend-btn--accent" onClick={() => loadInitial()}>
                {tr('common.retry')}
              </button>
            </>
          )}
        </div>
      ) : (
        <main
          key={`${sort}:${region}`}
          className="trends-feed max-w-viewport"
          ref={feedRef}
          onScroll={onFeedScroll}
          aria-label={tr('state.feedAria')}
        >
          {items.map((server, index) => {
            if (!visibleWindow.has(index)) {
              return (
                <div
                  key={`spacer-${server.cardId || server.slug || server.id}`}
                  className="trend-spacer"
                  aria-hidden="true"
                />
              );
            }
            const thread = currentThreadFor(server);
            return (
              <TrendSlot
                key={server.cardId || server.slug || server.id}
                server={server}
                thread={thread}
                tr={tr}
                index={index}
                total={Math.max(total, items.length)}
                active={index === activeIndex}
                reduceMotion={reduceMotion}
                lifecycleActive={lifecycleActive}
                playingKey={playingKey}
                soundOn={soundOn}
                preload={preloadIndices.has(index) && index === activeIndex + 1}
                apiBase={apiBase}
                onEvent={(name, extra) => trackEvent(name, extra)}
                onPlay={setPlayingKey}
                onJoin={handleJoin}
                onInfo={(target) => setInfoSlug(cardKeyOf(target))}
                onLike={handleLike}
                onComments={handleOpenComments}
                onShare={handleShare}
                onOpenExternal={handleOpenExternal}
                onMenu={(target) => setMenuSlug(cardKeyOf(target))}
                slotRef={(node) => {
                  slotRefs.current[index] = node;
                }}
              />
            );
          })}
          {hasMore && <span className="trend-tail" aria-hidden="true" />}
        </main>
      )}

      <footer className="trend-footer">
        <span>{footerText}</span>
      </footer>

      {activeIndex === 0 &&
        !soundOn &&
        !soundOnboarded &&
        activeCanSound &&
        status === 'ready' &&
        !searchOpen &&
        !perfLow && (
          <button
            type="button"
            className="trend-sound-hint"
            onClick={handleToggleSound}
            aria-label={tr('sound.turnOn')}
          >
            {tr('sound.mutedHint')}
          </button>
        )}

      {note && (
        <p className={`trend-note${note.tone === 'warn' ? ' is-warn' : ''}`} role="status">
          {note.text}
        </p>
      )}

      {infoServer && (
        <InfoSheet
          tr={tr}
          locale={locale}
          onLocale={handleLocale}
          server={infoServer}
          onClose={closeSheet}
          onJoin={handleJoin}
          onOpenExternal={handleOpenExternal}
          onCopy={handleCopy}
          onReport={handleReport}
          reportBusy={reportBusy}
          onNotInterested={handleNotInterested}
          onResetProfile={handleResetProfile}
          onDeleteProfile={handleDeleteProfile}
        />
      )}

      {likedOpen && (
        <LikedSheet
          tr={tr}
          entries={likedCatalog}
          onClose={() => setLikedOpen(false)}
          onJoin={handleJoin}
          onRemove={handleRemoveLiked}
        />
      )}

      {genreOpen && (
        <FilterSheet
          tr={tr}
          genre={genre}
          regionPref={regionPref}
          region={region}
          whitelistOnly={whitelistOnly}
          version={version}
          onlineOnly={onlineOnly}
          lang={lang}
          tag={tag}
          collection={collection}
          activeCount={filterCount}
          onGenre={handleGenreSelect}
          onRegion={handleRegionSelect}
          onWhitelist={handleWhitelistToggle}
          onVersion={handleVersionSelect}
          onOnline={handleOnlineToggle}
          onLang={handleLangSelect}
          onTag={handleTagChange}
          onCollection={handleCollectionSelect}
          onResetFilters={resetFilters}
          onClose={() => setGenreOpen(false)}
        />
      )}

      {menuServer && (
        <ActionMenu
          tr={tr}
          server={menuServer}
          thread={menuThread}
          liked={Boolean(menuThread?.liked)}
          reportBusy={reportBusy}
          onClose={() => setMenuSlug(null)}
          onLike={handleLike}
          onInfo={(target) => setInfoSlug(cardKeyOf(target))}
          onNotInterested={handleNotInterested}
          onReport={handleReport}
          onReset={handleResetProfile}
        />
      )}

      {describeServer && describeThread && (
        <DescriptionSheet
          tr={tr}
          server={describeServer}
          thread={describeThread}
          onClose={() => setDescribeTarget(null)}
          onOpenExternal={handleOpenExternal}
        />
      )}

      {commentsTarget && commentsThread && (
        <CommentsSheet
          tr={tr}
          server={commentsServer}
          thread={commentsThread}
          comments={comments}
          count={commentsCount}
          status={commentsStatus}
          error={commentsError}
          text={commentText}
          onText={setCommentText}
          onSubmit={handleSubmitComment}
          sending={commentSending}
          postError={commentPostError}
          onClose={closeComments}
          onRetry={handleRetryComments}
        />
      )}

    </div>
  );
}
