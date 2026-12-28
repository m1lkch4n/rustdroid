package dev.horizonlauncher.app.trends

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.nio.file.Files

class TrendsStage2PolicyTest {
    @Test
    fun lifecycleGatePausesOnScreenOffAndNeverResumesOnScreenOn() {
        val gate = TrendsLifecycleGate()
        assertEquals(TrendsLifecycleCommand.RESUME, gate.onActivityResume(true))
        assertEquals(TrendsLifecycleCommand.NONE, gate.onActivityResume(true)) // no duplicate resume
        assertEquals(TrendsLifecycleCommand.PAUSE, gate.onScreenOff())
        assertEquals(TrendsLifecycleCommand.NONE, gate.onScreenOff()) // idempotent
        assertEquals(TrendsLifecycleCommand.NONE, gate.onScreenOn())
        // A resume callback while the screen is still off must not resume.
        assertEquals(TrendsLifecycleCommand.NONE, gate.onActivityResume(false))
        assertTrue(gate.isPaused())
        // After screen-on + real activity resume it resumes once.
        assertEquals(TrendsLifecycleCommand.NONE, gate.onScreenOn())
        assertEquals(TrendsLifecycleCommand.RESUME, gate.onActivityResume(true))
        assertEquals(TrendsLifecycleCommand.NONE, gate.onActivityResume(true))
    }

    @Test
    fun lifecycleGateHandlesCallAudioModeAndCleanup() {
        val gate = TrendsLifecycleGate()
        assertEquals(TrendsLifecycleCommand.RESUME, gate.onActivityResume(true))
        // MODE_IN_CALL (2) and MODE_IN_COMMUNICATION (3) pause.
        assertEquals(TrendsLifecycleCommand.PAUSE, gate.onAudioMode(2, activityResumed = true, interactive = true))
        assertEquals(TrendsLifecycleCommand.NONE, gate.onAudioMode(3, activityResumed = true, interactive = true))
        // Normal mode after call while activity is still resumed -> one resume.
        assertEquals(TrendsLifecycleCommand.RESUME, gate.onAudioMode(0, activityResumed = true, interactive = true))
        assertEquals(TrendsLifecycleCommand.NONE, gate.onAudioMode(0, activityResumed = true, interactive = true))
        // MODE_IN_COMMUNICATION (3) also pauses from a resumed state.
        assertEquals(TrendsLifecycleCommand.PAUSE, gate.onAudioMode(3, activityResumed = true, interactive = true))
        assertEquals(TrendsLifecycleCommand.RESUME, gate.onAudioMode(0, activityResumed = true, interactive = true))
        // Ring mode while screen is off pauses; normal mode does not resume with screen off.
        assertEquals(TrendsLifecycleCommand.PAUSE, gate.onAudioMode(2, activityResumed = true, interactive = false))
        assertEquals(TrendsLifecycleCommand.NONE, gate.onAudioMode(0, activityResumed = true, interactive = false))
        // onPause also pauses (idempotent once already paused).
        assertEquals(TrendsLifecycleCommand.NONE, gate.onActivityPause())
        assertEquals(TrendsLifecycleCommand.RESUME, gate.onActivityResume(true))
        assertEquals(TrendsLifecycleCommand.PAUSE, gate.onActivityPause())

        gate.dispose()
        assertEquals(TrendsLifecycleCommand.NONE, gate.onActivityResume(true))
        assertEquals(TrendsLifecycleCommand.NONE, gate.onScreenOff())
        assertEquals(TrendsLifecycleCommand.NONE, gate.onAudioMode(2, true, true))
        assertTrue(gate.isPaused())
    }

    @Test
    fun lifecycleActionsAreMappedFromPolicy() {
        assertTrue(TrendsLifecyclePolicy.isScreenOffAction("android.intent.action.SCREEN_OFF"))
        assertTrue(TrendsLifecyclePolicy.isScreenOnAction("android.intent.action.SCREEN_ON"))
        assertFalse(TrendsLifecyclePolicy.isScreenOffAction("android.intent.action.SCREEN_ON"))
        assertTrue(TrendsLifecyclePolicy.isCallMode(TrendsLifecyclePolicy.AUDIO_MODE_IN_CALL))
        assertTrue(TrendsLifecyclePolicy.isCallMode(TrendsLifecyclePolicy.AUDIO_MODE_IN_COMMUNICATION))
        assertFalse(TrendsLifecyclePolicy.isCallMode(0))
    }

    @Test
    fun networkPolicyAllowsVideoOnlyOnWifiEthernetOrValidatedUnmetered() {
        val wifi = TrendsNetworkPolicy.LinkState(hasInternet = true, validated = true, wifi = true)
        val ethernet = TrendsNetworkPolicy.LinkState(hasInternet = true, validated = true, ethernet = true)
        val unmetered = TrendsNetworkPolicy.LinkState(hasInternet = true, validated = true, notMetered = true)
        val cellular = TrendsNetworkPolicy.LinkState(hasInternet = true, validated = true)
        val offlineWifi = TrendsNetworkPolicy.LinkState(hasInternet = false, wifi = true)
        assertTrue(TrendsNetworkPolicy.isUnmetered(wifi))
        assertTrue(TrendsNetworkPolicy.isUnmetered(ethernet))
        assertTrue(TrendsNetworkPolicy.isUnmetered(unmetered))
        assertFalse(TrendsNetworkPolicy.isUnmetered(cellular))
        assertTrue(TrendsNetworkPolicy.allowsVideoPrefetch(wifi))
        assertTrue(TrendsNetworkPolicy.allowsVideoPrefetch(ethernet))
        assertTrue(TrendsNetworkPolicy.allowsVideoPrefetch(unmetered))
        assertFalse(TrendsNetworkPolicy.allowsVideoPrefetch(cellular))
        assertFalse(TrendsNetworkPolicy.allowsVideoPrefetch(offlineWifi))
        assertFalse(TrendsNetworkPolicy.allowsPosterPrefetch(offlineWifi))
        assertTrue(TrendsNetworkPolicy.allowsPosterPrefetch(cellular))
    }

    @Test
    fun prefetchPolicyValidatesUrlsLimitsAndDeduplicates() {
        val video = "http://127.0.0.1:8790/media/tg/lunacy/45"
        val poster = "http://127.0.0.1:8790/media/tg/lunacy/45/poster"
        val yt = "https://i.ytimg.com/vi/abcdefghijk/hq720.jpg"
        assertTrue(TrendsMediaPrefetchPolicy.isLocalMediaUrl(video))
        assertFalse(TrendsMediaPrefetchPolicy.isLocalMediaUrl("http://127.0.0.1:8790/v1/trending"))
        assertFalse(TrendsMediaPrefetchPolicy.isLocalMediaUrl("http://127.0.0.1:8790/media/tg/../secret"))
        assertTrue(TrendsMediaPrefetchPolicy.isAllowedPosterUrl(yt))
        assertFalse(TrendsMediaPrefetchPolicy.isAllowedPosterUrl("https://evil.example/p.jpg"))
        val payload = TrendsMediaPrefetchPolicy.sanitize(listOf(poster, poster, yt), listOf(video, video))
        assertNotNull(payload)
        assertEquals(listOf(poster, yt), payload!!.posters)
        assertEquals(listOf(video), payload.videos)
        assertNull(TrendsMediaPrefetchPolicy.sanitize(listOf("https://evil.example/x.jpg"), emptyList()))
        assertNull(TrendsMediaPrefetchPolicy.sanitize(emptyList(), listOf("https://i.ytimg.com/not-local.mp4")))
        val tooMany = listOf(
            "https://i.ytimg.com/1.jpg", "https://i.ytimg.com/2.jpg", "https://i.ytimg.com/3.jpg",
            "https://i.ytimg.com/4.jpg", "https://i.ytimg.com/5.jpg", "https://i.ytimg.com/6.jpg",
            "https://i.ytimg.com/7.jpg",
        )
        assertNull(TrendsMediaPrefetchPolicy.sanitize(tooMany, emptyList()))
        assertNull(
            TrendsMediaPrefetchPolicy.sanitize(
                emptyList(),
                listOf(
                    "http://127.0.0.1:8790/media/tg/a/1",
                    "http://127.0.0.1:8790/media/tg/a/2",
                    "http://127.0.0.1:8790/media/tg/a/3",
                ),
            ),
        )
    }

    @Test
    fun mediaRangePlans200206206SuffixAnd416() {
        val full = TrendsMediaRange.resolve(1000, null)
        assertEquals(200, full.status)
        assertEquals(1000, full.length)
        assertEquals("bytes", TrendsMediaRange.responseHeaders(full)["Accept-Ranges"])
        assertEquals("1000", TrendsMediaRange.responseHeaders(full)["Content-Length"])
        val partial = TrendsMediaRange.resolve(1000, "bytes=0-99")
        assertEquals(206, partial.status)
        assertEquals("Partial Content", partial.reason)
        assertEquals(100, partial.length)
        assertEquals("bytes 0-99/1000", partial.contentRange)
        assertEquals("bytes 0-99/1000", TrendsMediaRange.responseHeaders(partial)["Content-Range"])
        assertEquals("bytes=100-", "bytes=100-".replace("=", "="))
        val open = TrendsMediaRange.resolve(1000, "bytes=900-")
        assertEquals(206, open.status)
        assertEquals(100, open.length)
        assertEquals("bytes 900-999/1000", open.contentRange)
        val suffix = TrendsMediaRange.resolve(1000, "bytes=-50")
        assertEquals(206, suffix.status)
        assertEquals(50, suffix.length)
        assertEquals("bytes 950-999/1000", suffix.contentRange)
        val clamped = TrendsMediaRange.resolve(1000, "bytes=990-5000")
        assertEquals(206, clamped.status)
        assertEquals("bytes 990-999/1000", clamped.contentRange)
        val head = TrendsMediaRange.resolve(1000, "bytes=0-10", "HEAD")
        assertEquals(200, head.status)
        assertEquals(1000, head.length)
        val invalid = listOf("bytes=1000-", "bytes=500-400", "bytes=abc-def", "bytes=0-1,4-5", "items=0-5", "bytes=-0")
        for (header in invalid) {
            val plan = TrendsMediaRange.resolve(1000, header)
            assertEquals("header=$header", 416, plan.status)
            assertEquals("bytes */1000", plan.contentRange)
            assertEquals("bytes */1000", TrendsMediaRange.responseHeaders(plan)["Content-Range"])
            assertEquals("0", TrendsMediaRange.responseHeaders(plan)["Content-Length"])
        }
        assertEquals(416, TrendsMediaRange.resolve(0, "bytes=0-").status)
    }

    @Test
    fun mediaCacheStoresHashesAtomicWritesEvictsLruAndCleansUp() {
        val dir = Files.createTempDirectory("trends-media-cache-test").toFile()
        try {
            var now = 1_000L
            val cache = TrendsMediaCache(dir, limitBytes = 100, maxFileBytes = 80, clock = { now++ })
            val urlA = "http://127.0.0.1:8790/media/tg/a/1"
            val urlB = "http://127.0.0.1:8790/media/tg/a/2"
            val bytesA = ByteArray(60) { 1 }
            val bytesB = ByteArray(50) { 2 }
            val entryA = cache.putBytes(urlA, bytesA, "video/mp4")
            assertNotNull(entryA)
            assertEquals(TrendsMediaCache.contentTypeFor("http://127.0.0.1:8790/media/tg/a/3"), "application/octet-stream")
            assertEquals("video/mp4", TrendsMediaCache.contentTypeFor("http://127.0.0.1:8790/media/tg/a/3.mp4"))
            assertEquals("image/jpeg", TrendsMediaCache.contentTypeFor("http://127.0.0.1:8790/media/tg/a/4/poster"))
            // file names are sha256(url); no raw URL in metadata
            val key = cache.keyFor(urlA)
            assertEquals(64, key.length)
            assertTrue(File(dir, "$key.bin").isFile)
            assertTrue(File(dir, "$key.meta").isFile)
            assertFalse(File(dir, "$key.meta").readText().contains("127.0.0.1"))
            assertTrue(dir.listFiles()!!.none { it.name.endsWith(".tmp") })
            val hitA = cache.hit(urlA)!!
            assertEquals("video/mp4", hitA.contentType)
            assertEquals(60, hitA.size)
            assertTrue(cache.open(urlA)!!.use { it.readBytes().size == 60 })

            // Insert B pushes bytesA + bytesB = 110 > limit 100, LRU A evicted.
            assertNotNull(cache.putBytes(urlB, bytesB, "image/jpeg"))
            assertNull(cache.hit(urlA))
            assertNotNull(cache.hit(urlB))
            val stats = cache.stats()
            assertEquals(50, stats.bytes)
            assertEquals(1, stats.files)
            assertEquals(100, stats.limitBytes)
            assertEquals(80, stats.maxFileBytes)
            assertTrue(cache.trim().bytes <= 100)

            // Too large single file is rejected and leaves no temp/partial files.
            assertNull(cache.putBytes("http://127.0.0.1:8790/media/tg/a/3", ByteArray(81)))
            assertNull(cache.put("http://127.0.0.1:8790/media/tg/a/4", ByteArrayInputStream(ByteArray(0)), "video/mp4", 0))
            assertTrue(dir.listFiles()!!.none { it.name.endsWith(".tmp") })

            // Broken/zero files + leftover temp are cleaned on startup.
            File(dir, "deadbeef.bin").writeBytes(ByteArray(0))
            File(dir, "deadbeef.meta").writeText("video/mp4\n0\n")
            File(dir, ".leftover.tmp").writeText("junk")
            val reopened = TrendsMediaCache(dir, limitBytes = 100, maxFileBytes = 80)
            assertFalse(File(dir, "deadbeef.bin").exists())
            assertFalse(File(dir, "deadbeef.meta").exists())
            assertFalse(File(dir, ".leftover.tmp").exists())
            assertEquals(1, reopened.stats().files)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun cachedVideoIsServedAsFullLocal200NotPartial() {
        val full = TrendsMediaRange.resolveFullLocal(4_350_934)
        assertEquals(200, full.status)
        assertEquals("OK", full.reason)
        assertEquals(0L, full.start)
        assertEquals(4_350_934L, full.length)
        assertNull(full.contentRange)
        val headers = TrendsMediaRange.responseHeaders(full)
        assertEquals("4350934", headers["Content-Length"])
        assertNull(headers["Content-Range"])
        assertEquals("bytes", headers["Accept-Ranges"])
    }

    @Test
    fun mediaCacheLruTouchKeepsRecentlyReadEntry() {
        val dir = Files.createTempDirectory("trends-media-lru-test").toFile()
        try {
            var now = 10_000L
            val cache = TrendsMediaCache(dir, limitBytes = 100, maxFileBytes = 80, clock = { now++ })
            val a = "http://127.0.0.1:8790/media/tg/lru/a"
            val b = "http://127.0.0.1:8790/media/tg/lru/b"
            val c = "http://127.0.0.1:8790/media/tg/lru/c"
            assertNotNull(cache.putBytes(a, ByteArray(40) { 1 }))
            assertNotNull(cache.putBytes(b, ByteArray(40) { 2 }))
            // Reading A makes it newer than B.
            assertNotNull(cache.hit(a))
            assertNotNull(cache.putBytes(c, ByteArray(40) { 3 })) // 120 > 100 -> evict oldest B
            assertNotNull(cache.hit(a))
            assertNotNull(cache.hit(c))
            assertNull(cache.hit(b))
        } finally {
            dir.deleteRecursively()
        }
    }
}
