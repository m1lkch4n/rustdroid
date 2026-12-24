package dev.horizonlauncher.app.trends

import android.content.Context
import com.google.gson.JsonObject
import com.google.gson.JsonParser

/**
 * Hand-off between the launcher WebView and the portrait TrendsActivity:
 * `markOpened` arms a `trends.return` event for MainActivity.onResume, and
 * `setPendingJoin` records the server chosen with JOIN so the launcher can
 * focus it when Trends finishes.
 */
object TrendsPendingStore {
    private const val PREFS = "horizon_trends_pending"
    private const val KEY = "pending"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    @Synchronized
    fun markOpened(context: Context) {
        val payload = JsonObject().apply { addProperty("opened", true) }
        prefs(context).edit().putString(KEY, payload.toString()).commit()
    }

    @Synchronized
    fun setPendingJoin(context: Context, name: String, address: String) {
        val payload = JsonObject()
        payload.addProperty("opened", true)
        payload.add(
            "join",
            JsonObject().apply {
                addProperty("name", name)
                addProperty("address", address)
            },
        )
        prefs(context).edit().putString(KEY, payload.toString()).commit()
    }

    @Synchronized
    fun consume(context: Context): JsonObject? {
        val store = prefs(context)
        val raw = store.getString(KEY, null) ?: return null
        store.edit().remove(KEY).commit()
        return runCatching { JsonParser.parseString(raw).asJsonObject }.getOrNull()
    }
}
