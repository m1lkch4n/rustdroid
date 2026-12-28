// Contract checks for the v60 SERVERS screen: compact MINETHREADS CTA plus the
// unified WORLDS list (singleplayer saves + launched server history).
// Direct connect/LAN live in Minecraft, so no catalog/search/saved UI here.
// Run: npm run test:unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8');
const screen = read('./ServersScreen.jsx');
const css = read('./servers.css');
const native = read('../lib/native.js');
const app = read('../App.jsx');
const nativeBridge = read('../../../android/app/src/main/java/dev/horizonlauncher/app/bridge/NativeBridge.kt');
const shim = read('../../../android/app/src/main/assets/__horizon_native_bridge.js');

test('SERVERS drops direct connect, LAN, catalog, search and saved UI', () => {
  const code = screen.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const banned of [
    'getLanWorlds',
    'validateDirectAddress',
    'validateDirectAndPort',
    'DIRECT CONNECT',
    'DIRECT',
    'LAN',
    'discoverServers',
    'searchServers',
    'getSavedServers',
    'servers.discover',
    'servers.search',
    'servers.saved',
    'servers.lan',
    'SAVED',
    'FILTER',
    'Scan',
  ]) {
    assert.equal(screen.includes(banned), false, `ServersScreen must not reference ${banned}`);
  }
  assert.equal(/\b(discoverServers|searchServers|getSavedServers|getLanWorlds|validateDirectAddress)\s*\(/.test(code), false, 'no old discovery/saved logic');
});

test('SERVERS is the MINETHREADS entry with unified worlds wiring', () => {
  for (const needed of [
    'MINETHREADS',
    'openTrends',
    '/trends.html',
    'launchTrends',
    'aria-label="Open MINETHREADS"',
    'MINETHREADS UNAVAILABLE',
    'WORLDS',
    'NO WORLDS YET',
    'WORLDS UNAVAILABLE',
    'listWorlds',
    'parseWorldHistory',
    'recordServerHistory',
    'mergeWorldHistory',
    'WORLD_HISTORY_STORAGE_KEY',
    'onJoin',
    'onPlayWorld',
    'JOIN',
    'PLAY',
    'WORLD',
    'SERVER',
    'LOADING WORLDS…',
  ]) {
    assert.ok(screen.includes(needed), `ServersScreen should include ${needed}`);
  }
  assert.match(screen, /import \{ isNativeBridge, listWorlds, openTrends \} from '\.\.\/lib\/native\.js'/);
  assert.ok(native.includes("export const listWorlds = () => callBridge('worlds.list')"));
  assert.ok(native.includes('worlds: {') && native.includes('list: async () => success({ worlds:'));
  assert.ok(nativeBridge.includes('"worlds.list"'));
  assert.ok(shim.includes('worlds: Object.freeze({') && shim.includes('call("worlds.list")'));
  assert.ok(app.includes('onJoin={handleJoinServer}') && app.includes('onPlayWorld={handlePlayWorld}'));
  assert.ok(app.includes('rememberServerLaunch') && app.includes('WORLD_HISTORY_STORAGE_KEY'));
  assert.ok(app.includes('recordServerHistory') && app.includes('pendingPlayInstanceRef'));
});

test('SERVERS CSS stays compact, calm, scrolls inside the column and is accessible', () => {
  for (const match of css.matchAll(/border-radius\s*:\s*([^;]+);/g)) {
    assert.equal(match[1].trim(), '0', 'no rounded corners');
  }
  assert.equal(/backdrop-filter/.test(css), false, 'no backdrop blur');
  assert.equal(/transition:\s*all/.test(css), false, 'no transition all');
  assert.ok(css.includes('prefers-reduced-motion'));
  assert.ok(css.includes('min-height: 56px'));
  assert.ok(css.includes('min-height: 48px'));
  assert.ok(css.includes('max-width: 320px'));
  assert.ok(css.includes('max-width: 440px'));
  assert.ok(css.includes('@media (max-width: 600px)'));
  assert.ok(css.includes('overflow-y: auto'));
  assert.ok(css.includes('overflow-x: hidden'));
  assert.ok(css.includes(':focus-visible'));
  assert.equal(/clip-path|box-shadow/.test(css), false, 'no boxed slabs/stripes');
  for (const hex of ['#', 'rgb(']) {
    assert.equal(css.includes(hex), false, `CSS uses tokens, not raw ${hex} colors`);
  }
});
