package dev.horizonlauncher.app.trends

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TrendsWebViewPolicyTest {
    @Test
    fun allowlistCoversYoutubeAndTiktokEmbedsOnly() {
        assertTrue(TrendsWebViewPolicy.isAllowedHost("www.youtube-nocookie.com"))
        assertTrue(TrendsWebViewPolicy.isAllowedHost("i.ytimg.com"))
        assertTrue(TrendsWebViewPolicy.isAllowedHost("rr1---sn.googlevideo.com"))
        assertTrue(TrendsWebViewPolicy.isAllowedHost("www.youtubei.googleapis.com"))
        assertTrue(TrendsWebViewPolicy.isAllowedHost("www.gstatic.com"))
        assertTrue(TrendsWebViewPolicy.isAllowedHost("stats.doubleclick.net"))
        assertTrue(TrendsWebViewPolicy.isAllowedHost("www.tiktok.com"))
        assertTrue(TrendsWebViewPolicy.isAllowedHost("sf16.tiktokcdn.com"))
        assertTrue(TrendsWebViewPolicy.isAllowedHost("p16.ttwstatic.com"))
        assertFalse(TrendsWebViewPolicy.isAllowedHost("evil.example"))
        assertFalse(TrendsWebViewPolicy.isAllowedHost("youtube.com.evil.example"))
        assertFalse(TrendsWebViewPolicy.isAllowedHost("localhost"))
        assertFalse(TrendsWebViewPolicy.isAllowedHost("127.0.0.1"))
        assertFalse(TrendsWebViewPolicy.isAllowedHost(""))
    }

    @Test
    fun cspAllowsEmbedSubresourcesWithoutOpeningArbitraryOrigins() {
        val csp = TrendsWebViewPolicy.CSP
        assertTrue(csp.contains("script-src 'self' 'wasm-unsafe-eval'"))
        assertTrue(csp.contains("https://www.youtube-nocookie.com"))
        assertTrue(csp.contains("https://*.ytimg.com"))
        assertTrue(csp.contains("https://*.youtubei.googleapis.com"))
        assertTrue(csp.contains("connect-src 'self' https://www.youtube.com"))
        assertTrue(csp.contains("https://*.gstatic.com"))
        assertTrue(csp.contains("frame-src https://www.youtube-nocookie.com https://www.youtube.com https://www.tiktok.com"))
        assertTrue(csp.contains("https://*.ttwstatic.com"))
        assertFalse(csp.contains("img-src 'self' data: blob: https:;"))
        assertFalse(csp.contains("connect-src 'self';"))
        assertFalse(csp.contains("default-src *"))
    }
}
