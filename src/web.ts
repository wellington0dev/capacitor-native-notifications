import { WebPlugin } from '@capacitor/core';
import type {
  ClearHistoryOptions,
  DeliveredNotification,
  HistoryEntry,
  HistoryOptions,
  NotificationChannel,
  NotificationEvent,
  NotificationEventType,
  NotificationPayload,
  NotificationsPlugin,
  PermissionStatus,
  ScheduledNotification,
} from './definitions.js';
import {
  applyHistoryRetention,
  bufferEvent,
  clearHistoryEntries,
  dedupeEvents,
  eventKey,
  filterHistory,
  historyFromEvent,
  historyFromShown,
  isNotificationEventType,
  nextOccurrence,
  normalizeChannel,
  normalizePayload,
  parseJson,
  resolveSchedule,
  HISTORY_LIMIT,
} from './state.js';

type WebNotificationConstructor = {
  permission?: string;
  requestPermission?: (callback?: (permission: string) => void) => unknown;
  new (title: string, options?: Record<string, unknown>): WebNotificationLike;
};

type WebNotificationLike = {
  onclick?: (() => void) | null;
  close?: () => void;
};

type StoreKey = 'channels' | 'schedules' | 'events' | 'history';

interface WebStore {
  get<T>(key: StoreKey, fallback: T): T;
  set<T>(key: StoreKey, value: T): void;
}

const STORAGE_PREFIX = 'cnn:';
const MAX_TIMER_DELAY_MS = 2_147_483_647;

function getLocalStorage(): Storage | null {
  try {
    if (typeof globalThis === 'undefined') return null;
    const candidate = (globalThis as { localStorage?: Storage }).localStorage;
    if (!candidate || typeof candidate.getItem !== 'function') return null;
    const probe = `${STORAGE_PREFIX}__probe__`;
    candidate.setItem(probe, '1');
    candidate.removeItem(probe);
    return candidate;
  } catch {
    return null;
  }
}

/** localStorage when available, process-local Map otherwise (SSR, privacy mode). */
function createStore(): WebStore {
  const memory = new Map<string, string>();
  return {
    get<T>(key: StoreKey, fallback: T): T {
      try {
        const fullKey = `${STORAGE_PREFIX}${key}`;
        const storage = getLocalStorage();
        const raw = storage ? storage.getItem(fullKey) : (memory.get(fullKey) ?? null);
        return parseJson<T>(raw, fallback);
      } catch {
        return fallback;
      }
    },
    set<T>(key: StoreKey, value: T): void {
      const fullKey = `${STORAGE_PREFIX}${key}`;
      const raw = JSON.stringify(value);
      try {
        const storage = getLocalStorage();
        if (storage) storage.setItem(fullKey, raw);
        else memory.set(fullKey, raw);
      } catch {
        memory.set(fullKey, raw);
      }
    },
  };
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function mapPermission(value: string | undefined): PermissionStatus['notifications'] {
  if (value === 'granted') return 'granted';
  if (value === 'denied') return 'denied';
  return 'prompt';
}

function isIso(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function loadChannels(raw: unknown): NotificationChannel[] {
  return asArray(raw)
    .map((item) => {
      try {
        return normalizeChannel(item as NotificationChannel);
      } catch {
        return null;
      }
    })
    .filter((item): item is NotificationChannel => item !== null);
}

function loadSchedules(raw: unknown): ScheduledNotification[] {
  return asArray(raw).flatMap((item): ScheduledNotification[] => {
    if (!item || typeof item !== 'object') return [];
    const candidate = item as Partial<ScheduledNotification>;
    if (!candidate.payload || !isIso(candidate.scheduledAt) || !isIso(candidate.createdAt)) return [];
    if (candidate.repeat !== 'none' && candidate.repeat !== 'daily' && candidate.repeat !== 'weekly') return [];
    try {
      return [{
        id: String(candidate.payload.id),
        payload: normalizePayload(candidate.payload),
        scheduledAt: candidate.scheduledAt,
        exact: false, // web can never guarantee exact delivery
        repeat: candidate.repeat,
        createdAt: candidate.createdAt,
        status: 'pending',
      }];
    } catch {
      return [];
    }
  });
}

function loadEvents(raw: unknown): NotificationEvent[] {
  return dedupeEvents(
    asArray(raw).flatMap((item): NotificationEvent[] => {
      if (!item || typeof item !== 'object') return [];
      const candidate = item as Partial<NotificationEvent>;
      if (!isNotificationEventType(candidate.type) || typeof candidate.notificationId !== 'string' || !isIso(candidate.timestamp)) {
        return [];
      }
      const event: NotificationEvent = {
        type: candidate.type,
        notificationId: candidate.notificationId,
        timestamp: candidate.timestamp,
      };
      if (typeof candidate.actionId === 'string') event.actionId = candidate.actionId;
      if (candidate.payload) {
        try {
          event.payload = normalizePayload(candidate.payload);
        } catch {
          // A malformed cached payload must not break the whole buffer.
        }
      }
      if (candidate.pending === true) event.pending = true;
      return [event];
    }),
  );
}

function loadHistory(raw: unknown, now: Date): HistoryEntry[] {
  return applyHistoryRetention(
    asArray(raw).flatMap((item): HistoryEntry[] => {
      if (!item || typeof item !== 'object') return [];
      const candidate = item as Partial<HistoryEntry>;
      const validType = candidate.type === 'shown' || isNotificationEventType(candidate.type);
      if (!validType || typeof candidate.id !== 'string' || !isIso(candidate.at)) return [];
      const entry: HistoryEntry = { id: candidate.id, type: candidate.type as HistoryEntry['type'], at: candidate.at };
      if (typeof candidate.channelId === 'string') entry.channelId = candidate.channelId;
      if (typeof candidate.category === 'string') entry.category = candidate.category;
      if (typeof candidate.actionId === 'string') entry.actionId = candidate.actionId;
      if (typeof candidate.accountId === 'string') entry.accountId = candidate.accountId;
      return [entry];
    }),
    { now },
  );
}

/**
 * Web implementation. Every browser/global access is guarded: constructing or
 * calling this class during SSR never throws.
 */
export class CapacitorNativeNotificationsWeb extends WebPlugin implements NotificationsPlugin {
  private readonly store = createStore();
  private channels: NotificationChannel[];
  private schedules: ScheduledNotification[];
  private events: NotificationEvent[];
  private history: HistoryEntry[];
  private readonly delivered: DeliveredNotification[] = [];
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly drainedEvents = new Set<NotificationEventType>();

  constructor() {
    super();
    const now = new Date();
    this.channels = loadChannels(this.store.get<unknown>('channels', []));
    this.schedules = loadSchedules(this.store.get<unknown>('schedules', []));
    this.events = loadEvents(this.store.get<unknown>('events', []));
    this.history = loadHistory(this.store.get<unknown>('history', []), now);
    for (const schedule of this.schedules) this.armTimer(schedule);
  }

  private notificationConstructor(): WebNotificationConstructor | null {
    try {
      if (typeof globalThis === 'undefined') return null;
      const candidate = (globalThis as { Notification?: WebNotificationConstructor }).Notification;
      return typeof candidate === 'function' ? candidate : null;
    } catch {
      return null;
    }
  }

  private save(key: StoreKey): void {
    const value = key === 'channels' ? this.channels : key === 'schedules' ? this.schedules : key === 'events' ? this.events : this.history;
    this.store.set(key, value);
  }

  private emitEvent(event: NotificationEvent): void {
    const live = this.hasListeners(event.type);
    const stored: NotificationEvent = live ? event : { ...event, pending: true };
    this.events = bufferEvent(this.events, stored);
    this.history = applyHistoryRetention([...this.history, historyFromEvent(stored)]);
    if (live) {
      // Delivered live: it is no longer a pending event.
      this.events = this.events.filter((candidate) => eventKey(candidate) !== eventKey(stored));
      this.notifyListeners(event.type, stored);
    }
    this.save('events');
    this.save('history');
  }

  private armTimer(schedule: ScheduledNotification): void {
    if (typeof setTimeout !== 'function') return;
    const existing = this.timers.get(schedule.id);
    if (existing !== undefined) clearTimeout(existing);
    const delay = Date.parse(schedule.scheduledAt) - Date.now();
    // Very distant alarms are kept in storage but not armed in this tab.
    if (delay < 0 || delay > MAX_TIMER_DELAY_MS) return;
    const timer = setTimeout(() => {
      this.timers.delete(schedule.id);
      void this.fireScheduled(schedule.id);
    }, delay);
    // In Node/SSR a pending timer must not keep the process alive.
    (timer as { unref?: () => void }).unref?.();
    this.timers.set(schedule.id, timer);
  }

  private async fireScheduled(id: string): Promise<void> {
    const index = this.schedules.findIndex((schedule) => schedule.id === id);
    if (index < 0) return;
    const schedule = this.schedules[index];
    // show() already records the delivered entry, shown history and received event.
    const result = await this.show(schedule.payload);
    if (!result.delivered) {
      // Keep the schedule when no notification could actually be displayed.
      this.armTimer(schedule);
      return;
    }
    const next = nextOccurrence(schedule.scheduledAt, schedule.repeat, new Date());
    if (next) {
      this.schedules[index] = { ...schedule, scheduledAt: next };
      this.armTimer(this.schedules[index]);
    } else {
      this.schedules.splice(index, 1);
      this.timers.delete(id);
    }
    this.save('schedules');
    this.save('events');
    this.save('history');
  }

  async checkPermissions(): Promise<PermissionStatus> {
    const ctor = this.notificationConstructor();
    if (!ctor) return { notifications: 'unsupported', exactAlarms: 'unsupported' };
    return { notifications: mapPermission(ctor.permission), exactAlarms: 'unsupported' };
  }

  async requestPermissions(): Promise<PermissionStatus> {
    const ctor = this.notificationConstructor();
    if (!ctor || typeof ctor.requestPermission !== 'function') return this.checkPermissions();
    const before = await this.checkPermissions();
    let result = 'denied';
    try {
      result = await new Promise<string>((resolve) => {
        let settled = false;
        const finish = (value: string): void => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        const returned = ctor.requestPermission?.((permission: string) => finish(permission));
        if (returned && typeof (returned as Promise<string>).then === 'function') {
          (returned as Promise<string>).then(finish, () => finish('denied'));
        } else if (typeof returned === 'string') {
          finish(returned);
        }
      });
    } catch {
      result = 'denied';
    }
    const after: PermissionStatus = { notifications: mapPermission(result), exactAlarms: 'unsupported' };
    if (before.notifications !== after.notifications) {
      this.emitEvent({ type: 'permissionChanged', notificationId: '', permissions: after, timestamp: new Date().toISOString() });
    }
    return after;
  }

  async openNotificationSettings(): Promise<void> {
    throw this.unimplemented('openNotificationSettings is not available on web');
  }

  async createChannel(channel: NotificationChannel): Promise<{ id: string }> {
    const normalized = normalizeChannel(channel);
    const index = this.channels.findIndex((existing) => existing.id === normalized.id);
    if (index >= 0) this.channels[index] = normalized;
    else this.channels.push(normalized);
    this.save('channels');
    return { id: normalized.id };
  }

  async listChannels(): Promise<{ channels: NotificationChannel[] }> {
    return { channels: this.channels.map((channel) => ({ ...channel })) };
  }

  async deleteChannel(options: { id: string }): Promise<{ removed: boolean }> {
    const before = this.channels.length;
    this.channels = this.channels.filter((channel) => channel.id !== options?.id);
    if (this.channels.length !== before) this.save('channels');
    return { removed: this.channels.length !== before };
  }

  async show(payload: NotificationPayload): Promise<{ id: string; delivered: boolean }> {
    const normalized = normalizePayload(payload);
    const ctor = this.notificationConstructor();
    let delivered = false;
    if (ctor) {
      try {
        const notification = new ctor(normalized.title, {
          body: normalized.body,
          icon: normalized.icon,
          tag: normalized.id,
          renotify: Boolean(normalized.group),
          requireInteraction: normalized.ongoing === true,
          data: { id: normalized.id, channelId: normalized.channelId, accountId: normalized.accountId, correlationId: normalized.correlationId, ...normalized.data },
        });
        delivered = true;
        if (notification) {
          notification.onclick = () => {
            const at = new Date().toISOString();
            this.history = applyHistoryRetention([...this.history, historyFromEvent({
              type: 'notificationOpened', notificationId: normalized.id, payload: normalized, timestamp: at,
            })]);
            this.save('history');
            this.emitEvent({ type: 'notificationOpened', notificationId: normalized.id, payload: normalized, timestamp: at });
          };
        }
      } catch {
        delivered = false;
      }
    }
    if (delivered) {
      const at = new Date().toISOString();
      this.delivered.unshift({ id: normalized.id, shownAt: at, channelId: normalized.channelId, category: normalized.category });
      this.history = applyHistoryRetention([...this.history, historyFromShown(normalized, at)]);
      this.save('history');
      this.emitEvent({ type: 'notificationReceived', notificationId: normalized.id, payload: normalized, timestamp: at });
    }
    return { id: normalized.id, delivered };
  }

  async schedule(options: { payload: NotificationPayload; schedule: Parameters<typeof resolveSchedule>[0] }): Promise<{ id: string; scheduledAt: string; exact: boolean }> {
    if (!options?.payload || !options?.schedule) throw new Error('payload and schedule are required');
    const payload = normalizePayload(options.payload);
    const resolved = resolveSchedule(options.schedule);
    const existing = this.schedules.findIndex((item) => item.id === payload.id);
    const scheduled: ScheduledNotification = {
      id: payload.id,
      payload,
      scheduledAt: resolved.scheduledAt,
      exact: false, // web timing is best-effort and depends on an open tab
      repeat: resolved.repeat,
      createdAt: existing >= 0 ? this.schedules[existing].createdAt : new Date().toISOString(),
      status: 'pending',
    };
    if (existing >= 0) this.schedules[existing] = scheduled;
    else this.schedules.push(scheduled);
    this.save('schedules');
    this.armTimer(scheduled);
    return { id: scheduled.id, scheduledAt: scheduled.scheduledAt, exact: false };
  }

  async cancel(options: { id: string }): Promise<{ removed: boolean }> {
    const before = this.schedules.length;
    this.schedules = this.schedules.filter((schedule) => schedule.id !== options?.id);
    const timer = this.timers.get(options?.id);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(options?.id);
    const removed = this.schedules.length !== before;
    if (removed) this.save('schedules');
    return { removed };
  }

  async cancelAll(options?: { accountId?: string }): Promise<{ removed: number }> {
    const accountId = options?.accountId;
    const removedIds = this.schedules
      .filter((schedule) => !accountId || schedule.payload.accountId === accountId)
      .map((schedule) => schedule.id);
    this.schedules = this.schedules.filter((schedule) => !removedIds.includes(schedule.id));
    for (const id of removedIds) {
      const timer = this.timers.get(id);
      if (timer !== undefined) clearTimeout(timer);
      this.timers.delete(id);
    }
    if (removedIds.length) this.save('schedules');
    return { removed: removedIds.length };
  }

  async getPending(options?: { accountId?: string }): Promise<{ notifications: ScheduledNotification[] }> {
    const accountId = options?.accountId;
    return {
      notifications: this.schedules
        .filter((schedule) => !accountId || schedule.payload.accountId === accountId)
        .map((schedule) => ({ ...schedule, payload: { ...schedule.payload } })),
    };
  }

  async getDelivered(options?: { limit?: number }): Promise<{ notifications: DeliveredNotification[] }> {
    const limit = Math.max(0, options?.limit ?? HISTORY_LIMIT);
    return { notifications: this.delivered.slice(0, limit).map((item) => ({ ...item })) };
  }

  async getHistory(options?: HistoryOptions): Promise<{ entries: HistoryEntry[] }> {
    return { entries: filterHistory(this.history, options) };
  }

  async clearHistory(options?: ClearHistoryOptions): Promise<{ removed: number }> {
    const remaining = clearHistoryEntries(this.history, options);
    const removed = this.history.length - remaining.length;
    if (removed > 0) {
      this.history = remaining;
      this.save('history');
    }
    return { removed };
  }

  async getPendingEvents(): Promise<{ events: NotificationEvent[] }> {
    return { events: this.events.map((event) => ({ ...event })) };
  }

  async clearPendingEvents(): Promise<{ removed: number }> {
    const removed = this.events.length;
    if (removed > 0) {
      this.events = [];
      this.save('events');
    }
    return { removed };
  }

  override async addListener(
    eventName: NotificationEventType,
    listenerFunc: (event: NotificationEvent) => void,
  ): Promise<{ remove: () => Promise<void> }> {
    const handle = await super.addListener(eventName, listenerFunc);
    if (!this.drainedEvents.has(eventName)) {
      this.drainedEvents.add(eventName);
      const buffered = this.events.filter((event) => event.type === eventName);
      for (const event of buffered) this.notifyListeners(eventName, event);
      if (buffered.length > 0) {
        this.events = this.events.filter((event) => event.type !== eventName);
        this.save('events');
      }
    }
    return handle;
  }

  override async removeAllListeners(): Promise<void> {
    await super.removeAllListeners();
    this.drainedEvents.clear();
  }
}
