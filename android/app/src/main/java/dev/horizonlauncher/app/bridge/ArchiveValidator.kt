package dev.horizonlauncher.app.bridge

import com.google.gson.JsonParser
import java.io.File
import java.util.zip.ZipFile

/**
 * Checks downloaded/picked archives against Horizon's formats before they
 * reach a profile:
 *  - content mod: `.hmod` with `horizon-mod.toml` (id, version); native code
 *    bundles are refused because this build cannot compile horizon-mixins.
 *  - resource pack: `.zip` with a valid `pack.mcmeta`.
 */
object ArchiveValidator {
    data class ContentMod(val id: String, val name: String, val version: String)
    data class ResourcePack(val format: String)

    data class Result<T>(
        val ok: Boolean,
        val value: T? = null,
        val code: String = "",
        val message: String = "",
    ) {
        companion object {
            fun <T> ok(value: T): Result<T> = Result<T>(true, value, "", "")
            fun <T> fail(code: String, message: String): Result<T> =
                Result<T>(false, null, code, message)
        }
    }

    private val MOD_ID = Regex("^[a-z0-9_]{1,64}$")
    private const val MAX_MANIFEST_BYTES = 1024 * 1024
    private const val MAX_PACK_META_BYTES = 512 * 1024

    fun validateContentMod(file: File): Result<ContentMod> {
        val zip = runCatching { ZipFile(file) }.getOrElse {
            return Result.fail("E_FORMAT", "Not a valid .hmod archive")
        }
        zip.use { archive ->
            val entries = archive.entries().asSequence().toList()
            if (entries.any { it.name == "horizon-native.json" || it.name.startsWith("mixins/") }) {
                return Result.fail(
                    "E_UNSUPPORTED",
                    "Native mods need a compile service this build does not have",
                )
            }
            val manifestEntry = entries.firstOrNull { it.name == "horizon-mod.toml" }
                ?: return Result.fail(
                    "E_FORMAT",
                    "Not a Horizon content mod: horizon-mod.toml is missing",
                )
            if (manifestEntry.size > MAX_MANIFEST_BYTES) {
                return Result.fail("E_FORMAT", "horizon-mod.toml is too large")
            }
            val text = runCatching {
                archive.getInputStream(manifestEntry).bufferedReader(Charsets.UTF_8).use { reader ->
                    val buffer = CharArray(MAX_MANIFEST_BYTES)
                    var count = 0
                    while (count < buffer.size) {
                        val read = reader.read(buffer, count, buffer.size - count)
                        if (read < 0) break
                        count += read
                    }
                    String(buffer, 0, count)
                }
            }.getOrElse { return Result.fail("E_FORMAT", "Could not read horizon-mod.toml") }
            val fields = parseTopLevelToml(text)
            val id = fields["id"].orEmpty()
            val version = fields["version"].orEmpty()
            if (!MOD_ID.matches(id)) {
                return Result.fail("E_FORMAT", "horizon-mod.toml has no valid mod id")
            }
            if (version.isBlank()) {
                return Result.fail("E_FORMAT", "horizon-mod.toml has no version")
            }
            val capabilities = fields["capabilities"].orEmpty()
            if (capabilities.isNotBlank() && !capabilities.contains("registries")) {
                return Result.fail(
                    "E_UNSUPPORTED",
                    "Content mod must declare the registries capability",
                )
            }
            val name = fields["name"].orEmpty().ifBlank { id }
            return Result.ok(ContentMod(id = id, name = name, version = version))
        }
    }

    fun validateResourcePack(file: File): Result<ResourcePack> {
        val zip = runCatching { ZipFile(file) }.getOrElse {
            return Result.fail("E_FORMAT", "Not a valid .zip resource pack")
        }
        zip.use { archive ->
            val metaEntry = archive.entries().asSequence().firstOrNull { it.name == "pack.mcmeta" }
                ?: return Result.fail("E_FORMAT", "Not a resource pack: pack.mcmeta is missing")
            if (metaEntry.size > MAX_PACK_META_BYTES) {
                return Result.fail("E_FORMAT", "pack.mcmeta is too large")
            }
            val text = runCatching {
                archive.getInputStream(metaEntry).bufferedReader(Charsets.UTF_8).use { it.readText() }
            }.getOrElse { return Result.fail("E_FORMAT", "Could not read pack.mcmeta") }
            val root = runCatching { JsonParser.parseString(text) }.getOrNull()
                ?: return Result.fail("E_FORMAT", "pack.mcmeta is not valid JSON")
            val pack = root.takeIf { it.isJsonObject }?.asJsonObject
                ?.getAsJsonObject("pack")
                ?: return Result.fail("E_FORMAT", "pack.mcmeta has no pack object")
            val format = when {
                pack.has("pack_format") -> pack.get("pack_format").toString()
                pack.has("min_format") -> pack.get("min_format").toString()
                pack.has("max_format") -> pack.get("max_format").toString()
                else -> return Result.fail("E_FORMAT", "pack.mcmeta has no pack format")
            }
            return Result.ok(ResourcePack(format = format))
        }
    }

    /** Minimal top-level key = value reader for the mod manifest (stops at [section]). */
    internal fun parseTopLevelToml(text: String): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        for (raw in text.lineSequence()) {
            val line = raw.trim()
            if (line.isEmpty() || line.startsWith("#")) continue
            if (line.startsWith("[")) break
            val eq = line.indexOf('=')
            if (eq <= 0) continue
            val key = line.substring(0, eq).trim()
            val value = line.substring(eq + 1).trim()
                .removeCommentOutsideQuotes()
                .trim()
            if (key.isNotEmpty()) out[key] = unquote(value)
        }
        return out
    }

    private fun String.removeCommentOutsideQuotes(): String {
        var inString = false
        var escaped = false
        for (index in indices) {
            val ch = this[index]
            if (escaped) {
                escaped = false
                continue
            }
            if (ch == '\\' && inString) {
                escaped = true
                continue
            }
            if (ch == '"') inString = !inString
            if (ch == '#' && !inString) return substring(0, index)
        }
        return this
    }

    private fun unquote(value: String): String {
        val trimmed = value.trim()
        return if (trimmed.length >= 2 && trimmed.first() == '"' && trimmed.last() == '"') {
            trimmed.substring(1, trimmed.length - 1)
        } else {
            trimmed
        }
    }
}
