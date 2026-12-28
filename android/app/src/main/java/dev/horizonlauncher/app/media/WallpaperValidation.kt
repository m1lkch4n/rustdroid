package dev.horizonlauncher.app.media

/**
 * Pure wallpaper-file rules shared by the native picker and the unit tests.
 * Mirrors `prototype/src/wallpaper/model.js` (validateWallpaperFile).
 *
 * Only raster images and video are served to the WebView: `image/svg+xml` is
 * rejected because SVG is an active document (script/foreignObject) even when
 * loaded as an image.
 */
internal object WallpaperValidation {
    const val MAX_BYTES = 64L * 1024 * 1024
    const val MAX_NAME_LENGTH = 120

    private val MIME_PATTERN = Regex("^[a-z0-9.+-]+/[a-z0-9.+-]+$")
    private val RASTER_IMAGE_MIMES = setOf(
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/gif",
        "image/avif",
    )
    private val VIDEO_MIMES = setOf(
        "video/mp4",
        "video/webm",
        "video/quicktime",
        "video/x-matroska",
        "video/3gpp",
    )

    data class Result(
        val ok: Boolean,
        val kind: String? = null,
        val code: String? = null,
        val message: String? = null,
    )

    /** Lowercase bare MIME (`type/subtype`, no parameters) or null if malformed. */
    fun normalizeMime(raw: String?): String? {
        val mime = raw?.substringBefore(';')?.trim()?.lowercase() ?: return null
        return mime.takeIf { MIME_PATTERN.matches(it) }
    }

    fun kindFor(mime: String?): String? {
        val normalized = normalizeMime(mime) ?: return null
        return when (normalized) {
            in RASTER_IMAGE_MIMES -> "image"
            in VIDEO_MIMES -> "video"
            else -> null
        }
    }

    fun validate(mime: String?, size: Long): Result {
        val kind = kindFor(mime)
            ?: return Result(false, code = "E_MEDIA", message = "Only raster image or video files are supported")
        if (size <= 0) {
            return Result(false, code = "E_MEDIA", message = "The selected file is empty")
        }
        if (size > MAX_BYTES) {
            return Result(false, code = "E_MEDIA", message = "The file is larger than 64 MiB")
        }
        return Result(true, kind = kind)
    }

    /**
     * Display-only name: never a filesystem path, no control characters,
     * bounded length. Falls back to a generic label.
     */
    fun safeName(raw: String?, kind: String): String {
        val cleaned = raw.orEmpty()
            .substringAfterLast('/')
            .substringAfterLast('\\')
            .filter { it.code in 0x20..0x7E || it.code > 0x9F }
            .trim()
            .take(MAX_NAME_LENGTH)
        return cleaned.ifEmpty { if (kind == "video") "wallpaper.mp4" else "wallpaper.img" }
    }
}
