import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CACHE_MAX_ITEMS,
  buildResumeState,
  buildTrendCache,
  cardIdFor,
  cardKeyOf,
  expandServersToCards,
  filterSeenServers,
  findResumeIndex,
  isEmbedThread,
  mergeResolvedPage,
  mergeTrendsPage,
  normalizeTrendingResponse,
  parseResume,
  parseTrendCache,
  resolveActiveIndex,
  resolvePollActiveIndex,
  seenThreadKey,
} from './model.js';

const thread = (id, source = 'telegram', extra = {}) => ({
  id,
  source,
  videoId: source === 'youtube' ? `vid${id.padStart?.(8, '0') ?? id}` : '',
  title: `thread ${id}`,
  author: 'author',
  videoUrl: source === 'telegram' ? '/media/v.mp4' : '',
  posterUrl: '/media/p.jpg',
  mediaType: source === 'telegram' ? 'video' : '',
  likes: 10,
  liked: false,
  commentsCount: 1,
  ...extra,
});

const server = (slug, threadIds, extra = {}) =>
  normalizeTrendingResponse({
    items: [
      {
        slug,
        name: `Server ${slug}`,
        address: `${slug}.example`,
        source: 'YOUTUBE',
        version: '26.3',
        online: true,
        players: 10,
        maxPlayers: 50,
        genres: ['SMP'],
        serverCommentsCount: 3,
        position: 1,
        threads: threadIds.map((id, i) => ({
          id,
          source: 'youtube',
          videoId: `vid${String(id).padStart(8, '0')}`,
          title: `Video ${slug} ${id}`,
          author: 'creator',
          likes: 100 + i,
          commentsCount: 2,
        })),
        ...extra,
      },
    ],
    total: 1,
  }).items[0];

test('v47 expand: top5 clusters per server stay contiguous, one thread per card', () => {
  const a = server('alpha', ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']);
  const b = server('beta', ['b1', 'b2', 'b3']);
  const c = server('empty', []);
  const cards = expandServersToCards([a, b, c]);
  // 5 top A + 3 leftovers A + 3 top B + 1 no-video server
  assert.equal(cards.length, 12);
  const aTop = cards.filter((card) => card.slug === 'alpha' && ['a1', 'a2', 'a3', 'a4', 'a5'].includes(card.threads[0]?.id));
  assert.equal(aTop.length, 5);
  assert.deepEqual(
    cards.slice(0, 5).map((card) => card.threads[0].id),
    ['a1', 'a2', 'a3', 'a4', 'a5'],
  );
  assert.ok(cards.every((card) => card.threads.length <= 1));
  assert.ok(cards.every((card) => isEmbedThread(card.threads[0]) ? card.cardKind === 'video' : card.cardKind === 'server'));
  assert.equal(new Set(cards.map((card) => card.cardId)).size, cards.length);
  assert.ok(cards.every((card) => card.cardId === `${card.slug}::${card.threads[0]?.id || 'none'}`));
  // leftover A spread across the 3 gaps (not dumped in one place)
  const leftoverA = cards
    .map((card, index) => ({ index, id: card.threads[0]?.id }))
    .filter((entry) => ['a6', 'a7', 'a8'].includes(entry.id));
  assert.equal(leftoverA.length, 3);
  const bStart = cards.findIndex((card) => card.threads[0]?.id === 'b1');
  // each leftover sits in a different gap around the beta/empty clusters
  assert.deepEqual(leftoverA.map((entry) => entry.index), [5, 9, 11]);
  assert.ok(leftoverA[0].index < bStart && leftoverA[1].index > bStart + 2);
  // B top3 cluster is contiguous
  assert.deepEqual(cards.slice(bStart, bStart + 3).map((c) => c.threads[0].id), ['b1', 'b2', 'b3']);
  // 0-thread server is a single server-kind card
  const empty = cards.find((card) => card.slug === 'empty');
  assert.equal(empty.cardKind, 'server');
  assert.deepEqual(empty.threads, []);
  assert.equal(empty.cardId, 'empty::none');
});

test('v47 expand: leftovers round-robin, <=2 consecutive while other servers remain, <5 threads, deterministic', () => {
  const a = server('alpha', Array.from({ length: 10 }, (_, i) => `a${i + 1}`));
  const b = server('beta', Array.from({ length: 10 }, (_, i) => `b${i + 1}`));
  const cards = expandServersToCards([a, b]);
  assert.equal(cards.length, 20);
  // both top5 blocks contiguous
  assert.deepEqual(cards.slice(0, 5).map((c) => c.threads[0].id), ['a1', 'a2', 'a3', 'a4', 'a5']);
  const bStart = cards.findIndex((c) => c.threads[0]?.id === 'b1');
  assert.deepEqual(cards.slice(bStart, bStart + 5).map((c) => c.threads[0].id), ['b1', 'b2', 'b3', 'b4', 'b5']);
  // leftovers alternate (round-robin) with no run > 2, split evenly across 2 gaps
  const leftover = cards.filter((card) => {
    const t = card.threads[0].id;
    return (card.slug === 'alpha' && Number(t.slice(1)) > 5) || (card.slug === 'beta' && Number(t.slice(1)) > 5);
  });
  assert.equal(leftover.length, 10);
  let run = 0;
  let prev = '';
  for (const card of leftover) {
    run = card.slug === prev ? run + 1 : 1;
    prev = card.slug;
    assert.ok(run <= 2, `run of ${run} ${card.slug}`);
  }
  assert.deepEqual(cards, expandServersToCards([a, b]));
  // <5 threads: just its cards, no leftovers
  const small = server('small', ['s1', 's2', 's3']);
  const smallCards = expandServersToCards([small]);
  assert.deepEqual(smallCards.map((c) => c.threads[0].id), ['s1', 's2', 's3']);
  // duplicate server in input dedups by cardId
  const dup = expandServersToCards([a, { ...a }]);
  assert.equal(dup.length, 10);
  assert.equal(new Set(dup.map((c) => c.cardId)).size, 10);
});

test('v47 expand: single query server 62 threads -> top5 then 57 leftovers, unique cardIds', () => {
  const lunacy = server('whitelist-lunacy', Array.from({ length: 62 }, (_, i) => `t${i + 1}`));
  const cards = expandServersToCards([lunacy]);
  assert.equal(cards.length, 62);
  assert.deepEqual(cards.slice(0, 5).map((c) => c.threads[0].id), ['t1', 't2', 't3', 't4', 't5']);
  assert.deepEqual(cards.slice(5).map((c) => c.threads[0].id), Array.from({ length: 57 }, (_, i) => `t${i + 6}`));
  assert.equal(new Set(cards.map((c) => c.cardId)).size, 62);
  assert.ok(cards.every((c) => c.cardKind === 'video'));
  assert.equal(cardIdFor(lunacy, lunacy.threads[5]), 'whitelist-lunacy::t6');
});

test('v47 merge/dedup/poll/resume/cache by cardId with duplicate server slugs', () => {
  const a = server('alpha', ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']);
  const cards = expandServersToCards([a]);
  assert.equal(cards.length, 6);
  // merge dedups duplicate cardIds
  const merged = mergeTrendsPage(cards.slice(0, 3), { items: cards, total: 1 });
  assert.equal(merged.items.length, 6);
  assert.equal(merged.added, 3);
  const resolved = mergeResolvedPage(cards.slice(0, 2), { items: cards, total: 1 });
  assert.equal(resolved.items.length, 6);
  assert.equal(new Set(resolved.items.map((c) => c.cardId)).size, 6);
  // resume: exact slug+threadId selects the right duplicate-server card
  assert.equal(findResumeIndex(cards, 'alpha', 'a6'), 5);
  assert.equal(findResumeIndex(cards, 'alpha', 'youtube:a4'), 3);
  assert.equal(findResumeIndex(cards, 'alpha', 'gone'), 0);
  assert.equal(findResumeIndex(cards, 'alpha'), 0);
  assert.equal(findResumeIndex(cards, 'unknown'), -1);
  assert.equal(parseResume(JSON.stringify(buildResumeState({ slug: 'alpha', threadId: 'a6', sort: 'new', index: 5 }))).threadId, 'a6');
  // active resolution prefers cardId, falls back to slug then index
  assert.equal(resolveActiveIndex(cards, cards[4].cardId, 0), 4);
  assert.equal(resolveActiveIndex(cards, 'alpha', 3), 0);
  assert.equal(resolveActiveIndex(cards, 'missing', 3), 3);
  // poll keeps active cardId at top / shifted
  const poll = mergeResolvedPage(cards.slice(0, 4), { items: [cards[5], cards[0], cards[1], cards[2], cards[3]], total: 1 });
  assert.equal(resolvePollActiveIndex(poll.items, cards[2].cardId, 2, false), 3);
  assert.equal(resolvePollActiveIndex(poll.items, cards[2].cardId, 2, true), 0);
  // offline cache keeps card cards, unique cardIds, capped to 30
  const many = expandServersToCards([server('big', Array.from({ length: 40 }, (_, i) => `x${i + 1}`))]);
  const cache = buildTrendCache(many, many.length, 1_800_000_000_000);
  assert.equal(cache.items.length, CACHE_MAX_ITEMS);
  const parsed = parseTrendCache(JSON.stringify(cache), 1_800_000_000_500);
  assert.equal(parsed.items.length, CACHE_MAX_ITEMS);
  assert.equal(new Set(parsed.items.map((c) => c.cardId)).size, CACHE_MAX_ITEMS - 0);
  assert.ok(parsed.items.every((c) => c.threads.length <= 1 && c.cardKind === 'video'));
  assert.equal(parsed.items[0].cardId, 'big::x1');
  // local seen is per card/thread, not per server slug
  const seen = new Set([seenThreadKey(cards[0], cards[0].threads[0])]);
  assert.deepEqual(filterSeenServers(cards, seen).map((c) => c.cardId).slice(0, 2), ['alpha::a2', 'alpha::a3']);
  assert.equal(cardKeyOf(cards[2]), 'alpha::a3');
});

test('v47 UI: no pager, cardId keys, flatten wired into load/poll/cache, NOT INTERESTED removes all slug cards', () => {
  const screen = readFileSync(new URL('./TrendsScreen.jsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('./trends.css', import.meta.url), 'utf8');
  assert.doesNotMatch(screen, /threadCursor|setThreadCursor|handleThreadStep|onThreadStep|threadCount|threadIndex/);
  assert.doesNotMatch(screen, /className="trend-pager"|trend-pager__/);
  assert.doesNotMatch(screen, /has-pager/);
  assert.match(screen, /expandServersToCards\(page\.items\)/);
  assert.match(screen, /const freshPage = searchActive \|\| page\.serverSeen/);
  assert.match(screen, /expandServersToCards\(unseenIncoming\)|expandServersToCards\(page\.items\)/);
  assert.match(screen, /key=\{server\.cardId \|\| server\.slug \|\| server\.id\}/);
  assert.match(screen, /cardKeyOf\(target\)/);
  assert.match(screen, /const infoServer = infoSlug \? items\.find\(\(server\) => cardKeyOf\(server\) === infoSlug/);
  assert.match(screen, /const menuServer = menuSlug[\s\S]*?cardKeyOf\(server\) === menuSlug/);
  assert.match(screen, /commentsTarget\.cardKey && cardKeyOf\(server\) === commentsTarget\.cardKey/);
  assert.match(screen, /findResumeIndex\(collected, resume\.slug, resume\.threadId \|\| ''\)/);
  assert.match(screen, /window\.__trendsOpenServer = openServer/);
  assert.match(screen, /hashServerSlug\(\)/);
  assert.match(screen, /filter\(\(item\) => \(item\.slug \|\| item\.id\) !== slug\)/);
  assert.match(screen, /String\(items\.length\)\.padStart\(2, '0'\)\}\$\{hasMore \? '\+' : ''\}/);
  assert.match(screen, /String\(items\.length\)\.padStart\(2, '0'\)\}\$\{hasMore \? '\+' : ''\}/);
  assert.match(screen, /data-card-id=\{server\.cardId \|\| undefined\}/);
  assert.match(screen, /data-thread-id=\{thread\?\.id \|\| undefined\}/);
  assert.match(screen, /writeStorage\(RESUME_STORAGE_KEY, JSON\.stringify\(state\)\)/);
  assert.match(screen, /parseResume\(readStorage\(RESUME_STORAGE_KEY/);
  assert.match(css, /\.trend-home/);
});
