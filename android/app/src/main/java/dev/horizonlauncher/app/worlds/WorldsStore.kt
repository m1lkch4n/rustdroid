package dev.horizonlauncher.app.worlds

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.EOFException
import java.io.File
import java.io.IOException
import java.util.zip.GZIPInputStream

/** One singleplayer save discovered under the app-private game directory. */
data class WorldEntry(
    val id: String,
    val folderName: String,
    val name: String,
    val instanceId: String,
    val lastPlayed: Long,
    val sizeBytes: Long,
) {
    /** Contract-shaped map: no absolute paths leave native storage. */
    fun toMap(): Map<String, Any?> = linkedMapOf(
        "id" to id,
        "folderName" to folderName,
        "name" to name,
        "instanceId" to instanceId,
        "lastPlayed" to lastPlayed,
        "sizeBytes" to sizeBytes,
    )
}

/** Reads only the display name from a gzip-compressed NBT `level.dat`. */
object WorldNbt {
    private const val TAG_END = 0
    private const val TAG_COMPOUND = 10
    private const val TAG_STRING = 8
    private const val MAX_DEPTH = 40
    private const val MAX_LIST_LENGTH = 1_000_000
    private const val MAX_ARRAY_ELEMENTS = 1_000_000
    private const val MAX_STRING_BYTES = 65_535

    fun readLevelName(file: File): String? = runCatching {
        GZIPInputStream(BufferedInputStream(file.inputStream())).use { gzip ->
            DataInputStream(gzip).use { input -> readRoot(input) }
        }
    }.getOrNull()

    private fun readRoot(input: DataInputStream): String? {
        if (input.readUnsignedByte() != TAG_COMPOUND) return null
        skipString(input)
        return readCompound(input, 0)
    }

    private fun readCompound(input: DataInputStream, depth: Int): String? {
        if (depth > MAX_DEPTH) throw IOException("NBT too deep")
        while (true) {
            val type = input.readUnsignedByte()
            if (type == TAG_END) return null
            val name = readString(input)
            if (type == TAG_STRING) {
                val value = readString(input)
                if (name == "LevelName") {
                    val cleaned = cleanWorldName(value)
                    if (cleaned.isNotEmpty()) return cleaned
                }
            } else if (type == TAG_COMPOUND) {
                if (depth + 1 > MAX_DEPTH) throw IOException("NBT too deep")
                val nested = readCompound(input, depth + 1)
                if (nested != null) return nested
            } else {
                skipPayload(input, type, depth + 1)
            }
        }
    }

    private fun skipCompound(input: DataInputStream, depth: Int) {
        if (depth > MAX_DEPTH) throw IOException("NBT too deep")
        while (true) {
            val type = input.readUnsignedByte()
            if (type == TAG_END) return
            skipString(input)
            skipPayload(input, type, depth + 1)
        }
    }

    private fun skipPayload(input: DataInputStream, type: Int, depth: Int) {
        if (depth > MAX_DEPTH) throw IOException("NBT too deep")
        when (type) {
            1 -> skipFully(input, 1)
            2 -> skipFully(input, 2)
            3 -> skipFully(input, 4)
            4 -> skipFully(input, 8)
            5 -> skipFully(input, 4)
            6 -> skipFully(input, 8)
            7 -> {
                val length = input.readInt()
                if (length < 0 || length > MAX_ARRAY_ELEMENTS) throw IOException("Bad byte array")
                skipFully(input, length.toLong())
            }
            8 -> skipString(input)
            9 -> {
                val elementType = input.readUnsignedByte()
                val length = input.readInt()
                if (length < 0 || length > MAX_LIST_LENGTH) throw IOException("Bad list")
                if (elementType == TAG_END && length > 0) throw IOException("Bad list type")
                for (index in 0 until length) skipPayload(input, elementType, depth + 1)
            }
            10 -> skipCompound(input, depth)
            11 -> {
                val length = input.readInt()
                if (length < 0 || length > MAX_ARRAY_ELEMENTS) throw IOException("Bad int array")
                skipFully(input, length.toLong() * 4L)
            }
            12 -> {
                val length = input.readInt()
                if (length < 0 || length > MAX_ARRAY_ELEMENTS) throw IOException("Bad long array")
                skipFully(input, length.toLong() * 8L)
            }
            else -> throw IOException("Unknown NBT tag $type")
        }
    }

    private fun readString(input: DataInputStream): String {
        val length = input.readUnsignedShort()
        if (length > MAX_STRING_BYTES) throw IOException("Bad NBT string")
        val bytes = ByteArray(length)
        input.readFully(bytes)
        return String(bytes, Charsets.UTF_8)
    }

    private fun skipString(input: DataInputStream) {
        val length = input.readUnsignedShort()
        if (length > MAX_STRING_BYTES) throw IOException("Bad NBT string")
        skipFully(input, length.toLong())
    }

    private fun skipFully(input: DataInputStream, count: Long) {
        var remaining = count
        val buffer = ByteArray(minOf(remaining, 4096L).toInt().coerceAtLeast(1))
        while (remaining > 0) {
            val chunk = minOf(remaining, buffer.size.toLong()).toInt()
            val read = input.read(buffer, 0, chunk)
            if (read < 0) throw EOFException("Truncated NBT")
            remaining -= read
        }
    }
}

/** Display-safe world name: collapses control/whitespace and caps length. */
fun cleanWorldName(value: String, max: Int = 80): String {
    val builder = StringBuilder(value.length)
    var pendingSpace = false
    for (char in value) {
        if (char.isWhitespace() || char.isISOControl()) {
            if (builder.isNotEmpty()) pendingSpace = true
        } else {
            if (pendingSpace) builder.append(' ')
            pendingSpace = false
            builder.append(char)
        }
    }
    return builder.toString().trim().take(max)
}

/**
 * Scans app-private singleplayer saves:
 *   files/profiles/<instanceId>/saves/<world>/level.dat
 *   files/saves/<world>/level.dat
 * Hidden (`_`/`.`) and benchmark folders are skipped; output is newest first,
 * capped at [MAX_WORLDS], and contains no absolute paths.
 */
class WorldScanner(private val filesDir: File) {
    fun scan(): List<WorldEntry> {
        val root = runCatching { filesDir.canonicalFile }.getOrNull() ?: return emptyList()
        val found = ArrayList<WorldEntry>()
        for (profile in safeChildren(File(root, "profiles"))) {
            if (!profile.isDirectory) continue
            val instanceId = profile.name
            if (isExcludedFolder(instanceId)) continue
            visitSaves(File(profile, "saves"), instanceId, found)
        }
        visitSaves(File(root, "saves"), "", found)
        return found
            .distinctBy { it.id }
            .sortedWith(
                compareByDescending<WorldEntry> { it.lastPlayed }
                    .thenBy { it.instanceId }
                    .thenBy { it.folderName },
            )
            .take(MAX_WORLDS)
    }

    private fun visitSaves(savesDir: File, instanceId: String, out: MutableList<WorldEntry>) {
        if (!savesDir.isDirectory) return
        val base = runCatching { savesDir.canonicalFile }.getOrNull() ?: return
        for (folder in safeChildren(base)) {
            if (!folder.isDirectory) continue
            val folderName = folder.name
            if (isExcludedFolder(folderName)) continue
            val canonical = runCatching { folder.canonicalFile }.getOrNull() ?: continue
            if (!canonical.path.startsWith(base.path + File.separator)) continue
            val levelDat = File(canonical, "level.dat")
            if (!levelDat.isFile) continue
            val parsed = WorldNbt.readLevelName(levelDat)?.let { cleanWorldName(it) }
            val name = parsed?.takeIf { it.isNotEmpty() } ?: folderName
            val lastPlayed = levelDat.lastModified().coerceAtLeast(0L)
            val scope = instanceId.ifEmpty { GLOBAL_SCOPE }
            out.add(
                WorldEntry(
                    id = "sp:$scope:$folderName",
                    folderName = folderName,
                    name = name,
                    instanceId = instanceId,
                    lastPlayed = lastPlayed,
                    sizeBytes = directorySize(canonical),
                ),
            )
        }
    }

    private fun safeChildren(dir: File): List<File> = runCatching {
        dir.listFiles()?.filter { it.exists() } ?: emptyList()
    }.getOrDefault(emptyList())

    private fun directorySize(dir: File): Long {
        val base = runCatching { dir.canonicalPath }.getOrNull() ?: return 0L
        var total = 0L
        var visited = 0
        val stack = ArrayDeque<File>()
        stack.add(dir)
        while (stack.isNotEmpty() && visited < MAX_SIZE_ENTRIES) {
            val current = stack.removeLast()
            val children = runCatching { current.listFiles() }.getOrNull() ?: continue
            for (child in children) {
                if (visited >= MAX_SIZE_ENTRIES) break
                visited += 1
                if (child.isDirectory) {
                    val canonical = runCatching { child.canonicalPath }.getOrNull() ?: continue
                    if (canonical.startsWith(base + File.separator)) {
                        stack.add(child)
                    }
                } else if (child.isFile) {
                    total += child.length().coerceAtLeast(0L)
                }
            }
        }
        return total
    }

    companion object {
        const val MAX_WORLDS = 50
        private const val MAX_SIZE_ENTRIES = 5000
        private const val GLOBAL_SCOPE = "global"

        fun isExcludedFolder(name: String): Boolean {
            val trimmed = name.trim()
            if (trimmed.isEmpty()) return true
            if (trimmed.startsWith("_") || trimmed.startsWith(".")) return true
            return trimmed.contains("benchmark", ignoreCase = true)
        }
    }
}

/** Native bridge store for `worlds.list`; only aggregate metadata is returned. */
class WorldsStore(filesDir: File) {
    private val scanner = WorldScanner(filesDir)

    @Synchronized
    fun scan(): List<WorldEntry> = scanner.scan()

    @Synchronized
    fun listData(): Map<String, Any?> = linkedMapOf(
        "worlds" to scanner.scan().map { it.toMap() },
    )
}
