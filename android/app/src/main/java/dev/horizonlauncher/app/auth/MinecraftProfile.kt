package dev.horizonlauncher.app.auth

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.net.URI

data class MinecraftProfile(
    val id: String,
    val name: String,
    val skinUrl: String?,
    val skinVariant: String?,
    val capeUrl: String?,
    val updatedAt: Long,
) {
    fun toContractData(): Map<String, Any?> = mapOf(
        "id" to id,
        "name" to name,
        "skinUrl" to skinUrl,
        "skinVariant" to skinVariant,
        "capeUrl" to capeUrl,
        "updatedAt" to updatedAt,
    )
}

object MinecraftProfileParser {
    fun parse(json: String, updatedAt: Long = System.currentTimeMillis()): MinecraftProfile {
        val root = runCatching { JsonParser.parseString(json).asJsonObject }
            .getOrElse { throw ProfileParseException("Invalid Minecraft profile JSON") }
        val id = root.string("id")
            ?.let(::normalizeUuid)
            ?: throw ProfileParseException("Minecraft profile has no valid UUID")
        val name = root.string("name")
            ?.takeIf { it.isNotBlank() && it.length <= 64 }
            ?: throw ProfileParseException("Minecraft profile has no valid name")

        val activeSkin = root.array("skins")
            .firstOrNull { it.asObjectOrNull()?.string("state") == "ACTIVE" }
            ?.asObjectOrNull()
        val activeCape = root.array("capes")
            .firstOrNull { it.asObjectOrNull()?.string("state") == "ACTIVE" }
            ?.asObjectOrNull()

        val variant = activeSkin?.string("variant")
            ?.lowercase()
            ?.takeIf { it == "classic" || it == "slim" }

        return MinecraftProfile(
            id = id,
            name = name,
            skinUrl = activeSkin?.string("url")?.takeIf(::isOfficialTextureUrl),
            skinVariant = variant,
            capeUrl = activeCape?.string("url")?.takeIf(::isOfficialTextureUrl),
            updatedAt = updatedAt,
        )
    }

    private fun normalizeUuid(value: String): String? {
        val compact = value.replace("-", "")
        if (!compact.matches(Regex("(?i)^[0-9a-f]{32}$"))) return null
        val lower = compact.lowercase()
        return "${lower.substring(0, 8)}-${lower.substring(8, 12)}-" +
            "${lower.substring(12, 16)}-${lower.substring(16, 20)}-${lower.substring(20)}"
    }

    private fun isOfficialTextureUrl(value: String): Boolean {
        val uri = runCatching { URI(value) }.getOrNull() ?: return false
        return uri.scheme == "https" &&
            uri.host == "textures.minecraft.net" &&
            uri.userInfo == null &&
            (uri.port == -1 || uri.port == 443)
    }

    private fun JsonObject.string(name: String): String? {
        val element: JsonElement = get(name) ?: return null
        return if (element.isJsonPrimitive && element.asJsonPrimitive.isString) {
            element.asString
        } else {
            null
        }
    }

    private fun JsonObject.array(name: String) = get(name)
        ?.takeIf { it.isJsonArray }
        ?.asJsonArray
        ?.toList()
        .orEmpty()

    private fun JsonElement.asObjectOrNull(): JsonObject? =
        if (isJsonObject) asJsonObject else null
}

class ProfileParseException(message: String) : Exception(message)
