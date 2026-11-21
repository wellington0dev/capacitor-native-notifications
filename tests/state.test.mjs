import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BODY_MAX_LENGTH,
  DATA_MAX_BYTES,
  EVENT_BUFFER_LIMIT,
  HISTORY_LIMIT,
  TITLE_MAX_LENGTH,
  applyHistoryRetention,
  bufferEvent,
  clearHistoryEntries,
  dedupeEvents,
  eventKey,
  filterHistory,
  historyFromEvent,
  nextOccurrence,
  normalizeChannel,
  normalizeData,
  normalizePayload,
  resolveSchedule,
} from '../dist/state.js';

const BASE = '2026-01-01T00:00:00.000Z';
const iso = (ms) => new Date(Date.parse(BASE) + ms).toISOString();
const payload = (overrides = {}) => ({ id: 'n1', title: 'Title', body: 'Body', ...overrides });
const event = (overrides = {}) => ({
  type: 'notificationReceived',
  notificationId: 'n1',
  timestamp: BASE,
  ...overrides,
});

test('normalizePayload validates required fields and clamps lengths', () => {
  assert.throws(() => normalizePayload({ ...payload(), id: '' }), /id is required/);
  assert.throws(() => normalizePayload({ ...payload(), title: ' ' }), /title is required/);
  assert.throws(() => normalizePayload({ ...payload(), body: '' }), /body is required/);

  const result = normalizePayload(payload({
    id: '  n1  ',
    title: 'T'.repeat(TITLE_MAX_LENGTH + 20),
    body: 'B'.repeat(BODY_MAX_LENGTH + 20),
    priority: 'bogus',
    visibility: 'bogus',
    actions: [{ id: '', title: 'x' }, { id: 'a1', title: 'A'.repeat(200), requiresUnlock: true }],
  }));
  assert.equal(result.id, 'n1');
  assert.equal(result.title.length, TITLE_MAX_LENGTH);
  assert.equal(result.body.length, BODY_MAX_LENGTH);
  assert.equal(result.priority, undefined);
  assert.equal(result.visibility, undefined);
  assert.deepEqual(result.actions, [{ id: 'a1', title: 'A'.repeat(140), requiresUnlock: true }]);
});

test('normalizeData drops non-scalars and enforces the 8 KB budget', () => {
  const big = normalizeData({ keep: 'ok', nested: { bad: true }, list: [1, 2], huge: 'x'.repeat(10000) });
  assert.equal(big.keep, 'ok');
  assert.equal(big.nested, undefined);
  assert.equal(big.list, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(big), 'utf8') <= DATA_MAX_BYTES);
  assert.equal(normalizeData({ nested: {} }), undefined);
  assert.equal(normalizeData(null), undefined);
});

test('normalizeChannel clamps importance to 1..5', () => {
  assert.equal(normalizeChannel({ id: 'c', name: 'C', importance: 99 }).importance, 5);
  assert.equal(normalizeChannel({ id: 'c', name: 'C', importance: -3 }).importance, 1);
  assert.equal(normalizeChannel({ id: 'c', name: 'C', importance: 3.8 }).importance, 3);
  assert.throws(() => normalizeChannel({ id: '', name: 'C', importance: 3 }), /id is required/);
});

test('event dedupe uses type, id, action and one-second timestamp buckets', () => {
  const first = event({ timestamp: BASE });
  const duplicate = event({ timestamp: iso(500) });
  const nextSecond = event({ timestamp: iso(1200) });
  const otherAction = event({ actionId: 'accept', timestamp: iso(100) });
  const otherType = event({ type: 'notificationOpened', timestamp: iso(100) });

  assert.equal(eventKey(first), eventKey(duplicate));
  assert.notEqual(eventKey(first), eventKey(nextSecond));
  assert.deepEqual(dedupeEvents([first, duplicate, nextSecond, otherAction, otherType]), [
    first, nextSecond, otherAction, otherType,
  ]);
});

test('event buffer keeps the newest 200 events', () => {
  let events = [];
  for (let i = 0; i < EVENT_BUFFER_LIMIT + 10; i++) {
    events = bufferEvent(events, event({ notificationId: `n${i}`, timestamp: iso(i * 2000) }));
  }
  assert.equal(events.length, EVENT_BUFFER_LIMIT);
  assert.equal(events[0].notificationId, 'n10');
  assert.equal(events.at(-1).notificationId, `n${EVENT_BUFFER_LIMIT + 9}`);
});

test('history retention drops old entries and caps at 200', () => {
  const now = new Date(Date.parse(BASE) + 5 * 24 * 3600 * 1000);
  const entries = [];
  for (let i = 0; i < 250; i++) entries.push({ id: `h${i}`, type: 'shown', at: iso(i * 60000) });
  entries.push({ id: 'ancient', type: 'shown', at: iso(-40 * 24 * 3600 * 1000) });
  const retained = applyHistoryRetention(entries, { now });
  assert.equal(retained.length, HISTORY_LIMIT);
  assert.equal(retained[0].id, 'h50');
  assert.ok(!retained.some((entry) => entry.id === 'ancient'));
});

test('history filtering and clearing honor account, since, before and limit', () => {
  const entries = [
    { id: 'a1', type: 'shown', at: iso(1000), accountId: 'a' },
    { id: 'b1', type: 'shown', at: iso(2000), accountId: 'b' },
    { id: 'a2', type: 'notificationOpened', at: iso(3000), accountId: 'a' },
  ];
  assert.deepEqual(filterHistory(entries, { accountId: 'a' }).map((e) => e.id), ['a2', 'a1']);
  assert.deepEqual(filterHistory(entries, { since: iso(2000), limit: 1 }).map((e) => e.id), ['a2']);
  assert.deepEqual(clearHistoryEntries(entries, { accountId: 'a' }).map((e) => e.id), ['b1']);
  assert.deepEqual(clearHistoryEntries(entries, { before: iso(2000) }).map((e) => e.id), ['a1']);
  assert.deepEqual(clearHistoryEntries(entries), []);
});

test('historyFromEvent carries channel, category, action and account', () => {
  const entry = historyFromEvent(event({
    actionId: 'snooze',
    payload: payload({ channelId: 'c1', category: 'reminder', accountId: 'acc' }),
  }));
  assert.deepEqual(entry, {
    id: 'n1', type: 'notificationReceived', at: BASE,
    channelId: 'c1', category: 'reminder', actionId: 'snooze', accountId: 'acc',
  });
});

test('schedule resolution and repeating occurrences', () => {
  assert.deepEqual(resolveSchedule({ inSeconds: 60 }, new Date(BASE)), {
    scheduledAt: iso(60000), exact: false, repeat: 'none', allowWhileIdle: false, reschedule: true,
  });
  assert.equal(resolveSchedule({ at: iso(1000), exact: true, repeat: 'weekly', allowWhileIdle: true, reschedule: false }).exact, true);
  assert.throws(() => resolveSchedule({}), /required/);
  assert.throws(() => resolveSchedule({ at: 'not-a-date' }), /ISO date/);
  assert.equal(nextOccurrence(BASE, 'daily', new Date(iso(26 * 3600 * 1000))), iso(48 * 3600 * 1000));
  assert.equal(nextOccurrence(BASE, 'weekly', new Date(iso(8 * 24 * 3600 * 1000))), iso(14 * 24 * 3600 * 1000));
  assert.equal(nextOccurrence(BASE, 'none', new Date(BASE)), null);
});
