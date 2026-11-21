# Scheduling

## Options

```ts
interface ScheduleOptions {
  at?: string;              // ISO 8601 (UTC from JS toISOString())
  inSeconds?: number;       // used when at is absent
  exact?: boolean;          // request exact delivery (Android needs special permission)
  allowWhileIdle?: boolean; // allow delivery in Doze / low-power idle
  repeat?: 'none' | 'daily' | 'weekly';
  reschedule?: boolean;     // restore the alarm after reboot (default true)
}
```

Exactly one of `at` or `inSeconds` is required. Persistent entries keep the normalized payload, the
computed `scheduledAt`, the effective `exact` flag, `repeat`, `createdAt` and `status: 'pending'`.

## Exact alarms

Android 12+ (API 31+) requires `SCHEDULE_EXACT_ALARM` to use `setExact*` APIs. This plugin:

1. declares the permission in the manifest,
2. checks `AlarmManager.canScheduleExactAlarms()` at scheduling time,
3. downgrades to `setAndAllowWhileIdle()` or `set()` when it is not granted,
4. returns the **effective** `exact` value so the UI can avoid promising precision.

`requestPermissions()` never opens exact-alarm settings and never asks for this permission on first
launch. The host app should explain exact timing in context and, if needed, direct the user to system
settings itself.

## Repeating and reboot

- After a scheduled notification is shown, `daily`/`weekly` entries advance to the next occurrence
  strictly after the current time and are re-armed.
- `BootReceiver` re-arms persisted entries on `BOOT_COMPLETED` and `MY_PACKAGE_REPLACED` when
  `reschedule !== false`.
- `LOCKED_BOOT_COMPLETED` is intentionally ignored: the credential-protected SharedPreferences file is
  not readable before first unlock. Alarms are restored after unlock.
- `repeat: 'none'` entries are removed after they fire.

## Web

Web scheduling persists the entry and arms a timer for the current tab. It always returns
`exact: false`. If the tab is closed, the timer does not exist; a later tab restart rehydrates pending
entries but does not replay alarms whose time already passed. Do not rely on web scheduling for
time-critical behavior.

## No punctuality guarantee

Even with exact alarms granted, Doze, vendor battery managers, device reboot, app standby buckets and
system resource pressure can delay or drop delivery. `scheduledAt` is a request, not a guarantee.
