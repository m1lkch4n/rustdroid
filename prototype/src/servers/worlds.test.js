// v60 worlds history: localStorage server history + merge with singleplayer
// worlds returned by native `worlds.list`.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORLD_HISTORY_MAX,
  WORLD_HISTORY_STORAGE_KEY,
  WORLDS_LIST_MAX,
  WORLDS_MERGED_MAX,
  mergeWorldHistory,
  normalizeServerHistoryEntry,
  normalizeSingleplayerWorld,
  parseSingleplayerWorlds,
  parseWorldHistory,
  recordServerHistory,
} from './model.js';

const server = (over = {}) => ({
  kind: 'server',
  name: 'Lunacy',
  address: 'play.lunacy.example',
  ts: 1000,
  ...over,
});

const world = (over = {}) => ({
  id: 'sp:alpha:NewWorld',
  folderName: 'NewWorld',
  name: 'New World',
  instanceId: 'alpha',
  lastPlayed: 2000,
  sizeBytes: 1234,
  ...over,
});

test('server history storage key and parse: safe JSON, dedupe address, newest first, cap 30', () => {
  assert.equal(WORLD_HISTORY_STORAGE_KEY, 'rustdroid.worlds.servers');
  assert.equal(WORLD_HISTORY_MAX, 30);
  assert.deepEqual(parseWorldHistory(null), []);
  assert.deepEqual(parseWorldHistory(''), []);
  assert.deepEqual(parseWorldHistory('{broken'), []);
  assert.deepEqual(parseWorldHistory('{"servers":[{"kind":"server","address":"../../x"}]}'), []);
  assert.deepEqual(parseWorldHistory([{ kind: 'world', name: 'nope', address: 'a.example' }]), []);
  assert.deepEqual(parseWorldHistory({ servers: [server({ kind: 'server', address: 'bad host' })] }), []);

  const parsed = parseWorldHistory(
    JSON.stringify({
      servers: [
        server({ address: 'A.Example', ts: 100, name: 'Old A' }),
        server({ address: 'b.example', ts: 300, name: ' B ' }),
        server({ address: 'a.example:25565', ts: 200, name: 'New A' }),
        server({ address: 'c.example', ts: 'bad', name: '' }),
      ],
    }),
  );
  assert.equal(parsed.length, 3);
  assert.deepEqual(
    parsed.map((item) => [item.kind, item.address, item.name, item.ts]),
    [
      ['server', 'b.example:25565', 'B', 300],
      ['server', 'a.example:25565', 'New A', 200],
      ['server', 'c.example:25565', 'c.example:25565', 0],
    ],
  );
  assert.equal(parsed[0].id, 'server:b.example:25565');
  assert.ok(parsed.every((item) => !('path' in item)));
  // array input and 30 cap
  const many = Array.from({ length: 40 }, (_, index) =>
    server({ address: `s${index}.example`, ts: index + 1, name: `S${index}` }),
  );
  const capped = parseWorldHistory(JSON.stringify(many));
  assert.equal(capped.length, 30);
  assert.equal(capped[0].address, 's39.example:25565');
  assert.equal(capped[29].address, 's10.example:25565');
});

test('recordServerHistory dedupes by address, refreshes name/ts, caps 30 and ignores invalid', () => {
  const first = recordServerHistory('', server({ name: 'First' }), 5000);
  assert.equal(first.length, 1);
  assert.equal(first[0].ts, 5000);
  assert.equal(first[0].name, 'First');

  const updated = recordServerHistory(
    JSON.stringify(first),
    server({ name: 'Renamed', address: 'play.lunacy.example:25565' }),
    9000,
  );
  assert.equal(updated.length, 1);
  assert.equal(updated[0].name, 'Renamed');
  assert.equal(updated[0].ts, 9000);

  const added = recordServerHistory(updated, server({ address: 'other.example', name: 'Other' }), 9000);
  assert.equal(added.length, 2);
  assert.equal(added[0].address, 'other.example:25565', 'new entry first on equal ts');

  const unchanged = recordServerHistory(added, { kind: 'server', address: 'bad host' }, 12000);
  assert.deepEqual(unchanged, added);
  assert.deepEqual(recordServerHistory(added, null, 12000), added);

  let many = [];
  for (let i = 0; i < 35; i += 1) {
    many = recordServerHistory(many, server({ address: `m${i}.example`, name: `M${i}` }), i + 1);
  }
  assert.equal(many.length, 30);
  assert.equal(many[0].address, 'm34.example:25565');
  assert.equal(many[29].address, 'm5.example:25565');
});

test('singleplayer worlds normalize without paths and reject hidden/benchmark/invalid', () => {
  assert.deepEqual(normalizeSingleplayerWorld(world()), {
    kind: 'world',
    id: 'sp:alpha:NewWorld',
    folderName: 'NewWorld',
    name: 'New World',
    instanceId: 'alpha',
    lastPlayed: 2000,
    sizeBytes: 1234,
  });
  assert.equal(normalizeSingleplayerWorld(null), null);
  assert.equal(normalizeSingleplayerWorld(world({ folderName: '../escape' })), null);
  assert.equal(normalizeSingleplayerWorld(world({ folderName: '/abs' })), null);
  assert.equal(normalizeSingleplayerWorld(world({ folderName: '_hidden' })), null);
  assert.equal(normalizeSingleplayerWorld(world({ folderName: '.dot' })), null);
  assert.equal(normalizeSingleplayerWorld(world({ folderName: 'benchmark' })), null);
  const derived = normalizeSingleplayerWorld(world({ id: 'sp:bad/path', name: '', instanceId: '' }));
  assert.equal(derived.id, 'sp:global:NewWorld');
  assert.equal(derived.name, 'NewWorld');
  assert.equal(derived.lastPlayed, 2000);

  const parsed = parseSingleplayerWorlds({
    worlds: [world(), world({ folderName: 'NewWorld', name: 'Duplicate' }), world({ folderName: 'Other' })],
  });
  assert.deepEqual(parsed.map((item) => item.folderName), ['NewWorld', 'Other']);
  assert.deepEqual(parseSingleplayerWorlds('not json'), []);
  const many = Array.from({ length: 60 }, (_, i) => world({ id: `sp:g:W${i}`, folderName: `W${i}` }));
  assert.equal(parseSingleplayerWorlds(many).length, WORLDS_LIST_MAX);
});

test('mergeWorldHistory combines worlds and servers newest first with stable ties', () => {
  const worlds = [
    world({ id: 'sp:a:Old', folderName: 'Old', name: 'Old World', lastPlayed: 1000 }),
    world({ id: 'sp:a:New', folderName: 'New', name: 'New World', lastPlayed: 4000 }),
  ];
  const history = [
    server({ address: 'srv.example', name: 'Srv', ts: 3000 }),
    server({ address: 'tie.example', name: 'Tie', ts: 2000 }),
  ];
  const merged = mergeWorldHistory({ worlds }, history);
  assert.deepEqual(
    merged.map((item) => [item.kind, item.name, item.key]),
    [
      ['world', 'New World', 'world:alpha:New'],
      ['server', 'Srv', 'server:srv.example:25565'],
      ['server', 'Tie', 'server:tie.example:25565'],
      ['world', 'Old World', 'world:alpha:Old'],
    ],
  );
  assert.equal(merged[0].instanceId, 'alpha');
  assert.equal(merged[1].address, 'srv.example:25565');
  // Invalid entries are ignored; equal timestamps keep worlds before servers.
  const tie = mergeWorldHistory([world({ lastPlayed: 500 })], [server({ ts: 500 })]);
  assert.deepEqual(tie.map((item) => item.kind), ['world', 'server']);
  assert.equal(mergeWorldHistory('garbage', '{bad').length, 0);
  const maxWorlds = Array.from({ length: 50 }, (_, i) =>
    world({ id: `sp:g:W${i}`, folderName: `W${i}`, lastPlayed: 1000 + i }),
  );
  const maxServers = Array.from({ length: 30 }, (_, i) =>
    server({ address: `s${i}.example`, ts: 1000 + i, name: `S${i}` }),
  );
  assert.equal(mergeWorldHistory(maxWorlds, maxServers).length, WORLDS_MERGED_MAX);
});
