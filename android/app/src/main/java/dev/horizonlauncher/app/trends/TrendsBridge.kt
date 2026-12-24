package dev.horizonlauncher.app.trends

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import com.google.gson.Gson
import com.google.gson.GsonBuilder
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import dev.horizonlauncher.app.BuildConfig
import dev.horizonlauncher.app.bridge.BridgeResult
import dev.horizonlauncher.app.bridge.Haptics
import dev.horizonlauncher.app.bridge.LocalAssetWebViewClient
import dev.horizonlauncher.app.bridge.SettingsStore
import java.io.File
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.concurrent.Executors

/**
 * Small bridge for the Trends WebView. Reuses the launcher shim transport
 * (`window.__HorizonNativeBridge.invoke`) but exposes only what the feed needs:
 * local API fetch (GET + like/comments/report POST), the shared `horizon.servers`
 * storage key, JOIN hand-off, allow-listed external links and close.
 */
class TrendsBridge(
    private val activity: Activity,
    private val webView: WebView,
    private val finishActivity: () -> Unit,
    cache: TrendsMediaCache? = null,
) {
    private val gson: Gson = GsonBuilder().serializeNulls().create()
    private val settingsStore = SettingsStore(activity.applicationContext)
    private val backend = TrendsBackend(
        apiBase = BuildConfig.HORIZON_TRENDS_API,
        cacheDir = File(activity.applicationContext.filesDir, "trends-cache"),
    )
    private val mediaCache = cache ?: TrendsMediaCache(
        java.io.File(activity.applicationContext.filesDir, TrendsMediaCache.DIR_NAME),
    )
    private val prefetcher = TrendsMediaPrefetcher(
        cache = mediaCache,
        networkState = { TrendsNetworkPolicy.currentLinkState(activity.applicationContext) },
    )
    private val executor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "horizon-trends").apply { isDaemon = true }
    }

    @JavascriptInterface
    fun invoke(requestId: String?, method: String?, argumentsJson: String?) {
        if (requestId == null || !REQUEST_ID.matches(requestId)) return
        webView.post {
            if (!LocalAssetWebViewClient.isTrustedOrigin(webView.url)) {
                respond(
                    requestId,
                    BridgeResult.error("E_UNSUPPORTED", "Trends bridge is limited to local app content"),
                )
                return@post
            }
            if (argumentsJson != null &&
                argumentsJson.toByteArray(Charsets.UTF_8).size > MAX_ARGUMENT_BYTES
            ) {
                respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "Request arguments are too large"))
                return@post
            }
            val args = parseArguments(argumentsJson)
            if (args == null) {
                respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "Invalid request arguments"))
                return@post
            }
            when (method.orEmpty()) {
                "version", "apiVersion" -> respond(requestId, BridgeResult.success(API_VERSION))
                "capabilities" -> respond(
                    requestId,
                    BridgeResult.success(
                        mapOf(
                            "apiVersion" to API_VERSION,
                            "trends" to backend.config() + mapOf(
                                "orientation" to "portrait",
                                "saved" to true,
                            ),
                        ),
                    ),
                )
                "trends.config" -> respond(requestId, BridgeResult.success(backend.config()))
                "trends.fetch" -> trendsFetch(requestId, args)
                "trends.mediaPrefetch" -> trendsMediaPrefetch(requestId, args)
                "trends.haptic", "haptic" -> {
                    val type = args.string("type") ?: args.string("kind")
                    val performed = Haptics.perform(webView, type, hapticsEnabled())
                    respond(requestId, BridgeResult.success(mapOf("performed" to performed)))
                }
                "trends.join" -> trendsJoin(requestId, args)
                "trends.openExternal" -> trendsOpenExternal(requestId, args)
                "trends.close" -> {
                    respond(requestId, BridgeResult.success(mapOf("closed" to true)))
                    finishActivity()
                }
                "storage.get" -> storageGet(requestId, args)
                "storage.set" -> storageSet(requestId, args)
                else -> respond(
                    requestId,
                    BridgeResult.error("E_UNSUPPORTED", "Unsupported method: ${method.orEmpty().take(40)}"),
                )
            }
        }
    }

    fun onPause() {
        prefetcher.pause()
    }

    fun onResume() {
        prefetcher.resume()
    }

    fun close() {
        prefetcher.close()
        executor.shutdownNow()
    }

    private fun trendsMediaPrefetch(requestId: String, args: JsonObject) {
        val posters = stringList(args.get("posters"))
        val videos = stringList(args.get("videos"))
        if (posters == null || videos == null) {
            respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "posters/videos must be string arrays"))
            return
        }
        val payload = TrendsMediaPrefetchPolicy.sanitize(posters, videos)
        if (payload == null) {
            respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "Invalid media prefetch URLs"))
            return
        }
        val accepted = prefetcher.submit(payload)
        respond(
            requestId,
            BridgeResult.success(
                mapOf(
                    "accepted" to accepted,
                    "posters" to payload.posters.size,
                    "videos" to payload.videos.size,
                ),
            ),
        )
    }

    private fun stringList(element: JsonElement?): List<String>? {
        if (element == null || element.isJsonNull) return emptyList()
        if (!element.isJsonArray) return null
        val array = element.asJsonArray
        if (array.size() > 12) return null
        val out = ArrayList<String>(array.size())
        for (item in array) {
            if (!item.isJsonPrimitive || !item.asJsonPrimitive.isString) return null
            out.add(item.asString)
        }
        return out
    }

    private fun hapticsEnabled(): Boolean = runCatching {
        val settings = settingsStore.get("horizon.engine")?.takeIf { it.isJsonObject }
            ?.asJsonObject?.get("settings")?.takeIf { it.isJsonObject }?.asJsonObject
        val other = settings?.get("other")?.takeIf { it.isJsonObject }?.asJsonObject
        other?.get("haptics")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }
            ?.asString != "OFF"
    }.getOrDefault(true)

    private fun trendsFetch(requestId: String, args: JsonObject) {
        val path = args.string("path") ?: ""
        val method = (args.string("method") ?: "GET").uppercase()
        if (method != "GET" && method != "POST") {
            respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "Unsupported method"))
            return
        }
        val query = linkedMapOf<String, String>()
        val queryObject = args.get("query")?.takeIf { it.isJsonObject }?.asJsonObject
        if (queryObject != null) {
            for ((key, value) in queryObject.entrySet()) {
                if (value.isJsonPrimitive) query[key] = value.asJsonPrimitive.asString
            }
        }
        var body: String? = null
        val bodyElement = args.get("body")
        if (bodyElement != null && !bodyElement.isJsonNull) {
            if (!bodyElement.isJsonObject) {
                respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "Request body must be a JSON object"))
                return
            }
            body = gson.toJson(bodyElement)
            if (body.toByteArray(Charsets.UTF_8).size > MAX_BODY_BYTES) {
                respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "Request body is too large"))
                return
            }
        }
        executor.execute {
            val result = runCatching { backend.fetch(path, query, method, body) }.fold(
                onSuccess = { page ->
                    BridgeResult.success(mapOf("status" to page.status, "data" to page.data))
                },
                onFailure = ::mapError,
            )
            respond(requestId, result)
        }
    }

    private fun trendsJoin(requestId: String, args: JsonObject) {
        val name = args.string("name")?.trim()?.take(48).orEmpty()
        val address = args.string("address")?.trim()?.take(120).orEmpty()
        if (address.isEmpty() || address.length < 3) {
            respond(requestId, BridgeResult.error("E_INVALID_ADDRESS", "Server address is required"))
            return
        }
        TrendsPendingStore.setPendingJoin(activity, name.ifEmpty { address }, address)
        respond(requestId, BridgeResult.success(mapOf("selected" to true, "address" to address)))
        webView.postDelayed({ finishActivity() }, 140)
    }

    private fun trendsOpenExternal(requestId: String, args: JsonObject) {
        val url = extractExternalUrl(args).orEmpty().trim()
        val uri = runCatching { Uri.parse(url) }.getOrNull()
        val host = uri?.host?.lowercase().orEmpty()
        val allowed = uri != null && uri.scheme == "https" &&
            ALLOWED_EXTERNAL_HOSTS.any { host == it || host.endsWith(".$it") }
        if (!allowed) {
            respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "Link host is not allowed"))
            return
        }
        val opened = runCatching {
            activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
            true
        }.getOrDefault(false)
        if (opened) {
            respond(requestId, BridgeResult.success(mapOf("opened" to true)))
            return
        }
        // Fallback for YouTube: try the app deep link, then a plain https intent, then a toast.
        val videoId = youtubeVideoId(uri)
        if (videoId != null) {
            val appOpened = runCatching {
                activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("vnd.youtube:$videoId")))
                true
            }.getOrDefault(false)
            if (appOpened) {
                respond(requestId, BridgeResult.success(mapOf("opened" to true)))
                return
            }
        }
        val fallbackOpened = runCatching {
            activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            true
        }.getOrDefault(false)
        if (fallbackOpened) {
            respond(requestId, BridgeResult.success(mapOf("opened" to true)))
            return
        }
        Toast.makeText(activity.applicationContext, "No app can open this link", Toast.LENGTH_SHORT).show()
        respond(requestId, BridgeResult.error("E_UNSUPPORTED", "No browser available"))
    }

    /** Accept either { url: "https://..." } or the legacy nested { url: { url: "..." } }. */
    private fun extractExternalUrl(args: JsonObject): String? {
        val raw = args.get("url") ?: return null
        if (raw.isJsonPrimitive && raw.asJsonPrimitive.isString) return raw.asString
        if (raw.isJsonObject) {
            val inner = raw.asJsonObject.get("url")
            if (inner != null && inner.isJsonPrimitive && inner.asJsonPrimitive.isString) {
                return inner.asString
            }
        }
        return null
    }

    private fun youtubeVideoId(uri: Uri): String? {
        val host = uri.host?.lowercase().orEmpty()
        if (!ALLOWED_YOUTUBE_HOSTS.any { host == it || host.endsWith(".$it") }) return null
        val candidate = when {
            host.endsWith("youtu.be") -> uri.pathSegments.firstOrNull()
            uri.getQueryParameter("v") != null -> uri.getQueryParameter("v")
            uri.pathSegments.size >= 2 && uri.pathSegments[0] == "embed" -> uri.pathSegments[1]
            else -> null
        }
        return candidate?.takeIf { VIDEO_ID.matches(it) }
    }

    private fun storageGet(requestId: String, args: JsonObject) {
        val key = args.string("key")
        if (key != SAVED_STORAGE_KEY) {
            respond(requestId, BridgeResult.error("E_STORAGE", "Only saved servers storage is exposed"))
            return
        }
        val value: JsonElement? = runCatching { settingsStore.get(key) }.getOrNull()
        respond(requestId, BridgeResult.success(mapOf("value" to value)))
    }

    private fun storageSet(requestId: String, args: JsonObject) {
        val key = args.string("key")
        if (key != SAVED_STORAGE_KEY) {
            respond(requestId, BridgeResult.error("E_STORAGE", "Only saved servers storage is exposed"))
            return
        }
        val value = args.get("value")
        if (value == null || value.isJsonNull) {
            respond(requestId, BridgeResult.error("E_STORAGE", "Storage value is required"))
            return
        }
        val ok = runCatching { settingsStore.set(key, value) }.isSuccess
        if (ok) respond(requestId, BridgeResult.success(mapOf("ok" to true)))
        else respond(requestId, BridgeResult.error("E_STORAGE", "Could not persist saved servers"))
    }

    private fun mapError(error: Throwable): BridgeResult = when (error) {
        is TrendsApiException -> BridgeResult.error(error.code, error.message ?: "Trends API error")
        is SocketTimeoutException -> BridgeResult.error("E_TIMEOUT", "Trends API timed out")
        is IOException -> BridgeResult.error("E_NETWORK", "Trends API is unreachable")
        else -> BridgeResult.error("E_API", "Trends request failed")
    }

    private fun parseArguments(value: String?): JsonObject? {
        if (value.isNullOrBlank()) return JsonObject()
        return runCatching {
            JsonParser.parseString(value).takeIf(JsonElement::isJsonObject)?.asJsonObject
        }.getOrNull()
    }

    private fun JsonObject.string(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun respond(requestId: String, result: BridgeResult) {
        webView.post {
            if (!LocalAssetWebViewClient.isTrustedOrigin(webView.url)) return@post
            val idLiteral = gson.toJson(requestId)
            val responseLiteral = gson.toJson(gson.toJson(result.toContractMap()))
            webView.evaluateJavascript(
                "window.__horizonResolve && window.__horizonResolve($idLiteral, JSON.parse($responseLiteral));",
                null,
            )
        }
    }

    companion object {
        const val JS_INTERFACE_NAME = "__HorizonNativeBridge"
        const val API_VERSION = "2"
        private const val SAVED_STORAGE_KEY = "horizon.servers"
        private const val MAX_ARGUMENT_BYTES = 4 * 1024
        private const val MAX_BODY_BYTES = 8 * 1024
        private val REQUEST_ID = Regex("^[A-Za-z0-9._-]{1,128}$")
        private val VIDEO_ID = Regex("^[A-Za-z0-9_-]{6,20}$")
        private val ALLOWED_YOUTUBE_HOSTS = setOf("youtube.com", "youtu.be")
        private val ALLOWED_EXTERNAL_HOSTS = setOf(
            "youtube.com",
            "youtu.be",
            "tiktok.com",
            "t.me",
            "reddit.com",
            "2ch.hk",
            "discord.gg",
            "discord.com",
        )
    }
}
