package dev.horizonlauncher.app.auth

import android.app.Activity
import android.content.Context
import android.os.Looper
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Real Microsoft OAuth backend. All MSAL work stays in [AuthManager]; this
 * adapter only translates its callback API into [AccountProvider] results and
 * forwards sanitized events to [AuthRepository].
 */
class MsalAccountProvider(
    context: Context,
    private val tokenStore: EncryptedTokenStore,
    private val profileStore: ProfileStore,
) : AccountProvider {
    override val mode: AuthMode = AuthMode.MSAL
    override var eventSink: ((String, Map<String, Any?>) -> Unit)? = null

    // Written by signIn and read by the MSAL callback; may run on different threads.
    private val pendingLock = Any()
    @Volatile
    private var pendingSignIn: ((AuthFlowResult) -> Unit)? = null

    private val manager = AuthManager(
        context,
        tokenStore,
        profileStore,
    ) { type, payload ->
        val state = payload["state"] as? String
        if (type == "authState") {
            val pending = synchronized(pendingLock) {
                if (state != "signing_in") pendingSignIn.also { pendingSignIn = null } else null
            }
            if (pending != null) {
                pending(
                    AuthFlowResult(
                        ok = state == "signed_in",
                        state = stateOf(state),
                        code = if (state == "signed_in") null else "E_AUTH",
                        message = (payload["error"] as? String)?.take(160),
                    ),
                )
            }
        }
        eventSink?.invoke(type, payload)
    }

    override fun isConfigured(): Boolean = manager.isConfigured()

    /**
     * Blocking silent token lookup for [AuthRepository]'s session refresher.
     * Runs off the main thread on the auth executor; returns the stored token
     * fallback (null) when MSAL has no cached account or times out.
     */
    fun freshMicrosoftAccessToken(timeoutSeconds: Long = 20L): String? {
        if (Looper.myLooper() == Looper.getMainLooper()) return null
        val latch = CountDownLatch(1)
        val result = AtomicReference<String?>(null)
        manager.acquireMicrosoftTokenSilent { token ->
            result.set(token)
            latch.countDown()
        }
        latch.await(timeoutSeconds, TimeUnit.SECONDS)
        return result.get()?.takeIf { it.isNotBlank() }
    }

    override fun status(): ProviderStatus {
        val data = manager.statusData()
        return ProviderStatus(
            state = stateOf(data["state"] as? String) ?: AuthState.SIGNED_OUT,
            accountId = data["accountId"] as? String,
            error = data["error"] as? String,
        )
    }

    override fun profile(): Map<String, Any?>? = manager.profileData()

    override fun signIn(activity: Activity?, onResult: (AuthFlowResult) -> Unit) {
        if (activity == null) {
            onResult(AuthFlowResult(false, AuthState.ERROR, "E_AUTH", "No activity for sign-in"))
            return
        }
        if (!isConfigured()) {
            onResult(
                AuthFlowResult(
                    false,
                    AuthState.ERROR,
                    "E_AUTH",
                    "Microsoft sign-in is not configured",
                ),
            )
            return
        }
        synchronized(pendingLock) { pendingSignIn = onResult }
        val result = manager.signIn(activity)
        if (!result.ok) {
            synchronized(pendingLock) { pendingSignIn = null }
            onResult(
                AuthFlowResult(
                    false,
                    AuthState.ERROR,
                    result.errorCode ?: "E_AUTH",
                    result.errorMessage?.take(160) ?: "Microsoft sign-in could not be started",
                ),
            )
        }
    }

    override fun signOut(onComplete: (AuthFlowResult) -> Unit) {
        // The contract says auth.signOut cancels a pending interactive sign-in.
        val pending = synchronized(pendingLock) {
            pendingSignIn.also { pendingSignIn = null }
        }
        pending?.invoke(AuthFlowResult(false, AuthState.SIGNED_OUT))
        manager.signOut { result ->
            onComplete(
                if (result.ok) {
                    AuthFlowResult(true, AuthState.SIGNED_OUT)
                } else {
                    AuthFlowResult(
                        false,
                        AuthState.ERROR,
                        result.errorCode ?: "E_AUTH",
                        result.errorMessage?.take(160),
                    )
                },
            )
        }
    }

    private fun stateOf(raw: String?): AuthState = when (raw) {
        "signing_in" -> AuthState.SIGNING_IN
        "signed_in" -> AuthState.SIGNED_IN
        "error" -> AuthState.ERROR
        else -> AuthState.SIGNED_OUT
    }
}
