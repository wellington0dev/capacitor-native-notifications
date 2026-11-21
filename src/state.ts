/**
 * Framework-free helpers shared by the web implementation (and mirrored by the
 * Android coordinator). Keeping this module DOM-free makes the rules testable
 * with `node:test` and keeps the Capacitor WebPlugin thin.
 */
import type {
  ClearHistoryOptions,
  HistoryEntry,
  HistoryOptions,
  NotificationAction,
  NotificationChannel,
  NotificationData,
  NotificationEvent,
  NotificationEventType,
  NotificationPayload,
  ScheduleOptions,
} from './definitions.js';

export const EVENT_BUFFER_LIMIT = 200;
export const HISTORY_LIMIT = 200;
export const HISTORY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const TITLE_MAX_LENGTH = 140;
export const BODY_MAX_LENGTH = 2000;
export const DATA_MAX_BYTES = 8 * 1024;
export const MAX_ACTIONS = 8;

const EVENT_TYPES: ReadonlySet<string> = new Set<NotificationEventType>([
  'notificationReceived',
  'notificationOpened',
  'notificationActionPerformed',
  'notificationDismissed',
  'permissionChanged',
]);

const PRIORITIES: ReadonlySet<string> = new Set(['min', 'low', 'default', 'high', 'max']);
const VISIBILITIES: ReadonlySet<string> = new Set(['private', 'public', 'secret']);
const REPEATS: ReadonlySet<string> = new Set(['none', 'daily', 'weekly']);

export function isNotificationEventType(value: unknown): value is NotificationEventType {
  return typeof value === 'string' && EVENT_TYPES.has(value);
}

export function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}

function byteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).byteLength;
  }
  // SSR fallback: an accurate-enough upper bound for our key/value strings.
  return value.length * 2;
}

function isScalar(value: unknown): value is string | number | boolean | null {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  return typeof value === 'number' && Number.isFinite(value);
}

/** Drops non-scalar values and whole keys until the serialized data fits 8 KB. */
export function normalizeData(data?: NotificationData): NotificationData | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const result: NotificationData = {};
  for (const [key, value] of Object.entries(data)) {
    if (!key || !isScalar(value)) continue;
    result[truncate(key, 256)] = typeof value === 'string' ? truncate(value, 4096) : value;
  }
  while (Object.keys(result).length > 0 && byteLength(JSON.stringify(result)) > DATA_MAX_BYTES) {
    const keys = Object.keys(result);
    delete result[keys[keys.length - 1]];
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function normalizeActions(actions?: NotificationAction[]): NotificationAction[] | undefined {
  if (!Array.isArray(actions)) return undefined;
  const result: NotificationAction[] = [];
  for (const action of actions) {
    if (!action || typeof action !== 'object') continue;
    if (typeof action.id !== 'string' || !action.id.trim()) continue;
    if (typeof action.title !== 'string' || !action.title.trim()) continue;
    result.push({
      id: truncate(action.id.trim(), 128),
      title: truncate(action.title.trim(), 140),
      ...(action.icon ? { icon: truncate(action.icon, 256) } : {}),
      ...(action.destructive === true ? { destructive: true } : {}),
      ...(action.requiresUnlock === true ? { requiresUnlock: true } : {}),
    });
    if (result.length >= MAX_ACTIONS) break;
  }
  return result.length > 0 ? result : undefined;
}

/** Validates and clamps the fields that native notification APIs are strict about. */
export function normalizePayload(payload: NotificationPayload): NotificationPayload {
  if (!payload || typeof payload !== 'object') throw new Error('payload is required');
  if (typeof payload.id !== 'string' || !payload.id.trim()) throw new Error('payload.id is required');
  if (typeof payload.title !== 'string' || !payload.title.trim()) throw new Error('payload.title is required');
  if (typeof payload.body !== 'string' || !payload.body.trim()) throw new Error('payload.body is required');

  const normalized: NotificationPayload = {
    id: truncate(payload.id.trim(), 256),
    title: truncate(payload.title.trim(), TITLE_MAX_LENGTH),
    body: truncate(payload.body.trim(), BODY_MAX_LENGTH),
  };
  const optionalString = (
    key: 'channelId' | 'category' | 'icon' | 'image' | 'group' | 'accountId' | 'correlationId',
    max: number,
  ): void => {
    const value = payload[key];
    if (typeof value === 'string' && value.trim()) normalized[key] = truncate(value.trim(), max);
  };
  optionalString('channelId', 256);
  optionalString('category', 256);
  optionalString('icon', 512);
  optionalString('image', 2048);
  optionalString('group', 256);
  optionalString('accountId', 256);
  optionalString('correlationId', 256);

  if (payload.priority && PRIORITIES.has(payload.priority)) normalized.priority = payload.priority;
  if (payload.visibility && VISIBILITIES.has(payload.visibility)) normalized.visibility = payload.visibility;
  const data = normalizeData(payload.data);
  if (data) normalized.data = data;
  const actions = normalizeActions(payload.actions);
  if (actions) normalized.actions = actions;
  if (typeof payload.autoCancel === 'boolean') normalized.autoCancel = payload.autoCancel;
  if (typeof payload.ongoing === 'boolean') normalized.ongoing = payload.ongoing;
  return normalized;
}

export function normalizeChannel(channel: NotificationChannel): NotificationChannel {
  if (!channel || typeof channel !== 'object') throw new Error('channel is required');
  if (typeof channel.id !== 'string' || !channel.id.trim()) throw new Error('channel.id is required');
  if (typeof channel.name !== 'string' || !channel.name.trim()) throw new Error('channel.name is required');
  const importance = Math.min(5, Math.max(1, Math.trunc(Number(channel.importance) || 3)));
  const normalized: NotificationChannel = {
    id: truncate(channel.id.trim(), 256),
    name: truncate(channel.name.trim(), 140),
    importance: importance as NotificationChannel['importance'],
  };
  if (typeof channel.description === 'string' && channel.description.trim()) {
    normalized.description = truncate(channel.description.trim(), 300);
  }
  if (typeof channel.sound === 'string' && channel.sound.trim()) normalized.sound = truncate(channel.sound.trim(), 1024);
  if (typeof channel.vibration === 'boolean') normalized.vibration = channel.vibration;
  if (typeof channel.badge === 'boolean') normalized.badge = channel.badge;
  return normalized;
}

export interface ResolvedSchedule {
  scheduledAt: string;
  exact: boolean;
  repeat: 'none' | 'daily' | 'weekly';
  allowWhileIdle: boolean;
  reschedule: boolean;
}

/** Resolves a schedule; the caller still decides whether exact delivery is possible. */
export function resolveSchedule(options: ScheduleOptions, now: Date = new Date()): ResolvedSchedule {
  if (!options || typeof options !== 'object') throw new Error('schedule is required');
  let when: Date;
  if (typeof options.at === 'string' && options.at.trim()) {
    when = new Date(options.at);
    if (Number.isNaN(when.getTime())) throw new Error('schedule.at must be an ISO date string');
  } else if (typeof options.inSeconds === 'number' && Number.isFinite(options.inSeconds) && options.inSeconds >= 0) {
    when = new Date(now.getTime() + options.inSeconds * 1000);
  } else {
    throw new Error('schedule.at or schedule.inSeconds is required');
  }
  const repeat = options.repeat && REPEATS.has(options.repeat) ? options.repeat : 'none';
  return {
    scheduledAt: when.toISOString(),
    exact: options.exact === true,
    repeat,
    allowWhileIdle: options.allowWhileIdle === true,
    reschedule: options.reschedule !== false,
  };
}

/** Next occurrence strictly after `now`; used by repeating and reboot re-arming. */
export function nextOccurrence(scheduledAt: string, repeat: 'none' | 'daily' | 'weekly', now: Date = new Date()): string | null {
  if (repeat === 'none') return null;
  const base = new Date(scheduledAt);
  if (Number.isNaN(base.getTime())) return null;
  const step = repeat === 'daily' ? 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000;
  let time = base.getTime();
  const after = now.getTime();
  if (time <= after) {
    const jumps = Math.floor((after - time) / step) + 1;
    time += jumps * step;
  }
  return new Date(time).toISOString();
}

/** Dedupe identity: type + notification + action + timestamp truncated to one second. */
export function eventKey(event: NotificationEvent): string {
  const parsed = Date.parse(event.timestamp);
  const second = Number.isNaN(parsed) ? 0 : Math.floor(parsed / 1000);
  return `${event.type}|${event.notificationId}|${event.actionId ?? ''}|${second}`;
}

export function dedupeEvents(events: NotificationEvent[]): NotificationEvent[] {
  const seen = new Set<string>();
  const result: NotificationEvent[] = [];
  for (const event of events) {
    const key = eventKey(event);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(event);
  }
  return result;
}

/** Appends an event to the persistent buffer, dropping duplicates and the oldest entries. */
export function bufferEvent(
  events: NotificationEvent[],
  event: NotificationEvent,
  limit = EVENT_BUFFER_LIMIT,
): NotificationEvent[] {
  const deduped = dedupeEvents([...events, event]);
  return deduped.length > limit ? deduped.slice(deduped.length - limit) : deduped;
}

export function historyKey(entry: HistoryEntry): string {
  const parsed = Date.parse(entry.at);
  const second = Number.isNaN(parsed) ? 0 : Math.floor(parsed / 1000);
  return `${entry.type}|${entry.id}|${entry.actionId ?? ''}|${second}`;
}

export function dedupeHistory(entries: HistoryEntry[]): HistoryEntry[] {
  const seen = new Set<string>();
  const result: HistoryEntry[] = [];
  for (const entry of entries) {
    const key = historyKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
  }
  return result;
}

function withinAge(entry: HistoryEntry, now: Date): boolean {
  const parsed = Date.parse(entry.at);
  return !Number.isNaN(parsed) && now.getTime() - parsed <= HISTORY_MAX_AGE_MS && parsed <= now.getTime() + 60_000;
}

/** Keeps the newest `limit` entries, at most 30 days old, oldest first. */
export function applyHistoryRetention(
  entries: HistoryEntry[],
  options: { limit?: number; now?: Date } = {},
): HistoryEntry[] {
  const now = options.now ?? new Date();
  const limit = Math.max(0, Math.min(options.limit ?? HISTORY_LIMIT, HISTORY_LIMIT));
  const fresh = dedupeHistory(entries.filter((entry) => withinAge(entry, now)));
  return fresh.slice(-limit);
}

export function appendHistory(
  entries: HistoryEntry[],
  entry: HistoryEntry,
  options: { limit?: number; now?: Date } = {},
): HistoryEntry[] {
  return applyHistoryRetention([...entries, entry], options);
}

export function filterHistory(entries: HistoryEntry[], options: HistoryOptions = {}): HistoryEntry[] {
  const accountId = typeof options.accountId === 'string' && options.accountId ? options.accountId : undefined;
  const sinceMs = options.since ? Date.parse(options.since) : Number.NaN;
  const filtered = entries.filter((entry) => {
    if (accountId && entry.accountId !== accountId) return false;
    if (!Number.isNaN(sinceMs) && Date.parse(entry.at) < sinceMs) return false;
    return true;
  });
  const limit = Math.max(0, Math.min(options.limit ?? HISTORY_LIMIT, HISTORY_LIMIT));
  return filtered.slice(-limit).reverse();
}

export function clearHistoryEntries(entries: HistoryEntry[], options: ClearHistoryOptions = {}): HistoryEntry[] {
  const accountId = typeof options.accountId === 'string' && options.accountId ? options.accountId : undefined;
  const beforeMs = options.before ? Date.parse(options.before) : Number.NaN;
  return entries.filter((entry) => {
    if (accountId && entry.accountId !== accountId) return true;
    if (!Number.isNaN(beforeMs) && Date.parse(entry.at) < beforeMs) return true;
    return false;
  });
}

export function historyFromEvent(event: NotificationEvent): HistoryEntry {
  const entry: HistoryEntry = { id: event.notificationId, type: event.type, at: event.timestamp };
  if (event.payload?.channelId) entry.channelId = event.payload.channelId;
  if (event.payload?.category) entry.category = event.payload.category;
  if (event.actionId) entry.actionId = event.actionId;
  if (event.payload?.accountId) entry.accountId = event.payload.accountId;
  return entry;
}

export function historyFromShown(payload: NotificationPayload, at: string): HistoryEntry {
  const entry: HistoryEntry = { id: payload.id, type: 'shown', at };
  if (payload.channelId) entry.channelId = payload.channelId;
  if (payload.category) entry.category = payload.category;
  if (payload.accountId) entry.accountId = payload.accountId;
  return entry;
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
}
