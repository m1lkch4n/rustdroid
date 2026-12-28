import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EVENT_QUEUE_MAX,
  EVENT_QUEUE_STORAGE_KEY,
  buildTelemetryEvent,
  createEventId,
  parseEventQueue,
  serializeEventQueue,
} from './model.js';

const css = readFileSync(new URL('./trends.css', import.meta.url), 'utf8');
const screen = readFileSync(new URL('./TrendsScreen.jsx', import.meta.url), 'utf8');

test('every svh declaration has a vh fallback for WebView 100', () => {
  const lines = css.split('\n');
  lines.forEach((line, index) => {
    if (!line.includes('svh')) return;
    const stripped = line.trim();
    if (!stripped.endsWith(';')) return; // multiline declaration checked separately
    const fallback = line.replaceAll('svh', 'vh').trim();
    assert.ok(
      lines[index - 1]?.trim() === fallback || lines[index + 1]?.trim() === fallback,
      `missing vh fallback at line ${index + 1}: ${stripped}`,
    );
  });
  assert.match(
    css,
    /\.trend-stage\s*\{\s*width:\s*min\(100%,\s*calc\(\(100vh -/,
    'multiline .trend-stage needs a vh fallback width',
  );
});

test('telemetry events carry a stable, valid eventId', () => {
  const id = createEventId();
  assert.match(id, /^[A-Za-z0-9_.:-]{8,128}$/);
  const event = buildTelemetryEvent('impression', { slug: 'demo' });
  assert.match(event.eventId, /^[A-Za-z0-9_.:-]{8,128}$/);
  assert.equal(event.name, 'impression');
  const kept = buildTelemetryEvent('watch', { eventId: 'ev-fixed-0001', slug: 'demo' });
  assert.equal(kept.eventId, 'ev-fixed-0001');
});

test('event queue persists, validates, dedupes and bounds', () => {
  const now = 1_800_000_000_000;
  const a = buildTelemetryEvent('impression', { ts: now, eventId: 'ev-queue-0001' });
  const b = buildTelemetryEvent('watch', { ts: now - 1000, eventId: 'ev-queue-0002' });
  const dup = { ...a };
  const expired = { ...b, eventId: 'ev-queue-old1', ts: now - 9 * 24 * 3600 * 1000 };
  const bad = { name: 'watch', ts: now, eventId: 'bad id' };
  const raw = JSON.stringify([a, b, dup, expired, bad, null, 42]);
  const parsed = parseEventQueue(raw, now);
  assert.deepEqual(parsed.map((event) => event.eventId), ['ev-queue-0001', 'ev-queue-0002']);
  assert.equal(EVENT_QUEUE_STORAGE_KEY, 'rustdroid.trends.events.queue');
  assert.equal(serializeEventQueue(parsed, now), JSON.stringify(parsed));

  const many = Array.from({ length: EVENT_QUEUE_MAX + 25 }, (_, index) => ({
    name: 'impression',
    ts: now,
    eventId: `ev-many-${String(index).padStart(4, '0')}`,
  }));
  const bounded = parseEventQueue(many, now);
  assert.equal(bounded.length, EVENT_QUEUE_MAX);
  assert.equal(bounded.at(-1).eventId, `ev-many-${String(EVENT_QUEUE_MAX + 24).padStart(4, '0')}`);
});

test('failed search never falls back to demo cards', () => {
  assert.match(screen, /if \(searchActive\) \{[\s\S]{0,500}setStatus\('error'\)/);
  assert.match(screen, /tr\('search\.failed', \{ query: searchQuery \}\)/);
  assert.match(screen, /EVENT_QUEUE_STORAGE_KEY/);
  assert.match(screen, /\bEVENT_QUEUE_MAX\b/);
  assert.match(screen, /persistEventQueue/);
  // Runtime globals used by Screen must be imported from model.js.
  const imported = screen.slice(screen.indexOf('import {'), screen.indexOf("} from './model.js'"));
  for (const name of ['EVENT_QUEUE_MAX', 'EVENT_QUEUE_STORAGE_KEY', 'parseEventQueue', 'serializeEventQueue']) {
    assert.ok(imported.includes(`  ${name},`), `${name} must be imported in TrendsScreen.jsx`);
  }
});
