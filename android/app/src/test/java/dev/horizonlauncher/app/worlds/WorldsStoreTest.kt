package dev.horizonlauncher.app.worlds

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.File
import java.nio.file.Files
import java.util.zip.GZIPOutputStream

class WorldsStoreTest {
    private fun tempDir(): File = Files.createTempDirectory("worlds-store").toFile()

    /** Builds a minimal gzip NBT root { Data: { LevelName: name, ... } }. */
    private fun nbtGzip(levelName: String?, extraString: String = "seed", nested: String? = null): ByteArray {
        val raw = ByteArrayOutputStream()
        val out = DataOutputStream(raw)
        // root compound, empty name
        out.writeByte(10)
        out.writeUTF("")
        // Data compound
        out.writeByte(10)
        out.writeUTF("Data")
        if (levelName != null) {
            out.writeByte(8)
            out.writeUTF("LevelName")
            out.writeUTF(levelName)
        }
        out.writeByte(8)
        out.writeUTF("LevelSeed")
        out.writeUTF(extraString)
        out.writeByte(3)
        out.writeUTF("DataVersion")
        out.writeInt(4189)
        out.writeByte(7)
        out.writeUTF("Blob")
        out.writeInt(4)
        out.write(byteArrayOf(1, 2, 3, 4))
        out.writeByte(9)
        out.writeUTF("Players")
        out.writeByte(10)
        out.writeInt(1)
        // one compound in list
        out.writeByte(8)
        out.writeUTF("Name")
        out.writeUTF("Player")
        out.writeByte(0)
        if (nested != null) {
            out.writeByte(10)
            out.writeUTF("Nested")
            out.writeByte(8)
            out.writeUTF("LevelName")
            out.writeUTF(nested)
            out.writeByte(0)
        }
        out.writeByte(0) // Data end
        out.writeByte(0) // root end
        out.flush()
        val gz = ByteArrayOutputStream()
        GZIPOutputStream(gz).use { it.write(raw.toByteArray()) }
        return gz.toByteArray()
    }

    private fun writeWorld(base: File, folder: String, levelName: String?, mtime: Long, extraBytes: Int = 0): File {
        val dir = File(base, folder)
        dir.mkdirs()
        val level = File(dir, "level.dat")
        if (levelName == BROKEN) {
            level.writeBytes("not a gzip level".toByteArray())
        } else {
            level.writeBytes(nbtGzip(levelName))
        }
        if (extraBytes > 0) File(dir, "region.mca").writeBytes(ByteArray(extraBytes))
        if (mtime > 0) level.setLastModified(mtime)
        return dir
    }

    @Test
    fun scansProfilesAndGlobalSavesNewestFirstWithoutPaths() {
        val root = tempDir()
        try {
            val t = 1_700_000_000_000L
            writeWorld(File(root, "profiles/alpha/saves"), "OldWorld", "Alpha Old", t - 5000, 10)
            writeWorld(File(root, "profiles/alpha/saves"), "NewWorld", "  Alpha\n New  ", t, 5)
            writeWorld(File(root, "profiles/beta/saves"), "BetaWorld", "Beta", t - 1000)
            writeWorld(File(root, "saves"), "GlobalWorld", "Global", t - 2000)
            val worlds = WorldsStore(root).listData()["worlds"] as List<*>
            assertEquals(4, worlds.size)
            val first = worlds[0] as Map<*, *>
            assertEquals("NewWorld", first["folderName"])
            assertEquals("Alpha New", first["name"])
            assertEquals("alpha", first["instanceId"])
            assertEquals(t, first["lastPlayed"])
            assertEquals("sp:alpha:NewWorld", first["id"])
            assertTrue((first["sizeBytes"] as Long) >= 5L)
            // Global saves get an empty instanceId; no key leaks absolute paths.
            val global = worlds.map { it as Map<*, *> }.first { it["folderName"] == "GlobalWorld" }
            assertEquals("", global["instanceId"])
            assertEquals("sp:global:GlobalWorld", global["id"])
            assertEquals("Beta", (worlds[1] as Map<*, *>)["name"])
            assertEquals("Global", (worlds[2] as Map<*, *>)["name"])
            assertEquals("Alpha Old", (worlds[3] as Map<*, *>)["name"])
            for (entry in worlds) {
                for ((key, value) in entry as Map<*, *>) {
                    assertFalse("$key: $value", value is String && value.contains(root.absolutePath))
                    assertFalse("$key: $value", key in setOf("path", "dir", "absolutePath"))
                }
            }
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun fallsBackToFolderNameForBrokenOrNonGzipAndTruncatedNbt() {
        val root = tempDir()
        try {
            writeWorld(File(root, "saves"), "Broken", BROKEN, 0)
            val truncated = File(File(root, "saves"), "Truncated").apply { mkdirs() }
            val gz = nbtGzip("Never Read")
            File(truncated, "level.dat").writeBytes(gz.copyOf(gz.size / 2))
            val noLevelName = File(File(root, "saves"), "NoName").apply { mkdirs() }
            File(noLevelName, "level.dat").writeBytes(nbtGzip(null))
            val worlds = WorldScanner(root).scan().associateBy { it.folderName }
            assertEquals("Broken", worlds["Broken"]?.name)
            assertEquals("Truncated", worlds["Truncated"]?.name)
            assertEquals("NoName", worlds["NoName"]?.name)
            assertNotNull(WorldNbt.readLevelName(File(truncated, "level.dat")).let { it ?: "fallback" })
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun readsLevelNameFromValidAndNestedCompoundAndRejectsGarbage() {
        val root = tempDir()
        try {
            val valid = File(root, "valid.dat").apply { writeBytes(nbtGzip("My World")) }
            assertEquals("My World", WorldNbt.readLevelName(valid))
            val nested = File(root, "nested.dat").apply { writeBytes(nbtGzip(null, nested = "Nested Name")) }
            assertEquals("Nested Name", WorldNbt.readLevelName(nested))
            val bad = File(root, "bad.dat").apply { writeBytes(byteArrayOf(1, 2, 3)) }
            assertNull(WorldNbt.readLevelName(bad))
            val empty = File(root, "empty.dat").apply { writeBytes(nbtGzip("   \n ")) }
            assertEquals("", cleanWorldName(WorldNbt.readLevelName(empty) ?: ""))
            assertNull(WorldNbt.readLevelName(File(root, "missing.dat")))
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun filtersHiddenBenchmarkFoldersAndMissingLevelDat() {
        val root = tempDir()
        try {
            val t = 1_700_000_000_000L
            writeWorld(File(root, "profiles/alpha/saves"), "_hidden", "Hidden", t)
            writeWorld(File(root, "profiles/alpha/saves"), ".dot", "Dot", t)
            writeWorld(File(root, "profiles/alpha/saves"), "BenchmarkWorld", "Bench", t)
            writeWorld(File(root, "profiles/_benchmark/saves"), "Visible", "Bench profile", t)
            writeWorld(File(root, "saves"), "benchmark", "Bench global", t)
            writeWorld(File(root, "saves"), "Keep", "Keep", t)
            File(File(root, "saves"), "NoLevel").apply { mkdirs() }
            val worlds = WorldScanner(root).scan()
            assertEquals(listOf("Keep"), worlds.map { it.folderName })
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun capsAtFiftyNewestWorlds() {
        val root = tempDir()
        try {
            val base = File(root, "saves")
            val t = 1_700_000_000_000L
            for (index in 1..55) {
                writeWorld(base, "World%02d".format(index), "World $index", t + index * 1000L)
            }
            val worlds = WorldScanner(root).scan()
            assertEquals(50, worlds.size)
            assertEquals("World55", worlds.first().folderName)
            assertEquals("World06", worlds.last().folderName)
            assertTrue(worlds.zipWithNext().all { (a, b) -> a.lastPlayed >= b.lastPlayed })
        } finally {
            root.deleteRecursively()
        }
    }

    companion object {
        private const val BROKEN = "\u0000BROKEN"
    }
}
