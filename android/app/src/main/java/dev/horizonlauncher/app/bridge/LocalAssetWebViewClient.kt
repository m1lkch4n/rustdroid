package dev.horizonlauncher.app.bridge

import android.content.Context
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import dev.horizonlauncher.app.media.WallpaperContentSource

class LocalAssetWebViewClient(
    context: Context,
    private val wallpaperSource: WallpaperContentSource? = null,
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
        if (isTrustedOrigin(uri.toString())) {
            if (wallpaperSource != null && uri.path?.startsWith(WALLPAPER_PATH_PREFIX) == true) {
                return wallpaperResponse(request)
            }
            return assetLoader.shouldInterceptRequest(uri) ?: response(
                statusCode = 404,
                reason = "Not Found",
                body = "Local asset not found",
            )
        }

        if (isMinecraftTextureImage(request)) return null
        return response(statusCode = 403, reason = "Forbidden", body = "External content blocked")
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        return !isTrustedOrigin(request.url.toString())
    }

    private fun wallpaperResponse(request: WebResourceRequest): WebResourceResponse {
        if (!request.method.equals("GET", ignoreCase = true) ||
            request.url.path != "$WALLPAPER_PATH_PREFIX" + "current"
        ) {
            return response(statusCode = 404, reason = "Not Found", body = "Wallpaper not found")
        }
        val content = wallpaperSource?.open(request.requestHeaders["Range"])
            ?: return response(statusCode = 404, reason = "Not Found", body = "Wallpaper not found")
        return WebResourceResponse(
            content.mime,
            null,
            content.statusCode,
            if (content.statusCode == 206) "Partial Content" else "OK",
            content.headers + mapOf(
                "Content-Security-Policy" to WALLPAPER_CSP,
                "X-Content-Type-Options" to "nosniff",
            ),
            content.stream,
        )
    }

    private fun isMinecraftTextureImage(request: WebResourceRequest): Boolean {
        val uri = request.url
        val accept = request.requestHeaders["Accept"].orEmpty()
        return request.method.equals("GET", ignoreCase = true) &&
            uri.scheme == "https" &&
            uri.host == TEXTURE_HOST &&
            uri.port == -1 &&
            accept.contains("image/", ignoreCase = true)
    }

    companion object {
        const val START_URL = "https://appassets.androidplatform.net/"
        const val APP_HOST = "appassets.androidplatform.net"
        const val WALLPAPER_PATH_PREFIX = "/wallpaper/"
        // Media is passive: no scripts, no plugins, no navigation out of it.
        private const val WALLPAPER_CSP = "default-src 'none'; sandbox"
        private const val TEXTURE_HOST = "textures.minecraft.net"
        private const val CSP =
            "default-src 'self'; " +
                "script-src 'self' 'wasm-unsafe-eval'; " +
                "style-src 'self' 'unsafe-inline'; " +
                "img-src 'self' data: blob: https://textures.minecraft.net; " +
                "media-src 'self' data: blob:; " +
                "font-src 'self' data:; " +
                "connect-src 'self'; " +
                "worker-src 'self' blob:; " +
                "frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
        private val SECURITY_HEADERS = mapOf(
            "Content-Security-Policy" to CSP,
            "X-Content-Type-Options" to "nosniff",
            "Referrer-Policy" to "no-referrer",
            "Cache-Control" to "no-store",
        )

        fun isTrustedOrigin(rawUrl: String?): Boolean {
            if (rawUrl.isNullOrBlank()) return false
            val uri = runCatching { Uri.parse(rawUrl) }.getOrNull() ?: return false
            return uri.scheme == "https" &&
                uri.host == APP_HOST &&
                (uri.port == -1 || uri.port == 443) &&
                uri.userInfo == null
        }

        private fun response(statusCode: Int, reason: String, body: String) =
            WebResourceResponse(
                "text/plain",
                "UTF-8",
                statusCode,
                reason,
                SECURITY_HEADERS,
                body.byteInputStream(Charsets.UTF_8),
            )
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
                val mimeType = mimeType(relativePath)
                val content = if (relativePath == "index.html") {
                    injectBridgeScript(bytes.toString(Charsets.UTF_8)).toByteArray(Charsets.UTF_8)
                } else {
                    bytes
                }
                WebResourceResponse(
                    mimeType,
                    "UTF-8",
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

        private fun mimeType(path: String): String {
            return when (path.substringAfterLast('.', "").lowercase()) {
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
}
