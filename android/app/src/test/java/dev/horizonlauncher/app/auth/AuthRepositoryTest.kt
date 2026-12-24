package dev.horizonlauncher.app.auth

import java.util.concurrent.Executor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AuthRepositoryTest {
    private val directExecutor = Executor { it.run() }

    private class FakeProvider(
        var configured: Boolean = true,
        var result: AuthFlowResult = AuthFlowResult(true, AuthState.SIGNED_IN),
        var signOutResult: AuthFlowResult = AuthFlowResult(true, AuthState.SIGNED_OUT),
        var profile: Map<String, Any?>? = mapOf("id" to "player", "name" to "Player"),
    ) : AccountProvider {
        override val mode = AuthMode.OFFLINE
        override var eventSink: ((String, Map<String, Any?>) -> Unit)? = null
        var signOutCalls = 0

        override fun isConfigured(): Boolean = configured
        override fun status(): ProviderStatus = ProviderStatus(AuthState.SIGNED_OUT)
        override fun profile(): Map<String, Any?>? = profile
        override fun signIn(activity: android.app.Activity?, onResult: (AuthFlowResult) -> Unit) =
            onResult(result)

        override fun signOut(onComplete: (AuthFlowResult) -> Unit) {
            signOutCalls++
            onComplete(signOutResult)
        }
    }

    private class FakeTokenStore : AuthTokenStore {
        val values = mutableMapOf<String, String>()
        var cleared = false
        override fun get(name: String): String? = values[name]
        override fun put(name: String, token: String) {
            values[name] = token
        }

        override fun clear() {
            values.clear()
            cleared = true
        }
    }

    private class FakeProfileStore : AuthProfileStore {
        var profile: MinecraftProfile? = null
        var accountId: String? = null
        var cleared = false
        override fun save(profile: MinecraftProfile, accountId: String?) {
            this.profile = profile
            this.accountId = accountId
        }

        override fun get(expectedAccountId: String?): MinecraftProfile? = profile
        override fun clear() {
            profile = null
            cleared = true
        }
    }

    private val profile = MinecraftProfile(
        id = "uuid",
        name = "Player",
        skinUrl = null,
        skinVariant = null,
        capeUrl = null,
        updatedAt = 1L,
    )

    private fun repository(
        provider: AccountProvider,
        tokens: FakeTokenStore = FakeTokenStore(),
        profiles: FakeProfileStore = FakeProfileStore(),
        refresher: MinecraftSessionRefresher? = null,
        events: MutableList<Pair<String, Map<String, Any?>>> = mutableListOf(),
        clock: () -> Long = { 1_000L },
    ) = AuthRepository(
        provider = provider,
        tokenStore = tokens,
        profileStore = profiles,
        refresher = refresher,
        executor = directExecutor,
        clock = clock,
        emit = { type, payload -> events += type to payload },
    )

    @Test
    fun successfulSignInMovesToSignedInAndEmitsProfile() {
        val events = mutableListOf<Pair<String, Map<String, Any?>>>()
        val repository = repository(FakeProvider(), events = events)

        val result = repository.signIn(null)

        assertTrue(result.ok)
        assertEquals("signed_in", repository.statusData()["state"])
        assertEquals("OFFLINE", repository.statusData()["mode"])
        assertTrue(events.any { it.first == "profileChanged" })
        assertEquals(1, events.count { it.first == "authState" && it.second["state"] == "signed_in" })
    }

    @Test
    fun unconfiguredProviderRejectsWithoutEnteringSigningIn() {
        val events = mutableListOf<Pair<String, Map<String, Any?>>>()
        val repository = repository(FakeProvider(configured = false), events = events)

        val result = repository.signIn(null)

        assertEquals("E_AUTH", result.errorCode)
        assertEquals("signed_out", repository.statusData()["state"])
        assertTrue(events.none { it.second["state"] == "signing_in" })
    }

    @Test
    fun failedSignInEndsInErrorState() {
        val provider = FakeProvider(
            result = AuthFlowResult(false, AuthState.ERROR, "E_AUTH", "Microsoft sign-in failed"),
        )
        val repository = repository(provider)

        repository.signIn(null)

        assertEquals("error", repository.statusData()["state"])
        assertEquals("Microsoft sign-in failed", repository.statusData()["error"])
    }

    @Test
    fun expiredMinecraftTokenIsRefreshedAndStored() {
        val tokens = FakeTokenStore().apply {
            values["minecraft_access"] = "old-token"
            values["minecraft_access_expiry"] = "100"
            values["microsoft_access"] = "ms-token"
        }
        val profiles = FakeProfileStore()
        val refresher = MinecraftSessionRefresher { token ->
            assertEquals("ms-token", token)
            MinecraftSession("new-token", 9_999L, profile)
        }
        val repository = repository(FakeProvider(), tokens, profiles, refresher)

        assertTrue(repository.ensureSessionFresh())
        assertEquals("new-token", tokens.values["minecraft_access"])
        assertEquals("9999", tokens.values["minecraft_access_expiry"])
        assertEquals(profile, profiles.profile)
    }

    @Test
    fun failedRefreshSignsOutAndNeverLeaksTokens() {
        val tokens = FakeTokenStore().apply {
            values["minecraft_access"] = "old-token"
            values["minecraft_access_expiry"] = "100"
            values["microsoft_access"] = "ms-token"
        }
        val events = mutableListOf<Pair<String, Map<String, Any?>>>()
        val repository = repository(
            FakeProvider(),
            tokens,
            refresher = MinecraftSessionRefresher { throw AuthChainException("E_AUTH", "refresh failed") },
            events = events,
        )

        assertFalse(repository.ensureSessionFresh())
        assertEquals("signed_out", repository.statusData()["state"])
        val serialized = events.joinToString { it.second.toString() }
        assertFalse(serialized.contains("old-token"))
        assertFalse(serialized.contains("ms-token"))
    }

    @Test
    fun validUnexpiredSessionNeedsNoRefresh() {
        val tokens = FakeTokenStore().apply {
            values["minecraft_access"] = "token"
            values["minecraft_access_expiry"] = "2000"
        }
        var refreshCalls = 0
        val repository = repository(
            FakeProvider(),
            tokens,
            refresher = MinecraftSessionRefresher {
                refreshCalls++
                MinecraftSession("unused", 0L, profile)
            },
        )

        assertTrue(repository.ensureSessionFresh())
        assertEquals(0, refreshCalls)
    }

    @Test
    fun signOutClearsTokensAndProfile() {
        val tokens = FakeTokenStore().apply { values["minecraft_access"] = "token" }
        val profiles = FakeProfileStore()
        val repository = repository(FakeProvider(), tokens, profiles)

        var result: dev.horizonlauncher.app.bridge.BridgeResult? = null
        repository.signOut { result = it }

        assertTrue(result?.ok == true)
        assertTrue(tokens.cleared)
        assertTrue(profiles.cleared)
        assertEquals("signed_out", repository.statusData()["state"])
        assertNull(tokens.values["minecraft_access"])
    }

    @Test
    fun signOutIsIdempotent() {
        val tokens = FakeTokenStore().apply { values["minecraft_access"] = "token" }
        val profiles = FakeProfileStore()
        val provider = FakeProvider()
        val events = mutableListOf<Pair<String, Map<String, Any?>>>()
        val repository = repository(provider, tokens, profiles, events = events)

        var first: dev.horizonlauncher.app.bridge.BridgeResult? = null
        var second: dev.horizonlauncher.app.bridge.BridgeResult? = null
        repository.signOut { first = it }
        repository.signOut { second = it }

        assertTrue(first?.ok == true)
        assertTrue(second?.ok == true)
        assertEquals(2, provider.signOutCalls)
        assertTrue(tokens.cleared)
        assertTrue(profiles.cleared)
        assertEquals("signed_out", repository.statusData()["state"])
    }

    @Test
    fun signOutClearsLocalCopiesEvenWhenProviderReportsError() {
        val tokens = FakeTokenStore().apply { values["minecraft_access"] = "token" }
        val profiles = FakeProfileStore()
        val provider = FakeProvider(
            signOutResult = AuthFlowResult(false, AuthState.ERROR, "E_AUTH", "MSAL sign-out failed"),
        )
        val repository = repository(provider, tokens, profiles)

        var result: dev.horizonlauncher.app.bridge.BridgeResult? = null
        repository.signOut { result = it }

        assertEquals("E_AUTH", result?.errorCode)
        assertTrue(tokens.cleared)
        assertTrue(profiles.cleared)
        assertEquals("signed_out", repository.statusData()["state"])
    }
}
