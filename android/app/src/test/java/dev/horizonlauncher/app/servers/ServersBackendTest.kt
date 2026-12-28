package dev.horizonlauncher.app.servers

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

class ServersBackendTest {
    private fun fixture(name: String): String =
        File(requireNotNull(javaClass.classLoader?.getResource("servers/$name")).toURI()).readText()

    private class FakeHttp(
        var handler: (String) -> HttpResponse,
    ) : HttpClient {
        val urls = ArrayList<String>()
        override fun get(url: String, headers: Map<String, String>): HttpResponse {
            urls.add(url)
            return handler(url)
        }
    }

    @Test
    fun searchUsesCzechCraftCacheTtlAndAttribution() {
        var now = 1_000L
        val http = FakeHttp { HttpResponse(200, fixture("czech-craft-page.json")) }
        val backend = ServersBackend(
            http = http,
            clock = { now },
            sleeper = {},
        )
        val first = backend.search("craft", emptyList())
        assertEquals(1, first.size)
        assertEquals("play.craft-land.example:25566", first.single().address)
        assertEquals("Data: Czech-Craft.eu", first.single().attribution)
        assertEquals(2, http.urls.size) // SEARCH_PAGES
        assertTrue(http.urls.all { it.startsWith("https://czech-craft.eu/api/server/?page=") })

        now += 60_000
        val cached = backend.search("skyblock", emptyList())
        assertEquals(1, cached.size)
        assertEquals(2, http.urls.size)

        now += CzechCraftClient.DEFAULT_TTL_MS + 1
        backend.search("skyblock", emptyList())
        assertEquals(4, http.urls.size)
    }

    @Test
    fun searchFallsBackToLocalCatalogWhenNetworkFails() {
        val http = FakeHttp { throw java.io.IOException("offline") }
        val local = """{"v":1,"servers":[{"name":"Local Craft","address":"local.example.org","version":"26.3"}]}"""
        val backend = ServersBackend(http = http, assetsLoader = { local }, sleeper = {})
        val entries = backend.search("local", emptyList())
        assertEquals(1, entries.size)
        assertEquals("local.example.org:25565", entries.single().address)
        assertEquals("LOCAL", entries.single().source)
        assertEquals("Horizon self-serve catalog", entries.single().attribution)

        val discover = backend.discover()
        assertEquals(1, discover.size)
    }

    @Test
    fun networkFailureWithoutCacheOrLocalIsHonestError() {
        val http = FakeHttp { throw java.io.IOException("offline") }
        val backend = ServersBackend(http = http, sleeper = {})
        val error = assertThrows(CatalogException::class.java) { backend.search("x", emptyList()) }
        assertEquals("E_NETWORK", error.code)
        assertThrows(CatalogException::class.java) { backend.discover() }
    }

    @Test
    fun rateLimitRetriesOnceThenFailsHonestly() {
        var calls = 0
        val retryHttp = FakeHttp {
            calls += 1
            if (calls == 1) HttpResponse(429, "", retryAfterSeconds = 0)
            else HttpResponse(200, fixture("czech-craft-page.json"))
        }
        val backend = ServersBackend(http = retryHttp, sleeper = {})
        assertEquals(2, backend.discover().size)

        val limited = FakeHttp { HttpResponse(429, "", retryAfterSeconds = 0) }
        val limitedBackend = ServersBackend(http = limited, sleeper = {})
        val error = assertThrows(RateLimitException::class.java) { limitedBackend.discover() }
        assertTrue(error.message!!.contains("rate limit", ignoreCase = true))
    }

    @Test
    fun rateLimiterEnforcesMinuteCapAndInterval() {
        var now = 0L
        val sleeps = ArrayList<Long>()
        val limiter = RateLimiter({ now }, { sleeps.add(it) }, minIntervalMs = 800, maxPerMinute = 2)
        limiter.acquire()
        now += 100
        limiter.acquire()
        assertEquals(listOf(700L), sleeps)
        assertThrows(RateLimitException::class.java) { limiter.acquire() }
        now += 60_000
        limiter.acquire()
    }

    @Test
    fun httpsOnlyPolicy() {
        assertTrue(ServerAddress.isHttpsUrl("https://czech-craft.eu/api/server/"))
        assertTrue(!ServerAddress.isHttpsUrl("http://czech-craft.eu/api/server/"))
        assertTrue(!ServerAddress.isHttpsUrl("file:///etc/passwd"))
        assertTrue(!ServerAddress.isHttpsUrl("https://"))
    }

    @Test
    fun localOverrideFileWinsOverBundledAsset() {
        val dir = Files.createTempDirectory("servers-local").toFile()
        try {
            File(dir, ServersBackend.LOCAL_FILE_NAME).writeText(
                """{"v":1,"servers":[{"name":"Private Override","address":"private.example.org","version":"26.3"}]}""",
            )
            val http = FakeHttp { HttpResponse(500, "") }
            val backend = ServersBackend(
                assetsLoader = { """{"v":1,"servers":[{"name":"Asset","address":"asset.example.org"}]}""" },
                filesDir = dir,
                http = http,
                sleeper = {},
            )
            val discovered = backend.discover()
            assertEquals("private.example.org:25565", discovered.single().address)
            assertEquals("LOCAL", discovered.single().source)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun savedOperationsAndErrors() {
        val dir = Files.createTempDirectory("servers-saved").toFile()
        try {
            val backend = ServersBackend(filesDir = dir, http = FakeHttp { HttpResponse(500, "") })
            assertTrue(backend.savedList().isEmpty())
            val saved = backend.savedAdd("Test", "test.example.org:25570")
            assertEquals(1, backend.savedList().size)
            assertThrows(SavedServersStore.DuplicateServerException::class.java) {
                backend.savedAdd("Dup", "test.example.org:25570")
            }
            assertTrue(backend.savedRemove("test.example.org:25570", null))
            assertTrue(backend.savedList().isEmpty())
            assertEquals(saved.id, "test-example-org-25570")
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun filtersCatalogTo263And264UsingMetadataOrPing() {
        val entries = listOf(
            ServerEntry("old", "Therapie.cz VERZE 26.1.2", "old.example:25565", version = "26.1.2"),
            ServerEntry("gold", "GoldSkyBlock 26.2+", "gold.example:25565"),
            ServerEntry("legacy", "Legacy 1.21.11", "legacy.example:25565", version = "1.21.11"),
            ServerEntry("range", "Mixed 1.21.11 - 26.3", "range.example:25565"),
            ServerEntry("supported", "Modern", "modern.example:25565", version = "26.4.1"),
            ServerEntry("meta", "Meta", "meta.example:25565", supportedVersions = listOf("26.3")),
            ServerEntry("unknown-ok", "Unknown OK", "ping-ok.example:25565"),
            ServerEntry("unknown-bad", "Unknown Bad", "ping-bad.example:25565"),
            ServerEntry("whitelist", "WL Network", "", kind = "WHITELIST", discordInvite = "wl123"),
        )
        val probed = java.util.concurrent.CopyOnWriteArrayList<String>()
        val backend = ServersBackend(
            http = FakeHttp { HttpResponse(500, "") },
            sleeper = {},
            versionProbe = { address ->
                probed += address
                if (address == "ping-ok.example:25565") "Paper 26.3.1" else "26.2"
            },
        )
        val kept = backend.filterSupported(entries).map { it.id }
        assertEquals(listOf("range", "supported", "meta", "unknown-ok", "whitelist"), kept)
        assertEquals(listOf("ping-bad.example:25565", "ping-ok.example:25565"), probed.sorted())

        // Cached results avoid a second ping within the TTL.
        val again = backend.filterSupported(entries).map { it.id }
        assertEquals(kept, again)
        assertEquals(2, probed.size)
    }

    @Test
    fun czechCraftNamesWithoutVersionsAreFilteredHonestly() {
        val page = """{"data":[
            {"name":"Therapie.cz VERZE 26.1.2","slug":"therapie","address":"therapie.example"},
            {"name":"GoldSkyBlock 26.2+","slug":"gold","address":"gold.example"},
            {"name":"Range 1.21.11 - 26.3","slug":"range","address":"range.example"}
        ]}"""
        val backend = ServersBackend(
            http = FakeHttp { HttpResponse(200, page) },
            sleeper = {},
            versionProbe = { throw java.io.IOException("timeout") },
        )
        val entries = backend.discover()
        assertEquals(listOf("range"), entries.map { it.id })
        assertTrue(entries.all { it.address.isNotEmpty() })
    }
}
