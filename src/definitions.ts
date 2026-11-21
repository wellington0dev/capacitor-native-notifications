/**
 * Public contract of the capacitor-native-notifications plugin.
 *
 * These types are consumed verbatim by the host application. Do not rename,
 * narrow or make any member optional without updating the host integration.
 */

export type PermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported';

export type ExactAlarmState = 'granted' | 'denied' | 'unsupported' | 'not_required';

export interface PermissionStatus {
  notifications: PermissionState;
  exactAlarms: ExactAlarmState;
  canUseFullScreenIntent?: boolean;
}

export interface NotificationChannel {
  id: string;
  name: string;
  description?: string;
  importance: 1 | 2 | 3 | 4 | 5;
  sound?: string;
  vibration?: boolean;
  badge?: boolean;
}

export type NotificationPriority = 'min' | 'low' | 'default' | 'high' | 'max';

export interface NotificationAction {
  id: string;
  title: string;
  icon?: string;
  destructive?: boolean;
  requiresUnlock?: boolean;
}

export interface NotificationData {
  [key: string]: string | number | boolean | null;
}

export interface NotificationPayload {
  id: string;
  title: string;
  body: string;
  channelId?: string;
  category?: string;
  priority?: NotificationPriority;
  icon?: string;
  image?: string;
  group?: string;
  visibility?: 'private' | 'public' | 'secret';
  data?: NotificationData;
  actions?: NotificationAction[];
  autoCancel?: boolean;
  ongoing?: boolean;
  accountId?: string;
  correlationId?: string;
}

export interface ScheduleOptions {
  at?: string;
  inSeconds?: number;
  exact?: boolean;
  allowWhileIdle?: boolean;
  repeat?: 'none' | 'daily' | 'weekly';
  reschedule?: boolean;
}

export interface ScheduledNotification {
  id: string;
  payload: NotificationPayload;
  scheduledAt: string;
  exact: boolean;
  repeat: 'none' | 'daily' | 'weekly';
  createdAt: string;
  status: 'pending';
}

export type NotificationEventType =
  | 'notificationReceived'
  | 'notificationOpened'
  | 'notificationActionPerformed'
  | 'notificationDismissed'
  | 'permissionChanged';

export interface NotificationEvent {
  type: NotificationEventType;
  notificationId: string;
  actionId?: string;
  payload?: NotificationPayload;
  permissions?: PermissionStatus;
  timestamp: string;
  /** True when the event was buffered because no JS listener was registered. */
  pending?: boolean;
}

export interface DeliveredNotification {
  id: string;
  shownAt: string;
  channelId?: string;
  category?: string;
}

export interface HistoryEntry {
  id: string;
  type: NotificationEventType | 'shown';
  at: string;
  channelId?: string;
  category?: string;
  actionId?: string;
  accountId?: string;
}

export interface HistoryOptions {
  limit?: number;
  accountId?: string;
  since?: string;
}

export interface ClearHistoryOptions {
  accountId?: string;
  before?: string;
}

export interface RemoteMessage {
  id: string;
  title: string;
  body: string;
  data?: NotificationData;
  channelId?: string;
  transport: string;
  receivedAt: string;
}

export interface RemoteTransport {
  readonly id: string;
  register(): Promise<{ token?: string; transportId: string }>;
  unregister(): Promise<void>;
}

export interface NotificationsPlugin {
  checkPermissions(): Promise<PermissionStatus>;
  requestPermissions(): Promise<PermissionStatus>;
  openNotificationSettings(): Promise<void>;
  createChannel(channel: NotificationChannel): Promise<{ id: string }>;
  listChannels(): Promise<{ channels: NotificationChannel[] }>;
  deleteChannel(options: { id: string }): Promise<{ removed: boolean }>;
  show(payload: NotificationPayload): Promise<{ id: string; delivered: boolean }>;
  schedule(options: { payload: NotificationPayload; schedule: ScheduleOptions }): Promise<{ id: string; scheduledAt: string; exact: boolean }>;
  cancel(options: { id: string }): Promise<{ removed: boolean }>;
  cancelAll(options?: { accountId?: string }): Promise<{ removed: number }>;
  getPending(options?: { accountId?: string }): Promise<{ notifications: ScheduledNotification[] }>;
  getDelivered(options?: { limit?: number }): Promise<{ notifications: DeliveredNotification[] }>;
  getHistory(options?: HistoryOptions): Promise<{ entries: HistoryEntry[] }>;
  clearHistory(options?: ClearHistoryOptions): Promise<{ removed: number }>;
  getPendingEvents(): Promise<{ events: NotificationEvent[] }>;
  clearPendingEvents(): Promise<{ removed: number }>;
  addListener(
    eventName: NotificationEventType,
    listenerFunc: (event: NotificationEvent) => void,
  ): Promise<{ remove: () => Promise<void> }>;
  removeAllListeners(): Promise<void>;
}
