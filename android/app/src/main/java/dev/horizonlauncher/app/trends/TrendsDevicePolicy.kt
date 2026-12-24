package dev.horizonlauncher.app.trends

import android.content.ComponentCallbacks2
import android.os.PowerManager
import android.webkit.WebSettings

/** Pure helpers for thermal/memory throttling and old-WebView fallback (JVM-testable). */
object TrendsPerfPolicy {
    const val MIN_WEBVIEW_MAJOR = 100

    fun isLowMemoryTrim(level: Int): Boolean =
        level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW ||
            level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL ||
            level == ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN

    fun clearsMemoryTrim(level: Int): Boolean =
        level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE

    fun isLowThermal(status: Int): Boolean = status >= PowerManager.THERMAL_STATUS_MODERATE

    fun perfJs(low: Boolean): String =
        "window.__trendsPerf && window.__trendsPerf({low:${if (low) "true" else "false"}});"

    fun needsLowWebView(versionName: String?): Boolean {
        val major = Regex("^(\\d+)").find(versionName?.trim().orEmpty())?.groupValues?.get(1)?.toIntOrNull()
            ?: return true
        return major < MIN_WEBVIEW_MAJOR
    }
}

/** Emits low-mode changes only when the state actually changes, throttled. */
class PerfThrottle(
    private val minIntervalMs: Long = 1500,
    private val clock: () -> Long = { System.currentTimeMillis() },
) {
    private var lastState: Boolean? = null
    private var lastAt: Long = Long.MIN_VALUE / 4

    @Synchronized
    fun next(low: Boolean, force: Boolean = false): Boolean? {
        val now = clock()
        if (lastState == low) return null
        if (!force && lastState != null && now - lastAt < minIntervalMs) return null
        lastState = low
        lastAt = now
        return low
    }
}

/** Custom-scheme deep links (`rustdroid://server/<slug>` and intent:// form). */
object DeepLinks {
    const val EXTRA_SLUG = "dev.horizonlauncher.app.extra.DEEP_LINK_SLUG"
    const val SCHEME = "rustdroid"
    const val PACKAGE_NAME = "dev.horizonlauncher.app"
    const val FALLBACK_URL = "https://m1lkch4n.github.io/rustdroid-site/s/?id="
    private val slugRegex = Regex("^[a-z0-9][a-z0-9._-]{0,63}$")

    fun validSlug(raw: String?): String? {
        val value = raw?.trim()?.lowercase() ?: return null
        if (value.isEmpty() || value.contains("..")) return null
        return value.takeIf { slugRegex.matches(it) }
    }

    /** Parse both `rustdroid://...` and Android `intent://...#Intent;scheme=rustdroid;...`. */
    fun parse(raw: String?): String? {
        val text = raw?.trim() ?: return null
        if (text.startsWith("intent://", ignoreCase = true)) {
            val body = text.substringAfter("://")
            val beforeFragment = body.substringBefore('#')
            val fragment = body.substringAfter('#', "")
            if (!fragment.contains("scheme=$SCHEME", ignoreCase = true)) return null
            val pkg = Regex("(?:^|;)package=([^;]+)").find(fragment)?.groupValues?.get(1)
            if (pkg != null && pkg != PACKAGE_NAME) return null
            val uri = runCatching { java.net.URI("$SCHEME://$beforeFragment") }.getOrNull() ?: return null
            return parseUri(uri)
        }
        val uri = runCatching { java.net.URI(text) }.getOrNull() ?: return null
        return parseUri(uri)
    }

    private fun parseUri(uri: java.net.URI): String? {
        if (!uri.scheme.equals(SCHEME, ignoreCase = true)) return null
        val host = uri.host?.lowercase() ?: return null
        val segments = uri.path.orEmpty().split('/').filter { it.isNotEmpty() }
        return when (host) {
            "server" -> if (segments.size == 1) validSlug(segments[0]) else null
            "minethreads" -> {
                if (segments.size > 1) return null
                val querySlug = uri.rawQuery.orEmpty().split('&').map { it.split('=', limit = 2) }
                    .firstOrNull { it.size == 2 && it[0] == "slug" }
                    ?.get(1)
                validSlug(querySlug ?: segments.firstOrNull())
            }
            else -> null
        }
    }

    fun fromIntentData(dataString: String?, extraSlug: String?): String? =
        parse(dataString) ?: validSlug(extraSlug)

    fun urlWithSlug(base: String, slug: String?): String {
        val safe = validSlug(slug) ?: return base
        return "$base#server=$safe"
    }

    fun openServerJs(slug: String?): String {
        val safe = validSlug(slug) ?: return ""
        val literal = "\"$safe\""
        return "(function(){try{var s=$literal;if(typeof window.__trendsOpenServer==='function')return window.__trendsOpenServer(s);" +
            "if(typeof window.__trendsOpenSearch==='function')return window.__trendsOpenSearch(s);" +
            "if(window.location.hash!=='#server='+s)window.location.hash='server='+s;}catch(_){}})();"
    }
}


/**
 * Standard Chrome Android UA for YouTube/TikTok embeds. The WebView default UA
 * carries `; wv)` / `Version/4.0` tokens that trigger "sign in" / bot checks.
 */
object TrendsUserAgent {
    const val FALLBACK_CHROME_VERSION = "131.0.0.0"
    private const val TEMPLATE =
        "Mozilla/5.0 (Linux; Android 16; RMX3853) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Chrome/%s Mobile Safari/537.36"
    private val CHROME_VERSION = Regex("Chrome/(\\d+(?:\\.\\d+){1,3})")

    fun chromeUserAgent(defaultUa: String?): String {
        val parsed = CHROME_VERSION.find(defaultUa.orEmpty())?.groupValues?.get(1)
        val major = parsed?.substringBefore('.')?.toIntOrNull()
        val version = if (parsed != null && major != null && major in 132..999) {
            parsed.take(24)
        } else {
            FALLBACK_CHROME_VERSION
        }
        return TEMPLATE.format(version)
    }
}

object TrendsWebViewConfig {
    /** Local Telegram media/posters are served over loopback HTTP (127.0.0.1:8790). */
    const val MIXED_CONTENT_MODE = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
}

/** v1.0 stage 2: screen-off / call / background pause policy (pure, JVM-testable). */
enum class TrendsLifecycleCommand { PAUSE, RESUME, NONE }

object TrendsLifecyclePolicy {
    const val ACTION_SCREEN_OFF = "android.intent.action.SCREEN_OFF"
    const val ACTION_SCREEN_ON = "android.intent.action.SCREEN_ON"
    const val AUDIO_MODE_IN_CALL = 2
    const val AUDIO_MODE_IN_COMMUNICATION = 3

    fun isScreenOffAction(action: String?): Boolean = action == ACTION_SCREEN_OFF
    fun isScreenOnAction(action: String?): Boolean = action == ACTION_SCREEN_ON
    fun isCallMode(mode: Int): Boolean =
        mode == AUDIO_MODE_IN_CALL || mode == AUDIO_MODE_IN_COMMUNICATION
}

/**
 * Deduplicated lifecycle gate: screen-off pauses and never resumes by itself;
 * screen-on only clears the screen constraint (resume happens on activity resume);
 * call/communication audio mode pauses; normal mode resumes only when the
 * activity is resumed and the screen is interactive.
 */
class TrendsLifecycleGate {
    private var paused = true
    private var screenOn = true
    private var disposed = false

    fun onActivityResume(interactive: Boolean = true): TrendsLifecycleCommand {
        if (disposed) return TrendsLifecycleCommand.NONE
        screenOn = interactive
        if (!interactive) return TrendsLifecycleCommand.NONE
        if (!paused) return TrendsLifecycleCommand.NONE
        paused = false
        return TrendsLifecycleCommand.RESUME
    }

    fun onActivityPause(): TrendsLifecycleCommand {
        if (disposed) return TrendsLifecycleCommand.NONE
        if (paused) return TrendsLifecycleCommand.NONE
        paused = true
        return TrendsLifecycleCommand.PAUSE
    }

    fun onScreenOff(): TrendsLifecycleCommand {
        if (disposed) return TrendsLifecycleCommand.NONE
        screenOn = false
        if (paused) return TrendsLifecycleCommand.NONE
        paused = true
        return TrendsLifecycleCommand.PAUSE
    }

    fun onScreenOn(): TrendsLifecycleCommand {
        if (disposed) return TrendsLifecycleCommand.NONE
        screenOn = true
        return TrendsLifecycleCommand.NONE
    }

    fun onAudioMode(mode: Int, activityResumed: Boolean, interactive: Boolean = true): TrendsLifecycleCommand {
        if (disposed) return TrendsLifecycleCommand.NONE
        screenOn = interactive
        if (TrendsLifecyclePolicy.isCallMode(mode)) {
            if (paused) return TrendsLifecycleCommand.NONE
            paused = true
            return TrendsLifecycleCommand.PAUSE
        }
        if (!activityResumed || !interactive) return TrendsLifecycleCommand.NONE
        if (!paused) return TrendsLifecycleCommand.NONE
        paused = false
        return TrendsLifecycleCommand.RESUME
    }

    fun dispose() {
        disposed = true
        paused = true
    }

    fun isPaused(): Boolean = paused
}
