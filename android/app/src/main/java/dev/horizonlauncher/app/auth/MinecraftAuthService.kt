package dev.horizonlauncher.app.auth

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

data class MinecraftSession(
    val accessToken: String,
    val expiresAtEpochSeconds: Long,
    val profile: MinecraftProfile,
)

class MinecraftAuthService(
    private val httpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .callTimeout(60, TimeUnit.SECONDS)
        .build(),
    private val clock: () -> Long = { System.currentTimeMillis() / 1000L },
) {
    fun authenticate(microsoftAccessToken: String): MinecraftSession {
        if (microsoftAccessToken.isBlank()) {
            throw AuthChainException("E_AUTH", "Microsoft access token is missing")
        }
        try {
            val xbl = postJson(
                XBOX_AUTH_URL,
                jsonObject(
                    "Properties" to jsonObject(
                        "AuthMethod" to "RPS",
                        "SiteName" to "user.auth.xboxlive.com",
                        "RpsTicket" to "d=$microsoftAccessToken",
                    ),
                    "RelyingParty" to "http://auth.xboxlive.com",
                    "TokenType" to "JWT",
                ),
            )
            val xblToken = xbl.string("Token")?.takeIf { it.isNotBlank() }
                ?: throw AuthChainException("E_AUTH", "Xbox authentication failed")
            val userHash = xbl.objectAt("DisplayClaims")
                ?.arrayAt("xui")
                ?.firstOrNull()
                ?.asJsonObject
                ?.string("uhs")
                ?.takeIf { it.isNotBlank() }
                ?: throw AuthChainException("E_AUTH", "Xbox authentication failed")

            val xsts = postJson(
                XSTS_AUTH_URL,
                jsonObject(
                    "Properties" to jsonObject(
                        "SandboxId" to "RETAIL",
                        "UserTokens" to JsonArray().apply { add(xblToken) },
                    ),
                    "RelyingParty" to MINECRAFT_RELYING_PARTY,
                    "TokenType" to "JWT",
                ),
            )
            val xstsToken = xsts.string("Token")?.takeIf { it.isNotBlank() }
                ?: throw AuthChainException("E_AUTH", "Xbox authorization failed")
            val identityToken = "XBL3.0 x=$userHash;$xstsToken"

            val minecraftLogin = postJson(
                MINECRAFT_LOGIN_URL,
                jsonObject("identityToken" to identityToken),
            )
            val minecraftAccessToken = minecraftLogin.string("access_token")
                ?.takeIf { it.isNotBlank() }
                ?: throw AuthChainException("E_AUTH", "Minecraft authentication failed")
            val expiresIn = minecraftLogin.long("expires_in")
                ?.takeIf { it > 0L }
                ?: DEFAULT_MINECRAFT_TOKEN_TTL

            val entitlements = getJson(ENTITLEMENTS_URL, minecraftAccessToken)
            if (entitlements.arrayAt("items").isNullOrEmpty()) {
                throw AuthChainException("E_NO_ACCOUNT", "Minecraft Java entitlement not found")
            }

            val profileJson = getText(PROFILE_URL, minecraftAccessToken)
            val profile = try {
                MinecraftProfileParser.parse(profileJson)
            } catch (_: ProfileParseException) {
                throw AuthChainException("E_AUTH", "Minecraft profile could not be verified")
            }
            return MinecraftSession(
                accessToken = minecraftAccessToken,
                expiresAtEpochSeconds = clock() + expiresIn,
                profile = profile,
            )
        } catch (failure: AuthChainException) {
            throw failure
        } catch (_: IOException) {
            throw AuthChainException("E_NETWORK", "Could not reach Microsoft or Minecraft services")
        } catch (_: Exception) {
            throw AuthChainException("E_AUTH", "Microsoft/Minecraft authentication failed")
        }
    }

    private fun postJson(url: String, payload: JsonObject): JsonObject {
        val request = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .post(payload.toString().toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return executeJson(request)
    }

    private fun getJson(url: String, accessToken: String): JsonObject =
        JsonParser.parseString(getText(url, accessToken)).asJsonObject

    private fun getText(url: String, accessToken: String): String {
        val request = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .header("Authorization", "Bearer $accessToken")
            .get()
            .build()
        return execute(request)
    }

    private fun executeJson(request: Request): JsonObject =
        JsonParser.parseString(execute(request)).asJsonObject

    private fun execute(request: Request): String {
        httpClient.newCall(request).execute().use { response ->
            val body = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                throw AuthErrorMapping.forHttpFailure(
                    request.url.encodedPath,
                    response.code,
                    body,
                )
            }
            if (body.isBlank()) {
                throw AuthChainException("E_AUTH", "Authentication service returned no data")
            }
            return body
        }
    }

    private fun jsonObject(vararg values: Pair<String, Any?>): JsonObject {
        val result = JsonObject()
        values.forEach { (key, value) ->
            when (value) {
                is JsonObject -> result.add(key, value)
                is JsonArray -> result.add(key, value)
                is String -> result.addProperty(key, value)
                is Number -> result.addProperty(key, value)
                is Boolean -> result.addProperty(key, value)
                null -> result.add(key, null)
                else -> throw IllegalArgumentException("Unsupported JSON field type")
            }
        }
        return result
    }

    private fun JsonObject.string(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun JsonObject.long(name: String): Long? =
        runCatching {
            get(name)?.takeIf { it.isJsonPrimitive }?.asLong
        }.getOrNull()

    private fun JsonObject.objectAt(name: String): JsonObject? =
        get(name)?.takeIf { it.isJsonObject }?.asJsonObject

    private fun JsonObject.arrayAt(name: String): List<com.google.gson.JsonElement>? =
        get(name)?.takeIf { it.isJsonArray }?.asJsonArray?.toList()

    companion object {
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private const val XBOX_AUTH_URL = "https://user.auth.xboxlive.com/user/authenticate"
        private const val XSTS_AUTH_URL = "https://xsts.auth.xboxlive.com/xsts/authorize"
        private const val MINECRAFT_LOGIN_URL =
            "https://api.minecraftservices.com/authentication/login_with_xbox"
        private const val ENTITLEMENTS_URL = "https://api.minecraftservices.com/entitlements/mcstore"
        private const val PROFILE_URL = "https://api.minecraftservices.com/minecraft/profile"
        private const val MINECRAFT_RELYING_PARTY = "rp://api.minecraftservices.com/"
        private const val DEFAULT_MINECRAFT_TOKEN_TTL = 86_400L
    }
}

/** Maps XSTS/HTTP failures to contract error codes and token-free messages. */
object AuthErrorMapping {
    fun forHttpFailure(path: String, status: Int, body: String): AuthChainException {
        if (path.endsWith("/xsts/authorize")) {
            xErrFrom(body)?.let { return forXstsError(it) }
        }
        if (status == 429 || status >= 500) {
            return AuthChainException("E_NETWORK", "Authentication service is temporarily unavailable")
        }
        return when {
            path.endsWith("/entitlements/mcstore") && status == 404 ->
                AuthChainException("E_NO_ACCOUNT", "Minecraft Java entitlement not found")
            path.endsWith("/minecraft/profile") && (status == 404 || status == 400) ->
                AuthChainException("E_NO_ACCOUNT", "No Minecraft profile found for this account")
            path.endsWith("/user/authenticate") ->
                AuthChainException("E_AUTH", "Xbox authentication failed")
            path.endsWith("/xsts/authorize") ->
                AuthChainException("E_AUTH", "Xbox authorization failed")
            path.endsWith("/authentication/login_with_xbox") ->
                AuthChainException("E_AUTH", "Minecraft authentication failed")
            path.endsWith("/entitlements/mcstore") ->
                AuthChainException("E_AUTH", "Minecraft authentication failed")
            path.endsWith("/minecraft/profile") ->
                AuthChainException("E_AUTH", "Minecraft profile request was rejected")
            else -> AuthChainException("E_AUTH", "Authentication service rejected the request")
        }
    }

    fun forXstsError(xerr: Long): AuthChainException = when (xerr) {
        2_148_916_227L ->
            AuthChainException("E_AUTH", "Xbox account is suspended")
        2_148_916_233L ->
            AuthChainException("E_NO_ACCOUNT", "This Microsoft account has no Xbox profile")
        2_148_916_235L ->
            AuthChainException("E_AUTH", "Xbox Live is not available in this region")
        2_148_916_236L, 2_148_916_237L ->
            AuthChainException("E_AUTH", "Xbox Live adult verification is required")
        2_148_916_238L ->
            AuthChainException("E_AUTH", "Xbox child account requires family approval")
        else -> AuthChainException("E_AUTH", "Xbox authorization failed")
    }

    fun xErrFrom(body: String): Long? = runCatching {
        val root = JsonParser.parseString(body).asJsonObject
        root.get("XErr")
            ?.takeIf { it.isJsonPrimitive }
            ?.asLong
            ?: root.get("XErr")
                ?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }
                ?.asString
                ?.toLongOrNull()
    }.getOrNull()
}

class AuthChainException(val code: String, val safeMessage: String) : Exception(safeMessage)
