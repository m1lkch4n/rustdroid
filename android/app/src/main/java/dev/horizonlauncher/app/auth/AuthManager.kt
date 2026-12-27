package dev.horizonlauncher.app.auth

import android.app.Activity
import android.content.Context
import com.microsoft.identity.client.AcquireTokenSilentParameters
import com.microsoft.identity.client.AuthenticationCallback
import com.microsoft.identity.client.IAccount
import com.microsoft.identity.client.IAuthenticationResult
import com.microsoft.identity.client.IPublicClientApplication
import com.microsoft.identity.client.ISingleAccountPublicClientApplication
import com.microsoft.identity.client.PublicClientApplication
import com.microsoft.identity.client.SignInParameters
import com.microsoft.identity.client.SilentAuthenticationCallback
import com.microsoft.identity.client.exception.MsalClientException
import com.microsoft.identity.client.exception.MsalException
import com.microsoft.identity.client.exception.MsalUiRequiredException
import dev.horizonlauncher.app.BuildConfig
import dev.horizonlauncher.app.R
import dev.horizonlauncher.app.bridge.BridgeResult
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * MSAL owner: single-account public client, authorization code + PKCE in the
 * system browser, then the Xbox/Minecraft token chain. Tokens stay in
 * [EncryptedTokenStore]; only sanitized state/profile events leave this class.
 */
class AuthManager(
    context: Context,
    private val tokenStore: EncryptedTokenStore,
    private val profileStore: ProfileStore,
    private val emit: (String, Map<String, Any?>) -> Unit,
) {
    private val appContext = context.applicationContext
    private val lock = Any()
    private val clientWaiters =
        mutableListOf<(ISingleAccountPublicClientApplication?) -> Unit>()
    private val networkExecutor = Executors.newSingleThreadExecutor()
    private val minecraftAuthService = MinecraftAuthService()
    private val configured = AuthConfig.isConfigured(
        BuildConfig.HORIZON_MS_CLIENT_ID,
        BuildConfig.HORIZON_MS_REDIRECT_SIGNATURE,
    )
    private val authGeneration = AtomicLong(0)

    @Volatile
    private var singleAccountApp: ISingleAccountPublicClientApplication? = null

    private var isCreatingApp = false
    @Volatile
    private var state = STATE_SIGNED_OUT
    @Volatile
    private var accountId: String? = null
    @Volatile
    private var stateError: String? = null

    init {
        if (configured) {
            withClient(::restoreCurrentAccount)
        }
    }

    fun isConfigured(): Boolean = configured

    fun statusData(): Map<String, Any?> = buildMap {
        put("state", state)
        accountId?.let { put("accountId", it) }
        stateError?.let { put("error", it) }
    }

    fun profileData(): Map<String, Any?>? =
        profileStore.get(accountId)?.toContractData()

    fun signIn(activity: Activity): BridgeResult {
        if (!configured) {
            return BridgeResult.error("E_AUTH", "Microsoft sign-in is not configured")
        }
        if (state == STATE_SIGNING_IN) {
            return BridgeResult.success(mapOf("state" to STATE_SIGNING_IN))
        }
        val generation = authGeneration.incrementAndGet()
        updateState(STATE_SIGNING_IN)
        withClient { app ->
            if (generation != authGeneration.get()) return@withClient
            if (app == null) {
                failAuthentication("Microsoft sign-in could not be initialized")
                return@withClient
            }

            runCatching {
                app.signIn(
                    SignInParameters.builder()
                        .withActivity(activity)
                        .withScopes(SCOPES)
                        .withCallback(authenticationCallback(generation))
                        .build(),
                )
            }.onFailure {
                if (generation == authGeneration.get()) {
                    failAuthentication("Microsoft sign-in could not be started")
                }
            }
        }
        return BridgeResult.success(mapOf("state" to STATE_SIGNING_IN))
    }

    /**
     * Signs out of MSAL and clears local copies. Idempotent; even if MSAL
     * reports an error, local state is cleared and the result is signed_out.
     */
    fun signOut(onComplete: (BridgeResult) -> Unit) {
        authGeneration.incrementAndGet()
        withClient { app ->
            if (app == null) {
                completeSignOut(onComplete)
                return@withClient
            }

            val completed = AtomicBoolean(false)
            val finish = {
                if (completed.compareAndSet(false, true)) completeSignOut(onComplete)
            }
            val callback = object : ISingleAccountPublicClientApplication.SignOutCallback {
                override fun onSignOut() = finish()

                override fun onError(exception: MsalException) = finish()
            }
            val started = runCatching { app.signOut(callback) }.isSuccess
            if (!started) finish()
        }
    }

    /** Acquires a fresh Microsoft access token from the MSAL cache silently. */
    fun acquireMicrosoftTokenSilent(callback: (String?) -> Unit) {
        if (!configured) {
            callback(null)
            return
        }
        withClient { app ->
            if (app == null) {
                callback(null)
                return@withClient
            }
            val completed = AtomicBoolean(false)
            val done: (String?) -> Unit = { token ->
                if (completed.compareAndSet(false, true)) callback(token)
            }
            val started = runCatching {
                app.getCurrentAccountAsync(
                    object : ISingleAccountPublicClientApplication.CurrentAccountCallback {
                        override fun onAccountLoaded(currentAccount: IAccount?) {
                            acquireSilent(app, currentAccount, done)
                        }

                        override fun onAccountChanged(
                            priorAccount: IAccount?,
                            currentAccount: IAccount?,
                        ) {
                            acquireSilent(app, currentAccount, done)
                        }

                        override fun onError(exception: MsalException) {
                            done(null)
                        }
                    },
                )
            }.isSuccess
            if (!started) done(null)
        }
    }

    private fun acquireSilent(
        app: ISingleAccountPublicClientApplication,
        account: IAccount?,
        done: (String?) -> Unit,
    ) {
        if (account == null) {
            done(null)
            return
        }
        val started = runCatching {
            app.acquireTokenSilentAsync(
                AcquireTokenSilentParameters.Builder()
                    .forAccount(account)
                    .fromAuthority(CONSUMERS_AUTHORITY)
                    .withScopes(SCOPES)
                    .withCallback(
                        object : SilentAuthenticationCallback {
                            override fun onSuccess(authenticationResult: IAuthenticationResult) {
                                val token = authenticationResult.accessToken
                                if (!token.isNullOrBlank()) {
                                    try {
                                        tokenStore.put(TOKEN_MICROSOFT_ACCESS, token)
                                    } catch (_: Exception) {
                                        // Keep the fresh token in memory even if storage fails.
                                    }
                                    done(token)
                                } else {
                                    done(null)
                                }
                            }

                            override fun onError(exception: MsalException) {
                                done(null)
                            }
                        },
                    )
                    .build(),
            )
        }.isSuccess
        if (!started) done(null)
    }

    private fun restoreCurrentAccount(app: ISingleAccountPublicClientApplication?) {
        if (app == null) return
        val generation = authGeneration.get()
        val started = runCatching {
            app.getCurrentAccountAsync(
                object : ISingleAccountPublicClientApplication.CurrentAccountCallback {
                    override fun onAccountLoaded(currentAccount: IAccount?) {
                        if (generation == authGeneration.get()) restoreAccount(app, currentAccount, generation)
                    }

                    override fun onAccountChanged(
                        priorAccount: IAccount?,
                        currentAccount: IAccount?,
                    ) {
                        if (generation != authGeneration.get()) return
                        if (priorAccount?.id != currentAccount?.id) clearLocalAccount()
                        restoreAccount(app, currentAccount, generation)
                    }

                    override fun onError(exception: MsalException) {
                        if (generation == authGeneration.get()) updateState(STATE_SIGNED_OUT)
                    }
                },
            )
        }.isSuccess
        if (!started) updateState(STATE_SIGNED_OUT)
    }

    private fun authenticationCallback(generation: Long) = object : AuthenticationCallback {
        override fun onSuccess(authenticationResult: IAuthenticationResult) {
            if (generation != authGeneration.get()) return
            exchangeMicrosoftToken(authenticationResult, generation)
        }

        override fun onError(exception: MsalException) {
            if (generation != authGeneration.get()) return
            val (code, message) = authFailure(exception)
            failAuthentication(message, code)
        }

        override fun onCancel() {
            if (generation != authGeneration.get()) return
            clearLocalAccount()
            updateState(STATE_SIGNED_OUT)
        }
    }

    private fun authFailure(exception: MsalException): Pair<String, String> = when {
        exception is MsalClientException &&
            exception.errorCode in setOf("device_network_not_available", "network") ->
            "E_NETWORK" to "Network unavailable during Microsoft sign-in"
        exception is MsalUiRequiredException ->
            "E_AUTH" to "Microsoft sign-in must be completed interactively"
        else -> "E_AUTH" to "Microsoft sign-in failed"
    }

    private fun restoreAccount(
        app: ISingleAccountPublicClientApplication,
        account: IAccount?,
        generation: Long,
    ) {
        if (account == null) {
            clearLocalAccount()
            updateState(STATE_SIGNED_OUT)
            return
        }

        accountId = account.id
        if (profileStore.get(account.id) != null) {
            updateState(STATE_SIGNED_IN)
            return
        }

        val started = runCatching {
            app.acquireTokenSilentAsync(
                AcquireTokenSilentParameters.Builder()
                    .forAccount(account)
                    .fromAuthority(CONSUMERS_AUTHORITY)
                    .withScopes(SCOPES)
                    .withCallback(
                        object : SilentAuthenticationCallback {
                            override fun onSuccess(authenticationResult: IAuthenticationResult) {
                                if (generation == authGeneration.get()) {
                                    exchangeMicrosoftToken(authenticationResult, generation)
                                }
                            }

                            override fun onError(exception: MsalException) {
                                if (generation != authGeneration.get()) return
                                clearLocalAccount()
                                updateState(STATE_SIGNED_OUT, "Sign in again to load the Minecraft profile")
                            }
                        },
                    )
                    .build(),
            )
        }.isSuccess
        if (!started && generation == authGeneration.get()) {
            clearLocalAccount()
            updateState(STATE_SIGNED_OUT, "Sign in again to load the Minecraft profile")
        }
    }

    private fun exchangeMicrosoftToken(
        authenticationResult: IAuthenticationResult,
        generation: Long,
    ) {
        val microsoftAccessToken = authenticationResult.accessToken
        if (microsoftAccessToken.isNullOrBlank()) {
            failAuthentication("Microsoft sign-in did not return an access token")
            return
        }
        val signedInAccountId = authenticationResult.account.id
        networkExecutor.execute {
            if (generation != authGeneration.get()) return@execute
            val result = runCatching {
                val session = minecraftAuthService.authenticate(microsoftAccessToken)
                if (generation != authGeneration.get()) {
                    throw SupersededAuthException()
                }
                tokenStore.put(TOKEN_MICROSOFT_ACCESS, microsoftAccessToken)
                tokenStore.put(TOKEN_MINECRAFT_ACCESS, session.accessToken)
                tokenStore.put(
                    TOKEN_MINECRAFT_EXPIRY,
                    session.expiresAtEpochSeconds.toString(),
                )
                profileStore.save(session.profile, signedInAccountId)
                session to signedInAccountId
            }
            if (generation != authGeneration.get()) return@execute
            result.onSuccess { (session, id) ->
                accountId = id
                updateState(STATE_SIGNED_IN)
                emit("profileChanged", session.profile.toContractData())
            }.onFailure { failure ->
                val chainFailure = failure as? AuthChainException
                val code = chainFailure?.code ?: "E_AUTH"
                val message =
                    chainFailure?.safeMessage ?: "Microsoft/Minecraft authentication failed"
                clearLocalAccount()
                updateState(STATE_ERROR, message)
                emit("error", mapOf("code" to code, "message" to message, "fatal" to false))
            }
        }
    }

    private fun withClient(callback: (ISingleAccountPublicClientApplication?) -> Unit) {
        val current = singleAccountApp
        if (current != null) {
            callback(current)
            return
        }
        if (!configured) {
            callback(null)
            return
        }

        val startCreation: Boolean
        synchronized(lock) {
            singleAccountApp?.let {
                callback(it)
                return
            }
            clientWaiters += callback
            startCreation = !isCreatingApp
            if (startCreation) isCreatingApp = true
        }
        if (!startCreation) return

        val started = runCatching {
            PublicClientApplication.createSingleAccountPublicClientApplication(
                appContext,
                R.raw.msal_config,
                object : IPublicClientApplication.ISingleAccountApplicationCreatedListener {
                    override fun onCreated(application: ISingleAccountPublicClientApplication) {
                        val waiters: List<(ISingleAccountPublicClientApplication?) -> Unit>
                        synchronized(lock) {
                            singleAccountApp = application
                            isCreatingApp = false
                            waiters = clientWaiters.toList()
                            clientWaiters.clear()
                        }
                        waiters.forEach { it(application) }
                    }

                    override fun onError(exception: MsalException) {
                        val waiters: List<(ISingleAccountPublicClientApplication?) -> Unit>
                        synchronized(lock) {
                            isCreatingApp = false
                            waiters = clientWaiters.toList()
                            clientWaiters.clear()
                        }
                        waiters.forEach { it(null) }
                    }
                },
            )
        }.isSuccess
        if (!started) {
            val waiters: List<(ISingleAccountPublicClientApplication?) -> Unit>
            synchronized(lock) {
                isCreatingApp = false
                waiters = clientWaiters.toList()
                clientWaiters.clear()
            }
            waiters.forEach { it(null) }
        }
    }

    private fun completeSignOut(onComplete: (BridgeResult) -> Unit) {
        clearLocalAccount()
        updateState(STATE_SIGNED_OUT)
        onComplete(BridgeResult.success(mapOf("state" to STATE_SIGNED_OUT)))
    }

    private fun failAuthentication(message: String, code: String = "E_AUTH") {
        clearLocalAccount()
        updateState(STATE_ERROR, message)
        emit("error", mapOf("code" to code, "message" to message, "fatal" to false))
    }

    private fun clearLocalAccount() {
        profileStore.clear()
        tokenStore.clear()
        accountId = null
    }

    private fun updateState(newState: String, error: String? = null) {
        state = newState
        stateError = error
        emit(
            "authState",
            buildMap {
                put("state", newState)
                accountId?.let { put("accountId", it) }
                error?.let { put("error", it) }
            },
        )
    }

    private class SupersededAuthException : Exception()

    private companion object {
        val SCOPES = listOf("XboxLive.signin", "offline_access")
        const val CONSUMERS_AUTHORITY = "https://login.microsoftonline.com/consumers"
        const val TOKEN_MICROSOFT_ACCESS = "microsoft_access"
        const val TOKEN_MINECRAFT_ACCESS = "minecraft_access"
        const val TOKEN_MINECRAFT_EXPIRY = "minecraft_access_expiry"
        const val STATE_SIGNED_OUT = "signed_out"
        const val STATE_SIGNING_IN = "signing_in"
        const val STATE_SIGNED_IN = "signed_in"
        const val STATE_ERROR = "error"
    }
}
