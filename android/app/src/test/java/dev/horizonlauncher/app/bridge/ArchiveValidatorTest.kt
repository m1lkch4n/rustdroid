package dev.horizonlauncher.app.bridge

import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.file.Files
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ArchiveValidatorTest {
    private val dir: File = Files.createTempDirectory("horizon-archive").toFile()

    private fun zip(name: String, entries: Map<String, String>): File {
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { stream ->
            for ((path, text) in entries) {
                stream.putNextEntry(ZipEntry(path))
                stream.write(text.toByteArray(Charsets.UTF_8))
                stream.closeEntry()
            }
        }
        return File(dir, name).also { it.writeBytes(out.toByteArray()) }
    }

    @Test
    fun acceptsHorizonContentModAndReadsManifest() {
        val file = zip(
            "cool.hmod",
            mapOf(
                "horizon-mod.toml" to "id = \"cool_mod\"\nname = \"Cool Mod\"\nversion = \"1.2.3\"\ncapabilities = [\"registries\"]\n\n[other]\nid = \"ignored\"\n",
                "assets/cool_mod/lang/en_us.json" to "{}",
            ),
        )
        val result = ArchiveValidator.validateContentMod(file)
        assertTrue(result.message, result.ok)
        assertEquals("cool_mod", result.value?.id)
        assertEquals("Cool Mod", result.value?.name)
        assertEquals("1.2.3", result.value?.version)
    }

    @Test
    fun rejectsPlainJarMissingManifestAndNativeContentMods() {
        val zipFile = zip("fake.hmod", mapOf("META-INF/MANIFEST.MF" to "Manifest-Version: 1.0\n"))
        assertFalse(ArchiveValidator.validateContentMod(zipFile).ok)
        assertEquals("E_FORMAT", ArchiveValidator.validateContentMod(zipFile).code)

        val notZip = File(dir, "plain.hmod").apply { writeText("not a zip") }
        assertEquals("E_FORMAT", ArchiveValidator.validateContentMod(notZip).code)

        val nativeCode = zip(
            "native.hmod",
            mapOf(
                "horizon-mod.toml" to "id = \"native_mod\"\nversion = \"1.0.0\"\ncapabilities = [\"registries\"]\n",
                "horizon-native.json" to "{\"schema\":1}",
            ),
        )
        val result = ArchiveValidator.validateContentMod(nativeCode)
        assertFalse(result.ok)
        assertEquals("E_UNSUPPORTED", result.code)

        val badId = zip("bad-id.hmod", mapOf("horizon-mod.toml" to "id = \"Bad-Id\"\nversion = \"1\"\n"))
        assertEquals("E_FORMAT", ArchiveValidator.validateContentMod(badId).code)
    }

    @Test
    fun acceptsResourcePackWithPackMcmetaAndRejectsOthers() {
        val good = zip(
            "pack.zip",
            mapOf(
                "pack.mcmeta" to "{\"pack\":{\"pack_format\":75,\"description\":\"Test\"}}",
                "assets/minecraft/textures/block/stone.png" to "png",
            ),
        )
        val result = ArchiveValidator.validateResourcePack(good)
        assertTrue(result.message, result.ok)
        assertEquals("75", result.value?.format)

        val minFormat = zip(
            "new.zip",
            mapOf("pack.mcmeta" to "{\"pack\":{\"min_format\":64,\"max_format\":99}}"),
        )
        assertTrue(ArchiveValidator.validateResourcePack(minFormat).ok)

        val noMeta = zip("nometa.zip", mapOf("assets/minecraft/lang/en_us.json" to "{}"))
        assertEquals("E_FORMAT", ArchiveValidator.validateResourcePack(noMeta).code)

        val badJson = zip("badjson.zip", mapOf("pack.mcmeta" to "{not json"))
        assertEquals("E_FORMAT", ArchiveValidator.validateResourcePack(badJson).code)

        val noFormat = zip("noformat.zip", mapOf("pack.mcmeta" to "{\"pack\":{\"description\":\"x\"}}"))
        assertEquals("E_FORMAT", ArchiveValidator.validateResourcePack(noFormat).code)
    }
}
