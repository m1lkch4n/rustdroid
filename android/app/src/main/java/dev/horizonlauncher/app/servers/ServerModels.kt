package dev.horizonlauncher.app.servers

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.util.Locale

/** Pure-Kotlin models shared by the SERVERS bridge methods and JVM tests. */
object ServerAddress {
    const val DEFAULT_PORT = 25565
    private val hostPattern = Regex("^[a-z0-9._-]+$", RegexOption.IGNORE_CASE)
    private val v6Pattern = Regex("^\\[([0-9a-f:.]+)\\](?::(\\d{1,5}))?$", RegexOption.IGNORE_CASE)
    private val bracketPattern = Regex("^\\[[0-9a-f:.]+\\]$", RegexOption.IGNORE_CASE)

    /** Same contract as `prototype/src/servers/model.js#normalizeAddress`. */
    fun normalize(raw: String?): String? {
        if (raw == null) return null
        val value = raw.trim()
        if (value.isEmpty() || value.length > 255 || Regex("[\\s/\\\\]").containsMatchIn(value)) {
            return null
        }
        var host = value
        var port = DEFAULT_PORT
        val v6 = v6Pattern.matchEntire(value)
        if (v6 != null) {
            host = "[${v6.groupValues[1].lowercase(Locale.ROOT)}]"
            v6.groupValues[2].takeIf { it.isNotEmpty() }?.let { port = it.toInt() }
        } else {
            val parts = value.split(':')
            when (parts.size) {
                1 -> Unit
                2 -> {
                    host = parts[0]
                    port = parts[1].toIntOrNull() ?: return null
                }
                else -> return null // bare IPv6 is ambiguous with host:port
            }
        }
        if (host.isEmpty() || host.length > 253) return null
        if (!hostPattern.matches(host) && !bracketPattern.matches(host)) return null
        if (port !in 1..65535) return null
        return "${host.lowercase(Locale.ROOT)}:$port"
    }

    fun host(address: String): String {
        val index = address.lastIndexOf(':')
        return if (index > 0) address.substring(0, index) else address
    }

    fun port(address: String): Int = address.substringAfterLast(':').toIntOrNull() ?: DEFAULT_PORT

    /** True only for HTTPS URLs with a non-empty host (catalog policy). */
    fun isHttpsUrl(url: String): Boolean {
        val parsed = runCatching { java.net.URI(url) }.getOrNull() ?: return false
        if (!parsed.scheme.equals("https", ignoreCase = true)) return false
        val host = parsed.host ?: return false
        return host.isNotBlank() && !url.contains(' ')
    }
}

object ServerText {
    fun clean(value: String?, max: Int): String {
        if (value == null) return ""
        val collapsed = value.replace(Regex("\\s+"), " ").trim()
        return if (collapsed.length <= max) collapsed else collapsed.substring(0, max)
    }

    /** Remove Minecraft legacy formatting codes (§a, §l, ...) from MOTD text. */
    fun stripFormatting(value: String): String =
        value.replace(Regex("(?i)\\u00a7[0-9a-fk-or]"), "")
}

data class ServerEntry(
    val id: String,
    val name: String,
    val address: String,
    val motd: String = "",
    val version: String = "",
    val players: Int? = null,
    val maxPlayers: Int? = null,
    val ping: Int? = null,
    val online: Boolean = false,
    val tags: List<String> = emptyList(),
    val source: String = "SEARCH",
    val icon: String? = null,
    val iconDescription: String? = null,
    val attribution: String? = null,
    val attributionUrl: String? = null,
    val lastSeen: Long? = null,
    val genres: List<String> = emptyList(),
    val kind: String = "PUBLIC",
    val discordInvite: String = "",
    val applyUrl: String = "",
    val members: Int? = null,
    val supportedVersions: List<String> = emptyList(),
) {
    fun toMap(): Map<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        out["id"] = id
        out["name"] = name
        out["address"] = address
        out["motd"] = motd
        out["version"] = version
        out["players"] = players
        out["maxPlayers"] = maxPlayers
        out["ping"] = ping
        out["online"] = online
        out["tags"] = tags
        out["source"] = source
        out["icon"] = icon
        if (iconDescription != null) out["iconDescription"] = iconDescription
        if (attribution != null) out["attribution"] = attribution
        if (attributionUrl != null) out["attributionUrl"] = attributionUrl
        if (lastSeen != null) out["lastSeen"] = lastSeen
        out["genres"] = genres
        out["kind"] = kind
        out["discordInvite"] = discordInvite
        out["applyUrl"] = applyUrl
        out["members"] = members
        if (supportedVersions.isNotEmpty()) out["supportedVersions"] = supportedVersions
        return out
    }

    companion object {
        private val iconPattern = Regex("^data:image/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$")
        const val MAX_ICON_CHARS = 96 * 1024

        fun safeIcon(value: String?): String? {
            if (value == null) return null
            val trimmed = value.trim()
            if (trimmed.length > MAX_ICON_CHARS) return null
            if (!iconPattern.matches(trimmed)) return null
            return trimmed
        }

        fun slugId(address: String, prefix: String? = null): String {
            val slug = address.lowercase(Locale.ROOT)
                .replace(Regex("[^a-z0-9]+"), "-")
                .trim('-')
                .take(40)
                .ifEmpty { "server" }
            return if (prefix.isNullOrEmpty()) slug else "$prefix-$slug".take(64)
        }

        fun boundedInt(element: JsonElement?, min: Int = 0, max: Int = 1_000_000): Int? {
            if (element == null || !element.isJsonPrimitive) return null
            val primitive = element.asJsonPrimitive
            val number = when {
                primitive.isNumber -> runCatching { primitive.asDouble }.getOrNull()
                primitive.isString -> primitive.asString.trim().toDoubleOrNull()
                else -> null
            } ?: return null
            if (!number.isFinite()) return null
            return number.coerceIn(min.toDouble(), max.toDouble()).toInt()
        }

        fun string(element: JsonElement?): String? =
            element?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

        fun parseJson(text: String): JsonElement? =
            runCatching { JsonParser.parseString(text) }.getOrNull()

        private val genreValues = setOf(
            "SMP", "SURVIVAL", "PVP", "ANARCHY", "PRIVATE", "MINIGAMES", "RPG",
            "SKYBLOCK", "MODDED", "CREATIVE", "HARDCORE", "ROLEPLAY", "TECH", "OTHER",
        )
        private val genreKeywords = linkedMapOf(
            "SMP" to listOf("smp", "survival multiplayer"),
            "SURVIVAL" to listOf("survival", "přežít", "prezit"),
            "PVP" to listOf("pvp", "faction", "kitpvp"),
            "ANARCHY" to listOf("anarchy", "anarchie"),
            "PRIVATE" to listOf("whitelist", "private", "soukrom"),
            "MINIGAMES" to listOf("minigame", "minihra", "bedwars", "skywars", "parkour", "party"),
            "RPG" to listOf("rpg", "roleplay", "quest"),
            "SKYBLOCK" to listOf("skyblock", "sky block", "oneblock"),
            "MODDED" to listOf("modded", "modpack", "feed the beast", "ftb", "factory"),
            "CREATIVE" to listOf("creative", "kreativ"),
            "HARDCORE" to listOf("hardcore"),
            "ROLEPLAY" to listOf("roleplay", "rp "),
            "TECH" to listOf("tech", "industrial", "mekanism", "create mod"),
        )

        fun normalizeGenres(raw: Iterable<String>): List<String> {
            val out = LinkedHashSet<String>()
            for (value in raw) {
                val genre = value.trim().uppercase(Locale.ROOT)
                if (genre in genreValues && genre != "ALL") out.add(genre)
                if (out.size >= 10) break
            }
            return out.toList()
        }

        /** Lightweight fallback for providers that only ship name/tags/motd. */
        fun classifyGenres(name: String, tags: List<String>, motd: String): List<String> {
            val haystack = buildString {
                append(name.lowercase(Locale.ROOT))
                append(' ')
                append(motd.lowercase(Locale.ROOT))
                append(' ')
                append(tags.joinToString(" ") { it.lowercase(Locale.ROOT) })
            }
            val out = ArrayList<String>()
            for ((genre, keywords) in genreKeywords) {
                val matched = if (genre == "PVP") {
                    Regex("(?i)(?<![a-z])pvp(?![a-z])").containsMatchIn(haystack) ||
                        keywords.any { it.length > 3 && haystack.contains(it) }
                } else {
                    keywords.any { it.length > 3 && haystack.contains(it) || it.length <= 3 && Regex("(?i)(?<![a-z])" + Regex.escape(it.trim()) + "(?![a-z])").containsMatchIn(haystack) }
                }
                if (matched) out.add(genre)
                if (out.size >= 6) break
            }
            return out
        }

        fun normalizeDiscordInvite(raw: String?): String {
            val value = (raw ?: "").trim()
            if (value.isEmpty() || value.length > 200) return ""
            if (Regex("^[A-Za-z0-9-]{2,64}$").matches(value)) return value
            return runCatching {
                val uri = java.net.URI(value)
                if (!uri.scheme.equals("https", ignoreCase = true)) return ""
                val host = uri.host?.lowercase(Locale.ROOT) ?: return ""
                if (host != "discord.gg" && host != "discord.com" && host != "www.discord.com") return ""
                val segments = uri.path.orEmpty().split('/').filter { it.isNotEmpty() }
                val code = if (host == "discord.gg") segments.firstOrNull()
                else if (segments.firstOrNull() == "invite") segments.getOrNull(1) else null
                if (code != null && Regex("^[A-Za-z0-9-]{2,64}$").matches(code)) code else ""
            }.getOrDefault("")
        }

        fun normalizeApplyUrl(raw: String?): String {
            val value = (raw ?: "").trim().take(300)
            return if (value.startsWith("https://") && !value.contains(' ') && ServerAddress.isHttpsUrl(value)) value else ""
        }

        fun normalizeKind(raw: String?, hasAddress: Boolean, discordInvite: String, applyUrl: String): String {
            val kind = (raw ?: "").trim().uppercase(Locale.ROOT)
            if (kind == "WHITELIST" || kind == "PUBLIC") return kind
            if (!hasAddress && (discordInvite.isNotEmpty() || applyUrl.isNotEmpty())) return "WHITELIST"
            return "PUBLIC"
        }
    }
}

/** 26.3/26.4 support rules shared by discover, search and tests. */
object ServerVersions {
    const val TARGET = "26.3/26.4"
    private val tokenRegex = Regex("(?<![0-9])(\\d{1,2})\\.(\\d{1,3})(?:\\.\\d{1,3})?(?![0-9])")

    fun tokens(text: String?): List<String> {
        if (text.isNullOrBlank()) return emptyList()
        return tokenRegex.findAll(text).map { "${it.groupValues[1]}.${it.groupValues[2]}" }.toList()
    }

    fun supportedMajorMinor(majorMinor: String): Boolean {
        val parts = majorMinor.split('.', limit = 2)
        if (parts.size != 2) return false
        return parts[0] == "26" && (parts[1] == "3" || parts[1] == "4")
    }

    /** true = explicitly supported, false = explicitly unsupported, null = unknown. */
    fun metadataSupport(
        version: String?,
        name: String? = null,
        tags: List<String> = emptyList(),
        supportedVersions: List<String> = emptyList(),
    ): Boolean? {
        val all = tokens(
            listOfNotNull(version, name, tags.joinToString(" "), supportedVersions.joinToString(" ")).joinToString(" "),
        )
        if (all.isEmpty()) return null
        return all.any(::supportedMajorMinor)
    }

    fun metadataSupport(entry: ServerEntry): Boolean? =
        metadataSupport(entry.version, entry.name, entry.tags, entry.supportedVersions)

    fun pingSupports(version: String?): Boolean =
        version != null && version.isNotBlank() && tokens(version).any(::supportedMajorMinor)
}

class ServerAddressException(message: String) : IllegalArgumentException(message)
