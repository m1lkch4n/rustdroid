import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LONG_PRESS_MS,
  activeFilterCount,
  countLabel,
  filterWhitelistServers,
  metricLabel,
  parseWhitelistOnly,
  serverCommentCount,
  serverMetaLine,
  sourceOpenLabel,
} from './model.js';

const screen = readFileSync(new URL('./TrendsScreen.jsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('./trends.css', import.meta.url), 'utf8');

test('v46 counters: zeros hidden, compact K/M, comments from server', () => {
  assert.equal(metricLabel(0), '');
  assert.equal(metricLabel(null), '');
  assert.equal(metricLabel(undefined), '');
  assert.equal(metricLabel(-5), '');
  assert.equal(metricLabel(7), '7');
  assert.equal(metricLabel(999), '999');
  assert.equal(metricLabel(1000), '1K');
  assert.equal(metricLabel(1200), '1.2K');
  assert.equal(metricLabel(1_500_000), '1.5M');
  // legacy label kept for INFO sheets
  assert.equal(countLabel(1200), '1200');
  const server = { serverCommentsCount: 7, commentsCount: 99 };
  assert.equal(serverCommentCount(server, { commentsCount: 3 }), 7);
  assert.equal(serverCommentCount({}, { commentsCount: 3 }), 3);
});

test('v46 meta line: version, online, first genre only', () => {
  assert.equal(
    serverMetaLine({ version: '26.3', players: 142, maxPlayers: 200, genres: ['SMP', 'PVP'] }),
    'v26.3 · 142/200 · SMP',
  );
  assert.equal(serverMetaLine({ version: '26.3', genres: [] }), 'v26.3');
  assert.equal(serverMetaLine({ players: 5, maxPlayers: 10, genres: ['PVP'] }), 'v— · 5/10 · PVP');
  assert.equal(serverMetaLine(null), '');
});

test('v46 FILTER helpers: active count, whitelist filter, labels', () => {
  assert.equal(activeFilterCount({}), 0);
  assert.equal(activeFilterCount({ genre: 'ALL', regionPref: 'AUTO', whitelistOnly: false }), 0);
  assert.equal(activeFilterCount({ genre: 'PVP', regionPref: 'AUTO', whitelistOnly: false }), 1);
  assert.equal(activeFilterCount({ genre: 'PVP', regionPref: 'EU', whitelistOnly: true }), 3);
  const items = [
    { slug: 'pub', address: 'play.pub' },
    { slug: 'wl', kind: 'WHITELIST', discordInvite: 'discord.gg/abc' },
  ];
  assert.equal(filterWhitelistServers(items, false).length, 2);
  assert.deepEqual(filterWhitelistServers(items, true).map((i) => i.slug), ['wl']);
  assert.equal(parseWhitelistOnly('1'), true);
  assert.equal(parseWhitelistOnly('0'), false);
  assert.equal(parseWhitelistOnly(true), true);
  assert.equal(sourceOpenLabel('youtube'), 'OPEN IN YOUTUBE');
  assert.equal(sourceOpenLabel('tiktok'), 'OPEN IN TIKTOK');
  assert.equal(sourceOpenLabel('telegram'), 'OPEN IN TELEGRAM');
  assert.equal(LONG_PRESS_MS, 500);
});

test('v46 card layout: rail exactly 3 actions, JOIN strip, top actions, no description', () => {
  const railStart = screen.indexOf('<div className="trend-rail"');
  const railEnd = screen.indexOf('</div>', screen.indexOf("tr('common.share')", railStart));
  const rail = screen.slice(railStart, railEnd);
  assert.equal((rail.match(/className=(?:"|\{`?)trend-act\b/g) || []).length, 3);
  assert.match(rail, /className=\{`trend-act trend-act--like\$\{liked \? ' is-liked' : ''\}`\}/);
  assert.match(rail, /title=\{tr\('common\.comments'\)\}/);
  assert.match(rail, /title=\{tr\('common\.share'\)\}/);
  assert.doesNotMatch(rail, /trend-act--join|common\.save|common\.info|external/);
  assert.equal((rail.match(/trend-act__count/g) || []).length, 2);
  assert.match(rail, /trend-rail__tick/);

  assert.match(screen, /className="trend-join"[\s\S]*?\{whitelist \? tr\('common\.applyOpenDiscord'\) : tr\('common\.join'\)\}/);
  assert.match(screen, /className="trend-bottom"/);
  assert.match(screen, /trend-meta__head[\s\S]*?badgeText[\s\S]*?trend-addr[\s\S]*?\{metaLine\}/);
  assert.match(screen, /const badgeText = whitelist \? 'WHITELIST' : server\.verified \? 'VERIFIED' : ''/);
  // description/author are absent from the card (SourceCard only carries the text title)
  assert.doesNotMatch(screen, /const shortDesc =|trend-desc__text|const descAction/);
  assert.doesNotMatch(screen, /<p className="trend-sourcecard__author"/);
  // top actions: OPEN IN source, overflow; v58 removed SAVE; no fullscreen button
  const actionsStart = screen.indexOf('className="trend-actions"');
  const actionsEnd = screen.indexOf('className="trend-rail"', actionsStart);
  const actions = screen.slice(actionsStart, actionsEnd);
  assert.match(actions, /trend-card-act--open[\s\S]*?sourceLabel\(tr, thread\.source\)[\s\S]*?aria-label=\{tr\('common\.more'\)\}/);
  assert.doesNotMatch(actions, /common\.save|common\.saved|onSave|<Icon name="save"/);
  assert.doesNotMatch(screen, />FULLSCREEN<|title="FULLSCREEN"/i);
  assert.doesNotMatch(screen, /allow="[^"]*fullscreen/);
});

test('v46 overflow menu, FILTER sheet, INFO sheet content', () => {
  assert.match(screen, /function ActionMenu\(/);
  assert.match(screen, /tr\('action\.title', \{ name: server\.name \}\)[\s\S]*?tr\('common\.info'\)[\s\S]*?tr\('common\.notInterested'\)[\s\S]*?tr\('common\.report'\)[\s\S]*?tr\('info\.resetRecommendations'\)/);
  assert.match(screen, /function FilterSheet\(/);
  assert.match(screen, /tr\('filter\.genreGroup'\)[\s\S]*?TREND_FILTER_GENRES\.map/);
  assert.match(screen, /tr\('filter\.regionGroup'\)[\s\S]*?TREND_REGIONS\.map/);
  assert.match(screen, /tr\('filter\.whitelistGroup'\)[\s\S]*?tr\('filter\.whitelistOnly', \{ state: whitelistOnly \? 'ON' : 'OFF' \}\)/);
  assert.match(screen, /className=\{`trend-filter-btn\$\{filterCount > 0 \? ' has-active' : ''\}`\}[\s\S]*?tr\('common\.filter'\)[\s\S]*?trend-filter-btn__count/);
  // no inline region/genre buttons in the controls row
  const controlsStart = screen.indexOf('className="trend-controls"');
  const controlsEnd = screen.indexOf('resolving > 0 &&', controlsStart);
  const controls = screen.slice(controlsStart, controlsEnd);
  assert.doesNotMatch(controls, /trend-region|trend-genre/);
  assert.match(controls, /TREND_SORTS\.map[\s\S]*?trend-filter-btn/);
  // INFO: description, author, comments, duplicates of report/not interested/reset
  const infoStart = screen.indexOf('function InfoSheet(');
  const infoEnd = screen.indexOf('function CommentsSheet(', infoStart);
  const info = screen.slice(infoStart, infoEnd);
  assert.match(info, /trend-sheet__item-meta[\s\S]*?thread\.author/);
  assert.match(info, /trend-sheet__item-desc[\s\S]*?threadDescription\(thread\)/);
  assert.match(info, /tr\('info\.comments'\)/);
  assert.match(info, /tr\('info\.notInterested'\)[\s\S]*?tr\('info\.resetRecommendations'\)[\s\S]*?tr\('info\.reportThread'\)/);
  // manual RU/EN switch lives in INFO
  assert.match(screen, /onLocale\?\.\(option\)/);
});

test('v46 gestures/progress/restart: hold 2x for Telegram, menu for iframes; restart native only', () => {
  assert.match(screen, /onPointerDown=\{handleHitPointerDown\}[\s\S]*?onPointerMove=\{handleHitPointerMove\}[\s\S]*?onPointerUp=\{handleHitPointerEnd\}/);
  assert.match(screen, /if \(isTelegramVideo && videoRef\.current\) \{[\s\S]*?videoRef\.current\.playbackRate = 2;[\s\S]*?setSpeedHeld\(true\);[\s\S]*?\} else \{[\s\S]*?onMenu\?\.\(server, thread\);/);
  assert.match(screen, /Math\.hypot\(event\.clientX - lp\.x, event\.clientY - lp\.y\) > 10/);
  assert.match(screen, /videoRef\.current\.playbackRate = 1;/);
  assert.match(screen, /\}, LONG_PRESS_MS\);/);
  assert.match(screen, /tr\('common\.restartAria'\)[\s\S]*?tr\('video\.restart'\)/);
  assert.match(screen, /isTelegramVideo && isPlaying && player\.phase === 'ready' && canRestart/);
  // progress exists only inside Telegram native video condition
  const progressStart = screen.indexOf('className="trend-progress"');
  assert.ok(progressStart > 0);
  const before = screen.slice(0, progressStart);
  assert.match(before.slice(-400), /isTelegramVideo && isPlaying && player\.phase !== 'error'/);
  // YouTube builder never renders progress bar; TikTok only poster/open fallback
  assert.match(screen, /isTelegramVideo && isPlaying && player\.phase !== 'error' \? \(\s*<div\s+className="trend-progress"/);
});

test('v46 CSS: ghost rail, hairline ticks, 45° JOIN only, local meta scrim, no CRT, motion 150-200ms', () => {
  assert.match(css, /\/\* ========== v46: MINETHREADS redesign/);
  assert.match(css, /\.trends-root::after\s*\{\s*display:\s*none;\s*\}/);
  assert.match(css, /\.trend-actions\s*\{[^}]*position:\s*absolute;[^}]*top:\s*calc\(env\(safe-area-inset-top, 0px\) \+ 102px\)/);
  assert.match(css, /\.trends-root \.trend-card-act\s*\{[^}]*min-width:\s*48px;[^}]*min-height:\s*48px;[^}]*background:\s*transparent;/);
  assert.match(css, /\.trends-root \.trend-rail\s*\{[^}]*bottom:\s*calc\(env\(safe-area-inset-bottom, 0px\) \+ 94px\)/);
  assert.match(css, /\.trend-rail__tick\s*\{[^}]*height:\s*1px;[^}]*background:\s*var\(--line-strong\)/);
  assert.match(css, /\.trends-root \.trend-act--like\.is-liked \.trend-ico\s*\{[^}]*fill:\s*var\(--accent\)/);
  assert.match(css, /\.trends-root \.trend-bottom \.trend-name\s*\{[^}]*font-size:\s*clamp\(22px, 6\.4vw, 30px\)[^}]*-webkit-line-clamp:\s*2/);
  assert.match(css, /\.trends-root \.trend-bottom \.trend-meta\s*\{[^}]*background:\s*linear-gradient/);
  assert.match(css, /\.trends-root \.trend-bottom \.trend-addr\s*\{[^}]*font-size:\s*11px/);
  assert.match(css, /\.trends-root \.trend-join\s*\{[^}]*height:\s*48px;[^}]*background:\s*var\(--accent\);[^}]*clip-path:\s*polygon\(0 0, calc\(100% - 14px\) 0, 100% 14px, 100% 100%, 0 100%\)/);
  assert.match(css, /\.trends-root \.trend-menu \.trend-btn\s*\{[^}]*min-height:\s*48px/);
  assert.match(css, /\.trend-sheet__item-desc\s*\{[^}]*-webkit-line-clamp:\s*3/);
  assert.match(css, /\.trends-root \.trend-filter__toggle\s*\{[^}]*min-height:\s*48px/);
  assert.doesNotMatch(css, /scanlines|crt-|repeating-linear-gradient\(0deg/i);
  assert.doesNotMatch(css, /transition:\s*all/i);
  assert.match(css, /transition:\s*color 160ms var\(--ease-out\)/);
  // only the JOIN strip clips a 45° corner inside the v46 section
  const v46 = css.slice(
    css.indexOf('/* ========== v46: MINETHREADS redesign'),
    css.indexOf('/* ========== v51 (v1.0 stage 3)'),
  );
  const clipped = v46.match(/[^{}]*\{[^}]*clip-path:\s*polygon\([^}]*\}/g) || [];
  assert.equal(clipped.length, 1);
  assert.match(clipped[0], /\.trend-join/);
});
