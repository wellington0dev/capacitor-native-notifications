import { registerPlugin } from '@capacitor/core';
import type { NotificationsPlugin } from './definitions.js';

/**
 * Registered name must stay in sync with @CapacitorPlugin(name = ...) on
 * Android and with the native bridge used by the host application.
 */
const NativeNotifications = registerPlugin<NotificationsPlugin>('CapacitorNativeNotifications', {
  web: () => import('./web.js').then((m) => new m.CapacitorNativeNotificationsWeb()),
});

export * from './definitions.js';
export { NativeNotifications };
