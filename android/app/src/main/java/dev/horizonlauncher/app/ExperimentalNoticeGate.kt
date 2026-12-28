package dev.horizonlauncher.app

import android.content.Context

/**
 * Native mirror of the first-run EXPERIMENTAL SHADERS acknowledgement.
 *
 * The WebView keeps the canonical flag in localStorage (so clearing app data
 * resets it); this mirror lets native entry points (deep links, TrendsActivity)
 * refuse to bypass the notice before the WebView has even loaded.
 */
object ExperimentalNoticeGate {
    private const val PREFS = "rustdroid_experimental_notice"
    private const val KEY_ACKNOWLEDGED = "acknowledged_v1"

    fun isAcknowledged(context: Context): Boolean = runCatching {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getBoolean(KEY_ACKNOWLEDGED, false)
    }.getOrDefault(false)

    fun acknowledge(context: Context) {
        runCatching {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_ACKNOWLEDGED, true)
                .apply()
        }
    }

    fun reset(context: Context) {
        runCatching {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .remove(KEY_ACKNOWLEDGED)
                .apply()
        }
    }
}
