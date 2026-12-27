package dev.horizonlauncher.app.bridge

import android.content.Context
import com.google.gson.JsonElement
import com.google.gson.JsonParser

internal interface SettingsStorage {
    fun get(key: String): String?
    fun put(key: String, value: String): Boolean
    fun remove(key: String): Boolean
}

private class SharedPreferencesSettingsStorage(context: Context) : SettingsStorage {
    private val preferences =
        context.getSharedPreferences("horizon_settings_private", Context.MODE_PRIVATE)

    override fun get(key: String): String? = preferences.getString(key, null)

    override fun put(key: String, value: String): Boolean =
        preferences.edit().putString(key, value).commit()

    override fun remove(key: String): Boolean = preferences.edit().remove(key).commit()
}

class SettingsStore internal constructor(private val storage: SettingsStorage) {
    constructor(context: Context) : this(SharedPreferencesSettingsStorage(context))

    fun get(key: String): JsonElement? {
        requireValidKey(key)
        val stored = storage.get(key) ?: return null
        return runCatching { JsonParser.parseString(stored) }.getOrNull()
    }

    fun set(key: String, value: JsonElement) {
        requireValidKey(key)
        val serialized = value.toString()
        require(serialized.toByteArray(Charsets.UTF_8).size <= MAX_VALUE_BYTES) {
            "Storage value is too large"
        }
        check(storage.put(key, serialized))
    }

    fun remove(key: String): Boolean {
        requireValidKey(key)
        return storage.remove(key)
    }

    private fun requireValidKey(key: String) {
        require(key.startsWith("horizon.") && key.length <= MAX_KEY_LENGTH)
        require(!SENSITIVE_KEY_PATTERN.containsMatchIn(key))
    }

    private companion object {
        const val MAX_KEY_LENGTH = 160
        const val MAX_VALUE_BYTES = 256 * 1024
        val SENSITIVE_KEY_PATTERN =
            Regex("token|secret|password|credential|auth", RegexOption.IGNORE_CASE)
    }
}
