package dev.horizonlauncher.app.trends

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.nio.file.Files

class TrendsBackendCacheTest {
    private val jsonType = "application/json".toMediaType()

    private fun trendingJson(count: Int): String {
        val items = (1..count).joinToString(",") {
            """{"id":"t$it","source":"youtube","title":"Video $it","videoId":"vid$it"}"""
        }
        return """{"items":[$items],"total":$count,"resolving":0}"""
    }

    private fun client(handler: (String) -> String?): OkHttpClient =
        OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val body = handler(request.url.toString())
                ?: throw IOException("offline")
            Response.Builder()
                .request(request)
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .body(body.toResponseBody(jsonType))
                .build()
        }.build()

    @Test
    fun cachesFirstPageTrimsTo30AndFallsBackOffline() {
        val dir = Files.createTempDirectory("trends-cache").toFile()
        try {
            var now = 1_700_000_000_000L
            var offline = false
            var requests = 0
            val client = client {
                requests += 1
                if (offline) null else trendingJson(35)
            }
            val backend = TrendsBackend(
                apiBase = "https://api.example.test",
                client = client,
                cacheDir = dir,
                clock = { now },
            )
            val first = backend.fetch("/v1/trending", mapOf("limit" to "50", "offset" to "0"))
            val firstItems = first.data.asJsonObject.getAsJsonArray("items")
            assertEquals(35, firstItems.size())
            val cacheFile = File(dir, TrendsBackend.CACHE_FILE)
            assertTrue(cacheFile.isFile)
            assertTrue(cacheFile.length() <= TrendsBackend.MAX_CACHE_BYTES)

            offline = true
            now += 6 * 60 * 60 * 1000L
            val cached = backend.fetch("/v1/trending", mapOf("limit" to "50", "offset" to "0"))
            val obj = cached.data.asJsonObject
            val items = obj.getAsJsonArray("items")
            assertEquals(30, items.size())
            assertEquals(30, obj.get("total").asInt)
            assertEquals(true, obj.get("offlineCache").asBoolean)
            assertEquals(true, obj.get("cached").asBoolean)
            assertEquals(true, obj.get("offline").asBoolean)
            assertEquals(2, requests)

            // Older than 7 days: no stale cache is served.
            now += 8L * 24 * 60 * 60 * 1000
            assertThrows(IOException::class.java) {
                backend.fetch("/v1/trending", mapOf("limit" to "30", "offset" to "0"))
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun cachePolicyExcludesSearchOtherPagesAndNonGet() {
        val dir = Files.createTempDirectory("trends-cache-policy").toFile()
        try {
            val policyClient = client { url -> if (url.contains("/like")) "{}" else null }
            val backend = TrendsBackend(apiBase = "https://api.example.test", client = policyClient, cacheDir = dir)
            assertTrue(backend.isCacheableTrendingRequest("GET", "/v1/trending", mapOf("limit" to "30", "offset" to "0")))
            assertTrue(backend.isCacheableTrendingRequest("GET", "/v1/trending", emptyMap()))
            assertFalse(backend.isCacheableTrendingRequest("GET", "/v1/trending", mapOf("offset" to "30")))
            assertFalse(backend.isCacheableTrendingRequest("GET", "/v1/trending", mapOf("limit" to "51")))
            assertFalse(backend.isCacheableTrendingRequest("GET", "/v1/trending", mapOf("query" to "pvp")))
            assertFalse(backend.isCacheableTrendingRequest("POST", "/v1/trending", emptyMap()))
            assertFalse(backend.isCacheableTrendingRequest("GET", "/v1/servers", emptyMap()))

            // Search page failure must not return cache (and nothing is cached for it).
            assertThrows(IOException::class.java) {
                backend.fetch("/v1/trending", mapOf("limit" to "30", "query" to "pvp"))
            }
            // POST like is never cached.
            val page = backend.fetch("/v1/threads/t1/like", mapOf("limit" to "30"), method = "POST", body = "{}")
            assertEquals(200, page.status)
            assertFalse(File(dir, TrendsBackend.CACHE_FILE).exists())
        } finally {
            dir.deleteRecursively()
        }
    }
}
