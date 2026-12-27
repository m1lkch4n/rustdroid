package dev.horizonlauncher.app.auth

import dev.horizonlauncher.app.BuildConfig
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AuthConfigTest {
    private val validSignature = Base64.getEncoder().encodeToString(ByteArray(20) { it.toByte() })
    private val validClientId = "11111111-2222-3333-4444-555555555555"

    @Test
    fun placeholderConfigIsRejected() {
        assertFalse(AuthConfig.isValidClientId(AuthConfig.PLACEHOLDER_CLIENT_ID))
        assertFalse(AuthConfig.isValidRedirectSignature(AuthConfig.PLACEHOLDER_REDIRECT_SIGNATURE))
        assertFalse(
            AuthConfig.isConfigured(
                AuthConfig.PLACEHOLDER_CLIENT_ID,
                AuthConfig.PLACEHOLDER_REDIRECT_SIGNATURE,
            ),
        )
    }

    @Test
    fun defaultBuildConfigStaysUnconfigured() {
        assertFalse(BuildConfig.HORIZON_AUTH_CONFIGURED)
        assertEquals(AuthConfig.PLACEHOLDER_CLIENT_ID, BuildConfig.HORIZON_MS_CLIENT_ID)
        assertEquals(
            AuthConfig.PLACEHOLDER_REDIRECT_SIGNATURE,
            BuildConfig.HORIZON_MS_REDIRECT_SIGNATURE,
        )
        assertFalse(
            AuthConfig.isConfigured(
                BuildConfig.HORIZON_MS_CLIENT_ID,
                BuildConfig.HORIZON_MS_REDIRECT_SIGNATURE,
            ),
        )
    }

    @Test
    fun malformedClientIdIsRejected() {
        assertFalse(AuthConfig.isValidClientId(null))
        assertFalse(AuthConfig.isValidClientId(""))
        assertFalse(AuthConfig.isValidClientId("11111111-2222-3333-4444"))
        assertFalse(AuthConfig.isValidClientId("------------------------------------"))
        assertFalse(AuthConfig.isValidClientId("zzzzzzzz-2222-3333-4444-555555555555"))
        assertTrue(AuthConfig.isValidClientId(" $validClientId "))
        assertTrue(AuthConfig.isValidClientId("AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE"))
    }

    @Test
    fun redirectSignatureMustBeTwentyByteBase64() {
        assertFalse(AuthConfig.isValidRedirectSignature(null))
        assertFalse(AuthConfig.isValidRedirectSignature(""))
        assertFalse(AuthConfig.isValidRedirectSignature("REPLACE_WITH_BASE64_SIGNATURE_HASH"))
        assertFalse(AuthConfig.isValidRedirectSignature("not-base64!"))
        // 16 bytes decodes but is not a SHA-1 certificate hash.
        assertFalse(
            AuthConfig.isValidRedirectSignature(
                Base64.getEncoder().encodeToString(ByteArray(16) { 1 }),
            ),
        )
        assertTrue(AuthConfig.isValidRedirectSignature(validSignature))
        assertTrue(AuthConfig.isValidRedirectSignature(" $validSignature "))
    }

    @Test
    fun bothValuesRequiredToConfigureAuth() {
        assertFalse(AuthConfig.isConfigured(validClientId, AuthConfig.PLACEHOLDER_REDIRECT_SIGNATURE))
        assertFalse(AuthConfig.isConfigured(AuthConfig.PLACEHOLDER_CLIENT_ID, validSignature))
        assertTrue(AuthConfig.isConfigured(validClientId, validSignature))
    }
}
