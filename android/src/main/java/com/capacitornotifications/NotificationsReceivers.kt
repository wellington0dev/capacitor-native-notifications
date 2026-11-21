package com.capacitornotifications

import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import org.json.JSONObject

class ScheduleReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!IntentGuard.isValid(context, intent, "SCHEDULE")) return
        val id = intent.getStringExtra(EXTRA_NOTIFICATION_ID) ?: return
        val state = NotificationState(context)
        val schedule = state.listSchedules().firstOrNull { it.optString("id") == id } ?: return
        val payload = schedule.optJSONObject("payload") ?: return
        NotificationsPresenter.show(context, payload) { delivered ->
            if (!delivered) return@show
            val repeat = NotificationsPayload.repeat(schedule.optString("repeat"))
            val next = NotificationsPayload.nextOccurrence(schedule.optString("scheduledAt"), repeat)
            if (next == null) {
                NotificationsScheduler.cancel(context, id)
                state.removeSchedule(id)
            } else {
                val updated = JSONObject(schedule.toString()).put("scheduledAt", next)
                state.saveSchedule(updated)
                if (updated.optBoolean("reschedule", true)) NotificationsScheduler.arm(context, updated)
            }
        }
    }
}

class ActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!IntentGuard.isValid(context, intent, "ACTION")) return
        val id = intent.getStringExtra(EXTRA_NOTIFICATION_ID) ?: return
        val actionId = intent.getStringExtra(EXTRA_ACTION_ID)?.takeIf { it.isNotBlank() } ?: return
        if (intent.getBooleanExtra(EXTRA_REQUIRES_UNLOCK, false)) {
            val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
            if (keyguard.isKeyguardLocked) return // user must unlock; no silent privileged action
        }
        val event = JSONObject()
            .put("type", "notificationActionPerformed")
            .put("notificationId", id)
            .put("actionId", actionId)
            .put("timestamp", CnnTime.iso())
        NotificationState(context).recent(id)?.let { event.put("payload", it) }
        NotificationsCoordinator.emit(context, event)
        launchApp(context)
    }
}

class DismissReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!IntentGuard.isValid(context, intent, "DISMISS")) return
        val id = intent.getStringExtra(EXTRA_NOTIFICATION_ID) ?: return
        val event = JSONObject()
            .put("type", "notificationDismissed")
            .put("notificationId", id)
            .put("timestamp", CnnTime.iso())
        NotificationState(context).recent(id)?.let { event.put("payload", it) }
        NotificationsCoordinator.emit(context, event)
    }
}

class PermissionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        val policyActions = setOf(
            "android.app.action.NOTIFICATION_POLICY_CHANGED",
            "android.app.action.NOTIFICATION_POLICY_ACCESS_GRANTED_CHANGED",
            NotificationManager.ACTION_NOTIFICATION_POLICY_CHANGED,
        )
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || action !in policyActions) return
        NotificationsCoordinator.emitPermissionChanged(context)
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // Credential-protected SharedPreferences cannot be read before first unlock.
        if (intent.action == Intent.ACTION_LOCKED_BOOT_COMPLETED) return
        if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED ||
            intent.action == Intent.ACTION_BOOT_COMPLETED
        ) {
            NotificationsCoordinator.rescheduleAll(context)
        }
    }
}

/** Explicit-intent trampoline; never reads a deep link from the notification. */
class NotificationOpenActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val received = intent
        if (IntentGuard.isValid(this, received, "OPEN")) {
            val id = received.getStringExtra(EXTRA_NOTIFICATION_ID)!!
            val event = JSONObject()
                .put("type", "notificationOpened")
                .put("notificationId", id)
                .put("timestamp", CnnTime.iso())
            NotificationState(this).recent(id)?.let { event.put("payload", it) }
            NotificationsCoordinator.emit(this, event)
        }
        launchApp(this)
        finish()
    }
}

private fun launchApp(context: Context) {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    try {
        context.startActivity(launch)
    } catch (_: Exception) {
        // Background start restrictions may apply; the event was still recorded.
    }
}
