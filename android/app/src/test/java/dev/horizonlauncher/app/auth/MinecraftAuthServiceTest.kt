package dev.horizonlauncher.app.auth

import com.google.gson.JsonParser
import java.io.IOException
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MinecraftAuthServiceTest {
    private data class Reply(val code: Int, val body: String, val error: IOException? = null)

    private data class Captured(val path: String, val body: String, val auth: String?)

    private val captured = mutableListOf<Captured>()

    private fun service(handler: (String) -> Reply): MinecraftAuthService {
        val client = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val request = chain.request()
                val buffer = Buffer()
                request.body?.writeTo(buffer)
                captured += Captured(
                    path = request.url.encodedPath,
                    body = buffer.readUtf8(),
                    auth = request.header("Authorization"),
                )
                val reply = handler(request.url.encodedPath)
                if (reply.error != null) throw reply.error
                Response.Builder()
                    .request(request)
                    .protocol(Protocol.HTTP_1_1)
                    .code(reply.code)
                    .message("test")
                    .body(reply.body.toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()
        return MinecraftAuthService(client) { 1_000L }
    }

    private fun successReply(path: String): Reply = when {
        path.endsWith("/user/authenticate") -> Reply(
            200,
            """{"Token":"xbl-token","DisplayClaims":{"xui":[{"uhs":"uhs-123"}]}}""",
        )
        path.endsWith("/xsts/authorize") -> Reply(200, """{"Token":"xsts-token"}""")
        path.endsWith("/authentication/login_with_xbox") ->
            Reply(200, """{"access_token":"mc-token","expires_in":3600}""")
        path.endsWith("/entitlements/mcstore") ->
            Reply(200, """{"items":[{"name":"game_minecraft"}]}""")
        path.endsWith("/minecraft/profile") -> Reply(
            200,
            """{"id":"0123456789abcdef0123456789abcdef","name":"HorizonTest",
               "skins":[{"state":"ACTIVE","variant":"SLIM","url":"https://textures.minecraft.net/texture/skin-test"}],
               "capes":[]}""",
        )
        else -> Reply(404, "{}")
    }

    @Test
    fun fullChainSendsCorrectPayloadsAndParsesProfile() {
        val session = service(::successReply).authenticate("ms-access-token")

        assertEquals(
            listOf(
                "/user/authenticate",
                "/xsts/authorize",
                "/authentication/login_with_xbox",
                "/entitlements/mcstore",
                "/minecraft/profile",
            ),
            captured.map { it.path },
        )
        val xbl = JsonParser.parseString(captured[0].body).asJsonObject
        assertEquals("RPS", xbl.getAsJsonObject("Properties").get("AuthMethod").asString)
        assertEquals(
            "d=ms-access-token",
            xbl.getAsJsonObject("Properties").get("RpsTicket").asString,
        )
        assertEquals("JWT", xbl.get("TokenType").asString)

        val xsts = JsonParser.parseString(captured[1].body).asJsonObject
        assertEquals("rp://api.minecraftservices.com/", xsts.get("RelyingParty").asString)
        assertEquals(
            "xbl-token",
            xsts.getAsJsonObject("Properties").getAsJsonArray("UserTokens")[0].asString,
        )

        val login = JsonParser.parseString(captured[2].body).asJsonObject
        assertEquals("XBL3.0 x=uhs-123;xsts-token", login.get("identityToken").asString)
        assertEquals("Bearer mc-token", captured[3].auth)
        assertEquals("Bearer mc-token", captured[4].auth)

        assertEquals("mc-token", session.accessToken)
        assertEquals(1_000L + 3_600L, session.expiresAtEpochSeconds)
        assertEquals("01234567-89ab-cdef-0123-456789abcdef", session.profile.id)
        assertEquals("HorizonTest", session.profile.name)
        assertEquals("slim", session.profile.skinVariant)
        assertEquals("https://textures.minecraft.net/texture/skin-test", session.profile.skinUrl)
    }

    @Test
    fun xstsNoXboxAccountMapsToNoAccount() {
        val error = runCatching {
            service {
                if (it.endsWith("/xsts/authorize")) {
                    Reply(401, """{"XErr":2148916233,"Message":"no xbox"}""")
                } else {
                    successReply(it)
                }
            }.authenticate("ms")
        }.exceptionOrNull() as AuthChainException
        assertEquals("E_NO_ACCOUNT", error.code)
        assertTrue(error.safeMessage.contains("Xbox profile"))
    }

    @Test
    fun xstsChildAccountMapsToAuthError() {
        val error = runCatching {
            service {
                if (it.endsWith("/xsts/authorize")) {
                    Reply(401, """{"XErr":2148916238}""")
                } else {
                    successReply(it)
                }
            }.authenticate("ms")
        }.exceptionOrNull() as AuthChainException
        assertEquals("E_AUTH", error.code)
        assertTrue(error.safeMessage.contains("family approval"))
    }

    @Test
    fun entitlementsEmptyMeansNoMinecraftAccount() {
        val error = runCatching {
            service {
                if (it.endsWith("/entitlements/mcstore")) Reply(200, """{"items":[]}""")
                else successReply(it)
            }.authenticate("ms")
        }.exceptionOrNull() as AuthChainException
        assertEquals("E_NO_ACCOUNT", error.code)
    }

    @Test
    fun missingMinecraftProfileMapsToNoAccount() {
        val error = runCatching {
            service {
                if (it.endsWith("/minecraft/profile")) Reply(404, """{"error":"NOT_FOUND"}""")
                else successReply(it)
            }.authenticate("ms")
        }.exceptionOrNull() as AuthChainException
        assertEquals("E_NO_ACCOUNT", error.code)
    }

    @Test
    fun rejectedMinecraftProfileMapsToAuthErrorWithoutTokenLeak() {
        val error = runCatching {
            service {
                if (it.endsWith("/minecraft/profile")) Reply(200, """{"id":"bad","name":"X"}""")
                else successReply(it)
            }.authenticate("ms-secret-token")
        }.exceptionOrNull() as AuthChainException
        assertEquals("E_AUTH", error.code)
        assertFalse(error.safeMessage.contains("ms-secret-token"))
        assertFalse(error.safeMessage.contains("mc-token"))
    }

    @Test
    fun networkFailureMapsToNetworkError() {
        val error = runCatching {
            service { Reply(200, "", IOException("offline")) }.authenticate("ms")
        }.exceptionOrNull() as AuthChainException
        assertEquals("E_NETWORK", error.code)
    }

    @Test
    fun serverErrorsMapToNetworkError() {
        val error = runCatching {
            service {
                if (it.endsWith("/entitlements/mcstore")) Reply(503, "unavailable")
                else successReply(it)
            }.authenticate("ms")
        }.exceptionOrNull() as AuthChainException
        assertEquals("E_NETWORK", error.code)
    }

    @Test
    fun xboxAuthRejectedMapsToAuthError() {
        val error = runCatching {
            service {
                if (it.endsWith("/user/authenticate")) Reply(401, """{"error":"invalid"}""")
                else successReply(it)
            }.authenticate("expired-ms-token")
        }.exceptionOrNull() as AuthChainException
        assertEquals("E_AUTH", error.code)
        assertFalse(error.safeMessage.contains("expired-ms-token"))
    }

    @Test
    fun blankMicrosoftTokenIsRejectedBeforeNetwork() {
        val error = runCatching {
            service(::successReply).authenticate("  ")
        }.exceptionOrNull() as AuthChainException
        assertEquals("E_AUTH", error.code)
        assertTrue(captured.isEmpty())
    }
}
