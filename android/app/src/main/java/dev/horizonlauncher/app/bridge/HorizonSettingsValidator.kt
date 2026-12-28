package dev.horizonlauncher.app.bridge

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.google.gson.JsonPrimitive

/**
 * Kotlin mirror of the JS normalizers (`prototype/src/engine/model.js`,
 * `prototype/src/wallpaper/model.js`). Rules are identical:
 * never throw, unknown keys are dropped, enums match exactly, numbers clamp.
 */
internal object HorizonSettingsValidator {
    const val ENGINE_KEY = "horizon.engine"
    const val WALLPAPER_KEY = "horizon.wallpaper"
    const val APPEARANCE_KEY = "horizon.appearance"

    private val PACK_IDS = listOf("pixel", "hud", "default")
    private val MOD_KEYS = listOf("chunkCache", "entityCull", "lightQueue", "framePacing", "fastAtlas")

    fun normalizeForRead(key: String, value: JsonElement?): JsonElement? = when (key) {
        ENGINE_KEY -> normalizeEngine(value)
        WALLPAPER_KEY -> normalizeWallpaper(value)
        APPEARANCE_KEY -> normalizeAppearance(value)
        else -> value
    }

    fun normalizeEngine(raw: JsonElement?): JsonObject {
        val settings = JsonObject()
        settings.addProperty("backend", "VULKAN")
        settings.addProperty("mode", "BATCHED")
        settings.addProperty("present", "AUTO")
        settings.addProperty("msaa", "OFF")
        settings.addProperty("shaderCache", "OFF")
        settings.addProperty("validation", "OFF")
        settings.add(
            "shaders",
            JsonObject().apply {
                addProperty("postProcessing", true)
                addProperty("reflections", true)
                addProperty("ao", true)
            },
        )
        val mods = JsonObject().apply {
            MOD_KEYS.forEach { addProperty(it, it in setOf("chunkCache", "entityCull", "framePacing")) }
        }
        settings.add("mods", mods)
        settings.add(
            "packs",
            JsonObject().apply {
                add("order", JsonArray().apply { PACK_IDS.forEach(::add) })
                add("enabled", JsonObject().apply {
                    addProperty("pixel", false)
                    addProperty("hud", true)
                    addProperty("default", true)
                })
            },
        )
        settings.add(
            "other",
            JsonObject().apply {
                addProperty("telemetry", "OFF")
                addProperty("updateChannel", "STABLE")
                addProperty("keepOpen", "ON")
                addProperty("haptics", "ON")
                addProperty("animations", "SYSTEM")
            },
        )

        val payload = parseObject(raw) ?: return enginePayload(settings)
        val version = payload.int("v") ?: return enginePayload(settings)
        if (version !in 1..5) return enginePayload(settings)
        val source = payload.get("settings")?.takeIf { it.isJsonObject }?.asJsonObject
            ?: return enginePayload(settings)

        pick(source, "backend", listOf("VULKAN", "WGPU"))?.let {
            settings.addProperty("backend", it)
        }
        pick(source, "mode", listOf("BATCHED", "COMPAT"))?.let {
            settings.addProperty("mode", it)
        }
        pick(source, "present", listOf("AUTO", "FIFO", "IMMEDIATE"))?.let {
            settings.addProperty("present", it)
        }
        pick(source, "msaa", listOf("OFF", "2X", "4X"))?.let {
            settings.addProperty("msaa", it)
        }
        val shaderCache = pick(source, "shaderCache", listOf("ON", "OFF")) ?: "OFF"
        settings.addProperty(
            "shaderCache",
            if (version == 1 && shaderCache == "ON") "OFF" else shaderCache,
        )
        pick(source, "validation", listOf("OFF", "ON"))?.let {
            settings.addProperty("validation", it)
        }
        source.get("shaders")?.takeIf { it.isJsonObject }?.asJsonObject?.let { shaders ->
            val target = settings.getAsJsonObject("shaders")
            for (key in listOf("postProcessing", "reflections", "ao")) {
                shaders.get(key)?.takeIf { it.isBoolean }?.let { target.add(key, it) }
            }
        }

        source.get("mods")?.takeIf { it.isJsonObject }?.asJsonObject?.let { rawMods ->
            val target = settings.getAsJsonObject("mods")
            for (key in MOD_KEYS) {
                rawMods.get(key)?.takeIf { it.isBoolean }?.let { target.add(key, it) }
            }
        }

        source.get("packs")?.takeIf { it.isJsonObject }?.asJsonObject?.let { rawPacks ->
            val target = settings.getAsJsonObject("packs")
            validPackOrder(rawPacks.get("order"))?.let { target.add("order", it) }
            rawPacks.get("enabled")?.takeIf { it.isJsonObject }?.asJsonObject?.let { enabled ->
                val targetEnabled = target.getAsJsonObject("enabled")
                for (key in listOf("pixel", "hud")) {
                    enabled.get(key)?.takeIf { it.isBoolean }?.let { targetEnabled.add(key, it) }
                }
                targetEnabled.addProperty("default", true)
            }
            target.getAsJsonObject("enabled").addProperty("default", true)
        }

        source.get("other")?.takeIf { it.isJsonObject }?.asJsonObject?.let { other ->
            val target = settings.getAsJsonObject("other")
            mapOf(
                "telemetry" to listOf("OFF", "LOCAL"),
                "updateChannel" to listOf("STABLE", "BETA"),
                "keepOpen" to listOf("ON", "OFF"),
                "haptics" to listOf("ON", "OFF"),
                "animations" to listOf("SYSTEM", "FULL", "REDUCED"),
            ).forEach { (key, allowed) ->
                pick(other, key, allowed)?.let { target.addProperty(key, it) }
            }
        }

        return enginePayload(settings)
    }

    fun normalizeWallpaper(raw: JsonElement?): JsonObject {
        var enabled = false
        var fit = "FILL"
        var dim = 35

        val payload = parseObject(raw)
        if (payload != null) {
            val version = payload.int("v")
            val source = payload.get("settings")?.takeIf { it.isJsonObject }?.asJsonObject
                ?: payload
            if (version == null || version == 1) {
                source.get("enabled")?.takeIf { it.isBoolean }?.let { enabled = it.asBoolean }
                source.get("fit")?.takeIf { it.isString && it.asString in setOf("FILL", "FIT") }
                    ?.let { fit = it.asString }
                source.get("dim")?.takeIf { it.isNumber }?.let { dim = it.asInt.coerceIn(0, 85) }
            }
        }

        return JsonObject().apply {
            addProperty("v", 1)
            add(
                "settings",
                JsonObject().apply {
                    addProperty("enabled", enabled)
                    addProperty("fit", fit)
                    addProperty("dim", dim)
                },
            )
        }
    }

    /**
     * Provisional appearance schema (design adds the JS model in its branch):
     * unknown keys are dropped and every field has a safe default.
     */
    fun normalizeAppearance(raw: JsonElement?): JsonObject {
        var accent = "ember"
        var radius = 0
        var density = "REGULAR"
        var textScale = 100
        var animations = "SYSTEM"
        var showStatus = true
        var showEngine = true
        var showLastWorld = true

        val payload = parseObject(raw)
        if (payload != null && (payload.int("v") == null || payload.int("v") == 1)) {
            val source = payload.get("settings")?.takeIf { it.isJsonObject }?.asJsonObject
                ?: payload
            source.get("accent")?.takeIf { it.isString && it.asString.length in 1..32 }
                ?.let { accent = it.asString }
            source.get("radius")?.takeIf { it.isNumber }?.let {
                radius = it.asInt.coerceIn(0, 12)
            }
            source.get("density")?.takeIf {
                it.isString && it.asString in setOf("COMPACT", "REGULAR", "AIRY")
            }?.let { density = it.asString }
            source.get("textScale")?.takeIf { it.isNumber }?.let {
                textScale = it.asInt.coerceIn(90, 115)
            }
            source.get("animations")?.takeIf {
                it.isString && it.asString in setOf("SYSTEM", "FULL", "REDUCED")
            }?.let { animations = it.asString }
            source.get("showStatus")?.takeIf { it.isBoolean }?.let { showStatus = it.asBoolean }
            source.get("showEngine")?.takeIf { it.isBoolean }?.let { showEngine = it.asBoolean }
            source.get("showLastWorld")?.takeIf { it.isBoolean }?.let { showLastWorld = it.asBoolean }
        }

        return JsonObject().apply {
            addProperty("v", 1)
            add(
                "settings",
                JsonObject().apply {
                    addProperty("accent", accent)
                    addProperty("radius", radius)
                    addProperty("density", density)
                    addProperty("textScale", textScale)
                    addProperty("animations", animations)
                    addProperty("showStatus", showStatus)
                    addProperty("showEngine", showEngine)
                    addProperty("showLastWorld", showLastWorld)
                },
            )
        }
    }

    private fun enginePayload(settings: JsonObject): JsonObject = JsonObject().apply {
        addProperty("v", 5)
        add("settings", settings)
    }

    private fun validPackOrder(element: JsonElement?): JsonArray? {
        if (element == null || !element.isJsonArray) return null
        val values = element.asJsonArray
        if (values.size() != PACK_IDS.size) return null
        val ids = values.mapNotNull { value ->
            value.takeIf { it.isString }?.asString
        }
        if (ids.size != PACK_IDS.size) return null
        if (ids.toSet() != PACK_IDS.toSet()) return null
        if (ids.last() != "default") return null
        return JsonArray().apply { ids.forEach { add(it) } }
    }

    private fun parseObject(raw: JsonElement?): JsonObject? {
        val element = when (raw) {
            null -> return null
            is JsonPrimitive -> if (raw.isString) {
                runCatching { JsonParser.parseString(raw.asString) }.getOrNull()
            } else {
                return null
            }
            else -> raw
        }
        return element?.takeIf { it.isJsonObject }?.asJsonObject
    }

    private fun pick(source: JsonObject, key: String, allowed: List<String>): String? =
        source.get(key)?.takeIf { it.isString }?.asString?.takeIf { it in allowed }

    private fun JsonObject.int(key: String): Int? =
        get(key)?.takeIf { it.isNumber }?.let { runCatching { it.asInt }.getOrNull() }

    private val JsonElement.isString: Boolean
        get() = isJsonPrimitive && asJsonPrimitive.isString
    private val JsonElement.isNumber: Boolean
        get() = isJsonPrimitive && asJsonPrimitive.isNumber
    private val JsonElement.isBoolean: Boolean
        get() = isJsonPrimitive && asJsonPrimitive.isBoolean
}
