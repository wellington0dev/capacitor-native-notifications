# API

The TypeScript contract lives in [`src/definitions.ts`](../src/definitions.ts) and is re-exported from
`src/index.ts`. Names and shapes must stay identical for host integrations.

## Permissions

| Method | Result | Notes |
| --- | --- | --- |
| `checkPermissions()` | `PermissionStatus` | `notifications`: `granted`/`denied`/`prompt`/`unsupported`. `exactAlarms`: `granted`/`denied`/`unsupported`/`not_required`. On web `exactAlarms` is always `unsupported`. |
| `requestPermissions()` | `PermissionStatus` | On Android 13+ asks only `POST_NOTIFICATIONS`. Never asks for exact alarms or full-screen-intent permission. Emits `permissionChanged` if the value changed. |
| `openNotificationSettings()` | `void` | Opens system notification settings on Android; throws `unimplemented` on web. Emits `permissionChanged` when the user returns. |

## Channels

| Method | Result | Notes |
| --- | --- | --- |
| `createChannel(channel)` | `{ id }` | Importance is clamped to 1..5. Android cannot lower/raise an existing system channel's importance; only metadata such as name/description can be re-stored. |
| `listChannels()` | `{ channels }` | All locally stored channels. |
| `deleteChannel({ id })` | `{ removed }` | Removes from state and deletes the system channel (Android O+). |

## Display

`show(payload)` returns `{ id, delivered }`. `delivered: true` means the notification construction/posting
succeeded; it is never inferred from history. Limits: title 140 chars, body 2000 chars, data serialized
≤ 8 KB, max 8 actions. Required fields: `id`, `title`, `body`.

A successful show records a `shown` history entry and emits `notificationReceived`. On web, if the
browser blocks the constructor, the method returns `delivered: false` and records nothing.

## Scheduling

`schedule({ payload, schedule })` returns `{ id, scheduledAt, exact }`. `exact` is the flag actually used,
not the requested one. See [scheduling.md](scheduling.md).

`cancel({ id })`, `cancelAll({ accountId? })` and `getPending({ accountId? })` operate on persisted pending
entries with `status: 'pending'`. Scheduling the same `id` twice replaces the previous entry.

## Events

`addListener(eventName, cb)` returns a handle with `remove()`. It drains buffered events for that event
type once. `getPendingEvents()` / `clearPendingEvents()` inspect the buffer directly.
See [events.md](events.md).

## History and delivered

- `getHistory({ limit?, accountId?, since? })` returns newest-first entries (max 200, 30 days).
- `clearHistory({ accountId?, before? })` removes entries matching the filters (all entries if no filters).
- `getDelivered({ limit? })` returns in-memory entries since process boot, **not** a replay of history.
- `history` entries never include notification `data` or credentials — only IDs, type, time, channel,
  category, action and account ID.

## Remote transport types

`RemoteMessage` and `RemoteTransport` are contract-only types for a future transport layer. This plugin
does not implement push delivery, does not register remote tokens, and does not treat notification data
as authentication.
