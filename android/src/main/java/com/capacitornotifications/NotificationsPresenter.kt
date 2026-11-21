package com.capacitornotifications

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import java.net.URL
import javax.net.ssl.HttpsURLConnection

private const val DEFAULT_CHANNEL_ID = "default"

internal object NotificationsPresenter {
    private val executor = java.util.concurrent.Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "cnn-notification-build").apply { isDaemon = true }
    }
    private val mainHandler = Handler(Looper.getMainLooper())

    private fun requestCode(id: String, salt: Int): Int = (id.hashCode() xor (0x4e4e31 + salt)) and 0x7fffffff

    private fun priorityImportance(payload: JSONObject): Int = when (payload.optString("priority")) {
        "min" -> NotificationManager.IMPORTANCE_MIN
        "low" -> NotificationManager.IMPORTANCE_LOW
        "high" -> NotificationManager.IMPORTANCE_HIGH
        "max" -> NotificationManager.IMPORTANCE_MAX
        else -> NotificationManager.IMPORTANCE_DEFAULT
    }

    private fun ensureChannel(context: Context, payload: JSONObject, channelId: String) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(channelId) != null) return // Android forbids changing importance later.
        val stored = NotificationState(context).listChannels().firstOrNull { it.optString("id") == channelId }
        val channel = NotificationChannel(
            channelId,
            stored?.optString("name")?.takeIf { it.isNotBlank() } ?: "Notifications",
            stored?.optInt("importance", priorityImportance(payload)) ?: priorityImportance(payload),
        )
        stored?.optString("description")?.takeIf { it.isNotBlank() }?.let { channel.description = it }
        val sound = stored?.optString("sound")?.takeIf { it.isNotBlank() }
        if (sound != null && (sound.startsWith("android.resource://") || sound.startsWith("content://"))) {
            channel.setSound(Uri.parse(sound), null)
        }
        val vibration = stored?.optBoolean("vibration") == true
        channel.enableVibration(vibration)
        if (vibration) channel.vibrationPattern = longArrayOf(0, 250, 150, 250)
        stored?.optBoolean("badge")?.let { channel.setShowBadge(it) }
        manager.createNotificationChannel(channel)
    }

    /** Creates the system channel for an explicit createChannel() call. */
    fun createChannel(context: Context, channel: JSONObject) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val id = channel.optString("id")
        if (id.isBlank() || manager.getNotificationChannel(id) != null) return
        val systemChannel = NotificationChannel(
            id,
            channel.optString("name"),
            channel.optInt("importance", NotificationManager.IMPORTANCE_DEFAULT),
        )
        channel.optString("description").takeIf { it.isNotBlank() }?.let { systemChannel.description = it }
        channel.optString("sound").takeIf {
            it.isNotBlank() && (it.startsWith("android.resource://") || it.startsWith("content://"))
        }?.let { systemChannel.setSound(Uri.parse(it), null) }
        systemChannel.enableVibration(channel.optBoolean("vibration", false))
        if (channel.optBoolean("vibration", false)) systemChannel.vibrationPattern = longArrayOf(0, 250, 150, 250)
        if (channel.has("badge")) systemChannel.setShowBadge(channel.optBoolean("badge", true))
        manager.createNotificationChannel(systemChannel)
    }

    private fun loadHttpsBitmap(url: String): Bitmap? {
        if (!url.startsWith("https://", ignoreCase = true)) return null
        return try {
            val connection = URL(url).openConnection() as HttpsURLConnection
            connection.connectTimeout = 5000
            connection.readTimeout = 5000
            connection.instanceFollowRedirects = false
            connection.inputStream.use { BitmapFactory.decodeStream(it) }
        } catch (_: Exception) {
            null
        }
    }

    private fun iconResource(context: Context, name: String?): Int {
        if (name.isNullOrBlank()) return 0
        return context.resources.getIdentifier(name, "drawable", context.packageName)
    }

    private fun buildNotification(context: Context, payload: JSONObject, bitmap: Bitmap?): NotificationCompat.Builder {
        val id = payload.optString("id")
        val channelId = payload.optString("channelId").takeIf { it.isNotBlank() } ?: DEFAULT_CHANNEL_ID
        ensureChannel(context, payload, channelId)

        val group = payload.optString("group").takeIf { it.isNotBlank() }
        val category = payload.optString("category").takeIf { it.isNotBlank() }
        val ongoing = payload.optBoolean("ongoing", false)
        val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(iconResource(context, payload.optString("icon")).let {
                if (it != 0) it else android.R.drawable.ic_dialog_info
            })
            .setContentTitle(payload.optString("title"))
            .setContentText(payload.optString("body"))
            .setOngoing(ongoing)
            .setAutoCancel(payload.optBoolean("autoCancel", true) && !ongoing)
            .setPriority(
                when (payload.optString("priority")) {
                    "min" -> NotificationCompat.PRIORITY_MIN
                    "low" -> NotificationCompat.PRIORITY_LOW
                    "high" -> NotificationCompat.PRIORITY_HIGH
                    "max" -> NotificationCompat.PRIORITY_MAX
                    else -> NotificationCompat.PRIORITY_DEFAULT
                },
            )
            .setVisibility(
                when (payload.optString("visibility")) {
                    "secret" -> NotificationCompat.VISIBILITY_SECRET
                    "public" -> NotificationCompat.VISIBILITY_PUBLIC
                    else -> NotificationCompat.VISIBILITY_PRIVATE
                },
            )

        if (category != null) builder.setCategory(category)
        builder.setStyle(
            when {
                bitmap != null -> NotificationCompat.BigPictureStyle().bigPicture(bitmap).setSummaryText(payload.optString("body"))
                group != null -> NotificationCompat.InboxStyle().addLine(payload.optString("body")).setSummaryText(payload.optString("title"))
                else -> NotificationCompat.BigTextStyle().bigText(payload.optString("body"))
            },
        )
        if (group != null) builder.setGroup(group).setGroupSummary(false)

        val data = payload.optJSONObject("data")
        val extras = android.os.Bundle().apply {
            putString(EXTRA_NOTIFICATION_ID, id)
            putString(EXTRA_ACCOUNT_ID, payload.optString("accountId"))
            putString("cnn.correlation_id", payload.optString("correlationId"))
            if (data != null) for (key in data.keys()) {
                val value = data.opt(key) ?: continue
                when (value) {
                    is String -> putString("cnn.data.$key", value)
                    is Boolean -> putBoolean("cnn.data.$key", value)
                    is Int -> putInt("cnn.data.$key", value)
                    is Long -> putLong("cnn.data.$key", value)
                    is Double -> putDouble("cnn.data.$key", value)
                }
            }
        }
        builder.setExtras(extras)

        val openIntent = Intent(context, NotificationOpenActivity::class.java).apply {
            action = IntentActions.open(context)
            putExtra(EXTRA_NOTIFICATION_ID, id)
            putExtra(EXTRA_ACCOUNT_ID, payload.optString("accountId"))
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPending = PendingIntent.getActivity(
            context, requestCode(id, 0), openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        builder.setContentIntent(openPending)

        val dismissIntent = Intent(context, DismissReceiver::class.java).apply {
            action = IntentActions.dismiss(context)
            putExtra(EXTRA_NOTIFICATION_ID, id)
            putExtra(EXTRA_ACCOUNT_ID, payload.optString("accountId"))
        }
        builder.setDeleteIntent(
            PendingIntent.getBroadcast(
                context, requestCode(id, 1), dismissIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            ),
        )

        val actions = payload.optJSONArray("actions")
        if (actions != null) {
            for (index in 0 until actions.length()) {
                val action = try {
                    actions.getJSONObject(index)
                } catch (_: Exception) {
                    continue
                }
                val actionId = action.optString("id")
                if (actionId.isBlank()) continue
                val actionIntent = Intent(context, ActionReceiver::class.java).apply {
                    this.action = IntentActions.action(context)
                    putExtra(EXTRA_NOTIFICATION_ID, id)
                    putExtra(EXTRA_ACCOUNT_ID, payload.optString("accountId"))
                    putExtra(EXTRA_ACTION_ID, actionId)
                    putExtra(EXTRA_REQUIRES_UNLOCK, action.optBoolean("requiresUnlock", false))
                }
                val actionPending = PendingIntent.getBroadcast(
                    context, requestCode(id, index + 2), actionIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
                builder.addAction(
                    iconResource(context, action.optString("icon")).let { if (it != 0) it else android.R.drawable.ic_menu_send },
                    action.optString("title"),
                    actionPending,
                )
            }
        }
        return builder
    }

    /** Never claims delivery when notifications are disabled or the builder throws. */
    fun show(context: Context, payload: JSONObject, done: (Boolean) -> Unit) {
        executor.execute {
            val delivered = try {
                val canPost = NotificationManagerCompat.from(context).areNotificationsEnabled()
                val channelId = payload.optString("channelId").takeIf { it.isNotBlank() } ?: DEFAULT_CHANNEL_ID
                if (!canPost || NotificationsCoordinator.channelBlocked(context, channelId)) {
                    false
                } else {
                    val bitmap = payload.optString("image").takeIf { it.isNotBlank() }?.let { loadHttpsBitmap(it) }
                    val notification = buildNotification(context, payload, bitmap).build()
                    val id = payload.optString("id")
                    NotificationManagerCompat.from(context).notify(id.hashCode(), notification)
                    NotificationState(context).saveRecent(payload)
                    NotificationsCoordinator.onShown(context, payload)
                    true
                }
            } catch (_: Exception) {
                false
            }
            mainHandler.post { done(delivered) }
        }
    }
}
