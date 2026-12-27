package dev.horizonlauncher.app.auth

import android.app.Activity
import java.util.UUID

/**
 * Development/offline account backend: a stable synthetic profile, no tokens,
 * and it never pretends to be a Microsoft account (`offline: true` in profile).
 * Signed-in only when dev access is explicitly allowed.
 */
class OfflineDevAccountProvider(
    private val allowSignIn: Boolean,
) : AccountProvider {
    override val mode: AuthMode = AuthMode.OFFLINE
    override var eventSink: ((String, Map<String, Any?>) -> Unit)? = null

    private var signedIn: Boolean = allowSignIn

    override fun isConfigured(): Boolean = true

    override fun status(): ProviderStatus =
        if (signedIn) ProviderStatus(AuthState.SIGNED_IN, accountId = ACCOUNT_ID)
        else ProviderStatus(AuthState.SIGNED_OUT)

    override fun profile(): Map<String, Any?>? = if (signedIn) PROFILE else null

    override fun signIn(activity: Activity?, onResult: (AuthFlowResult) -> Unit) {
        if (!allowSignIn) {
            onResult(
                AuthFlowResult(
                    ok = false,
                    state = AuthState.ERROR,
                    code = "E_AUTH",
                    message = "Offline sign-in is disabled in this build",
                ),
            )
            return
        }
        signedIn = true
        eventSink?.invoke("authState", mapOf("state" to "signed_in", "accountId" to ACCOUNT_ID))
        eventSink?.invoke("profileChanged", PROFILE)
        onResult(AuthFlowResult(ok = true, state = AuthState.SIGNED_IN))
    }

    override fun signOut(onComplete: (AuthFlowResult) -> Unit) {
        signedIn = false
        eventSink?.invoke("authState", mapOf("state" to "signed_out"))
        onComplete(AuthFlowResult(ok = true, state = AuthState.SIGNED_OUT))
    }

    companion object {
        const val PLAYER_NAME = "Player"
        val ACCOUNT_ID: String =
            UUID.nameUUIDFromBytes("OfflinePlayer:$PLAYER_NAME".toByteArray()).toString()
        val PROFILE: Map<String, Any?> = mapOf(
            "id" to ACCOUNT_ID,
            "name" to PLAYER_NAME,
            "skinUrl" to null,
            "skinVariant" to null,
            "capeUrl" to null,
            "updatedAt" to 0L,
            "offline" to true,
        )
    }
}
