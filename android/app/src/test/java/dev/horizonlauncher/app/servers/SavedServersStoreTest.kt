package dev.horizonlauncher.app.servers

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

class SavedServersStoreTest {
    @Test
    fun addListRemoveRoundTripAndValidation() {
        val dir = Files.createTempDirectory("saved-servers").toFile()
        try {
            val store = SavedServersStore(File(dir, SavedServersStore.FILE_NAME))
            assertTrue(store.list().isEmpty())
            val added = store.add("My Server", "Play.Example.org")
            assertEquals("play.example.org:25565", added.address)
            assertEquals(1, store.list().size)
            assertThrows(SavedServersStore.DuplicateServerException::class.java) {
                store.add("Dup", "play.example.org:25565")
            }
            assertThrows(ServerAddressException::class.java) {
                store.add("Bad", "../etc/passwd")
            }
            assertThrows(ServerAddressException::class.java) {
                store.add("Bad port", "host.example:99999")
            }
            // reload from disk
            assertEquals(1, SavedServersStore(File(dir, SavedServersStore.FILE_NAME)).list().size)
            assertFalse(store.remove("missing.example:25565", null))
            assertTrue(store.remove(null, added.id))
            assertTrue(store.list().isEmpty())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun readsFixtureAndSkipsInvalidEntries() {
        val dir = Files.createTempDirectory("saved-servers").toFile()
        try {
            val file = File(dir, SavedServersStore.FILE_NAME)
            val fixture = File(requireNotNull(javaClass.classLoader?.getResource("servers/saved-servers.json")).toURI())
            file.writeText(fixture.readText())
            val list = SavedServersStore(file).list()
            assertEquals(2, list.size)
            assertEquals("play.example.org:25565", list[0].address)
            assertEquals("sky.example.org:25565", list[1].address)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun corruptFileIsEmptyAndReplaceFiltersInvalid() {
        val dir = Files.createTempDirectory("saved-servers").toFile()
        try {
            val store = SavedServersStore(File(dir, SavedServersStore.FILE_NAME))
            File(dir, SavedServersStore.FILE_NAME).writeText("{broken")
            assertTrue(store.list().isEmpty())
            val result = store.replace(
                listOf(
                    com.google.gson.JsonParser.parseString("""{"name":"A","address":"a.example.org"}""").asJsonObject,
                    com.google.gson.JsonParser.parseString("""{"name":"B","address":"../../x"}""").asJsonObject,
                    com.google.gson.JsonParser.parseString("""{"name":"A2","address":"a.example.org"}""").asJsonObject,
                ),
            )
            assertEquals(1, result.size)
            assertEquals("a.example.org:25565", result.single().address)
            assertTrue(File(dir, SavedServersStore.FILE_NAME).isFile)
        } finally {
            dir.deleteRecursively()
        }
    }
}
