package dev.horizonlauncher.app.bridge

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EngineResourceBundleReaderTest {
    @Test
    fun acceptsHttpsAndLoopbackHttpOnTheSinglePolicyPort() {
        assertTrue(EngineResourceBundleReader.isAllowedBundleUrl("https://cdn.example.org/26.3.zip"))
        assertTrue(EngineResourceBundleReader.isAllowedBundleUrl("http://127.0.0.1:8123/26.3.zip"))
        assertTrue(EngineResourceBundleReader.isAllowedBundleUrl("http://localhost:8123/26.3.zip"))
        assertTrue(EngineResourceBundleReader.isAllowedBundleUrl("http://[::1]:8123/26.3.zip"))
    }

    @Test
    fun rejectsNonLoopbackHttpWrongPortsAndUnsafeUrls() {
        assertFalse(EngineResourceBundleReader.isAllowedBundleUrl("http://example.org:8123/26.3.zip"))
        assertFalse(EngineResourceBundleReader.isAllowedBundleUrl("http://127.0.0.1:9000/26.3.zip"))
        assertFalse(EngineResourceBundleReader.isAllowedBundleUrl("ftp://127.0.0.1/26.3.zip"))
        assertFalse(EngineResourceBundleReader.isAllowedBundleUrl("https://user:pass@example.org/x"))
        assertFalse(EngineResourceBundleReader.isAllowedBundleUrl("https://example.org/x#fragment"))
        assertFalse(EngineResourceBundleReader.isAllowedBundleUrl("https:///missing-host"))
        assertFalse(EngineResourceBundleReader.isAllowedBundleUrl("not a url"))
    }
}
