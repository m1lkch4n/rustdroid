package dev.horizonlauncher.app.servers

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class CatalogParsersTest {
    private fun fixture(name: String): String =
        File(requireNotNull(javaClass.classLoader?.getResource("servers/$name")).toURI()).readText()

    @Test
    fun parsesCzechCraftFixtureWithAttributionAndValidation() {
        val entries = CzechCraftParser.parse(fixture("czech-craft-page.json"))
        assertEquals(2, entries.size)
        val first = entries[0]
        assertEquals("craft-land", first.id)
        assertEquals("Craft Land", first.name)
        assertEquals("play.craft-land.example:25566", first.address)
        assertEquals("26.3", first.version)
        assertEquals(42, first.players)
        assertEquals(200, first.maxPlayers)
        assertEquals("Survival and creative", first.motd)
        assertEquals("CZECHCRAFT", first.source)
        assertEquals("Data: Czech-Craft.eu", first.attribution)
        assertEquals("https://czech-craft.eu/", first.attributionUrl)
        assertTrue(first.tags.contains("survival"))
        assertFalse(first.online)
        assertNull(first.ping)

        val second = entries[1]
        assertEquals("sky.example.org:25565", second.address)
        assertEquals(7, second.players)
        assertEquals(50, second.maxPlayers)
        assertEquals("SkyBlock only", second.motd)
        assertEquals("data:image/png;base64,iVBORw0KGgo=", second.icon)
    }

    @Test
    fun acceptsArrayAndSingleObjectShapes() {
        val array = CzechCraftParser.parse(
            """[{"name":"A","ip":"a.example.org","port":"25570"}]""",
        )
        assertEquals("a.example.org:25570", array.single().address)
        val single = CzechCraftParser.parse("""{"name":"B","address":"b.example.org"}""")
        assertEquals("b.example.org:25565", single.single().address)
        val wrapped = CzechCraftParser.parse(
            """{"data":{"servers":[{"name":"C","address":"[::1]:25565"}]}}""",
        )
        assertEquals("[::1]:25565", wrapped.single().address)
    }

    @Test
    fun malformedOrUnsafeInputsGiveEmptyOrNull() {
        assertTrue(CzechCraftParser.parse("not json").isEmpty())
        assertTrue(CzechCraftParser.parse("""{"servers":"nope"}""").isEmpty())
        assertNull(ServerEntry.safeIcon("data:image/svg+xml;base64,PHN2Zz4="))
        assertNull(ServerEntry.safeIcon("https://evil.example/icon.png"))
        assertNull(ServerAddress.normalize("host with space"))
        assertNull(ServerAddress.normalize("../etc/passwd"))
        assertNull(ServerAddress.normalize("a:b:c"))
        assertNull(ServerAddress.normalize("host:70000"))
        assertEquals("host.example:25565", ServerAddress.normalize("HOST.EXAMPLE"))
        assertEquals("[2001:db8::1]:25565", ServerAddress.normalize("[2001:DB8::1]"))
    }

    @Test
    fun parsesLocalSelfServeCatalog() {
        val entries = LocalCatalogParser.parse(
            """{"v":1,"servers":[{"name":"Mine","address":"mine.example.org","version":"26.3","tags":["eu"]},{"name":"Bad","address":"/etc/passwd"}]}""",
        )
        assertEquals(1, entries.size)
        assertEquals("LOCAL", entries.single().source)
        assertEquals("Horizon self-serve catalog", entries.single().attribution)
        assertNotNull(entries.single().tags)
    }

    @Test
    fun bundledAssetIsEmptyAndValid() {
        val asset = File("src/main/assets/servers-catalog.json")
        if (asset.isFile) {
            assertTrue(LocalCatalogParser.parse(asset.readText()).isEmpty())
        }
    }

    @Test
    fun parsesGenresWhitelistAndSupportedVersionMetadata() {
        val entries = LocalCatalogParser.parse(
            """{"v":1,"servers":[
              {"id":"pvp","name":"Beta PVP Arena","address":"pvp.example.org","version":"26.3","tags":["survival"],"genres":["PVP","SURVIVAL"]},
              {"id":"wl","name":"Whitelist Network","kind":"WHITELIST","discordInvite":"https://discord.gg/wl123","applyUrl":"https://apply.example.org","members":4200,"genres":["SMP","PRIVATE"]},
              {"id":"auto","name":"SkyBlock 26.3","address":"sky.example.org","supported_game_versions":["26.3","26.4"]}
            ]}""",
        )
        assertEquals(3, entries.size)
        val pvp = entries.first { it.id == "pvp" }
        assertEquals(listOf("PVP", "SURVIVAL"), pvp.genres)
        assertEquals("PUBLIC", pvp.kind)
        val wl = entries.first { it.id == "wl" }
        assertEquals("", wl.address)
        assertEquals("WHITELIST", wl.kind)
        assertEquals("wl123", wl.discordInvite)
        assertEquals("https://apply.example.org", wl.applyUrl)
        assertEquals(4200, wl.members)
        assertEquals(listOf("SMP", "PRIVATE"), wl.genres)
        val auto = entries.first { it.id == "auto" }
        assertTrue(auto.genres.contains("SKYBLOCK"))
        assertEquals(listOf("26.3", "26.4"), auto.supportedVersions)
        assertEquals(true, ServerVersions.metadataSupport(auto))
        val map = wl.toMap()
        assertEquals("WHITELIST", map["kind"])
        assertEquals("wl123", map["discordInvite"])
        assertEquals(4200, map["members"])
        assertTrue((map["genres"] as List<*>).contains("SMP"))
    }
}
