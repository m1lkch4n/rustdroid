package dev.horizonlauncher.app.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WallpaperValidationTest {
    @Test
    fun acceptsOnlyRasterImagesAndVideo() {
        val image = WallpaperValidation.validate("image/png", 1024)
        assertTrue(image.ok)
        assertEquals("image", image.kind)

        val video = WallpaperValidation.validate("video/mp4", 1024)
        assertTrue(video.ok)
        assertEquals("video", video.kind)

        assertFalse(WallpaperValidation.validate("image/svg+xml", 1024).ok)
        assertFalse(WallpaperValidation.validate("image/heic", 1024).ok)
        assertFalse(WallpaperValidation.validate("application/pdf", 1024).ok)
        assertFalse(WallpaperValidation.validate(null, 1024).ok)
    }

    @Test
    fun normalizesMimeBeforeValidating() {
        assertEquals("image/jpeg", WallpaperValidation.normalizeMime(" IMAGE/JPEG ; charset=binary"))
        assertEquals("image", WallpaperValidation.kindFor("Image/WebP"))
        assertNull(WallpaperValidation.normalizeMime("image"))
        assertNull(WallpaperValidation.normalizeMime("image/"))
        assertEquals("image/svg+xml", WallpaperValidation.normalizeMime("image/svg+xml\n"))
        assertNull(WallpaperValidation.kindFor("image/svg+xml"))
    }

    @Test
    fun rejectsEmptyAndOversizedFiles() {
        assertFalse(WallpaperValidation.validate("image/png", 0).ok)
        assertFalse(WallpaperValidation.validate("image/png", -1).ok)
        assertFalse(
            WallpaperValidation.validate(
                "image/png",
                WallpaperValidation.MAX_BYTES + 1,
            ).ok,
        )
        assertTrue(WallpaperValidation.validate("image/png", WallpaperValidation.MAX_BYTES).ok)
    }
}
