package com.capacitornotifications

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONObject
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

@CapacitorPlugin(
    name = "CapacitorNativeNotifications",
    permissions = [Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS])],
)
class NotificationsPlugin : Plugin() {
    private val listenerCounts: MutableMap<String, AtomicInteger> = ConcurrentHashMap()
    private val mainHandler = Handler(Looper.getMainLooper())

    private fun state(): NotificationState = NotificationState(context)

    private fun jsArray(items: List<JSONObject>): JSArray {
        val array = JSArray()
        items.forEach { array.put(it) }
        return array
    }

    private fun jsObject(value: JSONObject): JSObject = JSObject(value.toString())

    private fun rejectInvalid(call: PluginCall, message: String) {
        call.reject(message)
    }

    override fun load() {
        super.load()
        NotificationsCoordinator.attach(this)
        val state = state()
        if (state.listChannels().none { it.optString("id") == DEFAULT_CHANNEL_ID }) {
            state.saveChannel(
                JSONObject()
                    .put("id", DEFAULT_CHANNEL_ID)
                    .put("name", "Notifications")
                    .put("importance", NotificationManager.IMPORTANCE_DEFAULT),
            )
        }
    }

    override fun handleOnDestroy() {
        NotificationsCoordinator.attach(null)
        super.handleOnDestroy()
    }

    /** Called by the coordinator; returns false when no JS listener is registered. */
    fun deliverEvent(event: JSONObject): Boolean {
        val type = event.optString("type")
        if ((listenerCounts[type]?.get() ?: 0) <= 0) return false
        return try {
            val data = JSObject.fromJSONObject(event)
            mainHandler.post { notifyListeners(type, data) }
            true
        } catch (_: Exception) {
            false
        }
    }

    @PluginMethod(returnType = PluginMethod.RETURN_NONE)
    override fun addListener(call: PluginCall) {
        val eventName = call.getString("eventName")
        super.addListener(call)
        if (eventName != null && EVENT_TYPES.contains(eventName)) {
            listenerCounts.computeIfAbsent(eventName) { AtomicInteger(0) }.incrementAndGet()
            // Drain persisted events exactly once, when the first listener appears.
            for (event in NotificationsCoordinator.drain(context, eventName)) {
                try {
                    notifyListeners(eventName, JSObject.fromJSONObject(event))
                } catch (_: Exception) {
                    // A corrupt cached event must not prevent the listener registration.
                }
            }
        }
    }

    @PluginMethod(returnType = PluginMethod.RETURN_NONE)
    override fun removeListener(call: PluginCall) {
        val eventName = call.getString("eventName")
        super.removeListener(call)
        if (eventName != null) {
            val counter = listenerCounts[eventName]
            if (counter != null && counter.decrementAndGet() <= 0) listenerCounts.remove(eventName)
        }
    }

    @PluginMethod(returnType = PluginMethod.RETURN_PROMISE)
    override fun removeAllListeners(call: PluginCall) {
        super.removeAllListeners(call)
        listenerCounts.clear()
    }

    @PluginMethod
    override fun checkPermissions(call: PluginCall) {
        call.resolve(jsObject(NotificationsCoordinator.permissionStatus(context)))
    }

    @PluginMethod
    override fun requestPermissions(call: PluginCall) {
        val postNotGranted = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        val before = NotificationsCoordinator.permissionStatus(context).optString("notifications")
        if (postNotGranted) {
            // Never ask for SCHEDULE_EXACT_ALARM here. The user opts in only via exact: true.
            requestPermissionForAlias("notifications", call, "notificationsPermissionCallback")
        } else {
            call.resolve(jsObject(NotificationsCoordinator.permissionStatus(context)))
            if (before != NotificationsCoordinator.permissionStatus(context).optString("notifications")) {
                NotificationsCoordinator.emitPermissionChanged(context)
            }
        }
    }

    @PermissionCallback
    fun notificationsPermissionCallback(call: PluginCall) {
        call.resolve(jsObject(NotificationsCoordinator.permissionStatus(context)))
        NotificationsCoordinator.emitPermissionChanged(context)
    }

    @PluginMethod
    fun openNotificationSettings(call: PluginCall) {
        val settingsIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        } else {
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).setData(
                Uri.fromParts("package", context.packageName, null),
            )
        }
        settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            startActivityForResult(call, settingsIntent, "onNotificationSettingsReturned")
        } catch (_: Exception) {
            call.reject("Unable to open notification settings")
        }
    }

    @ActivityCallback
    fun onNotificationSettingsReturned(call: PluginCall) {
        NotificationsCoordinator.emitPermissionChanged(context)
        call.resolve()
    }

    @PluginMethod
    fun createChannel(call: PluginCall) {
        val id = call.getString("id")?.trim()
        val name = call.getString("name")?.trim()
        if (id.isNullOrBlank() || name.isNullOrBlank()) {
            rejectInvalid(call, "channel.id and channel.name are required")
            return
        }
        val channel = JSONObject()
            .put("id", id)
            .put("name", name)
            .put("importance", (call.getInt("importance") ?: NotificationManager.IMPORTANCE_DEFAULT).coerceIn(1, 5))
        call.getString("description")?.let { channel.put("description", it) }
        call.getString("sound")?.let { channel.put("sound", it) }
        if (call.hasOption("vibration")) channel.put("vibration", call.getBoolean("vibration", false))
        if (call.hasOption("badge")) channel.put("badge", call.getBoolean("badge", true))
        state().saveChannel(channel)
        NotificationsPresenter.createChannel(context, channel)
        call.resolve(JSObject().put("id", id))
    }

    @PluginMethod
    fun listChannels(call: PluginCall) {
        call.resolve(JSObject().put("channels", jsArray(state().listChannels())))
    }

    @PluginMethod
    fun deleteChannel(call: PluginCall) {
        val id = call.getString("id")
        if (id.isNullOrBlank()) {
            call.resolve(JSObject().put("removed", false))
            return
        }
        val removed = state().deleteChannel(id)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).deleteNotificationChannel(id)
            } catch (_: Exception) {
                // State is authoritative even if the system channel was already gone.
            }
        }
        call.resolve(JSObject().put("removed", removed))
    }

    @PluginMethod
    fun show(call: PluginCall) {
        // TS signature is show(payload), so the call data IS the payload object.
        val payload = NotificationsPayload.normalize(JSONObject(call.data.toString()))
        if (payload == null) {
            rejectInvalid(call, "payload.id, payload.title and payload.body are required")
            return
        }
        val channelId = payload.optString("channelId").takeIf { it.isNotBlank() } ?: DEFAULT_CHANNEL_ID
        if (NotificationsCoordinator.channelBlocked(context, channelId)) {
            call.resolve(JSObject().put("id", payload.optString("id")).put("delivered", false))
            return
        }
        NotificationsPresenter.show(context, payload) { delivered ->
            call.resolve(JSObject().put("id", payload.optString("id")).put("delivered", delivered))
        }
    }

    @PluginMethod
    fun schedule(call: PluginCall) {
        val payloadInput = call.getObject("payload")
        val scheduleInput = call.getObject("schedule")
        if (payloadInput == null || scheduleInput == null) {
            rejectInvalid(call, "payload and schedule are required")
            return
        }
        val payload = NotificationsPayload.normalize(JSONObject(payloadInput.toString()))
        if (payload == null) {
            rejectInvalid(call, "payload.id, payload.title and payload.body are required")
            return
        }
        val atInput = scheduleInput.optString("at")
        val scheduledAt: String
        if (atInput.isNotBlank()) {
            val parsed = CnnTime.parse(atInput)
            if (parsed <= 0L) {
                rejectInvalid(call, "schedule.at must be an ISO date string")
                return
            }
            scheduledAt = CnnTime.iso(parsed)
        } else {
            val seconds = scheduleInput.optDouble("inSeconds", Double.NaN)
            if (seconds.isNaN() || seconds < 0.0) {
                rejectInvalid(call, "schedule.at or schedule.inSeconds is required")
                return
            }
            scheduledAt = CnnTime.iso(System.currentTimeMillis() + (seconds * 1000.0).toLong())
        }

        val schedule = JSONObject()
            .put("id", payload.optString("id"))
            .put("payload", payload)
            .put("scheduledAt", scheduledAt)
            .put("repeat", NotificationsPayload.repeat(scheduleInput.optString("repeat")))
            .put("createdAt", CnnTime.iso())
            .put("status", "pending")
            .put("allowWhileIdle", scheduleInput.optBoolean("allowWhileIdle", false))
            .put("reschedule", scheduleInput.optBoolean("reschedule", true))
            .put("exact", scheduleInput.optBoolean("exact", false))
        val exact = NotificationsScheduler.arm(context, schedule)
        schedule.put("exact", exact) // report and persist the flag actually used
        state().saveSchedule(schedule) // dedupe by id
        call.resolve(
            JSObject()
                .put("id", payload.optString("id"))
                .put("scheduledAt", scheduledAt)
                .put("exact", exact),
        )
    }

    @PluginMethod
    fun cancel(call: PluginCall) {
        val id = call.getString("id")
        if (id.isNullOrBlank()) {
            call.resolve(JSObject().put("removed", false))
            return
        }
        NotificationsScheduler.cancel(context, id)
        call.resolve(JSObject().put("removed", state().removeSchedule(id)))
    }

    @PluginMethod
    fun cancelAll(call: PluginCall) {
        val accountId = call.getString("accountId")?.takeIf { it.isNotBlank() }
        val schedules = state().listSchedules()
        val ids = schedules
            .filter { accountId == null || it.optJSONObject("payload")?.optString("accountId") == accountId }
            .map { it.optString("id") }
        ids.forEach { NotificationsScheduler.cancel(context, it) }
        call.resolve(JSObject().put("removed", state().removeSchedules(accountId)))
    }

    @PluginMethod
    fun getPending(call: PluginCall) {
        val accountId = call.getString("accountId")?.takeIf { it.isNotBlank() }
        val pending = state().listSchedules().filter {
            it.optString("status") == "pending" &&
                (accountId == null || it.optJSONObject("payload")?.optString("accountId") == accountId)
        }
        call.resolve(JSObject().put("notifications", jsArray(pending)))
    }

    @PluginMethod
    fun getDelivered(call: PluginCall) {
        val limit = call.getInt("limit") ?: 200
        call.resolve(JSObject().put("notifications", jsArray(NotificationsCoordinator.getDelivered(limit))))
    }

    @PluginMethod
    fun getHistory(call: PluginCall) {
        val limit = (call.getInt("limit") ?: 200).coerceIn(0, 200)
        val accountId = call.getString("accountId")?.takeIf { it.isNotBlank() }
        val since = call.getString("since")?.takeIf { it.isNotBlank() }?.let { CnnTime.parse(it) }
        val entries = state().listHistory()
            .filter { accountId == null || it.optString("accountId") == accountId }
            .filter { since == null || CnnTime.parse(it.optString("at")) >= since }
            .sortedBy { CnnTime.parse(it.optString("at")) }
            .takeLast(limit)
            .asReversed()
        call.resolve(JSObject().put("entries", jsArray(entries)))
    }

    @PluginMethod
    fun clearHistory(call: PluginCall) {
        val removed = state().clearHistory(
            call.getString("accountId")?.takeIf { it.isNotBlank() },
            call.getString("before")?.takeIf { it.isNotBlank() },
        )
        call.resolve(JSObject().put("removed", removed))
    }

    @PluginMethod
    fun getPendingEvents(call: PluginCall) {
        call.resolve(JSObject().put("events", jsArray(state().listEvents())))
    }

    @PluginMethod
    fun clearPendingEvents(call: PluginCall) {
        call.resolve(JSObject().put("removed", state().clearEvents()))
    }

    private companion object {
        const val DEFAULT_CHANNEL_ID = "default"
        val EVENT_TYPES: Set<String> = Collections.unmodifiableSet(
            setOf(
                "notificationReceived",
                "notificationOpened",
                "notificationActionPerformed",
                "notificationDismissed",
                "permissionChanged",
            ),
        )
    }
}
