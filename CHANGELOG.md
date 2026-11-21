# Changelog

## 0.1.0 (2026-11-21)

Initial internal release. No package was published and no remote repository was created.

- Added Capacitor 8 plugin registration (`CapacitorNativeNotifications`) and the exact public TypeScript contract expected by host apps.
- Added SSR-safe `WebPlugin` implementation with localStorage persistence, permission mapping, channels, `show`, best-effort scheduling, history, delivered tracking and event buffering.
- Added pure state helpers for payload normalization, event dedupe (type/id/action/1s), 200-entry event buffer, 200-entry / 30-day history retention.
- Added Android Kotlin implementation: channels, `NotificationCompat` display, broadcast actions, boot re-arming, `AlarmManager` scheduling with exact-alarm fallback, SharedPreferences state, event buffer and history.
- Added `node:test` unit tests (16 tests) and documentation set.
- License intentionally unresolved (`UNLICENSED`); native Android build not run in this environment.
