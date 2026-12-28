package dev.horizonlauncher.app.bridge

import com.google.gson.JsonArray
import com.google.gson.JsonParser
import com.google.gson.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HorizonSettingsValidatorTest {
    private fun engine(raw: String) =
        HorizonSettingsValidator.normalizeEngine(JsonParser.parseString(raw)).asJsonObject
            .getAsJsonObject("settings")

    @Test
    fun brokenInputsFallBackToDefaultsAndNeverThrow() {
        val defaults = engine("{}")
        for (raw in listOf("\"{not json\"", "null", "[]", "42", "\"text\"", "{\"v\":9}")) {
            assertEquals("input: $raw", defaults, engine(raw))
        }
        assertEquals(defaults, HorizonSettingsValidator.normalizeEngine(null).getAsJsonObject("settings"))
    }

    @Test
    fun migratesV1ShaderCacheOnToOffAndKeepsOtherValues() {
        val settings = engine(
            """{"v":1,"settings":{"backend":"WGPU","mode":"COMPAT","present":"FIFO",
               "msaa":"2X","shaderCache":"ON","validation":"ON"}}""",
        )
        assertEquals("WGPU", settings.get("backend").asString)
        assertEquals("COMPAT", settings.get("mode").asString)
        assertEquals("FIFO", settings.get("present").asString)
        assertEquals("2X", settings.get("msaa").asString)
        assertEquals("OFF", settings.get("shaderCache").asString)
        assertEquals("ON", settings.get("validation").asString)
    }

    @Test
    fun v2KeepsExplicitShaderCacheChoice() {
        val settings = engine("""{"v":2,"settings":{"shaderCache":"ON"}}""")
        assertEquals("ON", settings.get("shaderCache").asString)
    }

    @Test
    fun v4PayloadDefaultsShadersOnAndV5PreservesBooleans() {
        val migrated = engine("""{"v":4,"settings":{"backend":"WGPU"}}""")
        assertEquals("WGPU", migrated.get("backend").asString)
        val shaders = migrated.getAsJsonObject("shaders")
        assertTrue(shaders.get("postProcessing").asBoolean)
        assertTrue(shaders.get("reflections").asBoolean)
        assertTrue(shaders.get("ao").asBoolean)

        val v5 = HorizonSettingsValidator.normalizeEngine(
            JsonParser.parseString(
                """{"v":5,"settings":{"shaders":{"postProcessing":false,"reflections":"yes","ao":false,"evil":1}}}""",
            ),
        ).asJsonObject
        assertEquals(5, v5.get("v").asInt)
        val kept = v5.getAsJsonObject("settings").getAsJsonObject("shaders")
        assertFalse(kept.get("postProcessing").asBoolean)
        assertTrue(kept.get("reflections").asBoolean)
        assertFalse(kept.get("ao").asBoolean)
        assertFalse(kept.has("evil"))
    }

    @Test
    fun invalidEnumsFallBackAndUnknownKeysAreDropped() {
        val settings = engine(
            """{"v":2,"settings":{"backend":"wgpu","present":"VRR","future":true,
               "mods":{"chunkCache":false,"core":false,"invented":true}}}""",
        )
        assertEquals("VULKAN", settings.get("backend").asString)
        assertEquals("AUTO", settings.get("present").asString)
        assertFalse(settings.has("future"))
        assertFalse(settings.getAsJsonObject("mods").get("chunkCache").asBoolean)
        assertFalse(settings.getAsJsonObject("mods").has("core"))
        assertFalse(settings.getAsJsonObject("mods").has("invented"))
    }

    @Test
    fun packInvariantsAreEnforced() {
        val invalidOrder = engine(
            """{"v":2,"settings":{"packs":{"order":["default","hud","pixel"],
               "enabled":{"pixel":true,"hud":false,"default":false}}}}""",
        )
        val packs = invalidOrder.getAsJsonObject("packs")
        assertEquals(
            listOf("pixel", "hud", "default"),
            packs.getAsJsonArray("order").map { it.asString },
        )
        assertTrue(packs.getAsJsonObject("enabled").get("pixel").asBoolean)
        assertFalse(packs.getAsJsonObject("enabled").get("hud").asBoolean)
        assertTrue(packs.getAsJsonObject("enabled").get("default").asBoolean)
    }

    @Test
    fun validPackOrderIsPreserved() {
        val packs = engine(
            """{"v":2,"settings":{"packs":{"order":["hud","pixel","default"]}}}""",
        ).getAsJsonObject("packs")
        assertEquals(listOf("hud", "pixel", "default"), packs.getAsJsonArray("order").map { it.asString })
    }

    @Test
    fun wallpaperClampsDimAndAcceptsBareSettings() {
        val settings = HorizonSettingsValidator.normalizeWallpaper(
            JsonParser.parseString("""{"enabled":true,"fit":"FIT","dim":300}"""),
        ).getAsJsonObject("settings")
        assertTrue(settings.get("enabled").asBoolean)
        assertEquals("FIT", settings.get("fit").asString)
        assertEquals(85, settings.get("dim").asInt)

        val negative = HorizonSettingsValidator.normalizeWallpaper(
            JsonParser.parseString("""{"v":1,"settings":{"dim":-4}}"""),
        ).getAsJsonObject("settings")
        assertEquals(0, negative.get("dim").asInt)

        val broken = HorizonSettingsValidator.normalizeWallpaper(JsonParser.parseString("[1,2]"))
            .getAsJsonObject("settings")
        assertEquals("FILL", broken.get("fit").asString)
        assertEquals(35, broken.get("dim").asInt)
    }

    @Test
    fun wallpaperUnknownVersionFallsBackToDefaults() {
        val settings = HorizonSettingsValidator.normalizeWallpaper(
            JsonParser.parseString("""{"v":2,"settings":{"enabled":true,"dim":70}}"""),
        ).getAsJsonObject("settings")
        assertFalse(settings.get("enabled").asBoolean)
        assertEquals(35, settings.get("dim").asInt)
    }

    @Test
    fun appearanceClampsAndDropsUnknownFields() {
        val settings = HorizonSettingsValidator.normalizeAppearance(
            JsonParser.parseString(
                """{"v":1,"settings":{"radius":99,"textScale":1,"density":"HUGE",
                   "accent":"secret-${"x".repeat(40)}","unknown":true}}""",
            ),
        ).getAsJsonObject("settings")
        assertEquals(12, settings.get("radius").asInt)
        assertEquals(90, settings.get("textScale").asInt)
        assertEquals("REGULAR", settings.get("density").asString)
        assertEquals("ember", settings.get("accent").asString)
        assertFalse(settings.has("unknown"))
    }

    @Test
    fun onlyKnownKeysAreNormalized() {
        val raw = JsonArray().apply { add(JsonPrimitive(1)) }
        assertEquals(raw, HorizonSettingsValidator.normalizeForRead("horizon.other", raw))
    }
}
