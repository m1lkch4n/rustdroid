package dev.horizonlauncher.app.auth

import android.app.Activity

enum class AuthMode { MSAL, OFFLINE }

enum class AuthState {
    SIGNED_OUT,
    SIGNING_IN,
    SIGNED_IN,
    ERROR,
    ;

    val wire: String
        get() = name.lowercase()
}

data class ProviderStatus(
    val state: AuthState,
    val accountId: String? = null,
    val error: String? = null,
)

data class AuthFlowResult(
    val ok: Boolean,
    val state: AuthState,
    val code: String? = null,
    val message: String? = null,
)

/**
 * One account backend. Implementations must never expose access/refresh tokens
 * to the WebView: only [profile] and state changes leave the auth layer.
 */
interface AccountProvider {
    val mode: AuthMode
    var eventSink: ((String, Map<String, Any?>) -> Unit)?

    fun isConfigured(): Boolean
    fun status(): ProviderStatus
    fun profile(): Map<String, Any?>?
    fun signIn(activity: Activity?, onResult: (AuthFlowResult) -> Unit)
    fun signOut(onComplete: (AuthFlowResult) -> Unit)
}

/** Keystore-backed token storage (implemented by [EncryptedTokenStore]). */
interface AuthTokenStore {
    fun get(name: String): String?
    fun put(name: String, token: String)
    fun clear()
}

/** Profile cache (implemented by [ProfileStore]). */
interface AuthProfileStore {
    fun save(profile: MinecraftProfile, accountId: String?)
    fun get(expectedAccountId: String?): MinecraftProfile?
    fun clear()
}

/** Refreshes an expired Minecraft session from a Microsoft access token. */
fun interface MinecraftSessionRefresher {
    fun refresh(microsoftAccessToken: String): MinecraftSession
}
