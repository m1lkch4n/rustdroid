package dev.horizonlauncher.app.bridge

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.io.File
import java.io.FileOutputStream
import java.net.URLEncoder
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request

class CatalogException(val code: String, message: String) : Exception(message)

/**
 * Search and checked installs from Horizon's own mod registry and Modrinth:
 *  - mods: Horizon index.json (content `.hmod` installable; native mods are
 *    listed honestly as not installable because this build has no compiler).
 *  - resource packs: Horizon registry + Modrinth (26.3, `.zip` with pack.mcmeta).
 *
 * Downloads only from allow-listed release/CDN hosts, hashed while streaming
 * (SHA-256 for Horizon, SHA-512 for Modrinth), size-checked and validated by
 * [ArchiveValidator] before [InstanceStore] receives the stream.
 */
class ModCatalog(
    filesDir: File,
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .callTimeout(120, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build(),
    private val clock: () -> Long = { System.currentTimeMillis() },
) {
    private val cacheDir = File(filesDir, "mod-browser")
    private val indexCache = File(cacheDir, "horizon-index.json")
    private val downloadsDir = File(cacheDir, "downloads")
    private val lock = Any()
    private var memoryIndex: String? = null
    private var memoryIndexAt = 0L

    fun search(query: String?, rawKind: String?): List<Map<String, Any?>> {
        val q = query.orEmpty().trim().take(64)
        val kind = when (rawKind) {
            "resourcepack", "pack", "packs" -> "resourcepack"
            else -> "mod"
        }
        if (kind == "mod") {
            val index = horizonIndex()
            return searchHorizon(index, q, kind).map { it.toMap() }
        }
        val failures = ArrayList<String>()
        var horizon = emptyList<CatalogEntry>()
        var modrinth = emptyList<CatalogEntry>()
        try {
            horizon = searchHorizon(horizonIndex(), q, kind)
        } catch (error: Exception) {
            failures += (error.message ?: "Horizon registry unavailable")
        }
        try {
            modrinth = searchModrinth(fetchText(modrinthSearchUrl(q), 4 * 1024 * 1024), q)
        } catch (error: Exception) {
            failures += (error.message ?: "Modrinth unavailable")
        }
        if (horizon.isEmpty() && modrinth.isEmpty() && failures.size == 2) {
            throw CatalogException("E_NETWORK", failures.joinToString("; "))
        }
        return (horizon + modrinth).sortedWith(
            compareByDescending<CatalogEntry> { it.source == "HORIZON" }
                .thenByDescending { it.downloads }
                .thenBy { it.name.lowercase() },
        ).map { it.toMap() }
    }

    internal fun install(
        store: InstanceStore,
        instanceId: String,
        kind: String,
        source: String,
        projectId: String,
        version: String?,
    ): BridgeResult {
        if (!store.exists(instanceId)) {
            return BridgeResult.error("E_NOT_FOUND", "Instance not found")
        }
        val spec = when (source.uppercase()) {
            "HORIZON" -> resolveHorizonInstall(
                horizonIndex(),
                projectId,
                kind,
                version,
            )
            "MODRINTH" -> {
                if (kind != InstanceStore.KIND_PACK) {
                    throw CatalogException(
                        "E_UNSUPPORTED",
                        "Modrinth Java mods are not supported; use Horizon content mods",
                    )
                }
                val encoded = URLEncoder.encode(projectId, "UTF-8")
                val url = "$MODRINTH_API/project/$encoded/version?game_versions=%5B%22$GAME%22%5D&loaders=%5B%22minecraft%22%5D"
                resolveModrinthVersion(fetchText(url, 4 * 1024 * 1024), projectId)
            }
            else -> throw CatalogException("E_INVALID_ARGUMENT", "Unknown catalog source")
        }
        val maxBytes = if (kind == InstanceStore.KIND_MOD) {
            InstanceStore.MAX_MOD_BYTES
        } else {
            InstanceStore.MAX_PACK_BYTES
        }
        if (spec.size <= 0L || spec.size > maxBytes) {
            throw CatalogException("E_INVALID_ARGUMENT", "File exceeds the size limit")
        }
        val temp = downloadChecked(spec, maxBytes)
        try {
            val validation = if (kind == InstanceStore.KIND_MOD) {
                ArchiveValidator.validateContentMod(temp)
            } else {
                ArchiveValidator.validateResourcePack(temp)
            }
            if (!validation.ok) {
                return BridgeResult.error(
                    validation.code.ifBlank { "E_FORMAT" },
                    validation.message.ifBlank { "Archive failed validation" },
                )
            }
            return if (kind == InstanceStore.KIND_MOD) {
                store.addMod(instanceId, spec.fileName, spec.size) { temp.inputStream() }
            } else {
                store.addPack(instanceId, spec.fileName, spec.size) { temp.inputStream() }
            }
        } finally {
            temp.delete()
        }
    }

    private fun horizonIndex(): String {
        synchronized(lock) {
            val now = clock()
            memoryIndex?.let { if (now - memoryIndexAt in 0..INDEX_TTL_MS) return it }
            val fetched = runCatching { fetchText(HORIZON_INDEX_URL, MAX_INDEX_BYTES) }
                .getOrNull()
            if (fetched != null) {
                memoryIndex = fetched
                memoryIndexAt = now
                runCatching {
                    cacheDir.mkdirs()
                    val tmp = File(cacheDir, ".index-${now}.tmp")
                    tmp.writeText(fetched, Charsets.UTF_8)
                    Files.move(
                        tmp.toPath(),
                        indexCache.toPath(),
                        StandardCopyOption.REPLACE_EXISTING,
                        StandardCopyOption.ATOMIC_MOVE,
                    )
                }
                return fetched
            }
            val cached = if (indexCache.isFile) {
                runCatching { indexCache.readText(Charsets.UTF_8) }.getOrNull()
            } else {
                null
            }
            if (cached != null) {
                memoryIndex = cached
                memoryIndexAt = now - INDEX_TTL_MS / 2
                return cached
            }
            throw CatalogException("E_NETWORK", "Horizon mod registry is unreachable")
        }
    }

    private fun fetchText(url: String, maxBytes: Int): String {
        if (!allowedRequestUrl(url)) {
            throw CatalogException("E_INVALID_ARGUMENT", "Host is not allowed")
        }
        val request = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .header("User-Agent", USER_AGENT)
            .get()
            .build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                throw CatalogException("E_NETWORK", "Catalog answered ${response.code}")
            }
            val bytes = response.body.byteStream().use { input ->
                val out = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(32 * 1024)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    if (out.size() + read > maxBytes) {
                        throw CatalogException("E_NETWORK", "Catalog response is too large")
                    }
                    out.write(buffer, 0, read)
                }
                out.toByteArray()
            }
            return bytes.toString(Charsets.UTF_8)
        }
    }

    private fun downloadChecked(spec: InstallSpec, maxBytes: Long): File {
        if (!allowedDownloadUrl(spec.url, spec.source)) {
            throw CatalogException("E_INVALID_ARGUMENT", "Download host is not allowed")
        }
        downloadsDir.mkdirs()
        val temp = File(downloadsDir, ".${System.nanoTime()}.part")
        val digest = MessageDigest.getInstance(if (spec.sha512 != null) "SHA-512" else "SHA-256")
        var written = 0L
        try {
            val request = Request.Builder()
                .url(spec.url)
                .header("User-Agent", USER_AGENT)
                .get()
                .build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    throw CatalogException("E_NETWORK", "Download answered ${response.code}")
                }
                val finalUrl = response.request.url.toString()
                if (!allowedRedirectUrl(finalUrl, spec.source)) {
                    throw CatalogException("E_INVALID_ARGUMENT", "Download redirected off the allowed hosts")
                }
                val body = response.body
                val declared = body.contentLength()
                if (declared > maxBytes) {
                    throw CatalogException("E_INVALID_ARGUMENT", "File exceeds the size limit")
                }
                body.byteStream().use { input ->
                    FileOutputStream(temp).use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            written += read
                            if (written > maxBytes) {
                                throw CatalogException("E_INVALID_ARGUMENT", "File exceeds the size limit")
                            }
                            digest.update(buffer, 0, read)
                            output.write(buffer, 0, read)
                        }
                    }
                }
            }
            if (written != spec.size) {
                throw CatalogException("E_VERIFY", "Downloaded size does not match the catalog")
            }
            val hex = digest.digest().joinToString("") { "%02x".format(it) }
            val expected = spec.sha512 ?: spec.sha256
            if (expected == null || !hex.equals(expected, ignoreCase = true)) {
                throw CatalogException("E_VERIFY", "Downloaded checksum does not match the catalog")
            }
            return temp
        } catch (error: Exception) {
            temp.delete()
            throw error
        }
    }

    private fun CatalogEntry.toMap(): Map<String, Any?> = linkedMapOf(
        "id" to id,
        "name" to name,
        "summary" to summary,
        "version" to version,
        "kind" to kind,
        "source" to source,
        "downloads" to downloads,
        "authors" to authors,
        "installable" to installable,
        "reason" to reason,
        "fileName" to fileName,
    )

    data class CatalogEntry(
        val id: String,
        val name: String,
        val summary: String,
        val version: String,
        val kind: String,
        val source: String,
        val downloads: Long,
        val authors: String,
        val installable: Boolean,
        val reason: String,
        val fileName: String,
    )

    data class InstallSpec(
        val source: String,
        val projectId: String,
        val version: String,
        val fileName: String,
        val url: String,
        val size: Long,
        val sha256: String?,
        val sha512: String?,
    )

    companion object {
        const val HORIZON_INDEX_URL = "https://horizon-rust.github.io/horizon-mods/index.json"
        const val MODRINTH_API = "https://api.modrinth.com/v2"
        const val GAME = "26.3"
        const val USER_AGENT = "RUSTDROID/1.0 (Android; mod catalog)"
        private const val MAX_INDEX_BYTES = 16 * 1024 * 1024
        private const val INDEX_TTL_MS = 10 * 60 * 1000L
        private const val HORIZON_FILE_PREFIX =
            "https://github.com/horizon-rust/horizon-mods/releases/download/"
        private const val MODRINTH_FILE_PREFIX = "https://cdn.modrinth.com/data/"

        fun modrinthSearchUrl(query: String): String {
            val encoded = URLEncoder.encode(query, "UTF-8")
            val facets = "[%5B%22project_type%3Aresourcepack%22%5D%2C%5B%22versions%3A$GAME%22%5D]"
            return "$MODRINTH_API/search?query=$encoded&facets=$facets&limit=20&index=relevance"
        }

        fun allowedRequestUrl(url: String): Boolean =
            url == HORIZON_INDEX_URL ||
                url.startsWith("$MODRINTH_API/search?") ||
                url.startsWith("$MODRINTH_API/project/")

        fun allowedDownloadUrl(url: String, source: String): Boolean = when (source.uppercase()) {
            "HORIZON" -> url.startsWith(HORIZON_FILE_PREFIX)
            "MODRINTH" -> url.startsWith(MODRINTH_FILE_PREFIX)
            else -> false
        }

        /** GitHub release assets redirect to its asset CDN; Modrinth serves directly. */
        fun allowedRedirectUrl(url: String, source: String): Boolean = when (source.uppercase()) {
            "HORIZON" -> allowedDownloadUrl(url, source) ||
                url.startsWith("https://release-assets.githubusercontent.com/") ||
                url.startsWith("https://objects.githubusercontent.com/")
            "MODRINTH" -> url.startsWith(MODRINTH_FILE_PREFIX)
            else -> false
        }

        fun supportedGame(game: String): Boolean =
            game == GAME || game.startsWith("26.4")

        fun safeProjectFile(projectId: String, extension: String): String {
            val base = projectId.lowercase()
                .replace(Regex("[^a-z0-9._-]+"), "-")
                .trim('-', '.')
                .take(72)
                .ifEmpty { "content" }
            return "$base.$extension"
        }

        private fun lower(value: String?) = value.orEmpty().lowercase()

        fun searchHorizon(indexJson: String, query: String, kind: String): List<CatalogEntry> {
            val root = runCatching { JsonParser.parseString(indexJson).asJsonObject }.getOrNull()
                ?: throw CatalogException("E_NETWORK", "Malformed Horizon registry index")
            val revokedIds = HashSet<String>()
            val revokedHashes = HashSet<String>()
            root.getAsJsonArray("revoked")?.forEach { element ->
                val obj = element.takeIf { it.isJsonObject }?.asJsonObject ?: return@forEach
                obj.get("id")?.takeIf { it.isJsonPrimitive }?.asString?.let { revokedIds += it }
                obj.get("sha256")?.takeIf { it.isJsonPrimitive }?.asString?.let {
                    revokedHashes += it.lowercase()
                }
            }
            val projects = root.getAsJsonArray("projects") ?: JsonArray()
            val tokens = query.trim().lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
            val out = ArrayList<CatalogEntry>()
            for (element in projects) {
                val project = element.takeIf { it.isJsonObject }?.asJsonObject ?: continue
                val id = project.string("id") ?: continue
                if (id in revokedIds) continue
                val projectKind = project.string("kind") ?: continue
                val wanted = when (kind) {
                    "resourcepack" -> projectKind == "resourcepack"
                    else -> projectKind == "mod" || projectKind == "native-mod"
                }
                if (!wanted) continue
                val name = project.string("name") ?: id
                val summary = project.string("summary").orEmpty()
                val tags = project.getAsJsonArray("tags")?.mapNotNull { it.takeIf(JsonElement::isJsonPrimitive)?.asString } ?: emptyList()
                val categories = project.getAsJsonArray("categories")?.mapNotNull { it.takeIf(JsonElement::isJsonPrimitive)?.asString } ?: emptyList()
                val haystack = listOf(id, name, summary, project.string("description").orEmpty()) +
                    tags + categories
                if (tokens.any { token -> haystack.none { it.lowercase().contains(token) } }) continue
                val versions = project.getAsJsonArray("versions") ?: JsonArray()
                var chosen: JsonObject? = null
                for (vElement in versions) {
                    val v = vElement.takeIf { it.isJsonObject }?.asJsonObject ?: continue
                    val game = v.string("game").orEmpty()
                    if (!supportedGame(game)) continue
                    val file = v.getAsJsonObject("file") ?: continue
                    val url = file.string("url").orEmpty()
                    val hash = file.string("sha256").orEmpty().lowercase()
                    val fileName = file.string("name").orEmpty()
                    if (!allowedDownloadUrl(url, "HORIZON")) continue
                    if (hash in revokedHashes || fileName.isEmpty()) continue
                    val caps = v.getAsJsonArray("capabilities")?.mapNotNull {
                        it.takeIf(JsonElement::isJsonPrimitive)?.asString
                    } ?: emptyList()
                    if (projectKind == "mod" && (projectKind == "mod" && caps.any { it != "registries" })) continue
                    if (projectKind == "mod" && !fileName.lowercase().endsWith(".hmod")) continue
                    if (projectKind == "resourcepack" && !fileName.lowercase().endsWith(".zip")) continue
                    if (projectKind == "native-mod" && !(fileName.lowercase().endsWith(".hnmod") || fileName.lowercase().endsWith(".hmod"))) continue
                    chosen = v
                    break
                }
                if (chosen == null) continue
                val authors = project.getAsJsonArray("authors")?.joinToString(", ") {
                    it.takeIf(JsonElement::isJsonPrimitive)?.asString.orEmpty()
                }.orEmpty()
                val installable = projectKind == "mod" || projectKind == "resourcepack"
                val reason = when {
                    projectKind == "native-mod" -> "NATIVE // NEEDS COMPILE SERVICE"
                    else -> ""
                }
                val extension = if (projectKind == "resourcepack") "zip" else "hmod"
                out += CatalogEntry(
                    id = id,
                    name = name,
                    summary = summary.take(160),
                    version = chosen.string("version").orEmpty(),
                    kind = projectKind,
                    source = "HORIZON",
                    downloads = project.long("downloads") ?: 0L,
                    authors = authors.take(64),
                    installable = installable,
                    reason = reason,
                    fileName = safeProjectFile(id, extension),
                )
            }
            return out.sortedWith(
                compareByDescending<CatalogEntry> { it.installable }
                    .thenByDescending { it.downloads }
                    .thenBy { it.name.lowercase() },
            )
        }

        fun resolveHorizonInstall(
            indexJson: String,
            projectId: String,
            kind: String,
            version: String?,
        ): InstallSpec {
            val root = runCatching { JsonParser.parseString(indexJson).asJsonObject }.getOrNull()
                ?: throw CatalogException("E_NETWORK", "Malformed Horizon registry index")
            val revokedIds = HashSet<String>()
            val revokedHashes = HashSet<String>()
            root.getAsJsonArray("revoked")?.forEach { element ->
                val obj = element.takeIf { it.isJsonObject }?.asJsonObject ?: return@forEach
                obj.get("id")?.takeIf { it.isJsonPrimitive }?.asString?.let { revokedIds += it }
                obj.get("sha256")?.takeIf { it.isJsonPrimitive }?.asString?.let {
                    revokedHashes += it.lowercase()
                }
            }
            if (projectId in revokedIds) {
                throw CatalogException("E_VERIFY", "This project was taken down from the registry")
            }
            val project = root.getAsJsonArray("projects")?.firstOrNull {
                it.takeIf { it.isJsonObject }?.asJsonObject?.string("id") == projectId
            }?.asJsonObject ?: throw CatalogException("E_NOT_FOUND", "Project is no longer in the registry")
            val projectKind = project.string("kind").orEmpty()
            if (projectKind == "native-mod") {
                throw CatalogException("E_UNSUPPORTED", "Native mods need a compile service")
            }
            val expectedKind = if (kind == InstanceStore.KIND_PACK) "resourcepack" else "mod"
            if (projectKind != expectedKind) {
                throw CatalogException("E_INVALID_ARGUMENT", "Project kind does not match")
            }
            val versions = project.getAsJsonArray("versions") ?: JsonArray()
            val chosen = versions.mapNotNull { it.takeIf(JsonElement::isJsonObject)?.asJsonObject }
                .firstOrNull { v ->
                    val game = v.string("game").orEmpty()
                    val wanted = version.isNullOrBlank() || v.string("version") == version
                    if (!wanted || !supportedGame(game)) return@firstOrNull false
                    val file = v.getAsJsonObject("file") ?: return@firstOrNull false
                    val url = file.string("url").orEmpty()
                    val hash = file.string("sha256").orEmpty().lowercase()
                    val fileName = file.string("name").orEmpty().lowercase()
                    allowedDownloadUrl(url, "HORIZON") &&
                        hash !in revokedHashes &&
                        (expectedKind != "mod" || fileName.endsWith(".hmod")) &&
                        (expectedKind != "resourcepack" || fileName.endsWith(".zip"))
                } ?: throw CatalogException("E_NOT_FOUND", "No compatible version for Minecraft 26.3/26.4")
            val file = chosen.getAsJsonObject("file")
            val size = file.long("size") ?: 0L
            val sha = file.string("sha256").orEmpty()
            if (sha.length != 64) throw CatalogException("E_VERIFY", "Registry entry has no SHA-256")
            val extension = if (expectedKind == "resourcepack") "zip" else "hmod"
            return InstallSpec(
                source = "HORIZON",
                projectId = projectId,
                version = chosen.string("version").orEmpty(),
                fileName = safeProjectFile(projectId, extension),
                url = file.string("url").orEmpty(),
                size = size,
                sha256 = sha,
                sha512 = null,
            )
        }

        fun searchModrinth(searchJson: String, query: String): List<CatalogEntry> {
            val root = runCatching { JsonParser.parseString(searchJson).asJsonObject }.getOrNull()
                ?: throw CatalogException("E_NETWORK", "Malformed Modrinth response")
            val hits = root.getAsJsonArray("hits") ?: return emptyList()
            return hits.mapNotNull { element ->
                val hit = element.takeIf { it.isJsonObject }?.asJsonObject ?: return@mapNotNull null
                val id = hit.string("project_id") ?: return@mapNotNull null
                val slug = hit.string("slug") ?: id
                val title = hit.string("title") ?: slug
                CatalogEntry(
                    id = id,
                    name = title,
                    summary = hit.string("description").orEmpty().take(160),
                    version = "",
                    kind = "resourcepack",
                    source = "MODRINTH",
                    downloads = hit.long("downloads") ?: 0L,
                    authors = hit.string("author").orEmpty().take(64),
                    installable = true,
                    reason = "",
                    fileName = safeProjectFile(id, "zip"),
                )
            }
        }

        fun resolveModrinthVersion(versionsJson: String, projectId: String): InstallSpec {
            val array = runCatching { JsonParser.parseString(versionsJson).asJsonArray }.getOrNull()
                ?: throw CatalogException("E_NETWORK", "Malformed Modrinth versions response")
            for (element in array) {
                val version = element.takeIf { it.isJsonObject }?.asJsonObject ?: continue
                val games = version.getAsJsonArray("game_versions")?.mapNotNull {
                    it.takeIf(JsonElement::isJsonPrimitive)?.asString
                } ?: emptyList()
                if (GAME !in games) continue
                val files = version.getAsJsonArray("files") ?: continue
                val file = files.firstOrNull { it.isJsonObject }?.asJsonObject ?: continue
                val url = file.string("url").orEmpty()
                if (!allowedDownloadUrl(url, "MODRINTH")) continue
                val size = file.long("size") ?: 0L
                val hashes = file.getAsJsonObject("hashes")
                val sha512 = hashes?.string("sha512").orEmpty().lowercase()
                val sha1 = hashes?.string("sha1").orEmpty().lowercase()
                if (sha512.length != 128) continue
                if (sha1.isNotEmpty() && sha1.length != 40) continue
                val name = file.string("filename").orEmpty()
                if (!name.lowercase().endsWith(".zip")) continue
                return InstallSpec(
                    source = "MODRINTH",
                    projectId = projectId,
                    version = version.string("version_number").orEmpty(),
                    fileName = safeProjectFile(projectId, "zip"),
                    url = url,
                    size = size,
                    sha256 = null,
                    sha512 = sha512,
                )
            }
            throw CatalogException("E_NOT_FOUND", "No resource pack for Minecraft $GAME")
        }

        private fun JsonObject.string(name: String): String? =
            get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

        private fun JsonObject.long(name: String): Long? =
            get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }?.asLong
    }
}
