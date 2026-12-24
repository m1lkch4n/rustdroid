package dev.horizonlauncher.app.auth

import java.util.Base64

/**
 * Pure validation for the Microsoft Entra public-client configuration.
 * Mirrors the checks in `android/app/build.gradle.kts`; neither value is a
 * secret, but real values stay in `local.properties` / build properties.
 */
object AuthConfig {
    const val PLACEHOLDER_CLIENT_ID = "00000000-0000-0000-0000-000000000000"
    const val PLACEHOLDER_REDIRECT_SIGNATURE = "REPLACE_WITH_BASE64_SIGNATURE_HASH"

    private val GUID_REGEX = Regex(
        "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
    )

    fun isValidClientId(raw: String?): Boolean {
        val value = raw?.trim().orEmpty()
        return value.isNotEmpty() &&
            value != PLACEHOLDER_CLIENT_ID &&
            GUID_REGEX.matches(value)
    }

    /** MSAL expects the standard Base64 encoding of the 20-byte SHA-1 cert hash. */
    fun isValidRedirectSignature(raw: String?): Boolean {
        val value = raw?.trim().orEmpty()
        if (value.isEmpty() || value == PLACEHOLDER_REDIRECT_SIGNATURE) return false
        if (!value.matches(Regex("^[A-Za-z0-9+/]+={0,2}$"))) return false
        val decoded = runCatching { Base64.getDecoder().decode(value) }.getOrNull() ?: return false
        return decoded.size == 20
    }

    fun isConfigured(clientId: String?, redirectSignature: String?): Boolean =
        isValidClientId(clientId) && isValidRedirectSignature(redirectSignature)
}
