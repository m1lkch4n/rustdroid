package dev.horizonlauncher.app.trends

import org.junit.Assert.assertTrue
import org.junit.Test

class TrendsBackendAllowlistTest {
    @Test
    fun postAllowlistIncludesNonceAndProfileDelete() {
        assertTrue(TrendsBackend.POST_PATHS.contains("/v1/nonce"))
        assertTrue(TrendsBackend.POST_PATHS.contains("/v1/profile/delete"))
        assertTrue(TrendsBackend.POST_PATHS.contains("/v1/events"))
        assertTrue(TrendsBackend.POST_PATHS.contains("/v1/profile/reset"))
    }
}
