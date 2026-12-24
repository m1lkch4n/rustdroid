package dev.horizonlauncher.app.media

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import java.io.FileNotFoundException
import java.io.InputStream

data class WallpaperMedia(
    val name: String,
    val kind: String,
    val size: Long,
    val url: String,
)

data class WallpaperContent(
    val statusCode: Int,
    val mime: String,
    val headers: Map<String, String>,
    val stream: InputStream,
)

interface WallpaperContentSource {
    fun currentMedia(): WallpaperMedia?
    fun open(rangeHeader: String?): WallpaperContent?
}

/** Subset used by the JSON bridge (no byte stream crosses the bridge). */
interface WallpaperBridgeSource {
    fun currentMedia(): WallpaperMedia?
    fun clear(): Boolean
}

/**
 * Persists the user's SAF wallpaper as a persistable content URI in private
 * preferences. The WebView only ever receives [MEDIA_URL] plus metadata; the
 * content URI itself never crosses the bridge.
 */
internal class WallpaperStore(context: Context) : WallpaperContentSource, WallpaperBridgeSource {
    private val appContext = context.applicationContext
    private val resolver: ContentResolver = appContext.contentResolver
    private val preferences =
        appContext.getSharedPreferences(PREFERENCES_FILE, Context.MODE_PRIVATE)

    @Synchronized
    fun adopt(uri: Uri): WallpaperValidation.Result {
        val mime = WallpaperValidation.normalizeMime(resolver.getType(uri))
        var name: String? = null
        var size = -1L
        runCatching {
            resolver.query(uri, null, null, null, null)?.use { cursor ->
                val nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (cursor.moveToFirst()) {
                    if (nameColumn >= 0) name = cursor.getString(nameColumn)
                    if (sizeColumn >= 0 && !cursor.isNull(sizeColumn)) {
                        size = cursor.getLong(sizeColumn)
                    }
                }
            }
        }
        if (size <= 0) {
            size = runCatching { resolver.openAssetFileDescriptor(uri, "r")?.use { it.length } }
                .getOrNull() ?: -1L
        }

        val validation = WallpaperValidation.validate(mime, size)
        if (!validation.ok) return validation

        val kind = validation.kind.orEmpty()
        val safeName = WallpaperValidation.safeName(name, kind)
        val previousUri = preferences.getString(KEY_URI, null)
        check(
            preferences.edit()
                .putString(KEY_URI, uri.toString())
                .putString(KEY_NAME, safeName)
                .putString(KEY_KIND, kind)
                .putString(KEY_MIME, mime.orEmpty())
                .putLong(KEY_SIZE, size)
                .commit(),
        ) { "Could not persist the wallpaper URI" }
        // Replacing the wallpaper must not leak the old persistable grant.
        if (previousUri != null && previousUri != uri.toString()) {
            releaseGrant(previousUri)
        }
        return validation
    }

    @Synchronized
    override fun currentMedia(): WallpaperMedia? {
        val uri = preferences.getString(KEY_URI, null) ?: return null
        val kind = preferences.getString(KEY_KIND, null) ?: return null
        val size = preferences.getLong(KEY_SIZE, -1L)
        if (size <= 0) return null
        return WallpaperMedia(
            name = preferences.getString(KEY_NAME, null) ?: "wallpaper",
            kind = kind,
            size = size,
            url = MEDIA_URL,
        )
    }

    @Synchronized
    override fun open(rangeHeader: String?): WallpaperContent? {
        val rawUri = preferences.getString(KEY_URI, null) ?: return null
        val size = preferences.getLong(KEY_SIZE, -1L)
        // Reject legacy/invalid stored MIME (e.g. an old image/svg+xml entry).
        val mime = WallpaperValidation.normalizeMime(preferences.getString(KEY_MIME, null))
            ?.takeIf { WallpaperValidation.kindFor(it) != null }
            ?: return null
        val uri = runCatching { Uri.parse(rawUri) }.getOrNull() ?: return null

        val range = WallpaperRanges.parse(rangeHeader, size)
        val stream = try {
            resolver.openInputStream(uri) ?: return null
        } catch (_: FileNotFoundException) {
            return null
        } catch (_: SecurityException) {
            return null
        } catch (_: Exception) {
            return null
        }

        if (range == null) {
            return WallpaperContent(
                statusCode = 200,
                mime = mime,
                headers = mapOf(
                    "Accept-Ranges" to "bytes",
                    "Content-Length" to size.toString(),
                    "Content-Type" to mime,
                    "Cache-Control" to "no-store",
                    "X-Content-Type-Options" to "nosniff",
                ),
                // A provider may return more bytes than it declared.
                stream = WallpaperBoundedInputStream(
                    stream,
                    size.coerceAtMost(WallpaperValidation.MAX_BYTES),
                ),
            )
        }

        val skipped = runCatching { stream.skip(range.start) }.getOrDefault(0L)
        if (skipped != range.start) {
            runCatching { stream.close() }
            return null
        }
        val length = range.endInclusive - range.start + 1
        return WallpaperContent(
            statusCode = 206,
            mime = mime,
            headers = mapOf(
                "Accept-Ranges" to "bytes",
                "Content-Range" to "bytes ${range.start}-${range.endInclusive}/$size",
                "Content-Length" to length.toString(),
                "Content-Type" to mime,
                "Cache-Control" to "no-store",
                "X-Content-Type-Options" to "nosniff",
            ),
            stream = WallpaperBoundedInputStream(
                stream,
                length.coerceAtMost(WallpaperValidation.MAX_BYTES),
            ),
        )
    }

    /** Drops the stored media and releases the persistable SAF grant. */
    @Synchronized
    override fun clear(): Boolean {
        val rawUri = preferences.getString(KEY_URI, null)
        val removed = preferences.edit().clear().commit()
        if (rawUri != null) releaseGrant(rawUri)
        return removed
    }

    private fun releaseGrant(rawUri: String) {
        runCatching {
            resolver.releasePersistableUriPermission(
                Uri.parse(rawUri),
                Intent.FLAG_GRANT_READ_URI_PERMISSION,
            )
        }
    }

    companion object {
        const val PATH_PREFIX = "/wallpaper/"
        const val MEDIA_URL = "https://appassets.androidplatform.net/wallpaper/current"
        private const val PREFERENCES_FILE = "horizon_wallpaper_private"
        private const val KEY_URI = "uri"
        private const val KEY_NAME = "name"
        private const val KEY_KIND = "kind"
        private const val KEY_MIME = "mime"
        private const val KEY_SIZE = "size"
    }
}

internal data class ByteRange(val start: Long, val endInclusive: Long)

/** Single-range `bytes=` parser; invalid or multi-range headers fall back to 200. */
internal object WallpaperRanges {
    fun parse(header: String?, total: Long): ByteRange? {
        if (header == null || total <= 0) return null
        val trimmed = header.trim()
        if (!trimmed.startsWith("bytes=", ignoreCase = true)) return null
        val spec = trimmed.substringAfter('=').trim()
        if (spec.isEmpty() || spec.contains(',')) return null
        val dash = spec.indexOf('-')
        if (dash < 0) return null
        val rawStart = spec.substring(0, dash).trim()
        val rawEnd = spec.substring(dash + 1).trim()
        if (rawStart.isEmpty()) {
            val suffix = rawEnd.toLongOrNull() ?: return null
            if (suffix <= 0) return null
            val length = suffix.coerceAtMost(total)
            return ByteRange(total - length, total - 1)
        }
        val start = rawStart.toLongOrNull() ?: return null
        if (start < 0 || start >= total) return null
        val end = if (rawEnd.isEmpty()) total - 1 else rawEnd.toLongOrNull() ?: return null
        if (end < start) return null
        return ByteRange(start, end.coerceAtMost(total - 1))
    }
}

internal class WallpaperBoundedInputStream(
    private val delegate: InputStream,
    private var remaining: Long,
) : InputStream() {
    override fun read(): Int {
        if (remaining <= 0) return -1
        val value = delegate.read()
        if (value >= 0) remaining--
        return value
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (remaining <= 0) return -1
        val allowed = minOf(length.toLong(), remaining).toInt()
        val read = delegate.read(buffer, offset, allowed)
        if (read > 0) remaining -= read
        return read
    }

    override fun close() = delegate.close()
}
