package com.capacitornotifications

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.util.Collections

/**
 * Application-scoped bridge between plugin calls/receivers and the live JS
 * listener. Receivers can fire while the WebView is gone; in that case events
 * are persisted instead of delivered and drained on the next addListener().
 */
internal object NotificationsCoordinator {
    @Volatile
    private var plugin: NotificationsPlugin? = null

    /** In-memory only: cleared on process death, never invented from history. */
    private val delivered = Collections.synchronizedList(mutableListOf<JSONObject>())

    fun attach(plugin: NotificationsPlugin?) {
        this.plugin = plugin
    }

    fun deliver(event: JSONObject): Boolean = plugin?.deliverEvent(event) == true

    fun emit(context: Context, event: JSONObject) {
        val state = NotificationState(context)
        val consumed = deliver(event)
        if (!consumed) {
            val buffered = try {
                JSONObject(event.toString()).put("pending", true)
            } catch (_: Exception) {
                event
            }
            state.addEvent(buffered)
        }
        state.addHistory(historyFromEvent(event))
    }

    fun onShown(context: Context, payload: JSONObject) {
        val state = NotificationState(context)
        val shownAt = CnnTime.iso()
        val entry = JSONObject()
            .put("id", payload.optString("id"))
            .put("shownAt", shownAt)
        if (payload.has("channelId")) entry.put("channelId", payload.optString("channelId"))
        if (payload.has("category")) entry.put("category", payload.optString("category"))
        synchronized(delivered) { delivered.add(0, entry) }
        state.addHistory(historyFromShown(payload, shownAt))
        emit(
            context,
            JSONObject()
                .put("type", "notificationReceived")
                .put("notificationId", payload.optString("id"))
                .put("payload", payload)
                .put("timestamp", CnnTime.iso()),
        )
    }

    fun permissionStatus(context: Context): JSONObject {
        val notificationsEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
        val postGranted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
        val notifications = when {
            !notificationsEnabled -> "denied"
            postGranted -> "granted"
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> "prompt"
            else -> "denied"
        }
        val exactAlarms = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            "not_required"
        } else {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            if (alarmManager.canScheduleExactAlarms()) "granted" else "denied"
        }
        val result = JSONObject()
            .put("notifications", notifications)
            .put("exactAlarms", exactAlarms)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val manager = context.getSystemService(NotificationManager::class.java)
            if (manager != null) result.put("canUseFullScreenIntent", manager.canUseFullScreenIntent())
        }
        return result
    }

    fun emitPermissionChanged(context: Context) {
        emit(
            context,
            JSONObject()
                .put("type", "permissionChanged")
                .put("notificationId", "")
                .put("permissions", permissionStatus(context))
                .put("timestamp", CnnTime.iso()),
        )
    }

    fun channelBlocked(context: Context, channelId: String): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
        val manager = context.getSystemService(NotificationManager::class.java) ?: return false
        val channel = manager.getNotificationChannel(channelId) ?: return false
        return channel.importance == NotificationManager.IMPORTANCE_NONE
    }

    fun getDelivered(limit: Int): List<JSONObject> = synchronized(delivered) {
        delivered.take(Math.max(0, limit)).map { JSONObject(it.toString()) }
    }

    fun rescheduleAll(context: Context) = NotificationsScheduler.rearmAll(context)

    fun drain(context: Context, eventName: String): List<JSONObject> = NotificationState(context).drainEvents(eventName)
}
