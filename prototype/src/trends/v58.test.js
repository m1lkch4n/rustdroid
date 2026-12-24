import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LIKED_MAX,
  LIKED_STORAGE_KEY,
  addLikedEntry,
  addLikedFromItems,
  likedDateLabel,
  likedEntryFrom,
  likedEntryKey,
  likedEntryToServer,
  likedJoinAvailable,
  normalizeLikedEntry,
  parseLikedCatalog,
  removeLikedEntry,
} from './model.js';
import { I18N_DICTIONARIES, I18N_KEYS } from './i18n.js';

const screen = readFileSync(new URL('./TrendsScreen.jsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('./trends.css', import.meta.url), 'utf8');
const i18n = readFileSync(new URL('./i18n.js', import.meta.url), 'utf8');

const SERVER = {
  id: 'fenix',
  slug: 'fenixcraft',
  name: 'FenixCraft.cz',
  address: 'play.fenixcraft.cz:25565',
  kind: 'PUBLIC',
  discordInvite: '',
  applyUrl: '',
  version: '26.3',
  threads: [],
};
const THREAD = {
  id: 'QC1pzw0Yt8s',
  title: 'Lunacy SMP — новый сезон',
  source: 'youtube',
  liked: true,
};

function entry(overrides = {}) {
  return {
    slug: 'fenixcraft',
    serverName: 'FenixCraft.cz',
    address: 'play.fenixcraft.cz:25565',
    kind: 'PUBLIC',
    discordInvite: '',
    applyUrl: '',
    version: '26.3',
    threadId: 'QC1pzw0Yt8s',
    title: 'Lunacy SMP — новый сезон',
    source: 'youtube',
    ts: 1000,
    ...overrides,
  };
}

test('v58 normalizeLikedEntry: sanitizes fields, infers whitelist kind, rejects garbage', () => {
  assert.equal(LIKED_STORAGE_KEY, 'rustdroid.trends.liked');
  assert.equal(LIKED_MAX, 200);
  assert.equal(normalizeLikedEntry(null), null);
  assert.equal(normalizeLikedEntry([]), null);
  assert.equal(normalizeLikedEntry({}), null);
  assert.equal(normalizeLikedEntry({ slug: 's' }), null);
  const normalized = normalizeLikedEntry({
    slug: ' fenixcraft ',
    serverName: '  Fenix\u0000Craft  ',
    address: ' play.fenixcraft.cz:25565 ',
    kind: 'public',
    discordInvite: 'https://discord.gg/abc123',
    applyUrl: 'https://example.com/apply',
    version: ' 26.3 ',
    threadId: ' QC1pzw0Yt8s ',
    title: '  Title\nline  ',
    source: ' YOUTUBE ',
    ts: 1700000000000.9,
  });
  assert.deepEqual(normalized, {
    slug: 'fenixcraft',
    serverName: 'Fenix Craft',
    address: 'play.fenixcraft.cz:25565',
    kind: 'PUBLIC',
    discordInvite: 'abc123',
    applyUrl: 'https://example.com/apply',
    version: '26.3',
    threadId: 'QC1pzw0Yt8s',
    title: 'Title line',
    source: 'youtube',
    ts: 1700000000000,
  });
  assert.equal(likedEntryKey(normalized), 'fenixcraft::QC1pzw0Yt8s');
  const whitelist = normalizeLikedEntry({
    slug: 'wl',
    serverName: 'WL',
    applyUrl: 'https://example.com/apply',
    ts: 'bad',
  });
  assert.equal(whitelist.kind, 'WHITELIST');
  assert.equal(whitelist.ts, 0);
  assert.equal(normalizeLikedEntry({ slug: 'wl', serverName: 'WL', applyUrl: 'javascript:alert(1)' }).applyUrl, '');
  assert.equal(normalizeLikedEntry({ slug: 'wl', serverName: 'WL', discordInvite: 'https://evil.example/x' }).discordInvite, '');
});

test('v58 parseLikedCatalog: safe JSON, filters invalid, dedupes slug+threadId, newest first, cap 200', () => {
  assert.deepEqual(parseLikedCatalog(''), []);
  assert.deepEqual(parseLikedCatalog('not json'), []);
  assert.deepEqual(parseLikedCatalog('{"no":"array"}'), []);
  assert.deepEqual(parseLikedCatalog({ entries: 'nope' }), []);
  const parsed = parseLikedCatalog(JSON.stringify([
    entry({ threadId: 't1', ts: 100, title: 'old' }),
    { broken: true },
    entry({ threadId: 't1', ts: 300, title: 'new' }),
    entry({ threadId: 't2', ts: 200 }),
    entry({ slug: '', ts: 999 }),
  ]));
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed.map((item) => `${item.threadId}:${item.ts}:${item.title}`), [
    't1:300:new',
    't2:200:Lunacy SMP — новый сезон',
  ]);
  let many = [];
  for (let i = 0; i < LIKED_MAX + 25; i += 1) {
    many = addLikedEntry(many, entry({ threadId: `t-${i}`, ts: 1000 + i }));
  }
  assert.equal(many.length, LIKED_MAX);
  assert.equal(many[0].threadId, `t-${LIKED_MAX + 24}`);
  assert.equal(many[LIKED_MAX - 1].threadId, 't-25');
  const reparsed = parseLikedCatalog(many);
  assert.equal(reparsed.length, LIKED_MAX);
  assert.equal(reparsed[0].threadId, many[0].threadId);
});

test('v58 addLikedEntry: duplicate refreshes ts/title without duplicates, keeps existing server data', () => {
  let catalog = addLikedEntry([], entry({ ts: 100 }), 0);
  assert.equal(catalog.length, 1);
  catalog = addLikedEntry(catalog, entry({ threadId: 't2', title: 'Second', ts: 200 }), 0);
  assert.deepEqual(catalog.map((item) => item.threadId), ['t2', 'QC1pzw0Yt8s']);
  const updated = addLikedEntry(catalog, {
    slug: 'fenixcraft',
    threadId: 'QC1pzw0Yt8s',
    title: 'Updated title',
    ts: 500,
  }, 0);
  assert.equal(updated.length, 2);
  assert.equal(updated[0].threadId, 'QC1pzw0Yt8s');
  assert.equal(updated[0].title, 'Updated title');
  assert.equal(updated[0].ts, 500);
  assert.equal(updated[0].address, 'play.fenixcraft.cz:25565');
  assert.equal(updated[0].serverName, 'FenixCraft.cz');
  assert.equal(updated[0].source, 'youtube');
  assert.equal(updated.filter((item) => item.slug === 'fenixcraft' && item.threadId === 'QC1pzw0Yt8s').length, 1);
  // missing ts uses now fallback
  const stamped = addLikedEntry([], entry({ threadId: 't3', ts: 0 }), 777);
  assert.equal(stamped[0].ts, 777);
  assert.deepEqual(addLikedEntry([], { broken: true }), []);
  assert.equal(addLikedEntry([], null).length, 0);
});

test('v58 removeLikedEntry: removes by slug+threadId or entry, keeps the rest sorted', () => {
  const catalog = [entry({ threadId: 't1', ts: 100 }), entry({ threadId: 't2', ts: 300 }), entry({ slug: 'other', threadId: 't1', ts: 200 })];
  const one = removeLikedEntry(catalog, 'fenixcraft', 't1');
  assert.equal(one.length, 2);
  assert.equal(one[0].threadId, 't2');
  assert.equal(one.some((item) => item.slug === 'other' && item.threadId === 't1'), true);
  const two = removeLikedEntry(one, { slug: 'other', threadId: 't1' });
  assert.deepEqual(two.map((item) => `${item.slug}:${item.threadId}`), ['fenixcraft:t2']);
  assert.equal(removeLikedEntry(two, '', 't1').length, 1);
  // removing a missing key is a safe no-op
  assert.deepEqual(removeLikedEntry(two, 'fenixcraft', 'nope'), two);
});

test('v58 likedEntryFrom/addLikedFromItems: requires slug+threadId+title, adopts liked:true once', () => {
  assert.equal(likedEntryFrom(null, THREAD), null);
  assert.equal(likedEntryFrom(SERVER, null), null);
  assert.equal(likedEntryFrom(SERVER, { id: '', title: 'x' }), null);
  assert.equal(likedEntryFrom(SERVER, { id: 't', title: '' }), null);
  const from = likedEntryFrom(SERVER, THREAD, 1234);
  assert.deepEqual(from, {
    slug: 'fenixcraft',
    serverName: 'FenixCraft.cz',
    address: 'play.fenixcraft.cz:25565',
    kind: 'PUBLIC',
    discordInvite: '',
    applyUrl: '',
    version: '26.3',
    threadId: 'QC1pzw0Yt8s',
    title: 'Lunacy SMP — новый сезон',
    source: 'youtube',
    ts: 1234,
  });
  const items = [
    { ...SERVER, threads: [THREAD, { id: 'unliked', title: 'Nope', source: 'tiktok', liked: false }] },
    { slug: 'empty', name: 'Empty', threads: [{ id: 'bad', title: '', liked: true }] },
  ];
  const first = addLikedFromItems([], items, 100);
  assert.equal(first.length, 1);
  assert.equal(first[0].ts, 100);
  // already present -> untouched (no ts spam)
  const second = addLikedFromItems(first, items, 999);
  assert.equal(second.length, 1);
  assert.equal(second[0].ts, 100);
});

test('v58 likedEntryToServer/likedJoinAvailable/likedDateLabel: stale entries never crash JOIN', () => {
  const server = likedEntryToServer(entry());
  assert.equal(server.slug, 'fenixcraft');
  assert.equal(server.name, 'FenixCraft.cz');
  assert.equal(server.address, 'play.fenixcraft.cz:25565');
  assert.equal(server.kind, 'PUBLIC');
  assert.deepEqual(server.threads, []);
  assert.equal(likedJoinAvailable(entry()), true);
  assert.equal(likedEntryToServer({ broken: true }), null);
  assert.equal(likedJoinAvailable({ slug: 'empty', serverName: 'Empty' }), false);
  assert.equal(likedJoinAvailable(entry({ address: '', kind: 'PUBLIC' })), false);
  const whitelist = entry({ address: '', kind: 'WHITELIST', discordInvite: 'abc123' });
  assert.equal(likedJoinAvailable(whitelist), true);
  assert.equal(likedJoinAvailable(entry({ address: '', kind: 'WHITELIST', discordInvite: '' })), false);
  assert.equal(likedJoinAvailable(entry({ address: '', kind: 'WHITELIST', applyUrl: 'https://discord.gg/abc123' })), true);
  assert.equal(likedJoinAvailable(entry({ address: '', kind: 'WHITELIST', applyUrl: 'https://example.com/apply' })), false);
  assert.equal(likedDateLabel(0), '');
  assert.equal(likedDateLabel(-1), '');
  assert.equal(likedDateLabel('bad'), '');
  assert.match(likedDateLabel(Date.UTC(2026, 11, 24, 12, 0, 0)), /^2026-12-2[34]$/);
});

test('v58 screen: SAVE removed, no horizon.servers/save telemetry/dossier, rail still 3 actions', () => {
  assert.doesNotMatch(screen, /horizon\.servers|loadSavedPayload|saveSavedPayload|addTrendToSaved|savedAddressSet|savedKey|savedSet|sheetSaved|menuSaved/);
  assert.doesNotMatch(screen, /onSave|handleSave|requestSave|trackEvent\('save'|common\.save|common\.saved|notif\.save|notif\.saved/);
  assert.doesNotMatch(screen, /<Icon name="save"\s*\/>/);
  assert.doesNotMatch(screen, /dossier|досье/i);
  const actionsStart = screen.indexOf('className="trend-actions"');
  const actionsEnd = screen.indexOf('className="trend-rail"', actionsStart);
  const actions = screen.slice(actionsStart, actionsEnd);
  assert.match(actions, /trend-card-act--open/);
  assert.match(actions, /aria-label=\{tr\('common\.more'\)\}/);
  assert.doesNotMatch(actions, /save|saved/i);
  const railStart = screen.indexOf('<div className="trend-rail"');
  const railEnd = screen.indexOf('</div>', screen.indexOf("tr('common.share')", railStart));
  const rail = screen.slice(railStart, railEnd);
  assert.equal((rail.match(/className=(?:"|\{`?)trend-act\b/g) || []).length, 3);
  assert.match(rail, /common\.likeAria/);
  assert.match(rail, /common\.comments/);
  assert.match(rail, /common\.share/);
});

test('v58 screen wiring: liked catalog state/persist, like/unlike, sync, remove, delete-data, sheet, topbar, Esc/back', () => {
  // storage init + persist
  assert.match(screen, /const \[likedCatalog, setLikedCatalog\] = useState\(\(\) =>\s*parseLikedCatalog\(readStorage\(LIKED_STORAGE_KEY, ''\)\)/);
  assert.match(screen, /const persistLiked = useCallback\(\(next\) => \{[\s\S]*?const safe = parseLikedCatalog\(next\);[\s\S]*?setLikedCatalog\(safe\);[\s\S]*?writeStorage\(LIKED_STORAGE_KEY, JSON\.stringify\(safe\)\);/);
  // server liked:true adoption without ts spam
  assert.match(screen, /const next = addLikedFromItems\(current, items\);\s*if \(next\.length !== current\.length\) persistLiked\(next\);/);
  // optimistic like adds catalog, unlike removes, rollback restores
  const likeStart = screen.indexOf('const handleLike = useCallback');
  const likeEnd = screen.indexOf('const handleRemoveLiked = useCallback', likeStart);
  const like = screen.slice(likeStart, likeEnd);
  assert.match(like, /if \(nextLiked\) \{[\s\S]*?if \(baseEntry\) persistLiked\(addLikedEntry\(likedCatalogRef\.current, baseEntry\)\);[\s\S]*?\} else \{[\s\S]*?persistLiked\(removeLikedEntry\(likedCatalogRef\.current, slug, threadId\)\);/);
  assert.match(like, /const result = await requestLike\(thread\.id, clientId, nextLiked\);/);
  assert.match(like, /if \(result\.liked === true\)[\s\S]*?persistLiked\(addLikedEntry\(current, \{ \.\.\.baseEntry, ts: Date\.now\(\) \}\)\);[\s\S]*?\} else \{[\s\S]*?persistLiked\(removeLikedEntry\(likedCatalogRef\.current, slug, threadId\)\);/);
  assert.match(like, /catch \(error\) \{[\s\S]*?if \(nextLiked\) \{[\s\S]*?current = removeLikedEntry\(current, slug, threadId\);[\s\S]*?\} else if \(originalEntry\) \{[\s\S]*?current = addLikedEntry\(current, originalEntry\);/);
  // remove button: unlike when the card still reports liked, otherwise local delete + toast
  const removeStart = screen.indexOf('const handleRemoveLiked = useCallback');
  const removeEnd = screen.indexOf('const handleReport = useCallback', removeStart);
  const remove = screen.slice(removeStart, removeEnd);
  assert.match(remove, /if \(server && thread && thread\.liked\) \{\s*handleLike\(server, thread\);\s*return;\s*\}/);
  assert.match(remove, /persistLiked\(removeLikedEntry\(likedCatalogRef\.current, entry\.slug, entry\.threadId\)\);/);
  assert.match(remove, /showNote\(tr\('notif\.likedRemoved'\)\)/);
  // DELETE MY DATA clears local liked catalog
  const delStart = screen.indexOf('const handleDeleteProfile = useCallback');
  const delEnd = screen.indexOf('const activeThread = currentThreadFor', delStart);
  const del = screen.slice(delStart, delEnd);
  assert.match(del, /persistLiked\(\[\]\);/);
  assert.match(del, /writeStorage\(CACHE_STORAGE_KEY, ''\);/);
  assert.match(del, /deleteProfileData\(clientId\)/);
  // topbar 48px trigger with count, icon and aria
  assert.match(screen, /className=\{`trend-liked-btn\$\{likedCatalog\.length \? ' has-liked' : ''\}\$\{likedOpen \? ' is-open' : ''\}`\}/);
  assert.match(screen, /aria-haspopup="dialog"[\s\S]*?aria-expanded=\{likedOpen\}/);
  assert.match(screen, /tr\('liked\.openAriaCount', \{ count: likedCatalog\.length \}\)[\s\S]*?tr\('liked\.openAria'\)/);
  assert.match(screen, /<Icon name="liked" \/>/);
  assert.match(screen, /trend-liked-btn__count[\s\S]*?likedCatalog\.length/);
  // sheet contents: heading, empty, server/title/meta, JOIN/APPLY via stored server, REMOVE, 48px close
  const sheetStart = screen.indexOf('function LikedSheet(');
  const sheetEnd = screen.indexOf('function InfoSheet(', sheetStart);
  const sheet = screen.slice(sheetStart, sheetEnd);
  assert.ok(sheetStart > 0 && sheetEnd > sheetStart);
  assert.match(sheet, /tr\('liked\.heading', \{ count: entries\.length \}\)/);
  assert.match(sheet, /tr\('liked\.empty'\)/);
  assert.match(sheet, /entry\.serverName \|\| entry\.address \|\| entry\.slug/);
  assert.match(sheet, /entry\.title \|\| tr\('liked\.untitled'\)/);
  assert.match(sheet, /likedDateLabel\(entry\.ts\)/);
  assert.match(sheet, /entry\.source/);
  assert.match(sheet, /likedEntryToServer\(entry\)/);
  assert.match(sheet, /likedJoinAvailable\(entry\)/);
  assert.match(sheet, /whitelist \? tr\('common\.applyOpenDiscord'\) : tr\('common\.join'\)/);
  assert.match(sheet, /onClick=\{\(\) => onJoin\(server\)\}/);
  assert.match(sheet, /onClick=\{\(\) => onRemove\(entry\)\}/);
  assert.match(sheet, /tr\('liked\.remove'\)/);
  assert.match(sheet, /className="trend-sheet__close"[\s\S]*?tr\('liked\.close'\)/);
  assert.match(screen, /\{likedOpen && \(\s*<LikedSheet[\s\S]*?entries=\{likedCatalog\}[\s\S]*?onClose=\{\(\) => setLikedOpen\(false\)\}[\s\S]*?onJoin=\{handleJoin\}[\s\S]*?onRemove=\{handleRemoveLiked\}/);
  // Esc / Back / topbar back close the liked sheet, and poll pauses while it is open
  assert.match(screen, /if \(likedOpenRef\.current\) \{\s*setLikedOpen\(false\);\s*return true;\s*\}/);
  assert.match(screen, /if \(event\.key === 'Escape' && sheetOpen\) \{\s*event\.preventDefault\(\);\s*if \(likedOpenRef\.current\) setLikedOpen\(false\);/);
  assert.match(screen, /overlayOpen = Boolean\(infoSlug \|\| commentsTarget \|\| describeTarget \|\| genreOpen \|\| menuSlug \|\| likedOpen\)/);
  assert.match(screen, /if \(likedOpen\) setLikedOpen\(false\);/);
  // preserved features
  for (const needle of ["handleJoin", "handleOpenComments", "handleLike", "handleShare", "handleReport", "handleNotInterested", "handleResetProfile", "handleDeleteProfile", "handleLocale", "handleToggleSound"]) {
    assert.match(screen, new RegExp(`const ${needle} = useCallback|function .*${needle}`), needle);
  }
});

test('v58 i18n: liked.* keys in en/ru match, save keys removed everywhere', () => {
  for (const key of [
    'liked.openAria',
    'liked.openAriaCount',
    'liked.close',
    'liked.kicker',
    'liked.heading',
    'liked.listAria',
    'liked.empty',
    'liked.remove',
    'liked.untitled',
    'liked.video',
    'liked.unavailable',
    'notif.likedRemoved',
  ]) {
    assert.ok(I18N_KEYS.includes(key), `${key} missing`);
  }
  assert.deepEqual(Object.keys(I18N_DICTIONARIES.en).sort(), Object.keys(I18N_DICTIONARIES.ru).sort());
  assert.equal(I18N_DICTIONARIES.en['liked.heading'], 'LIKED // {count}');
  assert.equal(I18N_DICTIONARIES.ru['liked.heading'], 'ПОНРАВИЛОСЬ // {count}');
  assert.equal(I18N_DICTIONARIES.en['liked.empty'], 'NO LIKED VIDEOS YET');
  assert.equal(I18N_DICTIONARIES.ru['liked.empty'], 'ПОКА НЕТ ЛАЙКОВ');
  assert.equal(I18N_DICTIONARIES.en['liked.remove'], 'REMOVE');
  assert.equal(I18N_DICTIONARIES.ru['liked.remove'], 'УБРАТЬ');
  assert.equal(I18N_DICTIONARIES.en['liked.openAria'], 'Liked videos');
  assert.equal(I18N_DICTIONARIES.ru['liked.openAria'], 'Понравившиеся');
  for (const removed of ['common.save', 'common.saved', 'common.saveServer', 'common.savedServer', 'notif.saveAlready', 'notif.saveInvalid', 'notif.saveFailedStorage', 'notif.saved']) {
    assert.equal(I18N_KEYS.includes(removed), false, `${removed} still present`);
  }
  assert.doesNotMatch(i18n, /common\.save|notif\.save|notif\.saved|horizon\.servers/);
  assert.doesNotMatch(i18n, /ОФЛАЙН-КЭШ \/\/ СОХРАНЕНО/);
});

test('v58 CSS: 48px topbar trigger/counter, no-card hairline list, 390 topbar fit, reduced-motion inherited', () => {
  assert.match(css, /\.trends-root \.trend-liked-btn\s*\{[^}]*width:\s*48px;[^}]*height:\s*48px;/);
  assert.match(css, /\.trends-root \.trend-liked-btn\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/);
  assert.doesNotMatch(css, /\.trends-root \.trend-liked-btn\s*\{[^}]*clip-path:/);
  assert.match(css, /\.trend-liked-btn__count\s*\{[^}]*position:\s*absolute;/);
  assert.match(css, /\.trend-liked__item\s*\{[^}]*border-bottom:\s*1px solid var\(--line\)/);
  assert.match(css, /\.trend-liked__title\s*\{[^}]*-webkit-line-clamp:\s*2/);
  assert.match(css, /\.trends-root \.trend-liked__remove\s*\{[^}]*min-height:\s*48px/);
  assert.match(css, /@media \(max-width: 440px\)\s*\{[\s\S]*?\.trends-root \.trend-home\s*\{\s*display:\s*none;\s*\}/);
  const v58 = css.slice(css.indexOf('/* ========== v58: liked-videos catalog'));
  assert.doesNotMatch(v58, /border-radius:\s*[1-9]/);
  assert.match(css, /\.trends-root\.is-reduced \*,[\s\S]*?transition:\s*none !important;\s*animation:\s*none !important;/);
});
