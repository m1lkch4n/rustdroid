package dev.horizonlauncher.app.servers

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class CuratedCatalogTest {
    private val assetFile = File("src/main/assets/servers-curated.json")
    private val assetText = assetFile.readText()

    private class FakeHttp(var handler: (String) -> HttpResponse) : HttpClient {
        val urls = ArrayList<String>()
        override fun get(url: String, headers: Map<String, String>): HttpResponse {
            urls.add(url)
            return handler(url)
        }
    }

    private fun fixture(name: String): String =
        File(requireNotNull(javaClass.classLoader?.getResource("servers/$name")).toURI()).readText()

    @Test
    fun bundledCuratedAssetParsesSupportedServersAndWhitelistFields() {
        assertTrue("asset should stay compact", assetFile.length() <= 500 * 1024)
        val entries = LocalCatalogParser.parse(assetText)
        assertTrue(entries.size in 500..2000)
        val whitelist = entries.filter { it.kind == "WHITELIST" }
        assertTrue(whitelist.size >= 50)
        assertTrue(whitelist.all { it.discordInvite.isNotEmpty() || it.applyUrl.isNotEmpty() })
        assertTrue(whitelist.all { it.id.isNotEmpty() })
        assertTrue(whitelist.any { it.address.isEmpty() })
        assertTrue(whitelist.any { it.applyUrl.isNotEmpty() })
        val unsupported = entries.filter { it.kind == "PUBLIC" }.filter {
            ServerVersions.metadataSupport(it) != true
        }
        assertTrue("unsupported: " + unsupported.take(5).joinToString { "${it.id}|${it.version}|${ServerVersions.tokens(it.version + " " + it.name)}" }, unsupported.isEmpty())
        assertTrue(entries.all { it.genres.isNotEmpty() })
        assertTrue(entries.any { it.source == "MODRINTH" && it.online })
        assertTrue(entries.any { it.source == "CZECHCRAFT" })
        assertTrue(entries.any { it.attribution?.isNotBlank() == true })
        val wl = whitelist.first { it.discordInvite.isNotEmpty() }
        val map = wl.toMap()
        assertEquals("WHITELIST", map["kind"])
        assertEquals(wl.discordInvite, map["discordInvite"])
        assertTrue((map["genres"] as List<*>).isNotEmpty())
    }

    @Test
    fun discoverAndSearchUseCuratedAssetWithoutNetwork() {
        val http = FakeHttp { throw AssertionError("network must not be used with curated asset") }
        val backend = ServersBackend(
            assetsLoader = { assetText },
            http = http,
            sleeper = {},
            versionProbe = { throw AssertionError("curated servers must not be pinged") },
        )
        val discovered = backend.discover()
        assertEquals(LocalCatalogParser.parse(assetText).size, discovered.size)
        assertTrue(discovered.size >= 500)
        assertTrue(discovered.any { it.kind == "WHITELIST" })
        assertTrue(discovered.any { it.kind == "PUBLIC" })
        assertTrue(discovered.any { it.address.isEmpty() && it.kind == "WHITELIST" })
        assertTrue(discovered.all { it.kind == "WHITELIST" || ServerVersions.metadataSupport(it) == true })
        assertTrue(discovered.any { it.genres.contains("PVP") })

        val byName = backend.search("FenixCraft", emptyList())
        assertTrue(byName.isNotEmpty())
        assertTrue(byName.all { it.name.contains("FenixCraft", ignoreCase = true) })
        val byGenre = backend.search("skyblock", emptyList())
        assertTrue(byGenre.isNotEmpty())
        val byKind = backend.search("WHITELIST", emptyList())
        assertTrue(byKind.isNotEmpty())
        assertTrue(byKind.all { it.kind == "WHITELIST" || it.genres.contains("PRIVATE") })
        val byAddress = backend.search("play.fenixcraft.cz", emptyList())
        assertEquals("play.fenixcraft.cz:25565", byAddress.first().address)
        assertTrue(backend.search("no-such-server-zzz", emptyList()).isEmpty())
        assertTrue(http.urls.isEmpty())
    }

    @Test
    fun emptyOrBrokenAssetFallsBackToCzechCraftWithVersionFilter() {
        for (broken in listOf("", "{", """{"v":1,"servers":[]}""")) {
            val http = FakeHttp { HttpResponse(200, fixture("czech-craft-page.json")) }
            val backend = ServersBackend(assetsLoader = { broken }, http = http, sleeper = {})
            val entries = backend.discover()
            assertEquals(2, entries.size)
            assertTrue(entries.all { it.source == "CZECHCRAFT" })
            assertEquals("play.craft-land.example:25566", entries.first().address)
            assertTrue(http.urls.isNotEmpty())
        }
    }
}
