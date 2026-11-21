package com.capacitornotifications

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONObject

internal const val EXTRA_NOTIFICATION_ID = "cnn.notification_id"
internal const val EXTRA_ACCOUNT_ID = "cnn.account_id"
internal const val EXTRA_ACTION_ID = "cnn.action_id"
internal const val EXTRA_REQUIRES_UNLOCK = "cnn.requires_unlock"

internal object IntentActions {
    fun schedule(context: Context) = "${context.packageName}.cnn.SCHEDULE"
    fun open(context: Context) = "${context.packageName}.cnn.OPEN"
    fun action(context: Context) = "${context.packageName}.cnn.ACTION"
    fun dismiss(context: Context) = "${context.packageName}.cnn.DISMISS"
}

internal object IntentGuard {
    /** Rejects foreign broadcasts and malformed extras before any plugin state is touched. */
    fun isValid(context: Context, intent: Intent?, suffix: String): Boolean {
        if (intent?.action == null) return false
        val expected = when (suffix) {
            "SCHEDULE" -> IntentActions.schedule(context)
            "OPEN" -> IntentActions.open(context)
            "ACTION" -> IntentActions.action(context)
            "DISMISS" -> IntentActions.dismiss(context)
            else -> return false
        }
        if (intent.action != expected) return false
        val id = intent.getStringExtra(EXTRA_NOTIFICATION_ID)
        if (id.isNullOrBlank()) return false
        // No deep link is ever read from an intent; extras are opaque identifiers only.
        return true
    }
}

internal object NotificationsScheduler {
    private fun requestCode(id: String): Int = (id.hashCode() xor 0x4e4e31) and 0x7fffffff

    private fun baseIntent(context: Context, target: Class<*>, action: String, id: String, accountId: String?): Intent =
        Intent(context, target).apply {
            this.action = action
            putExtra(EXTRA_NOTIFICATION_ID, id)
            putExtra(EXTRA_ACCOUNT_ID, accountId)
        }

    /**
     * Arms one alarm for a persisted schedule. Returns the exact flag actually used:
     * exact alarms are requested only when ACTION_SCHEDULE_EXACT_ALARM is granted.
     */
    fun arm(context: Context, schedule: JSONObject): Boolean {
        val id = schedule.optString("id")
        if (id.isBlank()) return false
        val payload = schedule.optJSONObject("payload")
        val intent = baseIntent(
            context,
            ScheduleReceiver::class.java,
            IntentActions.schedule(context),
            id,
            payload?.optString("accountId"),
        )
        val pending = PendingIntent.getBroadcast(
            context,
            requestCode(id),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val at = CnnTime.parse(schedule.optString("scheduledAt"))
        val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarmManager.canScheduleExactAlarms()
        val exact = schedule.optBoolean("exact", false) && canExact
        val allowWhileIdle = schedule.optBoolean("allowWhileIdle", false)
        when {
            exact && allowWhileIdle -> alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending)
            exact -> alarmManager.setExact(AlarmManager.RTC_WAKEUP, at, pending)
            allowWhileIdle -> alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending)
            else -> alarmManager.set(AlarmManager.RTC_WAKEUP, at, pending)
        }
        return exact
    }

    fun cancel(context: Context, id: String) {
        val intent = baseIntent(context, ScheduleReceiver::class.java, IntentActions.schedule(context), id, null)
        val pending = PendingIntent.getBroadcast(
            context,
            requestCode(id),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        (context.getSystemService(Context.ALARM_SERVICE) as AlarmManager).cancel(pending)
    }

    fun rearmAll(context: Context) {
        val state = NotificationState(context)
        for (schedule in state.listSchedules()) {
            if (schedule.optBoolean("reschedule", true)) arm(context, schedule)
        }
    }
}
