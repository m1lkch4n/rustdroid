package dev.horizonlauncher.app.trends

import android.content.ComponentCallbacks2
import android.os.PowerManager
import android.webkit.WebSettings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TrendsDevicePolicyTest {
    @Test
    fun trimMemoryAndThermalLevelsMapToLowMode() {
        assertTrue(TrendsPerfPolicy.isLowMemoryTrim(ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW))
        assertTrue(TrendsPerfPolicy.isLowMemoryTrim(ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL))
        assertTrue(TrendsPerfPolicy.isLowMemoryTrim(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN))
        assertFalse(TrendsPerfPolicy.isLowMemoryTrim(ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE))
        assertTrue(TrendsPerfPolicy.clearsMemoryTrim(ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE))
        assertFalse(TrendsPerfPolicy.isLowThermal(PowerManager.THERMAL_STATUS_NONE))
        assertFalse(TrendsPerfPolicy.isLowThermal(PowerManager.THERMAL_STATUS_LIGHT))
        assertTrue(TrendsPerfPolicy.isLowThermal(PowerManager.THERMAL_STATUS_MODERATE))
        assertTrue(TrendsPerfPolicy.isLowThermal(PowerManager.THERMAL_STATUS_SEVERE))
        assertTrue(TrendsPerfPolicy.isLowThermal(PowerManager.THERMAL_STATUS_CRITICAL))
    }

    @Test
    fun perfJsAndOldWebViewDetection() {
        assertEquals("window.__trendsPerf && window.__trendsPerf({low:true});", TrendsPerfPolicy.perfJs(true))
        assertEquals("window.__trendsPerf && window.__trendsPerf({low:false});", TrendsPerfPolicy.perfJs(false))
        assertTrue(TrendsPerfPolicy.needsLowWebView(null))
        assertTrue(TrendsPerfPolicy.needsLowWebView("74.0.3729.136"))
        assertTrue(TrendsPerfPolicy.needsLowWebView("not-a-version"))
        assertFalse(TrendsPerfPolicy.needsLowWebView("100.0.4896.79"))
        assertFalse(TrendsPerfPolicy.needsLowWebView("131.0.6778.135"))
    }

    @Test
    fun throttleEmitsOnlyStateChangesAndHonoursInterval() {
        var now = 0L
        val throttle = PerfThrottle(minIntervalMs = 1500, clock = { now })
        assertEquals(true, throttle.next(true))
        assertNull(throttle.next(true))
        now += 500
        assertNull(throttle.next(false)) // too soon after the previous change
        now += 2000
        assertEquals(false, throttle.next(false))
        assertEquals(true, throttle.next(true, force = true))
    }

    @Test
    fun parsesCustomSchemeAndIntentUriDeepLinks() {
        assertEquals("fenixcraft-cz", DeepLinks.parse("rustdroid://server/fenixcraft-cz"))
        assertEquals("fenixcraft-cz", DeepLinks.parse("rustdroid://server/fenixcraft-cz?utm=x"))
        assertEquals(
            "fenixcraft-cz",
            DeepLinks.parse(
                "intent://server/fenixcraft-cz#Intent;scheme=rustdroid;package=dev.horizonlauncher.app;" +
                    "S.browser_fallback_url=https://m1lkch4n.github.io/rustdroid-site/s/?id=fenixcraft-cz;end",
            ),
        )
        assertEquals("my-server", DeepLinks.parse("rustdroid://minethreads?slug=my-server"))
        assertEquals("abc_1.2", DeepLinks.parse("rustdroid://server/ABC_1.2"))
        // Regex/safety: traversal, slashes, spaces, other packages/schemes are rejected.
        assertNull(DeepLinks.parse("rustdroid://server/../etc"))
        assertNull(DeepLinks.parse("rustdroid://server/..%2Fetc"))
        assertNull(DeepLinks.parse("rustdroid://server/a/b"))
        assertNull(DeepLinks.parse("rustdroid://server/bad slug"))
        assertNull(DeepLinks.parse("rustdroid://other/slug"))
        assertNull(DeepLinks.parse("https://server/slug"))
        assertNull(DeepLinks.parse("intent://server/slug#Intent;scheme=https;package=dev.horizonlauncher.app;end"))
        assertNull(
            DeepLinks.parse(
                "intent://server/slug#Intent;scheme=rustdroid;package=com.other.app;end",
            ),
        )
        assertNull(DeepLinks.parse("rustdroid://server/${"a".repeat(65)}"))
    }

    @Test
    fun extraColdStartSlugAndUrlHelpers() {
        assertEquals("cold-slug", DeepLinks.fromIntentData(null, "Cold-Slug"))
        assertEquals("from-uri", DeepLinks.fromIntentData("rustdroid://server/from-uri", "extra-ignored"))
        assertNull(DeepLinks.fromIntentData(null, "../bad"))
        assertEquals("https://appassets.androidplatform.net/trends.html#server=abc", DeepLinks.urlWithSlug("https://appassets.androidplatform.net/trends.html", "abc"))
        assertEquals("https://appassets.androidplatform.net/trends.html", DeepLinks.urlWithSlug("https://appassets.androidplatform.net/trends.html", "../bad"))
        val js = DeepLinks.openServerJs("abc")
        assertTrue(js.contains("window.__trendsOpenServer"))
        assertTrue(js.contains("window.__trendsOpenSearch"))
        assertTrue(js.contains("\"abc\""))
        assertEquals("", DeepLinks.openServerJs("../bad"))
    }

    @Test
    fun chromeUserAgentRemovesWebViewMarkersAndKeepsModernChrome() {
        val webViewUa = "Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Version/4.0 Chrome/74.0.3729.136 Mobile Safari/537.36"
        val legacy = TrendsUserAgent.chromeUserAgent(webViewUa)
        assertFalse(legacy.contains("; wv)"))
        assertFalse(legacy.contains(" wv"))
        assertFalse(legacy.contains("Version/4.0"))
        assertTrue(legacy.contains("Chrome/131.0.0.0"))
        assertTrue(legacy.contains("Mobile Safari/537.36"))
        assertTrue(legacy.contains("Android 16; RMX3853"))

        val fresh = TrendsUserAgent.chromeUserAgent(
            "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) " +
                "Chrome/140.0.7339.51 Mobile Safari/537.36",
        )
        assertTrue(fresh.contains("Chrome/140.0.7339.51"))
        assertFalse(fresh.contains("Version/4.0"))
        val fallback = TrendsUserAgent.chromeUserAgent(null)
        assertTrue(fallback.contains("Chrome/"))
        assertFalse(fallback.contains("wv"))
        assertFalse(fallback.contains("Version/"))
    }

    @Test
    fun mixedContentAllowsLoopbackMedia() {
        assertEquals(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW, TrendsWebViewConfig.MIXED_CONTENT_MODE)
    }
}
