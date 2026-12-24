package dev.horizonlauncher.app.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WallpaperRangesTest {
    @Test
    fun parsesBoundedOpenEndedAndSuffixRanges() {
        assertEquals(ByteRange(0, 99), WallpaperRanges.parse("bytes=0-99", 100))
        assertEquals(ByteRange(90, 99), WallpaperRanges.parse("bytes=90-", 100))
        assertEquals(ByteRange(90, 99), WallpaperRanges.parse("bytes=-10", 100))
        assertEquals(ByteRange(50, 99), WallpaperRanges.parse("bytes=50-1000", 100))
        assertEquals(ByteRange(0, 99), WallpaperRanges.parse("bytes=-1000", 100))
    }

    @Test
    fun invalidHeadersFallBackToTheFullResponse() {
        assertNull(WallpaperRanges.parse(null, 100))
        assertNull(WallpaperRanges.parse("items=0-10", 100))
        assertNull(WallpaperRanges.parse("bytes=0-10,20-30", 100))
        assertNull(WallpaperRanges.parse("bytes=100-", 100))
        assertNull(WallpaperRanges.parse("bytes=20-10", 100))
        assertNull(WallpaperRanges.parse("bytes=abc-", 100))
        assertNull(WallpaperRanges.parse("bytes=-0", 100))
        assertNull(WallpaperRanges.parse("bytes=0-10", 0))
    }
}
