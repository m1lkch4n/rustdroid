package dev.horizonlauncher.app.trends

import android.content.Context
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import dev.horizonlauncher.app.BuildConfig
import dev.horizonlauncher.app.bridge.LocalAssetWebViewClient

/**
 * MineThreads WebView client: serves the local Vite bundle + bridge shim, and lets
 * only official embed/thumbnail hosts (YouTube, TikTok, Telegram, Reddit, 2ch)
 * through (everything else is 403). The MineThreads API is fetched natively through
 * TrendsBridge, so no cleartext WebView origin or external navigation is required.
 */
open class TrendsWebViewClient(
    context: Context,
    private val mediaCache: TrendsMediaCache? = null,
    private val onPageFinishedCallback: (String?) -> Unit = {},
) : WebViewClientCompat() {
    private val appContext = context.applicationContext
    private val assetLoader = WebViewAssetLoader.Builder()
        .addPathHandler("/", RootAssetPathHandler(appContext))
        .build()

    override fun shouldInterceptRequest(
        view: WebView,
        request: WebResourceRequest,
    ): WebResourceResponse? {
        val uri = request.url
        if (LocalAssetWebViewClient.isTrustedOrigin(uri.toString())) {
            return assetLoader.shouldInterceptRequest(uri) ?: response(
                statusCode = 404,
                reason = "Not Found",
                body = "Local asset not found",
            )
        }
        if (isAllowedMedia(uri)) {
            // Disk LRU hit (posters/Telegram media): serve locally with Range/206.
            // On a miss return null so WebView loads directly as before.
            if (mediaCache != null && isDiskCacheable(uri)) {
                val entry = mediaCache.hit(uri.toString())
                if (entry != null) return serveCached(request, entry)
            }
            return null
        }
        return response(statusCode = 403, reason = "Forbidden", body = "External content blocked")
    }

    override fun onPageFinished(view: WebView, url: String?) {
        super.onPageFinished(view, url)
        onPageFinishedCallback(url)
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        return !LocalAssetWebViewClient.isTrustedOrigin(request.url.toString())
    }

    private fun isAllowedMedia(uri: Uri): Boolean {
        if (TrendsWebViewPolicy.isAllowedMedia(uri)) return true
        if (uri.scheme != "https") return false
        return TrendsWebViewPolicy.isAllowedHost(uri.host)
    }

    private fun isDiskCacheable(uri: Uri): Boolean {
        if (TrendsWebViewPolicy.isLocalMedia(uri)) return uri.path.orEmpty().startsWith("/media/")
        return uri.scheme == "https" &&
            (TrendsWebViewPolicy.isAllowedHost(uri.host) || TrendsWebViewPolicy.isApiHost(uri.host))
    }

    private fun serveCached(
        request: WebResourceRequest,
        entry: TrendsMediaCache.Entry,
    ): WebResourceResponse {
        val method = request.method ?: "GET"
        val rangeHeader = request.requestHeaders?.entries
            ?.firstOrNull { it.key.equals("Range", ignoreCase = true) }?.value
        val isVideo = entry.contentType.startsWith("video/", ignoreCase = true)
        val plan = if (isVideo && !method.equals("HEAD", true)) {
            TrendsMediaRange.resolveFullLocal(entry.size)
        } else {
            TrendsMediaRange.resolve(entry.size, rangeHeader, method)
        }
        val headers = HashMap<String, String>(TrendsMediaRange.responseHeaders(plan))
        headers["Cache-Control"] = "no-cache"
        val body = when {
            plan.status == 416 -> TrendsMediaRange.emptyStream()
            method.equals("HEAD", true) -> TrendsMediaRange.emptyStream()
            plan.length <= 0L -> TrendsMediaRange.emptyStream()
            plan.status == 206 -> BoundedFileInputStream(entry.file, plan.start, plan.length)
            else -> BoundedFileInputStream(entry.file, 0L, plan.length)
        }
        return WebResourceResponse(entry.contentType, null, plan.status, plan.reason, headers, body)
    }

    private class RootAssetPathHandler(private val context: Context) :
        WebViewAssetLoader.PathHandler {
        override fun handle(path: String): WebResourceResponse? {
            val relativePath = path.trimStart('/').ifEmpty { "index.html" }
            if (
                relativePath.startsWith("../") ||
                relativePath.contains("/../") ||
                relativePath.contains('\\')
            ) {
                return response(403, "Forbidden", "Invalid asset path")
            }
            return runCatching {
                val bytes = context.assets.open(relativePath).use { it.readBytes() }
                val content = if (relativePath.endsWith(".html")) {
                    injectBridgeScript(bytes.toString(Charsets.UTF_8)).toByteArray(Charsets.UTF_8)
                } else {
                    bytes
                }
                WebResourceResponse(
                    mimeType(relativePath),
                    if (relativePath.endsWith(".html")) "UTF-8" else null,
                    200,
                    "OK",
                    SECURITY_HEADERS,
                    content.inputStream(),
                )
            }.getOrElse {
                response(404, "Not Found", "Local asset not found")
            }
        }

        private fun injectBridgeScript(html: String): String {
            val scriptTag = """<script src="/__horizon_native_bridge.js"></script>"""
            val headPattern = Regex("<head(?:\\s[^>]*)?>", RegexOption.IGNORE_CASE)
            return headPattern.find(html)?.let { match ->
                html.replaceRange(match.range.last + 1, match.range.last + 1, scriptTag)
            } ?: "$scriptTag$html"
        }
    }

    companion object {
        const val TRENDS_URL = "https://appassets.androidplatform.net/trends.html"
        private val SECURITY_HEADERS = mapOf(
            "Content-Security-Policy" to TrendsWebViewPolicy.CSP,
            "X-Content-Type-Options" to "nosniff",
            "Referrer-Policy" to "strict-origin-when-cross-origin",
            "Cache-Control" to "no-store",
        )

        private fun response(statusCode: Int, reason: String, body: String) =
            WebResourceResponse(
                "text/plain",
                "UTF-8",
                statusCode,
                reason,
                SECURITY_HEADERS,
                body.byteInputStream(Charsets.UTF_8),
            )

        private fun mimeType(path: String): String =
            when (path.substringAfterLast('.', "").lowercase()) {
                "html" -> "text/html"
                "js", "mjs" -> "text/javascript"
                "css" -> "text/css"
                "json", "map" -> "application/json"
                "svg" -> "image/svg+xml"
                "png" -> "image/png"
                "jpg", "jpeg" -> "image/jpeg"
                "webp" -> "image/webp"
                "gif" -> "image/gif"
                "ico" -> "image/x-icon"
                "woff" -> "font/woff"
                "woff2" -> "font/woff2"
                "ttf" -> "font/ttf"
                "wasm" -> "application/wasm"
                else -> "application/octet-stream"
            }
    }
}

/**
 * Pure host/CSP policy for the MineThreads WebView. Every host allowed here is
 * an official YouTube/TikTok/Telegram/Reddit/2ch embed or thumbnail CDN host;
 * arbitrary hosts, cleartext and the local API bridge stay blocked. The CSP is
 * kept in sync with the `shouldInterceptRequest` allowlist.
 */
object TrendsWebViewPolicy {
    val ALLOWED_HOST_SUFFIXES = listOf(
        "youtube.com",
        "youtube-nocookie.com",
        "ytimg.com",
        "googlevideo.com",
        "googleusercontent.com",
        "google.com",
        "gstatic.com",
        "ggpht.com",
        "youtubei.googleapis.com",
        "jnn-pa.googleapis.com",
        "doubleclick.net",
        "tiktok.com",
        "tiktokcdn.com",
        "tiktokcdn-us.com",
        "tiktokcdn-eu.com",
        "ttwstatic.com",
        "tiktokv.com",
        "byteoversea.com",
        "ibytedtos.com",
        "t.me",
        "telegram.org",
        "telegram.me",
        "telegram-cdn.org",
        "telesco.pe",
        "reddit.com",
        "redd.it",
        "redditmedia.com",
        "redditstatic.com",
        "2ch.hk",
    )

    fun isAllowedHost(host: String?): Boolean {
        val normalized = host?.lowercase().orEmpty()
        if (normalized.isEmpty()) return false
        return ALLOWED_HOST_SUFFIXES.any { normalized == it || normalized.endsWith(".$it") }
    }

    /** Host of the configured MINETHREADS API (e.g. Tailscale Funnel HTTPS). */
    val API_HOST: String? = runCatching {
        java.net.URI(BuildConfig.HORIZON_TRENDS_API).host?.lowercase()
    }.getOrNull()

    val API_ORIGIN: String? = runCatching {
        val uri = java.net.URI(BuildConfig.HORIZON_TRENDS_API)
        if (uri.scheme == "https" && !uri.host.isNullOrEmpty()) "https://${uri.host.lowercase()}" else null
    }.getOrNull()

    fun isApiHost(host: String?): Boolean {
        val normalized = host?.lowercase().orEmpty()
        return API_HOST != null && normalized == API_HOST
    }

    fun isApiMedia(uri: Uri): Boolean {
        return uri.scheme == "https" && isApiHost(uri.host) &&
            (uri.port == -1 || uri.port == 443) &&
            uri.path.orEmpty().startsWith("/media/")
    }

    fun isAllowedMedia(uri: Uri): Boolean = isLocalMedia(uri) || isApiMedia(uri)

    /** Local Trends server media (dev via adb reverse) or configured HTTPS API. */
    fun isLocalMedia(uri: Uri): Boolean {
        if (uri.scheme != "http") return false
        val host = uri.host?.lowercase().orEmpty()
        if (host != "127.0.0.1" && host != "localhost") return false
        val port = if (uri.port != -1) uri.port else 80
        return port == 8790
    }

    val CSP: String
        get() = buildCsp()

    private fun buildCsp(): String {
        val api = API_ORIGIN?.let { " $it" } ?: ""
        return "default-src 'self'; " +
            "script-src 'self' 'wasm-unsafe-eval' " +
            "https://www.youtube.com https://www.youtube-nocookie.com https://*.ytimg.com " +
            "https://*.google.com https://*.gstatic.com https://*.youtubei.googleapis.com " +
            "https://www.tiktok.com https://*.tiktokcdn.com https://*.tiktokv.com; " +
            "style-src 'self' 'unsafe-inline'; " +
            "img-src 'self' data: blob: http://127.0.0.1:8790 http://localhost:8790$api " +
            "https://*.ytimg.com https://*.ggpht.com " +
            "https://*.googleusercontent.com https://*.gstatic.com https://*.google.com " +
            "https://*.tiktokcdn.com https://*.tiktokcdn-us.com https://*.ttwstatic.com; " +
            "media-src 'self' data: blob:$api https://*.googlevideo.com " +
            "https://www.youtube.com https://www.youtube-nocookie.com https://www.tiktok.com " +
            "https://*.tiktokcdn.com https://*.tiktokv.com " +
            "https://*.telegram-cdn.org https://*.telesco.pe https://t.me https://telegram.org; " +
            "font-src 'self' data: https://*.gstatic.com https://*.google.com; " +
            "connect-src 'self' https://www.youtube.com https://www.youtube-nocookie.com " +
            "https://*.youtubei.googleapis.com https://*.google.com https://*.gstatic.com " +
            "https://*.googlevideo.com https://www.tiktok.com https://*.tiktokv.com " +
            "https://*.tiktokcdn.com https://*.byteoversea.com " +
            "https://t.me https://telegram.org https://*.telegram.org https://*.telegram-cdn.org https://*.telesco.pe; " +
            "frame-src https://www.youtube-nocookie.com https://www.youtube.com https://www.tiktok.com " +
            "https://t.me https://telegram.org https://*.telegram.org; " +
            "worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'"
    }
}
