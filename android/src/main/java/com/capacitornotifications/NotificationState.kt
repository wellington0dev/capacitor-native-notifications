package com.capacitornotifications

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

private const val PREFS_NAME = "cnn_state"
internal const val MAX_EVENTS = 200
internal const val MAX_HISTORY = 200
internal const val MAX_HISTORY_AGE_MS = 30L * 24L * 60L * 60L * 1000L
internal const val MAX_RECENT = 50

/** UTC ISO-8601 helper. SimpleDateFormat is synchronized because it is mutable. */
internal object CnnTime {
    private val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
        timeZone = TimeZone.getTimeZone("UTC")
    }
    private val formatWithoutMillis = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply {
        timeZone = TimeZone.getTimeZone("UTC")
    }

    @Synchronized
    fun iso(millis: Long = System.currentTimeMillis()): String = format.format(Date(millis))

    @Synchronized
    fun parse(value: String?): Long {
        if (value.isNullOrBlank()) return 0L
        val parsed = try {
            format.parse(value)?.time
        } catch (_: Exception) {
            null
        }
        if (parsed != null) return parsed
        return try {
            formatWithoutMillis.parse(value)?.time ?: 0L
        } catch (_: Exception) {
            0L
        }
    }
}

private fun JSONArray.objects(): List<JSONObject> = (0 until length()).mapNotNull {
    try {
        getJSONObject(it)
    } catch (_: Exception) {
        null
    }
}

internal fun eventKey(event: JSONObject): String = listOf(
    event.optString("type"),
    event.optString("notificationId"),
    event.optString("actionId", ""),
    (CnnTime.parse(event.optString("timestamp")) / 1000L).toString(),
).joinToString("|")

internal fun historyKey(entry: JSONObject): String = listOf(
    entry.optString("type"),
    entry.optString("id"),
    entry.optString("actionId", ""),
    (CnnTime.parse(entry.optString("at")) / 1000L).toString(),
).joinToString("|")

internal fun historyFromEvent(event: JSONObject): JSONObject {
    val entry = JSONObject()
        .put("id", event.optString("notificationId"))
        .put("type", event.optString("type"))
        .put("at", event.optString("timestamp"))
    val payload = event.optJSONObject("payload")
    if (payload != null) {
        if (payload.has("channelId")) entry.put("channelId", payload.optString("channelId"))
        if (payload.has("category")) entry.put("category", payload.optString("category"))
        if (payload.has("accountId")) entry.put("accountId", payload.optString("accountId"))
    }
    val actionId = event.optString("actionId", "")
    if (actionId.isNotBlank()) entry.put("actionId", actionId)
    return entry
}

internal fun historyFromShown(payload: JSONObject, at: String): JSONObject {
    val entry = JSONObject()
        .put("id", payload.optString("id"))
        .put("type", "shown")
        .put("at", at)
    if (payload.has("channelId")) entry.put("channelId", payload.optString("channelId"))
    if (payload.has("category")) entry.put("category", payload.optString("category"))
    if (payload.has("accountId")) entry.put("accountId", payload.optString("accountId"))
    return entry
}

/**
 * Plain SharedPreferences + JSON arrays. No Room, no migrations, no secrets:
 * the state only holds channels, schedules, events, history and recent payloads.
 * Every read/write is synchronized and all updates are atomic `apply()` writes.
 */
internal class NotificationState(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val lock = Any()

    private fun array(key: String): JSONArray = synchronized(lock) {
        val raw = prefs.getString(key, "[]") ?: "[]"
        try {
            JSONArray(raw)
        } catch (_: Exception) {
            JSONArray()
        }
    }

    private fun writeArray(key: String, values: List<JSONObject>) = synchronized(lock) {
        prefs.edit().putString(key, JSONArray(values).toString()).apply()
    }

    private fun writeObject(key: String, value: JSONObject) = synchronized(lock) {
        prefs.edit().putString(key, value.toString()).apply()
    }

    private fun readObject(key: String): JSONObject = synchronized(lock) {
        val raw = prefs.getString(key, "{}") ?: "{}"
        try {
            JSONObject(raw)
        } catch (_: Exception) {
            JSONObject()
        }
    }

    fun listChannels(): List<JSONObject> = array(KEY_CHANNELS).objects()

    fun saveChannel(channel: JSONObject) {
        val channels = listChannels().filter { it.optString("id") != channel.optString("id") }.toMutableList()
        channels.add(channel)
        writeArray(KEY_CHANNELS, channels)
    }

    fun deleteChannel(id: String): Boolean {
        val channels = listChannels()
        val kept = channels.filter { it.optString("id") != id }
        if (kept.size == channels.size) return false
        writeArray(KEY_CHANNELS, kept)
        return true
    }

    fun listSchedules(): List<JSONObject> = array(KEY_SCHEDULES).objects()

    /** Dedupe by id: scheduling an existing id replaces the old entry. */
    fun saveSchedule(schedule: JSONObject) {
        val schedules = listSchedules().filter { it.optString("id") != schedule.optString("id") }.toMutableList()
        schedules.add(schedule)
        writeArray(KEY_SCHEDULES, schedules)
    }

    fun removeSchedule(id: String): Boolean {
        val schedules = listSchedules()
        val kept = schedules.filter { it.optString("id") != id }
        if (kept.size == schedules.size) return false
        writeArray(KEY_SCHEDULES, kept)
        return true
    }

    fun removeSchedules(accountId: String?): Int {
        val schedules = listSchedules()
        val kept = if (accountId.isNullOrBlank()) emptyList() else {
            schedules.filter { it.optJSONObject("payload")?.optString("accountId") != accountId }
        }
        writeArray(KEY_SCHEDULES, kept)
        return schedules.size - kept.size
    }

    /** Last payload per id, used to reconstruct open/action events after a cold start. */
    fun saveRecent(payload: JSONObject) {
        val recent = readObject(KEY_RECENT)
        recent.put(payload.optString("id"), payload)
        val keys = recent.keys().asSequence().toList()
        if (keys.size > MAX_RECENT) {
            keys.take(keys.size - MAX_RECENT).forEach { recent.remove(it) }
        }
        writeObject(KEY_RECENT, recent)
    }

    fun recent(id: String): JSONObject? = readObject(KEY_RECENT).optJSONObject(id)

    fun listEvents(): List<JSONObject> = array(KEY_EVENTS).objects()

    /** Returns true only when the event was new (dedupe by type/id/action/1s). */
    fun addEvent(event: JSONObject): Boolean {
        val events = array(KEY_EVENTS).objects().toMutableList()
        val key = eventKey(event)
        if (events.any { eventKey(it) == key }) return false
        events.add(event)
        val kept = if (events.size > MAX_EVENTS) events.takeLast(MAX_EVENTS) else events
        writeArray(KEY_EVENTS, kept)
        return true
    }

    fun drainEvents(type: String): List<JSONObject> {
        val events = array(KEY_EVENTS).objects()
        val matching = events.filter { it.optString("type") == type }
        if (matching.isNotEmpty()) writeArray(KEY_EVENTS, events.filter { it.optString("type") != type })
        return matching
    }

    fun clearEvents(): Int {
        val count = array(KEY_EVENTS).length()
        if (count > 0) writeArray(KEY_EVENTS, emptyList())
        return count
    }

    fun listHistory(): List<JSONObject> = array(KEY_HISTORY).objects()

    fun addHistory(entry: JSONObject) {
        val entries = array(KEY_HISTORY).objects().toMutableList()
        if (entries.any { historyKey(it) == historyKey(entry) }) return
        entries.add(entry)
        prune(entries)
    }

    fun clearHistory(accountId: String?, before: String?): Int {
        val entries = listHistory()
        val beforeMs = if (before.isNullOrBlank()) null else CnnTime.parse(before)
        val kept = entries.filter { entry ->
            val matchesAccount = !accountId.isNullOrBlank() && entry.optString("accountId") == accountId
            val matchesBefore = beforeMs != null && CnnTime.parse(entry.optString("at")) < beforeMs
            when {
                !accountId.isNullOrBlank() && beforeMs != null -> !matchesAccount || !matchesBefore
                !accountId.isNullOrBlank() -> !matchesAccount
                beforeMs != null -> !matchesBefore
                else -> false
            }
        }
        writeArray(KEY_HISTORY, kept)
        return entries.size - kept.size
    }

    private fun prune(input: List<JSONObject>) {
        val now = System.currentTimeMillis()
        val fresh = input
            .filter { entry ->
                val at = CnnTime.parse(entry.optString("at"))
                at > 0L && now - at <= MAX_HISTORY_AGE_MS && at <= now + 60_000L
            }
            .sortedBy { CnnTime.parse(it.optString("at")) }
        val kept = if (fresh.size > MAX_HISTORY) fresh.takeLast(MAX_HISTORY) else fresh
        writeArray(KEY_HISTORY, kept)
    }

    private companion object {
        const val KEY_CHANNELS = "channels"
        const val KEY_SCHEDULES = "schedules"
        const val KEY_EVENTS = "events"
        const val KEY_HISTORY = "history"
        const val KEY_RECENT = "recent"
    }
}
