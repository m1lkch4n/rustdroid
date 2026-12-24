package dev.horizonlauncher.app.auth

import android.app.Activity
import dev.horizonlauncher.app.bridge.BridgeResult
import java.util.concurrent.Executor
import java.util.concurrent.Executors

/**
 * Auth state machine (02_BACKEND_AND_BRIDGE §3). Owns transitions, token
 * expiry checks and the `authState`/`profileChanged` events. Tokens never leave
 * this layer: the WebView only sees state, accountId, errors and the profile.
 */
class AuthRepository(
    private val provider: AccountProvider,
    private val tokenStore: AuthTokenStore,
    private val profileStore: AuthProfileStore,
    private val refresher: MinecraftSessionRefresher? = null,
    private val executor: Executor = Executors.newSingleThreadExecutor(),
    private val clock: () -> Long = { System.currentTimeMillis() / 1000L },
    private val emit: (String, Map<String, Any?>) -> Unit = { _, _ -> },
) {
    @Volatile
    private var status: ProviderStatus = provider.status()

    val mode: AuthMode
        get() = provider.mode

    init {
        provider.eventSink = { type, payload -> onProviderEvent(type, payload) }
    }

    fun isConfigured(): Boolean = provider.isConfigured()

    fun statusData(): Map<String, Any?> = buildMap {
        put("state", status.state.wire)
        status.accountId?.let { put("accountId", it) }
        status.error?.let { put("error", it) }
        if (provider.mode == AuthMode.OFFLINE) put("mode", "OFFLINE")
    }

    fun profileData(): Map<String, Any?>? =
        provider.profile() ?: profileStore.get(status.accountId)?.toContractData()

    fun signIn(activity: Activity?): BridgeResult {
        if (!provider.isConfigured()) {
            return BridgeResult.error("E_AUTH", "Sign-in is not configured on this build")
        }
        update(ProviderStatus(AuthState.SIGNING_IN, status.accountId))
        provider.signIn(activity) { result ->
            executor.execute { completeSignIn(result) }
        }
        return BridgeResult.success(mapOf("state" to AuthState.SIGNING_IN.wire))
    }

    /**
     * Idempotent sign-out: clears Keystore tokens/profile copies and asks the
     * provider to drop the MSAL account; an MSAL error still ends signed_out.
     */
    fun signOut(onComplete: (BridgeResult) -> Unit) {
        provider.signOut { result ->
            executor.execute {
                tokenStore.clear()
                profileStore.clear()
                update(ProviderStatus(AuthState.SIGNED_OUT))
                onComplete(
                    if (result.ok) {
                        BridgeResult.success(mapOf("state" to AuthState.SIGNED_OUT.wire))
                    } else {
                        BridgeResult.error(result.code ?: "E_AUTH", result.message ?: "Sign-out failed")
                    },
                )
            }
        }
    }

    /**
     * Verifies `minecraft_access` expiry before it is used and refreshes it
     * through the Microsoft token when possible. Never returns or logs tokens.
     */
    fun ensureSessionFresh(): Boolean {
        val access = tokenStore.get(TOKEN_MINECRAFT_ACCESS) ?: return false
        val expiresAt = tokenStore.get(TOKEN_MINECRAFT_EXPIRY)?.toLongOrNull() ?: 0L
        if (expiresAt > clock() + EXPIRY_SKEW_SECONDS) return true
        if (access.isEmpty()) return false
        val microsoftToken = tokenStore.get(TOKEN_MICROSOFT_ACCESS)
        val refresh = refresher
        if (microsoftToken == null || refresh == null) {
            update(ProviderStatus(AuthState.SIGNED_OUT, error = "Sign in again to refresh the session"))
            return false
        }
        return runCatching { refresh.refresh(microsoftToken) }.fold(
            onSuccess = { session ->
                tokenStore.put(TOKEN_MINECRAFT_ACCESS, session.accessToken)
                tokenStore.put(TOKEN_MINECRAFT_EXPIRY, session.expiresAtEpochSeconds.toString())
                profileStore.save(session.profile, status.accountId)
                true
            },
            onFailure = {
                update(ProviderStatus(AuthState.SIGNED_OUT, error = "Sign in again to refresh the session"))
                false
            },
        )
    }

    private fun completeSignIn(result: AuthFlowResult) {
        if (result.ok) {
            if (provider.mode == AuthMode.MSAL && !ensureSessionFresh()) {
                update(
                    ProviderStatus(
                        AuthState.ERROR,
                        status.accountId,
                        "Could not refresh the Minecraft session",
                    ),
                )
                return
            }
            val next = ProviderStatus(
                AuthState.SIGNED_IN,
                accountId = provider.status().accountId ?: status.accountId,
            )
            update(next)
            profileData()?.let { emit("profileChanged", it) }
        } else {
            val next = when (result.state) {
                AuthState.ERROR -> ProviderStatus(AuthState.ERROR, status.accountId, result.message)
                else -> ProviderStatus(AuthState.SIGNED_OUT, error = result.message)
            }
            update(next)
        }
    }

    private fun onProviderEvent(type: String, payload: Map<String, Any?>) {
        when (type) {
            "authState" -> {
                val state = stateOf(payload["state"] as? String) ?: return
                val error = (payload["error"] as? String)?.take(MAX_MESSAGE)
                update(ProviderStatus(state, payload["accountId"] as? String, error))
            }
            "profileChanged", "error" -> emit(type, payload)
        }
    }

    // Provider callbacks and the auth executor both update the status.
    @Synchronized
    private fun update(next: ProviderStatus) {
        if (next == status) return
        status = next
        emit(
            "authState",
            buildMap {
                put("state", next.state.wire)
                next.accountId?.let { put("accountId", it) }
                next.error?.let { put("error", it) }
                if (provider.mode == AuthMode.OFFLINE) put("mode", "OFFLINE")
            },
        )
    }

    private fun stateOf(raw: String?): AuthState? = when (raw) {
        "signed_out" -> AuthState.SIGNED_OUT
        "signing_in" -> AuthState.SIGNING_IN
        "signed_in" -> AuthState.SIGNED_IN
        "error" -> AuthState.ERROR
        else -> null
    }

    companion object {
        const val TOKEN_MICROSOFT_ACCESS = "microsoft_access"
        const val TOKEN_MINECRAFT_ACCESS = "minecraft_access"
        const val TOKEN_MINECRAFT_EXPIRY = "minecraft_access_expiry"
        private const val EXPIRY_SKEW_SECONDS = 60L
        private const val MAX_MESSAGE = 160
    }
}
