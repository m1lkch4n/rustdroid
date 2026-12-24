package dev.horizonlauncher.app.trends

import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.Collections
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * Small prefetch queue backed by OkHttp: posters always (when online), Telegram
 * videos only on unmetered Wi-Fi/Ethernet/validated-NOT_METERED. Parallelism 1,
 * deduped, capped by TrendsMediaCache (max single file 100 MB, LRU 180 MB).
 */
class TrendsMediaPrefetcher(
    private val cache: TrendsMediaCache,
    private val networkState: () -> TrendsNetworkPolicy.LinkState,
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build(),
    private val tag: String = "trends-prefetch",
) {
    private val queue = LinkedBlockingQueue<Runnable>()
    private val executor = ThreadPoolExecutor(
        1,
        1,
        30L,
        TimeUnit.SECONDS,
        queue,
    ) { runnable -> Thread(runnable, tag).apply { isDaemon = true } }

    private val pending = Collections.synchronizedSet(HashSet<String>())
    @Volatile private var paused = false
    @Volatile private var closed = false
    @Volatile private var currentCall: Call? = null

    fun submit(payload: TrendsMediaPrefetchPolicy.Payload): Int {
        if (closed || paused) return 0
        val state = networkState()
        val postersAllowed = TrendsNetworkPolicy.allowsPosterPrefetch(state)
        val videosAllowed = TrendsNetworkPolicy.allowsVideoPrefetch(state)
        val tasks = ArrayList<Pair<String, Boolean>>()
        if (postersAllowed) {
            for (url in payload.posters) if (cache.hit(url) == null) tasks.add(url to false)
        }
        if (videosAllowed) {
            for (url in payload.videos) if (cache.hit(url) == null) tasks.add(url to true)
        }
        var accepted = 0
        for ((url, isVideo) in tasks) {
            if (!pending.add(url)) continue
            accepted += 1
            runCatching {
                executor.execute {
                    try {
                        if (!paused && !closed) fetchIntoCache(url, isVideo)
                    } finally {
                        pending.remove(url)
                    }
                }
            }.onFailure { pending.remove(url) }
        }
        return accepted
    }

    fun pause() {
        paused = true
        runCatching { currentCall?.cancel() }
        currentCall = null
        pending.clear()
        queue.clear()
    }

    fun resume() {
        if (!closed) paused = false
    }

    fun close() {
        closed = true
        pause()
        runCatching { executor.shutdownNow() }
    }

    private fun fetchIntoCache(url: String, isVideo: Boolean) {
        if (cache.hit(url) != null) return
        val request = Request.Builder()
            .url(url)
            .header("Accept", if (isVideo) "video/*,image/*,*/*" else "image/*,*/*")
            .header("User-Agent", "RUSTDROID-Trends/1")
            .build()
        val call = client.newCall(request)
        currentCall = call
        try {
            call.execute().use { response ->
                if (!response.isSuccessful) return
                if (paused || closed) return
                val body = response.body
                val length = body.contentLength()
                if (length > cache.maxFileBytes || length == 0L) return
                val type = response.header("Content-Type")
                    ?.substringBefore(';')
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
                    ?: TrendsMediaCache.contentTypeFor(url)
                val declared = if (length > 0L) length else null
                cache.put(url, body.byteStream(), type, declared)
            }
        } catch (_: Exception) {
            // Prefetch is best-effort; playback/network errors stay silent.
        } finally {
            if (currentCall === call) currentCall = null
        }
    }
}
