# Events and history

## Event types

`notificationReceived`, `notificationOpened`, `notificationActionPerformed`, `notificationDismissed`,
`permissionChanged`.

Every event has `type`, `notificationId`, `timestamp` and optional `actionId`, `payload`, `permissions`
and `pending`. `pending: true` means the event was buffered because no JS listener was registered.

## Buffer

Native receivers can fire while the WebView is gone. Events are therefore written to SharedPreferences
(`cnn_state` → `events`) or web localStorage (`cnn:events`) when there is no live listener.

- Dedupe key: `(type, notificationId, actionId, timestamp truncated to 1 second)`.
- Limit: newest 200 events; older duplicates and entries are dropped.
- On the first `addListener(type, cb)` for a given type, matching buffered events are delivered once and
  removed from the buffer. `getPendingEvents()` and `clearPendingEvents()` expose the same buffer.

## History

- `shown` entries are recorded only when a notification was actually posted.
- Event entries are recorded when the event is emitted (live or buffered).
- Retention: newest 200 entries and at most 30 days old.
- `getHistory({ accountId, since, limit })` filters and returns newest first.
- `clearHistory({ accountId, before })` removes only matching entries; with no filters it clears all.
- History stores IDs/time/channel/category/action/account — never notification `data`, tokens or secrets.

## Delivered vs history

`getDelivered()` is a separate in-memory list filled when a notification is posted in the current
process. It is cleared on process death and never reconstructed from history. This prevents a restart
from claiming that old notifications were just delivered.

## Permission changes

`permissionChanged` is emitted when `requestPermissions()` changes the state, when the user returns from
`openNotificationSettings()`, and when a notification-policy broadcast arrives (Android). Check
`event.permissions` for the current snapshot instead of assuming the request succeeded.
