# Android

## Toolchain

The Kotlin module targets the same toolchain family as Capacitor 8 plugins:

- AGP `8.13.0`, Gradle `8.14`, Kotlin `2.2.20` (`org.jetbrains.kotlin.android`), JVM target `21`.
- `compileSdk`/`targetSdk` default to 36, `minSdk` 24. Host apps can override via
  `compileSdkVersion`, `targetSdkVersion`, `minSdkVersion`, `kotlinVersion`, `androidxCoreVersion`.

Android compilation was **not run** while creating this repository (no JDK/SDK available here).
Verify inside a host app with `./gradlew :capacitor-native-notifications:assembleDebug`.

## Gradle wiring

`android/build.gradle` uses `implementation project(':capacitor-android')` by default, matching local
Capacitor plugin consumption. If you consume published artifacts instead, use:

```bash
./gradlew ... -PusePublishedCapacitorCore
```

which switches to `implementation "com.capacitorjs:core:$capacitorVersion"` (default `8.6.2`).

`androidx.core:core-ktx` supplies `NotificationCompat`, `NotificationManagerCompat` and `ContextCompat`.

## Permissions and manifest

Declared by the plugin:

- `POST_NOTIFICATIONS` (API 33+) — requested **only** from `requestPermissions()`.
- `SCHEDULE_EXACT_ALARM` — declared for `exact: true` schedules; never requested on app open.
- `RECEIVE_BOOT_COMPLETED`, `VIBRATE`, `INTERNET` (only used to download an https `image`).

Receivers:

- `ScheduleReceiver`, `ActionReceiver`, `DismissReceiver` — `exported=false`, explicit intents only.
- `PermissionReceiver` — listens for notification policy changes (API 30+).
- `BootReceiver` — `BOOT_COMPLETED`, `LOCKED_BOOT_COMPLETED`, `MY_PACKAGE_REPLACED`.
- `NotificationOpenActivity` — translucent trampoline that records `notificationOpened` and launches
  the app's own launcher intent. It never executes a URL from the notification.

All incoming intents must use package-scoped actions (`<package>.cnn.*`) and carry
`cnn.notification_id`. Action extras also carry `cnn.action_id` and optional `cnn.account_id`.
Actions with `requiresUnlock: true` are ignored while the keyguard is locked.

## Runtime behavior

- `show()` checks `areNotificationsEnabled()`, channel importance and (API 33+) permission. It builds
  with `NotificationCompat`, uses `BigPictureStyle` for https images, `InboxStyle` when `group` is set,
  otherwise `BigTextStyle`. Pending intents are immutable with stable request codes.
- `schedule()` uses `setExactAndAllowWhileIdle`/`setExact` only when `canScheduleExactAlarms()` allows it,
  otherwise `setAndAllowWhileIdle`/`set` and reports `exact: false`.
- State lives in SharedPreferences `cnn_state` as JSON arrays. See
  [`NotificationState.kt`](../android/src/main/java/com/capacitornotifications/NotificationState.kt).

## Verification checklist (in a host app)

1. `npx cap sync android`
2. `./gradlew :capacitor-native-notifications:assembleDebug`
3. Install, tap a button that calls `requestPermissions()` (not app start), verify the system dialog.
4. Show a notification, reopen the app, check that `notificationOpened` was delivered or buffered.
5. Schedule 2 minutes ahead, reboot, verify `getPending()` and re-arming.
6. Turn notifications off in system settings, verify `show()` reports `delivered: false`.
