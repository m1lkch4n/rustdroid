package dev.horizonlauncher.app.bridge

import java.io.File
import java.nio.charset.StandardCharsets
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

/**
 * Writes the experimental shader switches into the game's
 * `horizon-graphics.txt` (`postProcessing`, `reflections`, `ao`).
 *
 * Existing lines, comments and key order are preserved; only the three
 * managed keys are replaced in place or appended when missing. The write is
 * atomic (temp file in the same directory + rename).
 */
internal object HorizonGraphicsFile {
    const val FILE_NAME = "horizon-graphics.txt"
    const val KEY_POST_PROCESSING = "postProcessing"
    const val KEY_REFLECTIONS = "reflections"
    const val KEY_AO = "ao"

    fun patch(file: File, options: EngineLaunchOptions) {
        patch(
            file = file,
            postProcessing = options.postProcessing,
            reflections = options.reflections,
            ao = options.ao,
        )
    }

    fun patch(
        file: File,
        postProcessing: Boolean,
        reflections: Boolean,
        ao: Boolean,
    ) {
        val managed = linkedMapOf(
            KEY_POST_PROCESSING to if (postProcessing) "m3" else "off",
            KEY_REFLECTIONS to if (reflections) "true" else "false",
            KEY_AO to if (ao) "true" else "false",
        )
        val existing = if (file.isFile) file.readText(StandardCharsets.UTF_8) else ""
        val lineSeparator = if (existing.contains("\r\n")) "\r\n" else "\n"
        val lines = when {
            existing.isEmpty() -> emptyList()
            else -> existing.split(Regex("\r?\n")).let {
                if (it.lastOrNull() == "") it.dropLast(1) else it
            }
        }

        val output = mutableListOf<String>()
        val seen = mutableSetOf<String>()
        for (line in lines) {
            val trimmedStart = line.trimStart()
            if (trimmedStart.startsWith("#") || trimmedStart.startsWith("//")) {
                output += line
                continue
            }
            val separator = line.indexOf(':')
            if (separator < 0) {
                output += line
                continue
            }
            val key = line.substring(0, separator).trim()
            val value = managed[key]
            if (value == null) {
                output += line
                continue
            }
            output += "$key:$value"
            seen += key
        }
        for ((key, value) in managed) {
            if (key !in seen) output += "$key:$value"
        }
        val text = if (output.isEmpty()) "" else output.joinToString(lineSeparator) + lineSeparator
        if (existing.isNotEmpty() && text == existing) return

        val target = file.absoluteFile
        val parent = target.parentFile
        if (parent != null && !parent.exists()) {
            check(parent.mkdirs() || parent.isDirectory) {
                "Could not create graphics directory"
            }
        }
        val temp = File(parent, ".${target.name}.tmp-${UUID.randomUUID()}")
        try {
            temp.writeText(text, StandardCharsets.UTF_8)
            try {
                Files.move(
                    temp.toPath(),
                    target.toPath(),
                    StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING,
                )
            } catch (_: AtomicMoveNotSupportedException) {
                Files.move(temp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
        } finally {
            if (temp.exists()) temp.delete()
        }
    }
}
