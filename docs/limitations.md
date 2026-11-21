# Limitations

## Platform surface

- Android and web only. No iOS implementation is included.
- This plugin does not implement remote/push transports. `RemoteMessage` and `RemoteTransport` are
  contract types only, and remote data must never be treated as authentication.
- No build of the Android module was executed in this environment (no JDK/SDK). Kotlin sources are
  provided with a compatible Gradle/Kotlin configuration but require host-app verification.

## Delivery

- Android: exact alarms depend on `canScheduleExactAlarms()`; Doze, vendor battery optimizers and
  reboots can delay or drop delivery. The returned `exact` flag is the effective one.
- Web: delivery requires the browser Notification API and permission; scheduling requires an open tab
  and is never exact. Past-due alarms are not replayed on tab restart.
- `notificationDismissed` depends on `deleteIntent` support and may not fire for all system interactions
  (for example app data clear or user swiping in some launchers).
- Notifications with `ongoing: true` disable auto-cancel.

## Android specifics

- Channel importance cannot be changed after a system channel is created; delete/recreate the channel
  id if the importance must change.
- `image` is fetched only from `https://` URLs, with a 5 s timeout; a failure falls back to the text
  style. Other URL schemes are ignored.
- `requiresUnlock: true` actions are dropped while the keyguard is locked.
- `LOCKED_BOOT_COMPLETED` cannot restore alarms from credential-protected storage; they are restored on
  normal boot/unlock.
- Starting an activity from a broadcast action can be blocked by Android background-start restrictions;
  the event is still recorded. The open event uses a transparent activity trampoline.

## State

- SharedPreferences JSON is intentionally simple. It is suitable for hundreds of entries, not for large
  datasets; history/event buffers are capped at 200 entries.
- `recent` payloads are stored per notification id (max 50) to reconstruct open/action events after a
  cold start. Do not put secrets in notification payloads.
- Persistence is local to the app; there is no sync, backup or encryption layer in this version.

## Legal

- `license: UNLICENSED` with a TODO in the README. Choose a license before distributing or publishing.
