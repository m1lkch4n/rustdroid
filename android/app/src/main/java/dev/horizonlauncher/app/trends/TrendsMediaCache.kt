package dev.horizonlauncher.app.trends

import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicLong

/** Pure HTTP Range parser/planner for cached media responses (JVM-testable). */
object TrendsMediaRange {
    data class Plan(
        val status: Int,
        val reason: String,
        val start: Long,
        val length: Long,
        val contentRange: String?,
        val acceptRanges: String = "bytes",
    )

    fun resolve(size: Long, rangeHeader: String?, method: String = "GET"): Plan {
        val total = size.coerceAtLeast(0L)
        if (method.equals("HEAD", true)) return Plan(200, "OK", 0, total, null)
        val header = rangeHeader?.trim().orEmpty()
        if (header.isEmpty()) return Plan(200, "OK", 0, total, null)
        if (!header.startsWith("bytes=", true) || header.contains(',') || total <= 0) {
            return unsatisfied(total)
        }
        val spec = header.substring(6).trim()
        val dash = spec.indexOf('-')
        if (dash < 0) return unsatisfied(total)
        val left = spec.substring(0, dash).trim()
        val right = spec.substring(dash + 1).trim()
        val start: Long
        val end: Long
        if (left.isEmpty()) {
            val suffix = right.toLongOrNull() ?: return unsatisfied(total)
            if (suffix <= 0) return unsatisfied(total)
            start = (total - suffix).coerceAtLeast(0)
            end = total - 1
        } else {
            val parsedStart = left.toLongOrNull() ?: return unsatisfied(total)
            if (parsedStart < 0 || parsedStart >= total) return unsatisfied(total)
            start = parsedStart
            if (right.isEmpty()) {
                end = total - 1
            } else {
                val parsedEnd = right.toLongOrNull() ?: return unsatisfied(total)
                if (parsedEnd < start) return unsatisfied(total)
                end = minOf(parsedEnd, total - 1)
            }
        }
        return Plan(206, "Partial Content", start, end - start + 1, "bytes $start-$end/$total")
    }

    fun unsatisfied(size: Long): Plan =
        Plan(416, "Range Not Satisfiable", 0, 0, "bytes */${size.coerceAtLeast(0L)}")

    /** Cached video is served as one full local 200 stream: Android WebView
     * media can stall on a WebResourceResponse 206 served from shouldInterceptRequest.
     * The file is already local and fast, so the whole clip can be read directly. */
    fun resolveFullLocal(size: Long): Plan {
        val total = size.coerceAtLeast(0L)
        return Plan(200, "OK", 0, total, null)
    }

    /** Response headers shared by 200/206/416 cached replies. */
    fun responseHeaders(plan: Plan): Map<String, String> {
        val headers = LinkedHashMap<String, String>()
        headers["Accept-Ranges"] = plan.acceptRanges
        headers["Content-Length"] = plan.length.toString()
        if (plan.contentRange != null) headers["Content-Range"] = plan.contentRange
        headers["X-Content-Type-Options"] = "nosniff"
        return headers
    }

    fun emptyStream(): InputStream = ByteArrayInputStream(ByteArray(0))
}

/**
 * Bounded disk LRU for Telegram media and posters: files/trends-media-cache,
 * 180 MB default, max single 100 MB. Only sha256(URL) filenames + a tiny
 * contentType/size sidecar are stored (no raw URLs/IPs in metadata).
 */
class TrendsMediaCache(
    private val dir: File,
    val limitBytes: Long = DEFAULT_LIMIT_BYTES,
    val maxFileBytes: Long = MAX_SINGLE_BYTES,
    private val clock: () -> Long = { System.currentTimeMillis() },
) {
    data class Entry(val file: File, val contentType: String, val size: Long, val key: String)
    data class Stats(val bytes: Long, val files: Int, val limitBytes: Long, val maxFileBytes: Long)

    private val lock = Any()
    private val tempSequence = AtomicLong(0)

    init {
        runCatching { dir.mkdirs() }
        synchronized(lock) { cleanupLocked() }
    }

    fun keyFor(url: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(url.trim().toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun hit(url: String): Entry? = synchronized(lock) { readEntryLocked(url, touch = true) }

    fun open(url: String): InputStream? {
        val entry = hit(url) ?: return null
        return runCatching { FileInputStream(entry.file) }.getOrNull()
    }

    fun putBytes(url: String, bytes: ByteArray, contentType: String? = null): Entry? {
        if (bytes.isEmpty() || bytes.size.toLong() > maxFileBytes) return null
        return put(url, ByteArrayInputStream(bytes), contentType, bytes.size.toLong())
    }

    fun put(
        url: String,
        input: InputStream,
        contentType: String? = null,
        declaredSize: Long? = null,
    ): Entry? = synchronized(lock) {
        if (declaredSize != null && (declaredSize <= 0 || declaredSize > maxFileBytes)) return null
        val key = keyFor(url)
        val tmp = File(dir, ".$key.${tempSequence.incrementAndGet()}.tmp")
        val metaTmp = File(dir, ".$key.${tempSequence.incrementAndGet()}.meta.tmp")
        val bin = File(dir, "$key.bin")
        val meta = File(dir, "$key.meta")
        var total = 0L
        try {
            FileOutputStream(tmp).use { out ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    total += read
                    if (total > maxFileBytes) return null
                    out.write(buffer, 0, read)
                }
                out.flush()
                runCatching { out.fd.sync() }
            }
            if (total <= 0) return null
            val cleanType = cleanType(contentType ?: contentTypeFor(url))
            if (bin.exists()) bin.delete()
            if (!tmp.renameTo(bin)) return null
            metaTmp.writeText("$cleanType\n$total\n", Charsets.UTF_8)
            if (meta.exists()) meta.delete()
            if (!metaTmp.renameTo(meta)) {
                bin.delete()
                return null
            }
            bin.setLastModified(clock())
            trimLocked()
            return Entry(bin, cleanType, total, key)
        } catch (_: IOException) {
            return null
        } finally {
            runCatching { if (tmp.exists()) tmp.delete() }
            runCatching { if (metaTmp.exists()) metaTmp.delete() }
        }
    }

    fun trim(): Stats = synchronized(lock) {
        cleanupLocked()
        statsLocked()
    }

    fun stats(): Stats = synchronized(lock) { statsLocked() }

    fun clear() = synchronized(lock) {
        dir.listFiles()?.forEach { runCatching { it.delete() } }
    }

    private fun readEntryLocked(url: String, touch: Boolean): Entry? {
        val key = keyFor(url)
        val bin = File(dir, "$key.bin")
        val meta = File(dir, "$key.meta")
        if (!bin.isFile || !meta.isFile) return null
        val size = bin.length()
        if (size <= 0L) {
            runCatching { bin.delete() }
            runCatching { meta.delete() }
            return null
        }
        val lines = runCatching { meta.readLines(Charsets.UTF_8) }.getOrNull() ?: return null
        val type = lines.getOrNull(0)?.takeIf { it.isNotBlank() } ?: contentTypeFor(url)
        if (touch) runCatching { bin.setLastModified(clock()) }
        return Entry(bin, type, size, key)
    }

    private fun cleanupLocked() {
        val files = dir.listFiles() ?: return
        val bins = HashSet<String>()
        for (file in files) {
            val name = file.name
            if (name.endsWith(".tmp")) {
                runCatching { file.delete() }
                continue
            }
            if (name.endsWith(".bin")) {
                val key = name.removeSuffix(".bin")
                val meta = File(dir, "$key.meta")
                if (!file.isFile || file.length() <= 0L || !meta.isFile) {
                    runCatching { file.delete() }
                    runCatching { meta.delete() }
                } else {
                    bins.add(key)
                }
            }
        }
        for (file in files) {
            if (file.name.endsWith(".meta") && file.isFile) {
                val key = file.name.removeSuffix(".meta")
                if (!bins.contains(key)) runCatching { file.delete() }
            }
        }
        trimLocked()
    }

    private fun trimLocked() {
        val files = dir.listFiles() ?: return
        val bins = files.filter { it.name.endsWith(".bin") && it.isFile && it.length() > 0L }
            .sortedWith(compareBy<File> { it.lastModified() }.thenBy { it.name })
        var total = bins.sumOf { it.length() }
        for (bin in bins) {
            if (total <= limitBytes) break
            val key = bin.name.removeSuffix(".bin")
            val size = bin.length()
            runCatching { bin.delete() }
            runCatching { File(dir, "$key.meta").delete() }
            total -= size
        }
    }

    private fun statsLocked(): Stats {
        val files = dir.listFiles() ?: emptyArray()
        var bytes = 0L
        var count = 0
        for (file in files) {
            if (file.name.endsWith(".bin") && file.isFile && file.length() > 0L) {
                bytes += file.length()
                count += 1
            }
        }
        return Stats(bytes, count, limitBytes, maxFileBytes)
    }

    private fun cleanType(raw: String): String =
        raw.substringBefore(';').trim().lowercase().take(80).ifEmpty { "application/octet-stream" }

    companion object {
        const val DEFAULT_LIMIT_BYTES = 180L * 1024 * 1024
        const val MAX_SINGLE_BYTES = 100L * 1024 * 1024
        const val DIR_NAME = "trends-media-cache"

        fun contentTypeFor(url: String): String {
            val path = runCatching { java.net.URI(url.trim()).path }.getOrNull().orEmpty()
                .lowercase()
            val ext = path.substringAfterLast('.', "")
            return when (ext) {
                "mp4", "m4v" -> "video/mp4"
                "webm" -> "video/webm"
                "mov" -> "video/quicktime"
                "jpg", "jpeg" -> "image/jpeg"
                "png" -> "image/png"
                "webp" -> "image/webp"
                "gif" -> "image/gif"
                "avif" -> "image/avif"
                else -> when {
                    path.endsWith("/poster") -> "image/jpeg"
                    else -> "application/octet-stream"
                }
            }
        }
    }
}

/** Slice of a cached file limited to `length` bytes (for 206/200 responses). */
class BoundedFileInputStream(file: File, start: Long, private val maxBytes: Long) : InputStream() {
    private val source = FileInputStream(file)
    private var remaining = maxBytes.coerceAtLeast(0L)

    init {
        runCatching { source.channel.position(start.coerceAtLeast(0L)) }
    }

    override fun read(): Int {
        if (remaining <= 0L) return -1
        val value = source.read()
        if (value >= 0) remaining -= 1
        return value
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (remaining <= 0L) return -1
        val wanted = minOf(length.toLong(), remaining).toInt()
        val read = source.read(buffer, offset, wanted)
        if (read > 0) remaining -= read
        return read
    }

    override fun close() {
        runCatching { source.close() }
    }
}
