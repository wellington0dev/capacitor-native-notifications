# Example app (placeholder)

This directory is intentionally documentation-only: no Angular/React host app is generated here, and
nothing in this plugin imports an example app.

To exercise the plugin in an existing Capacitor 8 host:

1. `npm install ../capacitor-native-notifications` from the host app.
2. `npx cap sync android`.
3. Add a button that calls `NativeNotifications.requestPermissions()` from a real user gesture.
4. Add buttons for `createChannel`, `show`, `schedule({ inSeconds: 30, exact: true })`, `getPending`,
   `getHistory` and `getPendingEvents`.
5. Register listeners for all five event types and log the received events; background the app, show a
   notification, return, and confirm that buffered events drain once.
6. Verify Android behavior with `./gradlew :capacitor-native-notifications:assembleDebug` in the host app.

A minimal TypeScript sketch:

```ts
import { NativeNotifications } from 'capacitor-native-notifications';

await NativeNotifications.addListener('notificationOpened', e => console.log('opened', e));
await NativeNotifications.createChannel({ id: 'demo', name: 'Demo', importance: 4 });
await NativeNotifications.show({
  id: `demo-${Date.now()}`, title: 'Hello', body: 'From the example host', channelId: 'demo',
});
```

Keep example payloads free of credentials; notification data is not a secure channel.
