package dev.horizonlauncher.app.auth

import java.io.File

object MinecraftProfileParserFixtureChecks {
    @JvmStatic
    fun main(args: Array<String>) {
        val fixtures = File(
            requireNotNull(System.getProperty("horizon.fixtureDir")) {
                "horizon.fixtureDir system property is required"
            },
        )

        val active = parse(File(fixtures, "profile-active.json"))
        check(active.id == "01234567-89ab-cdef-0123-456789abcdef") {
            "UUID must be normalized"
        }
        check(active.name == "HorizonTest") { "profile name must be read" }
        check(active.skinUrl == "https://textures.minecraft.net/texture/skin-test") {
            "active skin URL must be read"
        }
        check(active.skinVariant == "slim") { "skin variant must be normalized" }
        check(active.capeUrl == "https://textures.minecraft.net/texture/cape-test") {
            "active cape URL must be read"
        }
        check(active.updatedAt == 1234L) { "updatedAt must be preserved" }

        val inactive = parse(File(fixtures, "profile-no-active-skin.json"))
        check(inactive.skinUrl == null) { "inactive skin must not be selected" }
        check(inactive.skinVariant == null) { "unknown variant must become null" }
        check(inactive.capeUrl == null) { "untrusted cape URL must be rejected" }

        expectInvalid("""{"name":"missing UUID"}""", "missing UUID must fail")
        expectInvalid(
            """{"id":"not-a-uuid","name":"Bad"}""",
            "malformed UUID must fail",
        )
        println("Profile fixture checks passed: 11 assertions, 2 JSON fixtures")
    }

    private fun parse(file: File): MinecraftProfile =
        MinecraftProfileParser.parse(file.readText(), 1234L)

    private fun expectInvalid(json: String, message: String) {
        try {
            MinecraftProfileParser.parse(json, 1234L)
            error(message)
        } catch (_: ProfileParseException) {
            // Expected parser validation failure.
        }
    }
}
