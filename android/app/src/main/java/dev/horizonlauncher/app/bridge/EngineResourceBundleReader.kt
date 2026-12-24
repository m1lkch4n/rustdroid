package dev.horizonlauncher.app.bridge

import android.content.res.AssetManager
import com.google.gson.JsonParser
import java.io.File
import java.io.FileNotFoundException
import java.net.URI

/**
 * Reads and validates the packaged resource-bundle descriptor and the
 * loopback/HTTPS policy shared with `scripts/build-engine-native.sh`.
 */
internal object EngineResourceBundleReader {
    const val RESOURCE_BOOTSTRAP_ASSET = "resource-bootstrap.json"
    const val GAME_VERSION = "26.3"
    const val MAX_BUNDLE_BYTES = 4L * 1024 * 1024 * 1024
    const val RESOURCE_TEST_PORT = 8123

    private val SHA256_PATTERN = Regex("^[A-Fa-f0-9]{64}$")
    private val LOOPBACK_HOSTS = setOf("127.0.0.1", "localhost", "::1")

    fun read(assets: AssetManager): EngineResourceBundle? {
        val root = try {
            assets.open(RESOURCE_BOOTSTRAP_ASSET).bufferedReader().use {
                JsonParser.parseReader(it)
            }
        } catch (_: FileNotFoundException) {
            return null
        }
        if (!root.isJsonObject) throw IllegalArgumentException("Invalid bootstrap descriptor")
        val json = root.asJsonObject
        if (json.stringValue("version") != GAME_VERSION) {
            throw IllegalArgumentException("Unexpected resource bundle version")
        }
        val url = json.stringValue("url") ?: throw IllegalArgumentException("Missing bundle URL")
        val sha256 = json.stringValue("sha256") ?: throw IllegalArgumentException("Missing bundle hash")
        val size = json.longValue("size") ?: throw IllegalArgumentException("Missing bundle size")
        if (!isAllowedBundleUrl(url) || !SHA256_PATTERN.matches(sha256) ||
            size !in 1..MAX_BUNDLE_BYTES
        ) {
            throw IllegalArgumentException("Invalid resource bundle metadata")
        }
        return EngineResourceBundle(url, sha256.lowercase(), size)
    }

    fun isAllowedBundleUrl(value: String): Boolean = runCatching {
        val uri = URI(value)
        if (uri.rawUserInfo != null || uri.fragment != null || uri.host.isNullOrBlank()) {
            return@runCatching false
        }
        // java.net.URI keeps IPv6 brackets: "[::1]" -> "::1".
        val host = uri.host.trim('[', ']').lowercase()
        when (uri.scheme?.lowercase()) {
            "https" -> true
            "http" -> host in LOOPBACK_HOSTS && uri.port == RESOURCE_TEST_PORT
            else -> false
        }
    }.getOrDefault(false)

    fun resourcesReady(directory: File): Boolean =
        File(directory, "horizon-resources.json").isFile

    private fun com.google.gson.JsonObject.stringValue(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun com.google.gson.JsonObject.longValue(name: String): Long? =
        get(name)?.takeIf {
            it.isJsonPrimitive && it.asJsonPrimitive.isNumber
        }?.let { runCatching { it.asLong }.getOrNull() }
}
