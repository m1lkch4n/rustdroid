package dev.horizonlauncher.app.servers

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

class CuratedRemoteSyncTest {
    private val bundled = """{"v":1,"servers":[{"slug":"bundled","name":"Bundled","address":"bundled.example.org","kind":"PUBLIC","version":"26.3","genres":["SMP"]}]}"""

    private val remoteV1 = """{"v":1,"servers":[
        {"slug":"remote-ok","name":"Remote Supported","address":"remote.example.org","kind":"PUBLIC","version":"26.3","genres":["PVP"]},
        {"slug":"remote-old","name":"Old 26.1","address":"old.example.org","kind":"PUBLIC","version":"26.1"},
        {"slug":"remote-wl","name":"Remote WL","kind":"WHITELIST","discordInvite":"https://discord.gg/wlremote","applyUrl":"https://apply.example.org","members":123,"genres":["SMP"]}
    ]}"""

    private val remoteV2 = """{"v":1,"servers":[
        {"slug":"remote-ok","name":"Remote Supported","address":"remote.example.org","kind":"PUBLIC","version":"26.3","genres":["PVP"]},
        {"slug":"remote-v2","name":"Remote V2","address":"v2.example.org","kind":"PUBLIC","version":"26.4.1","genres":["SURVIVAL"]},
        {"slug":"remote-wl","name":"Remote WL","kind":"WHITELIST","discordInvite":"https://discord.gg/wlremote","members":123,"genres":["SMP"]}
    ]}"""

    private fun backend(
        dir: File,
        now: () -> Long,
        fetcher: () -> String?,
        url: String = "https://catalog.example.test/servers.json",
    ): ServersBackend = ServersBackend(
        assetsLoader = { bundled },
        filesDir = dir,
        http = HttpClient { _, _ -> HttpResponse(500, "") },
        clock = now,
        sleeper = {},
        versionProbe = { null },
        remoteCatalogUrl = url,
        remoteFetcher = { _ -> fetcher() },
        autoSyncRemote = false,
    )

    @Test
    fun syncsRemoteSnapshotAtomicallyFiltersVersionsAndUsesFreshFile() {
        val dir = Files.createTempDirectory("curated-remote").toFile()
        try {
            var now = 1_700_000_000_000L
            var payload: String? = remoteV1
            var calls = 0
            val backend = backend(dir, { now }, fetcher = { calls += 1; payload })

            // Not due before first sync? No remote file = due.
            assertTrue(backend.syncRemoteCatalogIfDue(now))
            val remoteFile = File(dir, ServersBackend.REMOTE_FILE_NAME)
            assertTrue(remoteFile.isFile)
            assertTrue(kotlin.math.abs(remoteFile.lastModified() - now) <= 1000)
            assertEquals(1, calls)
            val stored = LocalCatalogParser.parse(remoteFile.readText())
            assertEquals(listOf("remote-ok", "remote-wl"), stored.map { it.id })
            assertTrue(stored.any { it.kind == "WHITELIST" && it.discordInvite == "wlremote" })

            val discovered = backend.discover()
            assertEquals(listOf("remote-ok", "remote-wl"), discovered.map { it.id })
            assertTrue(backend.search("PVP", emptyList()).any { it.id == "remote-ok" })
            assertTrue(backend.search("SMP", emptyList()).any { it.id == "remote-wl" })
            assertTrue(backend.search("old", emptyList()).isEmpty())

            // Within 6h no network refresh.
            payload = remoteV2
            now += 60 * 60 * 1000L
            assertFalse(backend.syncRemoteCatalogIfDue(now))
            assertEquals(1, calls)

            // After 6h refresh replaces the remote file and catalog cache.
            now += 6 * 60 * 60 * 1000L
            assertTrue(backend.syncRemoteCatalogIfDue(now))
            assertEquals(2, calls)
            assertTrue(kotlin.math.abs(remoteFile.lastModified() - now) <= 1000)
            assertTrue(backend.discover().any { it.id == "remote-v2" })
            assertTrue(backend.discover().any { it.id == "remote-wl" })
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun staleOrMissingRemoteFallsBackToBundledAndErrorsAreSilent() {
        val dir = Files.createTempDirectory("curated-remote-fallback").toFile()
        try {
            var now = 1_700_000_000_000L
            var payload: String? = remoteV1
            val backend = backend(dir, { now }, fetcher = { payload })
            assertTrue(backend.syncRemoteCatalogIfDue(now))
            assertEquals(listOf("remote-ok", "remote-wl"), backend.discover().map { it.id })

            // Remote aged out (>6h): ignored until sync succeeds; failing sync is silent.
            now += 7 * 60 * 60 * 1000L
            payload = null
            assertFalse(backend.syncRemoteCatalogIfDue(now))
            assertEquals(listOf("bundled"), backend.discover().map { it.id })

            // Empty/non-HTTPS URL is a no-op and leaves bundled active.
            val dir2 = Files.createTempDirectory("curated-remote-nourl").toFile()
            try {
                val noUrl = backend(dir2, { now }, { remoteV2 }, url = "")
                assertFalse(noUrl.syncRemoteCatalogIfDue(now))
                assertEquals(listOf("bundled"), noUrl.discover().map { it.id })
                val httpUrl = backend(dir2, { now }, { remoteV2 }, url = "http://catalog.example.test/servers.json")
                assertFalse(httpUrl.syncRemoteCatalogIfDue(now))
                assertFalse(File(dir2, ServersBackend.REMOTE_FILE_NAME).exists())
            } finally {
                dir2.deleteRecursively()
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun invalidRemotePayloadIsRejectedAndExistingOverrideStillWins() {
        val dir = Files.createTempDirectory("curated-remote-invalid").toFile()
        try {
            var now = 1_700_000_000_000L
            var payload: String? = "{not json"
            val backend = backend(dir, { now }, fetcher = { payload })
            assertFalse(backend.syncRemoteCatalogIfDue(now))
            assertFalse(File(dir, ServersBackend.REMOTE_FILE_NAME).exists())
            payload = """{"v":1,"servers":[{"name":"Old","address":"old.example.org","version":"1.21.11"}]}"""
            assertFalse(backend.syncRemoteCatalogIfDue(now))
            assertEquals(listOf("bundled"), backend.discover().map { it.id })

            // Existing private override is never overwritten by the remote snapshot.
            val override = File(dir, ServersBackend.LOCAL_FILE_NAME)
            override.writeText("""{"v":1,"servers":[{"slug":"override","name":"Override","address":"override.example.org","version":"26.3"}]}""")
            payload = remoteV1
            assertTrue(backend.syncRemoteCatalogIfDue(now))
            assertEquals(listOf("override"), backend.discover().map { it.id })
        } finally {
            dir.deleteRecursively()
        }
    }
}
