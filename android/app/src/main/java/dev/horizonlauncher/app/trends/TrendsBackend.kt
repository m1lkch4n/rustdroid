package dev.horizonlauncher.app.trends

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.concurrent.TimeUnit
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okio.Buffer

class TrendsApiException(val code: String, message: String) : Exception(message)

/**
 * Loopback RUSTDROID MineThreads API client. The base URL is a build-time setting
 * (BuildConfig.HORIZON_TRENDS_API, `adb reverse tcp:8790 tcp:8790` on device);
 * only allow-listed GET/POST paths are reachable, so the WebView cannot use
 * this bridge to fetch arbitrary URLs.
 */
class TrendsBackend(
    private val apiBase: String,
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(3, TimeUnit.SECONDS)
        .readTimeout(6, TimeUnit.SECONDS)
        .callTimeout(8, TimeUnit.SECONDS)
        .build(),
    private val cacheDir: File? = null,
    private val clock: () -> Long = { System.currentTimeMillis() },
) {
    data class Page(val status: Int, val data: JsonElement)

    fun config(): Map<String, Any?> = mapOf(
        "apiBase" to apiBase,
        "enabled" to true,
        "attribution" to "Data: Czech-Craft.eu",
        "product" to "RUSTDROID MineThreads",
    )

    fun fetch(
        path: String,
        query: Map<String, String>,
        method: String = "GET",
        body: String? = null,
    ): Page {
        val verb = method.uppercase()
        if (!isAllowedPath(path, verb)) {
            throw TrendsApiException("E_INVALID_ARGUMENT", "Unsupported trends path")
        }
        val payload = when {
            verb == "GET" -> null
            body == null || body.isBlank() -> "{}"
            body.toByteArray(Charsets.UTF_8).size > MAX_REQUEST_BYTES ->
                throw TrendsApiException("E_INVALID_ARGUMENT", "Trends request body is too large")
            else -> body
        }
        val base = apiBase.toHttpUrlOrNull()
            ?: throw TrendsApiException("E_INVALID_ARGUMENT", "Invalid trends API base")
        val builder = base.newBuilder()
        for (segment in path.split('/').filter { it.isNotEmpty() }) builder.addPathSegment(segment)
        for ((key, value) in query) {
            if (!QUERY_KEY.matches(key) || value.length > 64) {
                throw TrendsApiException("E_INVALID_ARGUMENT", "Invalid query parameter")
            }
            builder.addQueryParameter(key, value)
        }
        val requestBuilder = Request.Builder()
            .url(builder.build())
            .header("Accept", "application/json")
            .header("User-Agent", "RUSTDROID-Trends/1")
        if (payload != null) {
            requestBuilder.post(payload.toRequestBody(JSON_MEDIA_TYPE))
        } else {
            requestBuilder.get()
        }
        val cacheable = isCacheableTrendingRequest(verb, path, query)
        try {
            return client.newCall(requestBuilder.build()).execute().use { response ->
                val contentLength = response.body.contentLength()
                if (contentLength > MAX_BODY_BYTES) {
                    throw TrendsApiException("E_API", "Trends response is too large")
                }
                val buffer = Buffer()
                val source = response.body.source()
                while (buffer.size <= MAX_BODY_BYTES) {
                    val read = source.read(buffer, 8192L)
                    if (read == -1L) break
                }
                if (buffer.size > MAX_BODY_BYTES) {
                    throw TrendsApiException("E_API", "Trends response is too large")
                }
                val text = buffer.readString(Charsets.UTF_8)
                if (!response.isSuccessful) {
                    throw TrendsApiException("E_HTTP_${response.code}", "Trends API returned ${response.code}")
                }
                val parsed = runCatching { JsonParser.parseString(text) }.getOrNull()
                    ?: throw TrendsApiException("E_API", "Malformed trends response")
                if (cacheable && response.code == 200) saveTrendingCache(parsed)
                Page(response.code, parsed)
            }
        } catch (error: IOException) {
            if (cacheable) {
                loadTrendingCache()?.let { cached -> return Page(200, cached) }
            }
            throw error
        }
    }

    /** Only the first unsearched /v1/trending page is cached for offline fallback. */
    fun isCacheableTrendingRequest(
        method: String,
        path: String,
        query: Map<String, String>,
    ): Boolean {
        if (method.uppercase() != "GET" || path != "/v1/trending") return false
        val offset = query["offset"]?.trim()
        if (!offset.isNullOrEmpty() && offset != "0") return false
        val limit = query["limit"]?.trim()
        if (!limit.isNullOrEmpty()) {
            val parsed = limit.toIntOrNull() ?: return false
            if (parsed !in 1..MAX_CACHE_REQUEST_LIMIT) return false
        }
        if (!query["query"].isNullOrBlank()) return false
        return true
    }

    private fun saveTrendingCache(payload: JsonElement) {
        val dir = cacheDir ?: return
        if (!payload.isJsonObject) return
        runCatching {
            val copy = JsonParser.parseString(payload.toString()).asJsonObject
            val items = copy.get("items")?.takeIf { it.isJsonArray }?.asJsonArray ?: return
            val trimmed = JsonArray()
            for (index in 0 until minOf(items.size(), MAX_CACHE_ITEMS)) trimmed.add(items[index])
            copy.add("items", trimmed)
            copy.addProperty("total", trimmed.size())
            val wrapper = JsonObject().apply {
                addProperty("savedAt", clock())
                add("payload", copy)
            }
            val bytes = wrapper.toString().toByteArray(Charsets.UTF_8)
            if (bytes.size > MAX_CACHE_BYTES) return
            if (!dir.isDirectory && !dir.mkdirs()) return
            val target = File(dir, CACHE_FILE)
            val temp = File(dir, "$CACHE_FILE.tmp")
            temp.writeBytes(bytes)
            try {
                Files.move(
                    temp.toPath(),
                    target.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                    StandardCopyOption.ATOMIC_MOVE,
                )
            } catch (_: Exception) {
                Files.move(temp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
        }
    }

    private fun loadTrendingCache(): JsonElement? {
        val dir = cacheDir ?: return null
        val file = File(dir, CACHE_FILE)
        if (!file.isFile || file.length() > MAX_CACHE_BYTES) return null
        return runCatching {
            val root = JsonParser.parseString(file.readText(Charsets.UTF_8)).asJsonObject
            val savedAt = root.get("savedAt")?.asLong ?: return null
            val now = clock()
            if (now < savedAt - 60_000L || now - savedAt > MAX_CACHE_AGE_MS) return null
            val payload = root.get("payload")?.takeIf { it.isJsonObject }?.asJsonObject ?: return null
            payload.addProperty("offlineCache", true)
            payload.addProperty("cached", true)
            payload.addProperty("offline", true)
            payload
        }.getOrNull()
    }

    fun isAllowedPath(path: String, method: String): Boolean {
        if (method == "GET") {
            return path in GET_PATHS || THREAD_READ.matches(path) || SERVER_COMMENTS.matches(path)
        }
        if (method == "POST") {
            return path in POST_PATHS || THREAD_POST.matches(path) || SERVER_COMMENTS.matches(path)
        }
        return false
    }

    companion object {
        val GET_PATHS = setOf("/health", "/v1/trending", "/v1/servers", "/v1/profile")
        val POST_PATHS = setOf("/v1/seen", "/v1/events", "/v1/not-interested", "/v1/profile/reset", "/v1/profile/delete", "/v1/nonce")
        val ALLOWED_PATHS = GET_PATHS
        val THREAD_READ = Regex("^/v1/threads/[A-Za-z0-9_-]{1,48}/comments$")
        val SERVER_COMMENTS = Regex("^/v1/servers/[A-Za-z0-9._-]{1,64}/comments$")
        val THREAD_POST = Regex("^/v1/threads/[A-Za-z0-9_-]{1,48}/(like|comments|report)$")
        private val QUERY_KEY = Regex("^[A-Za-z][A-Za-z0-9]{0,23}$")
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private const val MAX_BODY_BYTES = 2 * 1024 * 1024
        private const val MAX_REQUEST_BYTES = 8 * 1024
        const val MAX_CACHE_ITEMS = 30
        const val MAX_CACHE_REQUEST_LIMIT = 50
        const val MAX_CACHE_BYTES = 300 * 1024
        const val MAX_CACHE_AGE_MS = 7L * 24 * 60 * 60 * 1000
        const val CACHE_FILE = "last-trending.json"
    }
}
