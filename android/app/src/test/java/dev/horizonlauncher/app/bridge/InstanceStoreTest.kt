package dev.horizonlauncher.app.bridge

import com.google.gson.JsonParser
import java.io.ByteArrayInputStream
import java.io.File
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class InstanceStoreTest {
    private val filesDir: File = Files.createTempDirectory("horizon-instances").toFile()
    private var now = 1_000L
    private val clock: () -> Long = { now++ }

    @After
    fun tearDown() {
        filesDir.deleteRecursively()
    }

    private fun store(legacy: String? = null): InstanceStore = InstanceStore(
        filesDir = filesDir,
        legacyInstances = legacy?.let { JsonParser.parseString(it) },
        clock = clock,
    )

    private fun okData(result: BridgeResult): Map<*, *> {
        assertTrue("failed: ${result.errorCode} ${result.errorMessage}", result.ok)
        return result.data as Map<*, *>
    }

    @Test
    fun createsDefaultAndIsolatesDirectories() {
        val store = store()
        val initial = store.listData()
        assertEquals("default", initial["activeId"])
        assertTrue(File(filesDir, "profiles/default").isDirectory)
        assertTrue(File(filesDir, "profiles/default/horizon-mods").isDirectory)
        assertTrue(File(filesDir, "profiles/default/resourcepacks").isDirectory)
        assertTrue(File(filesDir, "profiles/default/options.txt").isFile)

        val created = okData(store.create("Survival Iron", "QUICK"))
        val id = created["id"] as String
        assertEquals("survival-iron", id)
        val dir = File(filesDir, "profiles/$id")
        assertTrue(dir.isDirectory)
        assertTrue(File(dir, "options.txt").isFile)
        // Each instance owns its own files.
        File(dir, "horizon-mods/a.hmod").writeBytes(hmodBytes("a"))
        File(filesDir, "profiles/default/horizon-mods/b.hmod").writeBytes(hmodBytes("b"))
        val mods = okData(store.modsList(id))["mods"] as List<*>
        assertEquals(1, mods.size)
        assertEquals("a.hmod", (mods[0] as Map<*, *>)["fileName"])
    }

    @Test
    fun validatesNamesIdsAndRejectsTraversalAndDuplicates() {
        val store = store()
        val badNames = listOf("", "   ", "a/b", "..", "bad\\name", "a".repeat(33), "line\nbreak")
        for (name in badNames) {
            val result = store.create(name, "MAX")
            assertFalse("expected reject for '$name'", result.ok)
            assertEquals("E_INVALID_ARGUMENT", result.errorCode)
        }
        assertTrue(store.create("Farm", "MAX").ok)
        val duplicate = store.create("farm", "MAX")
        assertEquals("E_CONFLICT", duplicate.errorCode)
        assertEquals("E_INVALID_ARGUMENT", store.create("Valid", "TURBO").errorCode)

        val invalidIds = listOf("..", "../default", "Default", "a/b", ".")
        for (id in invalidIds) {
            assertEquals("E_NOT_FOUND", store.get(id).errorCode)
            assertEquals("E_NOT_FOUND", store.delete(id).errorCode)
        }
    }

    @Test
    fun renameSelectUpdateDeleteAndProtectDefault() {
        val store = store()
        val created = okData(store.create("Creative", "QUICK"))
        val id = created["id"] as String
        assertEquals("E_PROTECTED", store.delete("default").errorCode)

        val renamed = okData(store.update(id, "Creative 2", null))
        assertEquals("Creative 2", renamed["name"])
        val selected = okData(store.select(id))
        assertEquals(id, selected["activeId"])
        assertEquals(id, store.activeId())

        val modes = okData(store.update(id, null, "MAX"))
        assertEquals("MAX", modes["mode"])

        val deleted = okData(store.delete(id))
        assertEquals("default", deleted["activeId"])
        assertFalse(File(filesDir, "profiles/$id").exists())
        assertFalse(File(filesDir, "instances/$id").exists())
        assertEquals("default", store.activeId())
    }

    @Test
    fun quickAndMaxWriteDifferentRealOptions() {
        val store = store()
        val quick = okData(store.create("Quick build", "QUICK"))
        val max = okData(store.create("Max build", "MAX"))
        val quickId = quick["id"] as String
        val maxId = max["id"] as String

        val quickOptions = readOptions(File(filesDir, "profiles/$quickId/options.txt"))
        val maxOptions = readOptions(File(filesDir, "profiles/$maxId/options.txt"))
        assertEquals("6", quickOptions["renderDistance"])
        assertEquals("16", maxOptions["renderDistance"])
        assertEquals("60", quickOptions["maxFps"])
        assertEquals("260", maxOptions["maxFps"])
        assertEquals("5", quickOptions["simulationDistance"])
        assertEquals("12", maxOptions["simulationDistance"])
        assertEquals("2", quickOptions["particles"])
        assertEquals("0", maxOptions["particles"])
        assertEquals("fast", quickOptions["graphicsPreset"])
        assertEquals("fancy", maxOptions["graphicsPreset"])
        assertEquals("false", quickOptions["renderClouds"])
        assertEquals("fast", maxOptions["renderClouds"])
        assertEquals("true", quickOptions["enableVsync"])
        assertEquals("false", maxOptions["enableVsync"])
        assertEquals("0.5", quickOptions["entityDistanceScaling"])
        assertEquals("1.5", maxOptions["entityDistanceScaling"])
        assertEquals("0", quickOptions["mipmapLevels"])
        assertEquals("4", maxOptions["mipmapLevels"])

        // Switching mode rewrites profile keys but keeps player-owned keys.
        val optionsFile = File(filesDir, "profiles/$quickId/options.txt")
        optionsFile.appendText("fov:95\n")
        val updated = okData(store.update(quickId, null, "MAX"))
        assertEquals("NEEDS BUILD", updated["status"])
        val switched = readOptions(optionsFile)
        assertEquals("16", switched["renderDistance"])
        assertEquals("95", switched["fov"])
    }

    @Test
    fun modsAndPacksAddToggleRemoveWithValidation() {
        val store = store()
        val id = (okData(store.create("Modded", "MAX")))["id"] as String

        assertEquals("E_INVALID_ARGUMENT", store.addMod(id, "../evil.hmod", 4) {
            ByteArrayInputStream(ByteArray(4))
        }.errorCode)
        assertEquals("E_INVALID_ARGUMENT", store.addMod(id, "bad.exe", 4) {
            ByteArrayInputStream(ByteArray(4))
        }.errorCode)
        assertEquals("E_INVALID_ARGUMENT", store.addMod(id, "legacy.jar", 4) {
            ByteArrayInputStream(ByteArray(4))
        }.errorCode)
        assertEquals("E_INVALID_ARGUMENT", store.addMod(id, "empty.hmod", 0) {
            ByteArrayInputStream(ByteArray(0))
        }.errorCode)
        assertEquals("E_INVALID_ARGUMENT", store.addMod(id, "ok.hmod", 3) {
            ByteArrayInputStream(ByteArray(10))
        }.errorCode)
        val badMod = hmodBytes("bad_mod").copyOf(10)
        assertEquals("E_FORMAT", store.addMod(id, "bad.hmod", badMod.size.toLong()) {
            ByteArrayInputStream(badMod)
        }.errorCode)
        val nativeHmod = zipBytes(
            mapOf(
                "horizon-mod.toml" to hmodManifest("native_test"),
                "horizon-native.json" to "{\"schema\":1}",
                "mixins/native_test/horizon-mixin.toml" to "[mod]\nid = \"native_test\"\n",
            ),
        )
        assertEquals("E_UNSUPPORTED", store.addMod(id, "native.hmod", nativeHmod.size.toLong()) {
            ByteArrayInputStream(nativeHmod)
        }.errorCode)
        val badPack = zipBytes(mapOf("readme.txt" to "not a pack"))
        assertEquals("E_FORMAT", store.addPack(id, "bad.zip", badPack.size.toLong()) {
            ByteArrayInputStream(badPack)
        }.errorCode)

        val modBytes = hmodBytes("cool_mod", "Cool Mod", "0.1.0")
        val addedMod = okData(store.addMod(id, "cool-mod.hmod", modBytes.size.toLong()) {
            ByteArrayInputStream(modBytes)
        })
        assertEquals("cool-mod.hmod", (addedMod["added"] as Map<*, *>)["fileName"])
        assertTrue(File(filesDir, "profiles/$id/horizon-mods/cool-mod.hmod").isFile)
        assertTrue(File(filesDir, "profiles/$id/horizon-mods.txt").readText().contains("mod.cool_mod:true"))
        assertEquals("E_CONFLICT", store.addMod(id, "cool-mod.hmod", modBytes.size.toLong()) {
            ByteArrayInputStream(modBytes)
        }.errorCode)

        store.toggleMod(id, "cool-mod.hmod", false)
        assertFalse(File(filesDir, "profiles/$id/horizon-mods/cool-mod.hmod").exists())
        assertTrue(File(filesDir, "profiles/$id/horizon-mods-disabled/cool-mod.hmod").isFile)
        assertTrue(File(filesDir, "profiles/$id/horizon-mods.txt").readText().contains("mod.cool_mod:false"))
        var mods = okData(store.modsList(id))["mods"] as List<*>
        assertEquals(false, (mods[0] as Map<*, *>)["enabled"])
        store.toggleMod(id, "cool-mod.hmod", true)
        assertTrue(File(filesDir, "profiles/$id/horizon-mods/cool-mod.hmod").isFile)
        assertTrue(File(filesDir, "profiles/$id/horizon-mods.txt").readText().contains("mod.cool_mod:true"))

        val packA = packBytes("Pack A")
        val packB = packBytes("Pack B")
        val pack1 = okData(store.addPack(id, "pack-a.zip", packA.size.toLong()) { ByteArrayInputStream(packA) })
        assertEquals("pack-a.zip", (pack1["added"] as Map<*, *>)["fileName"])
        okData(store.addPack(id, "pack-b.zip", packB.size.toLong()) { ByteArrayInputStream(packB) })
        var packs = okData(store.packsList(id))["packs"] as List<*>
        assertEquals("pack-a.zip", (packs[0] as Map<*, *>)["fileName"])
        assertEquals(true, (packs.last() as Map<*, *>)["locked"])
        var options = readOptions(File(filesDir, "profiles/$id/options.txt"))
        assertEquals("[\"file/pack-a.zip\",\"file/pack-b.zip\"]", options["resourcePacks"])

        okData(store.togglePack(id, "pack-b.zip", false))
        assertTrue(File(filesDir, "profiles/$id/resourcepacks-disabled/pack-b.zip").isFile)
        options = readOptions(File(filesDir, "profiles/$id/options.txt"))
        assertEquals("[\"file/pack-a.zip\"]", options["resourcePacks"])

        okData(store.movePack(id, "pack-b.zip", "up"))
        okData(store.togglePack(id, "pack-b.zip", true))
        options = readOptions(File(filesDir, "profiles/$id/options.txt"))
        assertEquals("[\"file/pack-b.zip\",\"file/pack-a.zip\"]", options["resourcePacks"])

        okData(store.removePack(id, "pack-a.zip"))
        assertFalse(File(filesDir, "profiles/$id/resourcepacks/pack-a.zip").exists())
        assertEquals("E_PROTECTED", store.togglePack(id, "default", false).errorCode)
        assertEquals("E_PROTECTED", store.removePack(id, "default").errorCode)
        assertEquals("E_NOT_FOUND", store.removeMod(id, "missing.hmod").errorCode)
    }

    @Test
    fun rejectsSymlinkEscapeForInstanceAndSubdirs() {
        val store = store()
        val id = (okData(store.create("Escape", "MAX")))["id"] as String
        val outside = Files.createTempDirectory("horizon-outside-instance").toFile()
        try {
            val modsDir = File(filesDir, "profiles/$id/horizon-mods")
            modsDir.deleteRecursively()
            Files.createSymbolicLink(modsDir.toPath(), outside.toPath())
            val evil = hmodBytes("evil")
            val result = store.addMod(id, "evil.hmod", evil.size.toLong()) { ByteArrayInputStream(evil) }
            assertEquals("E_INSTANCE", result.errorCode)
            assertFalse(File(outside, "evil.hmod").exists())

            // A symlinked instance root itself is rejected too.
            val linked = (okData(store.create("Linked", "MAX")))["id"] as String
            File(filesDir, "profiles/$linked").deleteRecursively()
            Files.createSymbolicLink(File(filesDir, "profiles/$linked").toPath(), outside.toPath())
            assertEquals("E_INSTANCE", store.get(linked).errorCode)
            assertFalse(File(outside, "options.txt").exists())
        } finally {
            outside.deleteRecursively()
        }
    }

    @Test
    fun migratesLegacyInstancesPayloadAndPreservesDefaultOptions() {
        val defaultDir = File(filesDir, "profiles/default")
            .also { File(it, "").mkdirs() }
        defaultDir.mkdirs()
        val existingOptions = File(defaultDir, "options.txt")
        existingOptions.writeText("renderDistance:10\nfov:85\n")
        File(defaultDir, "horizon-mods").mkdirs()
        File(defaultDir, "horizon-mods/local.hmod").writeBytes(hmodBytes("local"))

        val legacy = """
            {
              "v": 1,
              "activeId": "survival",
              "builds": [
                {"id": "default", "name": "DEFAULT", "mode": "MAX", "status": "READY"},
                {"id": "survival", "name": "Survival", "mode": "QUICK", "status": "NEEDS BUILD"},
                {"id": "../evil", "name": "Evil", "mode": "MAX"},
                {"id": "dup", "name": "Survival", "mode": "MAX"}
              ]
            }
        """.trimIndent()
        val store = store(legacy)
        assertEquals("survival", store.activeId())
        val list = store.listData()["instances"] as List<*>
        assertEquals(2, list.size)
        // Existing default options.txt preserved, existing mod still listed.
        assertTrue(existingOptions.readText().contains("renderDistance:10"))
        val mods = okData(store.modsList("default"))["mods"] as List<*>
        assertEquals(1, mods.size)
        assertEquals("local.hmod", (mods[0] as Map<*, *>)["fileName"])
        // Imported quick profile gets QUICK options and its own directory.
        assertTrue(File(filesDir, "profiles/survival/options.txt").isFile)

        // Reload does not duplicate or remigrate.
        val reloaded = InstanceStore(filesDir, legacyInstances = JsonParser.parseString(legacy), clock = clock)
        assertEquals(2, (reloaded.listData()["instances"] as List<*>).size)
    }

    @Test
    fun newBuildStartsNeedsBuildAndBuildMarksItReady() {
        val store = store()
        val created = okData(store.create("Ready Check", "QUICK"))
        val id = created["id"] as String
        assertEquals("NEEDS BUILD", created["status"])
        assertEquals("NEEDS BUILD", (okData(store.get(id)))["status"])

        val jar = File(filesDir, "profiles/$id/horizon-mods/check.hmod")
        jar.writeBytes(hmodBytes("check"))
        val built = okData(store.build(id))
        assertEquals("READY", built["status"])
        assertEquals("READY", (okData(store.get(id)))["status"])
        assertTrue(jar.isFile)
        assertEquals(
            "READY",
            (store.listData()["instances"] as List<*>)
                .map { it as Map<*, *> }
                .first { it["id"] == id }["status"],
        )

        // A later mode change needs another build, and the next build succeeds again.
        val updated = okData(store.update(id, null, "MAX"))
        assertEquals("NEEDS BUILD", updated["status"])
        assertEquals("READY", okData(store.build(id))["status"])
        assertEquals("E_NOT_FOUND", store.build("ghost").errorCode)
    }

    private fun hmodManifest(id: String, name: String = id, version: String = "0.1.0"): String =
        "id = \"$id\"\nname = \"$name\"\nversion = \"$version\"\napi = \"0.2\"\nside = \"both\"\ncapabilities = [\"registries\"]\n"

    private fun zipBytes(entries: Map<String, String>): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        java.util.zip.ZipOutputStream(out).use { zip ->
            for ((name, text) in entries) {
                zip.putNextEntry(java.util.zip.ZipEntry(name))
                zip.write(text.toByteArray(Charsets.UTF_8))
                zip.closeEntry()
            }
        }
        return out.toByteArray()
    }

    private fun hmodBytes(id: String, name: String = id, version: String = "0.1.0"): ByteArray =
        zipBytes(
            mapOf(
                "horizon-mod.toml" to hmodManifest(id, name, version),
                "assets/$id/lang/en_us.json" to "{}",
            ),
        )

    private fun packBytes(description: String): ByteArray =
        zipBytes(
            mapOf(
                "pack.mcmeta" to "{\"pack\":{\"pack_format\":75,\"description\":\"$description\"}}",
                "pack.png" to "png",
            ),
        )

    private fun readOptions(file: File): Map<String, String> =
        file.readLines()
            .mapNotNull { line ->
                val index = line.indexOf(':')
                if (index <= 0) null else line.substring(0, index).trim() to line.substring(index + 1).trim()
            }
            .toMap()
}
