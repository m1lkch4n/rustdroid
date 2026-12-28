package dev.horizonlauncher.app.bridge

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EngineLaunchOptionsTest {
    @Test
    fun missingOptionsUseUiDefaults() {
        assertEquals(EngineLaunchOptions(), EngineLaunchOptions.parse(null))
        assertEquals(
            EngineLaunchOptions(
                backend = EngineLaunchOptions.Backend.VULKAN,
                mode = EngineLaunchOptions.Mode.BATCHED,
                present = EngineLaunchOptions.Present.AUTO,
                msaa = EngineLaunchOptions.Msaa.OFF,
                shaderCache = false,
                validation = false,
                postProcessing = true,
                reflections = true,
                ao = true,
            ),
            EngineLaunchOptions.parse(JsonParser.parseString("{}")),
        )
    }

    @Test
    fun parsesAllSettingsAndIgnoresUnknownKeys() {
        val parsed = EngineLaunchOptions.parse(
            JsonParser.parseString(
                """{
                    "backend":"VULKAN",
                    "mode":"COMPAT",
                    "present":"IMMEDIATE",
                    "msaa":"4X",
                    "shaderCache":false,
                    "validation":true,
                    "futureOption":{"ignored":true}
                }""",
            ),
        )

        assertEquals(EngineLaunchOptions.Backend.VULKAN, parsed.backend)
        assertEquals(EngineLaunchOptions.Mode.COMPAT, parsed.mode)
        assertEquals(EngineLaunchOptions.Present.IMMEDIATE, parsed.present)
        assertEquals(EngineLaunchOptions.Msaa.FOUR_X, parsed.msaa)
        assertFalse(parsed.shaderCache)
        assertTrue(parsed.validation)
    }

    @Test
    fun shaderFlagsDefaultOnForLegacyOptionsAndParseStrictBooleans() {
        val legacy = EngineLaunchOptions.parse(
            JsonParser.parseString(
                """{"backend":"VULKAN","shaderCache":false,"validation":false}""",
            ),
        )
        assertTrue(legacy.postProcessing)
        assertTrue(legacy.reflections)
        assertTrue(legacy.ao)

        val disabled = EngineLaunchOptions.parse(
            JsonParser.parseString(
                """{"postProcessing":false,"reflections":false,"ao":false}""",
            ),
        )
        assertFalse(disabled.postProcessing)
        assertFalse(disabled.reflections)
        assertFalse(disabled.ao)

        val mixed = EngineLaunchOptions.parse(
            JsonParser.parseString(
                """{"postProcessing":true,"reflections":false,"ao":true}""",
            ),
        )
        assertTrue(mixed.postProcessing)
        assertFalse(mixed.reflections)
        assertTrue(mixed.ao)

        expectInvalid(
            """{"postProcessing":"false"}""",
            "options.postProcessing must be a boolean",
        )
        expectInvalid("""{"reflections":0}""", "options.reflections must be a boolean")
        expectInvalid("""{"ao":"on"}""", "options.ao must be a boolean")
    }

    @Test
    fun parsesEachPublicEnumValue() {
        for (backend in listOf("VULKAN", "WGPU")) {
            assertEquals(
                backend,
                EngineLaunchOptions.parse(
                    JsonParser.parseString("""{"backend":"$backend"}"""),
                ).backend.name,
            )
        }
        for (mode in listOf("BATCHED", "COMPAT")) {
            assertEquals(
                mode,
                EngineLaunchOptions.parse(
                    JsonParser.parseString("""{"mode":"$mode"}"""),
                ).mode.name,
            )
        }
        for (present in listOf("AUTO", "FIFO", "IMMEDIATE", "MAILBOX")) {
            assertEquals(
                present,
                EngineLaunchOptions.parse(
                    JsonParser.parseString("""{"present":"$present"}"""),
                ).present.name,
            )
        }
        for (msaa in listOf("OFF", "2X", "4X")) {
            val expected = when (msaa) {
                "2X" -> EngineLaunchOptions.Msaa.TWO_X
                "4X" -> EngineLaunchOptions.Msaa.FOUR_X
                else -> EngineLaunchOptions.Msaa.OFF
            }
            assertEquals(
                expected,
                EngineLaunchOptions.parse(
                    JsonParser.parseString("""{"msaa":"$msaa"}"""),
                ).msaa,
            )
        }
    }

    @Test
    fun rejectsInvalidEnumTypesAndNonObjectOptions() {
        expectInvalid("""{"backend":"wgpu"}""", "options.backend must be one of")
        expectInvalid("""{"mode":true}""", "options.mode must be a string")
        expectInvalid("""{"present":"VRR"}""", "options.present must be one of")
        expectInvalid("""{"msaa":"8X"}""", "options.msaa must be one of")
        expectInvalid("""{"shaderCache":"true"}""", "options.shaderCache must be a boolean")
        expectInvalid("""{"validation":1}""", "options.validation must be a boolean")
        expectInvalid("[]", "options must be a JSON object")
        expectInvalid("null", "options must be a JSON object")
    }

    private fun expectInvalid(json: String, message: String) {
        try {
            EngineLaunchOptions.parse(JsonParser.parseString(json))
            throw AssertionError("Expected invalid options: $json")
        } catch (error: EngineLaunchOptionsException) {
            assertTrue(
                "Expected message to contain '$message', got '${error.message}'",
                error.message?.contains(message) == true,
            )
        }
    }
}
