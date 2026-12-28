package dev.horizonlauncher.app.bridge

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HorizonGraphicsFileTest {
    private fun tempFile(name: String = HorizonGraphicsFile.FILE_NAME): File {
        val dir = Files.createTempDirectory("horizon-graphics").toFile()
        dir.deleteOnExit()
        val file = File(dir, "profiles/survival/$name")
        file.parentFile?.deleteOnExit()
        return file
    }

    @Test
    fun createsFileAndParentDirectoriesWithAllThreeKeys() {
        val file = tempFile()
        HorizonGraphicsFile.patch(file, EngineLaunchOptions())

        assertTrue(file.isFile)
        assertEquals(
            "postProcessing:m3\nreflections:true\nao:true\n",
            file.readText(),
        )
    }

    @Test
    fun writesOffValuesWhenDisabled() {
        val file = tempFile()
        HorizonGraphicsFile.patch(
            file,
            postProcessing = false,
            reflections = false,
            ao = false,
        )
        assertEquals(
            "postProcessing:off\nreflections:false\nao:false\n",
            file.readText(),
        )
    }

    @Test
    fun existingFileKeepsOtherKeysCommentsOrderAndReplacesManagedKeysInPlace() {
        val file = tempFile()
        file.parentFile?.mkdirs()
        file.writeText(
            """
            # user comment
            preset:ultra
            postProcessing: m3
            fog:true
            // keep this comment
            reflections:true
            lodDistance:64
            ao:on

            """.trimIndent(),
        )

        HorizonGraphicsFile.patch(file, EngineLaunchOptions(postProcessing = false, reflections = false, ao = false))

        assertEquals(
            """
            # user comment
            preset:ultra
            postProcessing:off
            fog:true
            // keep this comment
            reflections:false
            lodDistance:64
            ao:false

            """.trimIndent(),
            file.readText(),
        )
    }

    @Test
    fun appendsMissingManagedKeysWithoutTouchingExistingLines() {
        val file = tempFile()
        file.parentFile?.mkdirs()
        file.writeText("preset:high\nreflections:off\nfxaa:true\n")

        HorizonGraphicsFile.patch(file, EngineLaunchOptions(postProcessing = true, reflections = true, ao = false))

        assertEquals(
            "preset:high\nreflections:true\nfxaa:true\npostProcessing:m3\nao:false\n",
            file.readText(),
        )
    }

    @Test
    fun patchIsIdempotentAndTogglesOnOff() {
        val file = tempFile()
        HorizonGraphicsFile.patch(file, EngineLaunchOptions())
        val first = file.readText()
        HorizonGraphicsFile.patch(file, EngineLaunchOptions())
        assertEquals(first, file.readText())
        assertFalse(File(file.parentFile, ".${file.name}.tmp").exists())

        HorizonGraphicsFile.patch(file, EngineLaunchOptions(postProcessing = false))
        assertEquals("postProcessing:off\nreflections:true\nao:true\n", file.readText())
        HorizonGraphicsFile.patch(file, EngineLaunchOptions(postProcessing = false))
        assertEquals("postProcessing:off\nreflections:true\nao:true\n", file.readText())

        HorizonGraphicsFile.patch(file, EngineLaunchOptions(postProcessing = true))
        assertEquals("postProcessing:m3\nreflections:true\nao:true\n", file.readText())
    }

    @Test
    fun noTemporaryFilesRemainAfterPatch() {
        val file = tempFile()
        HorizonGraphicsFile.patch(file, EngineLaunchOptions(ao = false))
        val leftovers = file.parentFile?.listFiles()?.filter { it.name.contains(".tmp-") }.orEmpty()
        assertTrue(leftovers.isEmpty())
        assertEquals(1, file.parentFile?.listFiles()?.count { it.name == HorizonGraphicsFile.FILE_NAME })
    }
}
