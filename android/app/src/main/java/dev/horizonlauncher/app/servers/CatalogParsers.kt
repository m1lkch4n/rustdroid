package dev.horizonlauncher.app.servers

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject

/** Czech-Craft.eu catalog: attribution is required and carried on every entry. */
object CzechCraftParser {
    const val SOURCE = "CZECHCRAFT"
    const val ATTRIBUTION = "Data: Czech-Craft.eu"
    const val ATTRIBUTION_URL = "https://czech-craft.eu/"

    fun parse(jsonText: String): List<ServerEntry> {
        val root = ServerEntry.parseJson(jsonText) ?: return emptyList()
        return parseElement(root)
    }

    fun parseElement(root: JsonElement): List<ServerEntry> {
        val items: List<JsonElement> = when {
            root.isJsonArray -> root.asJsonArray.toList()
            root.isJsonObject -> {
                val obj = root.asJsonObject
                when {
                    obj.get("servers")?.isJsonArray == true -> obj.getAsJsonArray("servers").toList()
                    obj.get("items")?.isJsonArray == true -> obj.getAsJsonArray("items").toList()
                    obj.get("data")?.isJsonArray == true -> obj.getAsJsonArray("data").toList()
                    obj.get("data")?.isJsonObject == true -> {
                        val data = obj.getAsJsonObject("data")
                        when {
                            data.get("servers")?.isJsonArray == true -> data.getAsJsonArray("servers").toList()
                            data.get("data")?.isJsonArray == true -> data.getAsJsonArray("data").toList()
                            else -> listOf(data)
                        }
                    }
                    obj.has("address") || obj.has("ip") || obj.has("name") -> listOf(obj)
                    else -> emptyList()
                }
            }
            else -> emptyList()
        }
        return dedupe(items.mapNotNull(::parseItem))
    }

    fun parseItem(element: JsonElement): ServerEntry? {
        if (!element.isJsonObject) return null
        val obj = element.asJsonObject
        val rawAddress = firstString(obj, "address", "ip", "host", "serverIp", "server_ip")
            ?: return null
        val rawPort = ServerEntry.boundedInt(firstElement(obj, "port", "serverPort"), 1, 65535)
        val hasExplicitPort = when {
            rawAddress.startsWith("[") -> rawAddress.contains("]:")
            else -> rawAddress.count { it == ':' } == 1
        }
        val withPort = if (rawPort != null && !hasExplicitPort) {
            if (rawAddress.startsWith("[")) {
                rawAddress.substringBefore(']') + "]:" + rawPort
            } else {
                "$rawAddress:$rawPort"
            }
        } else {
            rawAddress
        }
        val address = ServerAddress.normalize(withPort) ?: return null

        val name = ServerText.clean(
            firstString(obj, "name", "serverName", "title") ?: rawAddress.substringBefore(':'),
            64,
        ).ifEmpty { address }
        val version = ServerText.clean(
            firstString(obj, "version", "gameVersion", "versions", "server_version", "serverVersion") ?: "",
            32,
        )
        val supportedVersions = parseSupportedVersions(obj)
        val playersObj = firstElement(obj, "players")
        val rawPlayers = firstElement(obj, "players", "online", "playersOnline", "players_online")
        val players = if (playersObj?.isJsonObject == true) {
            ServerEntry.boundedInt(playersObj.asJsonObject.get("online"))
        } else {
            ServerEntry.boundedInt(rawPlayers)
        }
        val maxPlayers = ServerEntry.boundedInt(
            firstElement(obj, "maxPlayers", "max_players", "max", "slots")
                ?: playersObj?.takeIf { it.isJsonObject }?.asJsonObject?.get("max"),
        )
        val motd = ServerText.clean(
            firstString(obj, "description", "motd", "desc", "shortDescription") ?: "",
            160,
        )
        val icon = ServerEntry.safeIcon(firstString(obj, "icon", "favicon", "logo"))
        val tags = parseTags(obj, version)
        val slug = ServerText.clean(firstString(obj, "slug", "id"), 64)
        val online = obj.get("online")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean }
            ?.asBoolean ?: false
        val parsedGenres = parseGenres(obj)
        val genres = if (parsedGenres.isNotEmpty()) parsedGenres else ServerEntry.classifyGenres(name, tags, motd)
        val discordInvite = ServerEntry.normalizeDiscordInvite(
            firstString(obj, "discordInvite", "discord_invite", "discord", "discordUrl"),
        )
        val applyUrl = ServerEntry.normalizeApplyUrl(
            firstString(obj, "applyUrl", "apply_url", "apply"),
        )
        val kind = ServerEntry.normalizeKind(firstString(obj, "kind"), true, discordInvite, applyUrl)
        val members = ServerEntry.boundedInt(
            firstElement(obj, "members", "discordMembers", "discord_members"),
        )
        return ServerEntry(
            id = slug.ifEmpty { ServerEntry.slugId(address, SOURCE) },
            name = name,
            address = address,
            motd = motd,
            version = version,
            players = players,
            maxPlayers = maxPlayers,
            ping = null,
            online = online,
            tags = tags,
            source = SOURCE,
            icon = icon,
            attribution = ATTRIBUTION,
            attributionUrl = ATTRIBUTION_URL,
            genres = genres,
            kind = kind,
            discordInvite = discordInvite,
            applyUrl = applyUrl,
            members = members,
            supportedVersions = supportedVersions,
        )
    }

    internal fun parseSupportedVersions(obj: JsonObject): List<String> {
        val element = firstElement(
            obj,
            "supported_game_versions",
            "supportedGameVersions",
            "supportedVersions",
            "supported_versions",
        ) ?: return emptyList()
        val raw = when {
            element.isJsonArray -> element.asJsonArray.mapNotNull {
                if (it.isJsonPrimitive && (it.asJsonPrimitive.isString || it.asJsonPrimitive.isNumber)) it.asString else null
            }
            element.isJsonPrimitive && (element.asJsonPrimitive.isString || element.asJsonPrimitive.isNumber) ->
                element.asString.split(',', ' ', '|')
            else -> emptyList()
        }
        return raw.map { ServerText.clean(it, 24) }.filter { it.isNotEmpty() }.distinct().take(8)
    }

    internal fun parseGenres(obj: JsonObject): List<String> {
        val element = firstElement(obj, "genres", "genre")
        val raw = when {
            element?.isJsonArray == true -> element.asJsonArray.mapNotNull { ServerEntry.string(it) }
            element?.isJsonPrimitive == true && element.asJsonPrimitive.isString ->
                element.asString.split(',', '|', ' ')
            else -> emptyList()
        }
        return ServerEntry.normalizeGenres(raw)
    }

    private fun parseTags(obj: JsonObject, version: String): List<String> {
        val tags = LinkedHashSet<String>()
        val list = obj.get("tags") ?: obj.get("categories")
        if (list?.isJsonArray == true) {
            for (item in list.asJsonArray) {
                val text = ServerText.clean(ServerEntry.string(item), 16)
                if (text.isNotEmpty()) tags.add(text)
                if (tags.size >= 6) break
            }
        }
        if (version.isNotEmpty() && tags.size < 6) {
            val short = version.substringBefore(' ').take(16)
            if (short.isNotEmpty()) tags.add(short)
        }
        return tags.toList()
    }

    internal fun firstElement(obj: JsonObject, vararg names: String): JsonElement? {
        for (name in names) {
            val value = obj.get(name)
            if (value != null && !value.isJsonNull) return value
        }
        return null
    }

    internal fun firstString(obj: JsonObject, vararg names: String): String? {
        for (name in names) {
            val value = obj.get(name)
            if (value != null && value.isJsonPrimitive && value.asJsonPrimitive.isString) {
                val text = value.asString.trim()
                if (text.isNotEmpty()) return text
            }
        }
        return null
    }

    internal fun dedupe(entries: List<ServerEntry>): List<ServerEntry> {
        val seen = HashSet<String>()
        val out = ArrayList<ServerEntry>()
        for (entry in entries) {
            val key = entry.address.ifEmpty { "id:${entry.id}" }
            if (seen.add(key)) out.add(entry)
        }
        return out
    }
}

/** Self-serve local catalog: bundled asset + optional app-private override file. */
object LocalCatalogParser {
    const val SOURCE = "LOCAL"
    const val ATTRIBUTION = "Horizon self-serve catalog"

    fun parse(jsonText: String): List<ServerEntry> {
        val root = ServerEntry.parseJson(jsonText) ?: return emptyList()
        val items: List<JsonElement> = when {
            root.isJsonArray -> root.asJsonArray.toList()
            root.isJsonObject -> {
                val obj = root.asJsonObject
                when {
                    obj.get("servers")?.isJsonArray == true -> obj.getAsJsonArray("servers").toList()
                    obj.get("items")?.isJsonArray == true -> obj.getAsJsonArray("items").toList()
                    else -> emptyList()
                }
            }
            else -> emptyList()
        }
        return CzechCraftParser.dedupe(items.mapNotNull { item ->
            if (!item.isJsonObject) return@mapNotNull null
            val obj = item.asJsonObject
            val raw = CzechCraftParser.firstString(obj, "address", "ip", "host")
            val address = raw?.let { ServerAddress.normalize(it) }
            val discordInvite = ServerEntry.normalizeDiscordInvite(
                CzechCraftParser.firstString(obj, "discordInvite", "discord_invite", "discord"),
            )
            val applyUrl = ServerEntry.normalizeApplyUrl(
                CzechCraftParser.firstString(obj, "applyUrl", "apply_url", "apply"),
            )
            val kind = ServerEntry.normalizeKind(
                CzechCraftParser.firstString(obj, "kind"),
                address != null,
                discordInvite,
                applyUrl,
            )
            if (address == null && kind != "WHITELIST") return@mapNotNull null
            val id = ServerText.clean(CzechCraftParser.firstString(obj, "id", "slug"), 64)
                .ifEmpty {
                    if (address != null) ServerEntry.slugId(address, SOURCE)
                    else "wl-" + ServerEntry.slugId(discordInvite.ifEmpty { applyUrl }, SOURCE).take(40)
                }
            val name = ServerText.clean(
                CzechCraftParser.firstString(obj, "name", "title") ?: address ?: "WHITELIST SERVER",
                64,
            ).ifEmpty { address ?: "WHITELIST SERVER" }
            val source = ServerText.clean(
                CzechCraftParser.firstString(obj, "source")?.uppercase() ?: SOURCE,
                24,
            ).ifEmpty { SOURCE }
            val motd = ServerText.clean(CzechCraftParser.firstString(obj, "motd", "description"), 160)
            val version = ServerText.clean(
                CzechCraftParser.firstString(obj, "version", "server_version", "serverVersion"),
                32,
            )
            val tags = (obj.get("tags") as? JsonArray)?.mapNotNull {
                ServerText.clean(ServerEntry.string(it), 16).ifEmpty { null }
            }?.distinct()?.take(6) ?: emptyList()
            val parsedGenres = CzechCraftParser.parseGenres(obj)
            val genres = if (parsedGenres.isNotEmpty()) parsedGenres else ServerEntry.classifyGenres(name, tags, motd)
            ServerEntry(
                id = id,
                name = name,
                address = address.orEmpty(),
                motd = motd,
                version = version,
                players = ServerEntry.boundedInt(CzechCraftParser.firstElement(obj, "players")),
                maxPlayers = ServerEntry.boundedInt(
                    CzechCraftParser.firstElement(obj, "maxPlayers", "max"),
                ),
                ping = null,
                online = obj.get("online")?.takeIf {
                    it.isJsonPrimitive && it.asJsonPrimitive.isBoolean
                }?.asBoolean ?: false,
                tags = tags,
                source = source,
                icon = ServerEntry.safeIcon(CzechCraftParser.firstString(obj, "icon")),
                attribution = ServerText.clean(CzechCraftParser.firstString(obj, "attribution"), 80)
                    .ifEmpty { ATTRIBUTION },
                attributionUrl = CzechCraftParser.firstString(obj, "attributionUrl")
                    ?.takeIf { ServerAddress.isHttpsUrl(it) } ?: "local://servers-catalog.json",
                genres = genres,
                kind = kind,
                discordInvite = discordInvite,
                applyUrl = applyUrl,
                members = ServerEntry.boundedInt(
                    CzechCraftParser.firstElement(obj, "members", "discordMembers", "discord_members"),
                ),
                supportedVersions = CzechCraftParser.parseSupportedVersions(obj),
            )
        })
    }
}

/** Minecraft LAN discovery packet codec (mirrors engine lan/discovery.rs). */
object LanProtocol {
    const val GROUP = "224.0.2.60"
    const val PORT = 4445
    const val MAX_PACKET_BYTES = 1024
    private val formatCodes = Regex("(?i)\\u00a7[0-9a-fk-or]")

    fun parseMotd(text: String): String? {
        val start = text.indexOf("[MOTD]")
        if (start < 0) return null
        val end = text.indexOf("[/MOTD]", start + 6)
        if (end < 0) return null
        return text.substring(start + 6, end)
    }

    fun parseAddress(text: String): String? {
        val endMotd = text.indexOf("[/MOTD]")
        if (endMotd < 0) return null
        if (text.indexOf("[/MOTD]", endMotd + 7) >= 0) return null
        val start = text.indexOf("[AD]", endMotd + 7)
        if (start < 0) return null
        val end = text.indexOf("[/AD]", start + 4)
        if (end < 0) return null
        return text.substring(start + 4, end)
    }

    fun parsePacket(text: String, ip: String, maxPacketBytes: Int = MAX_PACKET_BYTES): ServerEntry? {
        if (text.toByteArray(Charsets.UTF_8).size > maxPacketBytes) return null
        val motdRaw = parseMotd(text) ?: return null
        val advertised = parseAddress(text)?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val advertisedPort = advertised.toIntOrNull()
        val addressText = if (advertisedPort != null) "$ip:$advertisedPort" else "$ip:${advertisedPort ?: ServerAddress.DEFAULT_PORT}"
        val address = ServerAddress.normalize("$ip:${advertisedPort ?: ServerAddress.DEFAULT_PORT}") ?: return null
        val cleanMotd = ServerText.clean(formatCodes.replace(motdRaw, ""), 160)
        val name = cleanMotd.ifEmpty { "LAN World" }
        return ServerEntry(
            id = ServerEntry.slugId(address, "lan"),
            name = name,
            address = address,
            motd = cleanMotd,
            source = "LAN",
            online = true,
        )
    }

    /** Removes entries not seen within `ttlMs`; also caps the list. */
    fun prune(games: MutableList<LanRecord>, now: Long, ttlMs: Long): MutableList<LanRecord> {
        games.removeAll { now - it.lastSeen > ttlMs }
        return games
    }

    data class LanRecord(val entry: ServerEntry, val lastSeen: Long)
}
