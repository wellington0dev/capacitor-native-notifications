import test from 'node:test';
import assert from 'node:assert/strict';
import { CapacitorNativeNotificationsWeb } from '../dist/web.js';

class FakeStorage {
  constructor() { this.map = new Map(); }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
  clear() { this.map.clear(); }
}

class FakeNotification {
  static permission = 'default';
  static instances = [];
  static nextPermission = 'granted';
  static throwOnConstruct = false;
  static requestPermission(callback) {
    FakeNotification.permission = FakeNotification.nextPermission;
    if (callback) callback(FakeNotification.permission);
    return Promise.resolve(FakeNotification.permission);
  }
  constructor(title, options) {
    if (FakeNotification.throwOnConstruct) throw new Error('blocked');
    this.title = title;
    this.options = options;
    this.onclick = null;
    FakeNotification.instances.push(this);
  }
}

function resetFakeNotification() {
  FakeNotification.permission = 'default';
  FakeNotification.instances = [];
  FakeNotification.nextPermission = 'granted';
  FakeNotification.throwOnConstruct = false;
}

async function withEnv(fn, { notification = true, storage = true } = {}) {
  const hadNotification = Object.hasOwn(globalThis, 'Notification');
  const hadStorage = Object.hasOwn(globalThis, 'localStorage');
  const oldNotification = globalThis.Notification;
  const oldStorage = globalThis.localStorage;
  resetFakeNotification();
  if (notification) globalThis.Notification = FakeNotification;
  else delete globalThis.Notification;
  if (storage) globalThis.localStorage = new FakeStorage();
  else delete globalThis.localStorage;
  try {
    return await fn();
  } finally {
    if (hadNotification) globalThis.Notification = oldNotification;
    else delete globalThis.Notification;
    if (hadStorage) globalThis.localStorage = oldStorage;
    else delete globalThis.localStorage;
  }
}

test('SSR: no window/Notification/localStorage is safe', async () => {
  await withEnv(async () => {
    const web = new CapacitorNativeNotificationsWeb();
    assert.deepEqual(await web.checkPermissions(), { notifications: 'unsupported', exactAlarms: 'unsupported' });
    assert.deepEqual(await web.show({ id: 'x', title: 'T', body: 'B' }), { id: 'x', delivered: false });
    assert.deepEqual(await web.getPendingEvents(), { events: [] });
    assert.deepEqual(await web.getDelivered(), { notifications: [] });
    assert.deepEqual(await web.listChannels(), { channels: [] });
    const scheduled = await web.schedule({
      payload: { id: 'x', title: 'T', body: 'B' },
      schedule: { inSeconds: 3600, exact: true },
    });
    assert.equal(scheduled.exact, false);
    assert.equal((await web.getPending()).notifications.length, 1);
    await assert.rejects(() => web.openNotificationSettings(), /not available on web/);
  }, { notification: false, storage: false });
});

test('permissions: mapping, request and buffered permissionChanged', async () => {
  await withEnv(async () => {
    const web = new CapacitorNativeNotificationsWeb();
    assert.deepEqual(await web.checkPermissions(), { notifications: 'prompt', exactAlarms: 'unsupported' });
    FakeNotification.permission = 'granted';
    assert.deepEqual(await web.checkPermissions(), { notifications: 'granted', exactAlarms: 'unsupported' });

    FakeNotification.permission = 'default';
    FakeNotification.nextPermission = 'denied';
    const status = await web.requestPermissions();
    assert.equal(status.notifications, 'denied');
    const { events } = await web.getPendingEvents();
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'permissionChanged');
    assert.equal(events[0].pending, true);
    assert.equal(events[0].permissions.notifications, 'denied');
    assert.equal((await web.clearPendingEvents()).removed, 1);
    assert.deepEqual(await web.getPendingEvents(), { events: [] });
  });
});

test('channels: create, dedupe by id, list and delete', async () => {
  await withEnv(async () => {
    const web = new CapacitorNativeNotificationsWeb();
    assert.deepEqual(await web.createChannel({ id: ' c1 ', name: 'Alerts', importance: 9 }), { id: 'c1' });
    assert.deepEqual(await web.createChannel({ id: 'c1', name: 'Renamed', importance: 4 }), { id: 'c1' });
    const { channels } = await web.listChannels();
    assert.equal(channels.length, 1);
    assert.equal(channels[0].name, 'Renamed');
    assert.equal(channels[0].importance, 4);
    assert.deepEqual(await web.deleteChannel({ id: 'c1' }), { removed: true });
    assert.deepEqual(await web.deleteChannel({ id: 'c1' }), { removed: false });
  });
});

test('show: delivers, buffers received event, records history and drains once', async () => {
  await withEnv(async () => {
    const web = new CapacitorNativeNotificationsWeb();
    const result = await web.show({
      id: 'n1', title: 'Hello', body: 'World', channelId: 'c1', category: 'chat',
      accountId: 'acc', data: { route: '/chat/1' },
    });
    assert.deepEqual(result, { id: 'n1', delivered: true });
    assert.equal(FakeNotification.instances.length, 1);
    assert.equal(FakeNotification.instances[0].title, 'Hello');
    assert.equal(FakeNotification.instances[0].options.tag, 'n1');

    assert.equal((await web.getDelivered()).notifications.length, 1);
    const pending = (await web.getPendingEvents()).events;
    assert.equal(pending.length, 1);
    assert.equal(pending[0].type, 'notificationReceived');
    assert.equal(pending[0].pending, true);

    const calls = [];
    const handle = await web.addListener('notificationReceived', (event) => calls.push(event));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].notificationId, 'n1');
    assert.deepEqual(await web.getPendingEvents(), { events: [] });
    await web.show({ id: 'n2', title: 'Second', body: 'Body' });
    assert.equal(calls.length, 2);
    await handle.remove();
    await web.show({ id: 'n3', title: 'Third', body: 'Body' });
    assert.equal(calls.length, 2);
    assert.equal((await web.getPendingEvents()).events.length, 1);

    const history = (await web.getHistory({ accountId: 'acc' })).entries;
    assert.deepEqual(history.map((entry) => entry.type), ['notificationReceived', 'shown']);
    assert.equal(history[0].channelId, 'c1');
  });
});

test('show: failed constructor does not claim delivery', async () => {
  await withEnv(async () => {
    FakeNotification.throwOnConstruct = true;
    const web = new CapacitorNativeNotificationsWeb();
    assert.deepEqual(await web.show({ id: 'x', title: 'T', body: 'B' }), { id: 'x', delivered: false });
    assert.deepEqual(await web.getDelivered(), { notifications: [] });
    assert.deepEqual(await web.getHistory(), { entries: [] });
    assert.deepEqual(await web.getPendingEvents(), { events: [] });
  });
});

test('schedule: dedupe by id, cancel, account filters and persistence', async () => {
  await withEnv(async () => {
    const web = new CapacitorNativeNotificationsWeb();
    const base = { id: 's1', title: 'Reminder', body: 'Go', accountId: 'acc' };
    const first = await web.schedule({ payload: base, schedule: { inSeconds: 60, exact: true, repeat: 'daily' } });
    assert.equal(first.exact, false);
    const second = await web.schedule({ payload: base, schedule: { inSeconds: 120, repeat: 'none' } });
    assert.ok(Date.parse(second.scheduledAt) >= Date.parse(first.scheduledAt));
    let pending = (await web.getPending()).notifications;
    assert.equal(pending.length, 1);
    assert.equal(pending[0].scheduledAt, second.scheduledAt);
    assert.equal(pending[0].repeat, 'none');
    assert.equal((await web.getPending({ accountId: 'other' })).notifications.length, 0);
    assert.equal((await web.getPending({ accountId: 'acc' })).notifications.length, 1);

    assert.deepEqual(await web.cancel({ id: 'missing' }), { removed: false });
    assert.deepEqual(await web.cancel({ id: 's1' }), { removed: true });

    await web.schedule({ payload: base, schedule: { inSeconds: 60 } });
    await web.schedule({ payload: { ...base, id: 's2' }, schedule: { inSeconds: 60 } });
    assert.deepEqual(await web.cancelAll({ accountId: 'other' }), { removed: 0 });
    assert.deepEqual(await web.cancelAll({ accountId: 'acc' }), { removed: 2 });
    assert.deepEqual(await web.getPending(), { notifications: [] });

    // A new instance rehydrates from the same fake localStorage.
    await web.schedule({ payload: base, schedule: { inSeconds: 60 } });
    const reloaded = new CapacitorNativeNotificationsWeb();
    pending = (await reloaded.getPending()).notifications;
    assert.equal(pending.length, 1);
    assert.equal(pending[0].exact, false);
  });
});

test('history: retention, clear by account and delivered is in-memory only', async () => {
  await withEnv(async () => {
    const web = new CapacitorNativeNotificationsWeb();
    await web.show({ id: 'a', title: 'A', body: 'B', accountId: 'acc1', channelId: 'c1' });
    await web.show({ id: 'b', title: 'B', body: 'B', accountId: 'acc2' });
    assert.equal((await web.getHistory()).entries.length, 4); // 2 shown + 2 received
    assert.equal((await web.getHistory({ accountId: 'acc2' })).entries.length, 2);
    assert.equal((await web.getHistory({ limit: 1 })).entries.length, 1);
    assert.equal((await web.clearHistory({ accountId: 'acc1' })).removed, 2);
    assert.equal((await web.getHistory()).entries.length, 2);
    const reloaded = new CapacitorNativeNotificationsWeb();
    assert.deepEqual(await reloaded.getDelivered(), { notifications: [] });
    assert.equal((await reloaded.getHistory()).entries.length, 2);
  });
});
