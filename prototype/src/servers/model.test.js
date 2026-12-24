// Unit tests for the SERVERS model. Run: npm run test:unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SERVER_GENRES,
  createSavedServer,
  isWhitelistEntry,
  matchesFilter,
  matchesGenre,
  mergeServerStatus,
  normalizeAddress,
  validateDirectAddress,
  normalizeSavedServer,
  normalizeSavedServers,
  normalizeServerEntry,
  normalizeServerList,
  playersLabel,
  pingLabel,
  rankDiscover,
  resolveSwipe,
  toSavedEntry,
  toServersStoragePayload,
} from './model.js';

const entry = (over = {}) => ({
  name: 'Example',
  address: 'play.example.net:25565',
  motd: 'Hello',
  version: '26.3',
  players: 3,
  maxPlayers: 20,
  ping: 40,
  online: true,
  tags: ['survival'],
  source: 'catalog',
  ...over,
});

test('addresses normalize to host:port', () => {
  assert.equal(normalizeAddress('play.example.net'), 'play.example.net:25565');
  assert.equal(normalizeAddress('Play.Example.NET:25566'), 'play.example.net:25566');
  assert.equal(normalizeAddress('[::1]:25565'), '[::1]:25565');
  for (const bad of [null, '', 'has space', 'host:0', 'host:70000', 'host/path', '::1', 42]) {
    assert.equal(normalizeAddress(bad), null);
  }
});

test('direct connect validation accepts host/host:port and rejects schemes or junk', () => {
  assert.equal(validateDirectAddress('play.server.net'), 'play.server.net:25565');
  assert.equal(validateDirectAddress(' Play.Server.NET:25566 '), 'play.server.net:25566');
  assert.equal(validateDirectAddress('192.168.1.20'), '192.168.1.20:25565');
  assert.equal(validateDirectAddress('192.168.1.20:19132'), '192.168.1.20:19132');
  assert.equal(validateDirectAddress('localhost'), 'localhost:25565');
  for (const bad of [
    null,
    '',
    '   ',
    'has space',
    'http://play.server.net',
    'https://play.server.net:25565',
    'minecraft://host',
    'host/path',
    'play.server.net:0',
    'play.server.net:65536',
    'play.server.net:abc',
    'a:b:c',
    '::1',
    'x'.repeat(121),
  ]) {
    assert.equal(validateDirectAddress(bad), null, `expected invalid: ${String(bad)}`);
  }
  assert.equal(validateDirectAddress('a'.repeat(120) + ':25565'), null);
});

test('server entries are sanitized and invalid addresses dropped', () => {
  assert.equal(normalizeServerEntry(null), null);
  assert.equal(normalizeServerEntry({ name: 'X', address: 'bad host' }), null);
  const server = normalizeServerEntry(
    entry({ name: '  A   B ', tags: ['x', 'x', ' y '], icon: 'https://evil' }),
  );
  assert.equal(server.name, 'A B');
  assert.deepEqual(server.tags, ['x', 'y']);
  assert.equal(server.icon, null);
  assert.equal(server.source, 'CATALOG');
  const dataIcon = normalizeServerEntry(entry({ icon: 'data:image/png;base64,AA' }));
  assert.match(dataIcon.icon, /^data:image\/png/);
});

test('server lists deduplicate by address', () => {
  const list = normalizeServerList([entry(), entry({ name: 'Duplicate' }), entry({ address: 'other' })]);
  assert.equal(list.length, 2);
  assert.equal(list[0].name, 'Example');
});

test('labels never invent latency or players', () => {
  assert.equal(playersLabel(normalizeServerEntry(entry())), '3/20');
  assert.equal(playersLabel({ players: null, maxPlayers: null }), '--/--');
  assert.equal(pingLabel({ ping: 42 }), '42 MS');
  assert.equal(pingLabel({ ping: null }), 'PING N/A');
});

test('missing telemetry stays null instead of false zeroes', () => {
  const entryMissing = normalizeServerEntry({ address: 'null.example:25565', players: null, maxPlayers: null, ping: null });
  assert.equal(entryMissing.players, null);
  assert.equal(entryMissing.maxPlayers, null);
  assert.equal(entryMissing.ping, null);
  assert.equal(playersLabel(entryMissing), '--/--');
  assert.equal(pingLabel(entryMissing), 'PING N/A');
  const savedMissing = normalizeSavedServer({ address: 'saved.example', players: null, maxPlayers: null, ping: null });
  assert.equal(savedMissing.players, null);
  assert.equal(savedMissing.maxPlayers, null);
  assert.equal(savedMissing.ping, null);
  assert.equal(savedMissing.status, 'UNKNOWN');
  const zero = normalizeServerEntry({ address: 'zero.example', players: 0, maxPlayers: 0, ping: 0 });
  assert.equal(zero.players, 0);
  assert.equal(zero.ping, 0);
});

test('chip filters use real version and online flags', () => {
  const server = normalizeServerEntry(entry());
  assert.equal(matchesFilter(server, 'ALL'), true);
  assert.equal(matchesFilter(server, '26.3'), true);
  assert.equal(matchesFilter(server, 'ONLINE'), true);
  assert.equal(matchesFilter(normalizeServerEntry(entry({ version: '1.21', online: false })), '26.3'), false);
  assert.equal(matchesFilter(normalizeServerEntry(entry({ version: '1.21', online: false })), 'ONLINE'), false);
});

test('discover ranking is deterministic and skips hidden/saved-first', () => {
  const a = normalizeServerEntry(entry({ address: 'a:25565', players: 1, ping: 100, tags: ['pvp'] }));
  const b = normalizeServerEntry(entry({ address: 'b:25565', players: 18, ping: 10, tags: ['survival'] }));
  const c = normalizeServerEntry(entry({ address: 'c:25565', online: false, version: '1.21', ping: null }));
  const ranked = rankDiscover([c, a, b], { likedTags: ['survival'], hiddenAddresses: [] });
  assert.deepEqual(
    ranked.map((server) => server.address),
    ['b:25565', 'a:25565', 'c:25565'],
  );
  assert.deepEqual(rankDiscover([a, b], { hiddenAddresses: ['b:25565'] }).map((s) => s.address), ['a:25565']);
  assert.deepEqual(rankDiscover([a, b], { savedAddresses: ['b:25565'] }).at(-1).address, 'b:25565');
});

test('swipe resolves only past the threshold', () => {
  assert.equal(resolveSwipe(80), 'SAVE');
  assert.equal(resolveSwipe(-80), 'SKIP');
  assert.equal(resolveSwipe(20), null);
  assert.equal(resolveSwipe(Number.NaN), null);
  assert.equal(resolveSwipe(40, 30), 'SAVE');
});

test('saved servers normalize from payload or JSON string', () => {
  const saved = [
    { name: 'Home', address: 'home.example:25565', status: 'ONLINE', ping: 12 },
    { name: 'Dup', address: 'home.example' },
    { name: 'Bad', address: 'bad host' },
  ];
  assert.equal(normalizeSavedServers({ v: 1, servers: saved }).length, 1);
  assert.equal(normalizeSavedServers(JSON.stringify(toServersStoragePayload(saved))).length, 1);
  assert.deepEqual(normalizeSavedServers('garbage'), []);
});

test('ADD SERVER validates address and uniqueness', () => {
  const first = createSavedServer('Home', 'home.example');
  assert.equal(first.ok, true);
  assert.equal(first.server.address, 'home.example:25565');
  assert.equal(first.server.status, 'UNKNOWN');
  assert.equal(first.server.ping, null);
  assert.equal(createSavedServer('X', 'bad host').code, 'E_INVALID_ADDRESS');
  assert.equal(createSavedServer('X', 'home.example', [first.server]).code, 'E_DUPLICATE');
  const unnamed = createSavedServer('', 'other.example:25566');
  assert.equal(unnamed.server.name, 'other.example:25566');
});

test('ping merges only reported fields', () => {
  const saved = createSavedServer('Home', 'home.example').server;
  const online = mergeServerStatus(saved, {
    address: 'home.example:25565',
    online: true,
    players: 5,
    max: 10,
    version: '26.3',
    ping: 22,
  });
  assert.equal(online.status, 'ONLINE');
  assert.equal(online.ping, 22);
  assert.equal(online.maxPlayers, 10);
  const offline = mergeServerStatus(saved, { address: 'home.example:25565', online: false });
  assert.equal(offline.status, 'OFFLINE');
  assert.equal(offline.players, null);
  const wrongAddress = mergeServerStatus(saved, { address: 'other:25565', online: true });
  assert.equal(wrongAddress.status, 'OFFLINE');
});

test('saving a catalog entry deduplicates by address', () => {
  const catalog = normalizeServerEntry(entry());
  const saved = toSavedEntry(catalog, []);
  assert.equal(saved.address, 'play.example.net:25565');
  assert.equal(saved.status, 'ONLINE');
  assert.equal(saved.ping, 40);
  assert.equal(toSavedEntry(catalog, [saved]), null);
  assert.equal(toSavedEntry({ address: 'bad host' }, []), null);
});

test('genres normalize/filter and whitelist entries keep Discord without address', () => {
  assert.equal(SERVER_GENRES[0], 'ALL');
  const plain = normalizeServerEntry(
    { ...entry(), genres: ['pvp', 'SMP', 'bad', 'PVP'] },
    'DISCOVER',
  );
  assert.deepEqual(plain.genres, ['PVP', 'SMP']);
  assert.equal(matchesGenre(plain, 'ALL'), true);
  assert.equal(matchesGenre(plain, 'PVP'), true);
  assert.equal(matchesGenre(plain, 'RPG'), false);
  assert.equal(matchesGenre({ genres: undefined }, 'RPG'), false);

  const wl = normalizeServerEntry(
    {
      id: 5,
      name: 'Whitelist Net',
      kind: 'WHITELIST',
      discordInvite: 'https://discord.gg/abc123',
      members: 1200,
      genres: ['SMP', 'PRIVATE'],
      source: 'DISCOVER',
    },
    'DISCOVER',
  );
  assert.equal(wl.address, '');
  assert.equal(wl.kind, 'WHITELIST');
  assert.equal(wl.discordInvite, 'abc123');
  assert.equal(wl.members, 1200);
  assert.deepEqual(wl.genres, ['SMP', 'PRIVATE']);
  assert.equal(isWhitelistEntry(wl), true);
  const list = normalizeServerList([wl, { ...wl, id: 6 }], 'DISCOVER');
  assert.equal(list.length, 1);
  assert.equal(normalizeServerEntry({ name: 'No address', address: '' }, 'DISCOVER'), null);
});
