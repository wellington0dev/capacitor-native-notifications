# capacitor-native-notifications

Reusable Capacitor 8 plugin for native notifications on Android, with a safe web implementation.
It has **no dependency on, or import from, any Helena project** — it is a standalone local repository.

> **Status: 0.1.0 (private, MIT prepared locally).** The source repository is
> `https://github.com/wellington0dev/capacitor-native-notifications.git` and is
> currently private. An MIT LICENSE and package metadata have been prepared in
> the local working tree, pending rights confirmation, commit/publication, and a
> repository-visibility decision. No npm package has been published.

## What it provides

- Permission inspection and request (Android 13 `POST_NOTIFICATIONS` only on `requestPermissions()`).
- Notification channels (create/list/delete) and rich `show()` with `NotificationCompat`.
- Local scheduling via `AlarmManager`, persisted in SharedPreferences, with exact-alarm fallback.
- Persistent event buffer (200 events, dedupe by type/id/action/1s) that drains when a JS listener attaches.
- History (200 entries / 30 days), `getDelivered()` (in-memory since boot), and `clearHistory()` filters.
- Web implementation built on `WebPlugin`, SSR-safe, with localStorage persistence and best-effort timers.

## Install (host app)

```bash
npm install ../capacitor-native-notifications
npx cap sync android
```

Android: add the module to the app's `settings.gradle`/`build.gradle` if it is consumed as a local project,
and review [docs/android.md](docs/android.md) for Gradle/Kotlin versions and permissions.

## Usage

```ts
import { NativeNotifications } from 'capacitor-native-notifications';

const permissions = await NativeNotifications.checkPermissions();
if (permissions.notifications === 'prompt') {
  await NativeNotifications.requestPermissions(); // ask only from a real user action
}

await NativeNotifications.addListener('notificationOpened', event => {
  // Navigate using YOUR OWN routing; notification data is never an auth token.
  console.log(event.notificationId, event.payload?.data?.route);
});

// Events raised before the listener existed are delivered once on registration.
const buffered = await NativeNotifications.getPendingEvents();

await NativeNotifications.createChannel({
  id: 'reminders', name: 'Reminders', description: 'Task reminders', importance: 4,
});

await NativeNotifications.show({
  id: 'task-42', title: 'Standup in 5 minutes', body: 'Room A',
  channelId: 'reminders', category: 'reminder', accountId: 'acc-1',
  data: { route: '/tasks/42' },
});

const scheduled = await NativeNotifications.schedule({
  payload: { id: 'task-42', title: 'Standup', body: 'Room A', channelId: 'reminders' },
  schedule: { inSeconds: 300, exact: true, allowWhileIdle: true, repeat: 'none', reschedule: true },
});
// scheduled.exact is the flag ACTUALLY used (false when exact alarms were not granted).
```

Full contract: [docs/api.md](docs/api.md). Platform details: [docs/android.md](docs/android.md),
[docs/scheduling.md](docs/scheduling.md), [docs/events.md](docs/events.md), [docs/limitations.md](docs/limitations.md).

## Repository layout

```
src/definitions.ts         Public TypeScript contract (must match the host integration)
src/index.ts               registerPlugin('CapacitorNativeNotifications', { web })
src/web.ts                 WebPlugin implementation (SSR-safe)
src/state.ts               Pure dedupe/retention/normalization helpers
tests/*.test.mjs           node:test unit tests against compiled dist/
android/                   Kotlin plugin, manifest and Gradle module
docs/                      API and platform notes
example-app/README.md      How to wire a minimal example host
```

## Development

```bash
npm install                 # no --force, no --legacy-peer-deps
npm run build               # tsc -p tsconfig.json -> dist/
npm run typecheck
npm test                    # node --test tests/*.test.mjs
npm run clean
```

Android compilation is intentionally **not** attempted here (no JDK/SDK in this environment).
See [docs/android.md](docs/android.md) for the toolchain and verification steps to run in a host app.

## Design decisions

- **Persistence:** SharedPreferences JSON (`cnn_state`) with keys `channels`, `schedules`, `events`,
  `history`, `recent`. No Room, no database migrations; entries are deduplicated and retention-capped
  in one synchronized write path. Never stores credentials or auth tokens.
- **Delivery truth:** `getDelivered()` is in-memory since process boot. It is never reconstructed from
  history, so it cannot claim a notification was shown when it was not.
- **Security:** pending intents are immutable, request codes are stable, broadcasts use a package-scoped
  action plus explicit IDs, and no deep link from a notification is executed.
- **License:** TODO — currently `UNLICENSED`.
