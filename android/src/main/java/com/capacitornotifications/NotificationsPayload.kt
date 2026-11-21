package com.capacitornotifications

import org.json.JSONArray
import org.json.JSONObject

private const val TITLE_MAX = 140
private const val BODY_MAX = 2000
private const val DATA_MAX_BYTES = 8 * 1024
private const val MAX_ACTIONS = 8

internal object NotificationsPayload {
    private val PRIORITIES = setOf("min", "low", "default", "high", "max")
    private val VISIBILITIES = setOf("private", "public", "secret")
    private val REPEATS = setOf("none", "daily", "weekly")

    private fun limited(value: String?, max: Int): String? {
        val trimmed = value?.trim().orEmpty()
        if (trimmed.isBlank()) return null
        return if (trimmed.length <= max) trimmed else trimmed.substring(0, max)
    }

    private fun keysOf(json: JSONObject): List<String> = json.keys().asSequence().toList()

    /** Mirrors src/state.ts normalization so web and native enforce the same limits. */
    fun normalize(input: JSONObject?): JSONObject? {
        if (input == null) return null
        val id = limited(input.optString("id"), 256) ?: return null
        val title = limited(input.optString("title"), TITLE_MAX) ?: return null
        val body = limited(input.optString("body"), BODY_MAX) ?: return null
        val result = JSONObject()
            .put("id", id)
            .put("title", title)
            .put("body", body)

        val optional = mapOf(
            "channelId" to 256, "category" to 256, "icon" to 512, "image" to 2048,
            "group" to 256, "accountId" to 256, "correlationId" to 256,
        )
        for ((key, max) in optional) {
            limited(input.optString(key), max)?.let { result.put(key, it) }
        }
        if (input.optString("priority") in PRIORITIES) result.put("priority", input.optString("priority"))
        if (input.optString("visibility") in VISIBILITIES) result.put("visibility", input.optString("visibility"))
        if (input.has("autoCancel")) result.put("autoCancel", input.optBoolean("autoCancel"))
        if (input.has("ongoing")) result.put("ongoing", input.optBoolean("ongoing"))

        val rawData = input.optJSONObject("data")
        if (rawData != null) {
            val data = JSONObject()
            for (key in keysOf(rawData)) {
                val value = rawData.opt(key) ?: continue
                when (value) {
                    is String -> data.put(limited(key, 256), limited(value, 4096) ?: "")
                    is Boolean, is Int, is Long, is Double, is Float -> data.put(limited(key, 256), value)
                    JSONObject.NULL -> data.put(limited(key, 256), JSONObject.NULL)
                }
            }
            while (keysOf(data).isNotEmpty() && data.toString().toByteArray(Charsets.UTF_8).size > DATA_MAX_BYTES) {
                data.remove(keysOf(data).last())
            }
            if (keysOf(data).isNotEmpty()) result.put("data", data)
        }

        val rawActions = input.optJSONArray("actions")
        if (rawActions != null) {
            val actions = JSONArray()
            for (i in 0 until rawActions.length()) {
                val action = try {
                    rawActions.getJSONObject(i)
                } catch (_: Exception) {
                    continue
                }
                val actionId = limited(action.optString("id"), 128) ?: continue
                val actionTitle = limited(action.optString("title"), TITLE_MAX) ?: continue
                val clean = JSONObject().put("id", actionId).put("title", actionTitle)
                limited(action.optString("icon"), 256)?.let { clean.put("icon", it) }
                if (action.optBoolean("destructive")) clean.put("destructive", true)
                if (action.optBoolean("requiresUnlock")) clean.put("requiresUnlock", true)
                actions.put(clean)
                if (actions.length() >= MAX_ACTIONS) break
            }
            if (actions.length() > 0) result.put("actions", actions)
        }
        return result
    }

    fun repeat(value: String?): String = if (value in REPEATS) value!! else "none"

    fun nextOccurrence(scheduledAt: String, repeat: String, now: Long = System.currentTimeMillis()): String? {
        val step = when (repeat) {
            "daily" -> 24L * 60L * 60L * 1000L
            "weekly" -> 7L * 24L * 60L * 60L * 1000L
            else -> return null
        }
        val base = CnnTime.parse(scheduledAt)
        if (base <= 0L) return null
        val time = if (base > now) base else base + ((now - base) / step + 1L) * step
        return CnnTime.iso(time)
    }
}
