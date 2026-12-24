package dev.horizonlauncher.app.servers

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

data class HttpResponse(val code: Int, val body: String, val retryAfterSeconds: Int? = null)

fun interface HttpClient {
    fun get(url: String, headers: Map<String, String>): HttpResponse
}

class CatalogException(val code: String, message: String) : Exception(message)
class RateLimitException(message: String) : Exception(message)

class OkHttpHttpClient(
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(8, TimeUnit.SECONDS)
        .callTimeout(12, TimeUnit.SECONDS)
        .followRedirects(false)
        .build(),
) : HttpClient {
    override fun get(url: String, headers: Map<String, String>): HttpResponse {
        if (!ServerAddress.isHttpsUrl(url)) {
            throw CatalogException("E_NETWORK", "Catalog requests must use HTTPS")
        }
        val builder = Request.Builder().url(url).get()
            .header("Accept", "application/json")
            .header("User-Agent", USER_AGENT)
        for ((key, value) in headers) builder.header(key, value)
        client.newCall(builder.build()).execute().use { response ->
            val body = response.body?.string().orEmpty()
            if (body.length > MAX_RESPONSE_CHARS) {
                throw CatalogException("E_NETWORK", "Catalog response is too large")
            }
            val retryAfter = response.header("Retry-After")?.trim()?.toIntOrNull()
            return HttpResponse(response.code, body, retryAfter)
        }
    }

    companion object {
        const val USER_AGENT = "HorizonLauncher/0.1 (Android; Minecraft 26.3; server catalog)"
        const val MAX_RESPONSE_CHARS = 2 * 1024 * 1024
    }
}

class CatalogCache {
    private val pages = HashMap<Int, Entry>()

    data class Entry(val entries: List<ServerEntry>, val fetchedAt: Long)

    @Synchronized
    fun fresh(page: Int, now: Long, ttlMs: Long): List<ServerEntry>? {
        val entry = pages[page] ?: return null
        return entry.entries.takeIf { now - entry.fetchedAt <= ttlMs }
    }

    @Synchronized
    fun stale(page: Int): List<ServerEntry>? = pages[page]?.entries

    @Synchronized
    fun put(page: Int, entries: List<ServerEntry>, now: Long) {
        pages[page] = Entry(entries, now)
    }

    @Synchronized
    fun allStale(): List<ServerEntry> = pages.values.sortedBy { it.fetchedAt }.flatMap { it.entries }

    @Synchronized
    fun clear() = pages.clear()
}

/** Sliding-window limiter for Czech-Craft (~100/min published; we stay well below). */
class RateLimiter(
    private val clock: () -> Long,
    private val sleeper: (Long) -> Unit,
    private val minIntervalMs: Long = 800,
    private val maxPerMinute: Int = 60,
) {
    private val stamps = ArrayDeque<Long>()
    private var lastRequestAt: Long? = null

    @Synchronized
    fun acquire() {
        val now = clock()
        while (stamps.isNotEmpty() && now - stamps.first() >= 60_000L) stamps.removeFirst()
        if (stamps.size >= maxPerMinute) {
            throw RateLimitException("Catalog request limit reached, retry later")
        }
        val last = lastRequestAt
        if (last != null && now - last < minIntervalMs) {
            sleeper(minIntervalMs - (now - last))
        }
        val after = clock()
        stamps.addLast(after)
        lastRequestAt = after
    }
}

class CzechCraftClient(
    private val http: HttpClient,
    private val cache: CatalogCache = CatalogCache(),
    private val limiter: RateLimiter = RateLimiter({ System.currentTimeMillis() }, { Thread.sleep(it) }),
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val sleeper: (Long) -> Unit = { Thread.sleep(it) },
    private val baseUrl: String = BASE_URL,
    private val ttlMs: Long = DEFAULT_TTL_MS,
) {
    fun page(page: Int, ttlMs: Long = this.ttlMs): List<ServerEntry> {
        require(page >= 1)
        val now = clock()
        cache.fresh(page, now, ttlMs)?.let { return it }
        val url = if (baseUrl.contains('?')) "$baseUrl&page=$page" else "$baseUrl?page=$page"
        if (!ServerAddress.isHttpsUrl(url)) {
            throw CatalogException("E_NETWORK", "Catalog requests must use HTTPS")
        }
        var lastError: Exception? = null
        for (attempt in 0 until MAX_ATTEMPTS) {
            limiter.acquire()
            try {
                val response = http.get(url, mapOf("Accept" to "application/json"))
                when {
                    response.code == 200 -> {
                        val entries = CzechCraftParser.parse(response.body)
                        cache.put(page, entries, clock())
                        return entries
                    }
                    response.code == 429 -> {
                        lastError = RateLimitException("Catalog rate limit reached")
                        if (attempt + 1 >= MAX_ATTEMPTS) throw lastError
                        sleeper((response.retryAfterSeconds ?: 1).coerceIn(0, 2) * 1000L)
                    }
                    response.code in 500..599 -> {
                        lastError = CatalogException("E_NETWORK", "Catalog error ${response.code}")
                        if (attempt + 1 >= MAX_ATTEMPTS) throw lastError
                        sleeper(500L)
                    }
                    else -> throw CatalogException("E_NETWORK", "Catalog error ${response.code}")
                }
            } catch (error: RateLimitException) {
                throw error
            } catch (error: CatalogException) {
                throw error
            } catch (error: java.io.IOException) {
                lastError = CatalogException("E_NETWORK", "Catalog request failed")
                if (attempt + 1 >= MAX_ATTEMPTS) throw lastError
                sleeper(500L)
            }
        }
        throw lastError ?: CatalogException("E_NETWORK", "Catalog request failed")
    }

    fun pages(count: Int, ttlMs: Long = this.ttlMs): List<ServerEntry> {
        val out = ArrayList<ServerEntry>()
        for (page in 1..count.coerceIn(1, MAX_PAGES)) {
            out.addAll(page(page, ttlMs))
        }
        return CzechCraftParser.dedupe(out)
    }

    fun staleEntries(): List<ServerEntry> = CzechCraftParser.dedupe(cache.allStale())

    companion object {
        const val BASE_URL = "https://czech-craft.eu/api/server/"
        const val DEFAULT_TTL_MS = 10 * 60 * 1000L
        const val MAX_ATTEMPTS = 2
        const val MAX_PAGES = 4
    }
}

class ServersBackend(
    private val assetsLoader: () -> String? = { null },
    private val filesDir: File? = null,
    http: HttpClient = OkHttpHttpClient(),
    private val clock: () -> Long = { System.currentTimeMillis() },
    sleeper: (Long) -> Unit = { Thread.sleep(it) },
    private val ping: MinecraftPing = MinecraftPing(),
    private val lan: LanDiscovery = LanDiscovery(),
    private val versionProbe: (String) -> String? = { address ->
        runCatching { ping.ping(address, VERSION_PING_TIMEOUT_MS).version }.getOrNull()
    },
    private val remoteCatalogUrl: String = "",
    private val remoteFetcher: (String) -> String? = ::fetchRemoteCatalogSnapshot,
    private val autoSyncRemote: Boolean = true,
) {
    private val cache = CatalogCache()
    private val supportCache = HashMap<String, Pair<Boolean, Long>>()
    private val czech = CzechCraftClient(
        http = http,
        cache = cache,
        limiter = RateLimiter(clock, sleeper),
        clock = clock,
        sleeper = sleeper,
    )
    private val savedStore: SavedServersStore? = filesDir?.let { SavedServersStore(File(it, SavedServersStore.FILE_NAME)) }
    private val remoteSyncLock = Any()
    private val remoteSyncInFlight = AtomicBoolean(false)
    private val remoteSyncExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "horizon-catalog-sync").apply { isDaemon = true }
    }
    private data class LocalSnapshot(val key: String, val entries: List<ServerEntry>)
    @Volatile
    private var localSnapshot: LocalSnapshot? = null
    private val bundledCatalogHash by lazy { assetsLoader()?.hashCode() ?: 0 }

    /** Curated asset/override is authoritative; raw Czech-Craft is only a fallback when it is absent/empty. */
    fun search(query: String?, filters: List<String>): List<ServerEntry> {
        val q = ServerText.clean(query, 80)
        scheduleRemoteSyncIfDue()
        val local = localCatalog()
        if (local.isNotEmpty()) {
            return filterEntries(local, q, filters).take(MAX_CURATED_RESULTS)
        }
        val remote = runCatching { czech.pages(if (q.isEmpty()) 1 else SEARCH_PAGES) }
            .getOrElse { error ->
                val stale = filterEntries(czech.staleEntries(), q, filters)
                if (stale.isNotEmpty()) return filterSupported(stale).take(MAX_RESULTS)
                throw error
            }
        val remoteFiltered = filterEntries(remote, q, filters)
        return filterSupported(remoteFiltered).take(MAX_RESULTS)
    }

    fun discover(): List<ServerEntry> {
        scheduleRemoteSyncIfDue()
        val local = localCatalog()
        if (local.isNotEmpty()) {
            return local.take(MAX_CURATED_RESULTS)
        }
        return try {
            filterSupported(czech.pages(DISCOVER_PAGES)).take(MAX_RESULTS)
        } catch (error: Exception) {
            val stale = czech.staleEntries()
            if (stale.isNotEmpty()) filterSupported(stale).take(MAX_RESULTS) else throw error
        }
    }

    /**
     * Keeps only servers that explicitly (metadata) or after a status ping
     * support 26.3/26.4. Explicit old versions (26.1/26.2/1.21.x) are dropped
     * without a network call; unknown versions are pinged in parallel with a
     * short cache and unanswered/unsupported servers are dropped.
     */
    internal fun filterSupported(entries: List<ServerEntry>): List<ServerEntry> {
        if (entries.isEmpty()) return entries
        val now = clock()
        val keep = BooleanArray(entries.size)
        val unknown = ArrayList<Int>()
        for ((index, entry) in entries.withIndex()) {
            if (entry.kind == "WHITELIST" && entry.address.isEmpty()) {
                keep[index] = true
                continue
            }
            when (ServerVersions.metadataSupport(entry)) {
                true -> keep[index] = true
                false -> keep[index] = false
                null -> {
                    val cached = synchronized(supportCache) { supportCache[entry.address] }
                    if (cached != null && now - cached.second <= SUPPORT_CACHE_TTL_MS) {
                        keep[index] = cached.first
                    } else {
                        unknown.add(index)
                    }
                }
            }
        }
        if (unknown.isNotEmpty()) {
            val probes = unknown.map { index -> index to entries[index].address }
            val results = HashMap<Int, Boolean>()
            val executor = Executors.newFixedThreadPool(minOf(PROBE_PARALLELISM, probes.size)) { runnable ->
                Thread(runnable, "horizon-server-version").apply { isDaemon = true }
            }
            try {
                val futures = probes.map { (index, address) ->
                    index to executor.submit<Boolean> {
                        val version = runCatching { versionProbe(address) }.getOrNull()
                        ServerVersions.pingSupports(version)
                    }
                }
                for ((index, future) in futures) {
                    val supported = runCatching { future.get(PROBE_TIMEOUT_MS, TimeUnit.MILLISECONDS) }
                        .getOrDefault(false)
                    results[index] = supported
                    keep[index] = supported
                }
            } finally {
                executor.shutdownNow()
            }
            synchronized(supportCache) {
                for ((index, supported) in results) {
                    supportCache[entries[index].address] = supported to now
                }
            }
        }
        return entries.filterIndexed { index, _ -> keep[index] }
    }

    fun ping(address: String): ServerEntry = ping.ping(address)

    fun lan(timeoutMs: Int?): List<ServerEntry> {
        val timeout = (timeoutMs ?: LanDiscovery.DEFAULT_TIMEOUT_MS).coerceIn(100, 4000)
        return lan.scan(timeout)
    }

    fun savedList(): List<SavedServersStore.SavedServer> = requireStore().list()

    fun savedReplace(servers: List<JsonObject>): List<SavedServersStore.SavedServer> =
        requireStore().replace(servers)

    fun savedAdd(name: String?, address: String?): SavedServersStore.SavedServer =
        requireStore().add(name, address)

    fun savedRemove(address: String?, id: String?): Boolean = requireStore().remove(address, id)

    private fun requireStore(): SavedServersStore =
        savedStore ?: throw IllegalStateException("E_UNSUPPORTED")

    private fun localCatalog(): List<ServerEntry> {
        val dir = filesDir
        val privateFile = dir?.let { File(it, LOCAL_FILE_NAME) }
        val remoteFile = dir?.let { File(it, REMOTE_FILE_NAME) }
        val now = clock()
        val privateUsable = privateFile != null && privateFile.isFile &&
            privateFile.length() <= SavedServersStore.MAX_FILE_BYTES
        val remoteFresh = !privateUsable && remoteFile != null && remoteFile.isFile &&
            remoteFile.length() <= MAX_REMOTE_BYTES &&
            now - remoteFile.lastModified() <= REMOTE_SYNC_TTL_MS &&
            remoteFile.lastModified() <= now + 60_000L
        val key = buildString {
            append(privateUsable).append(':').append(privateFile?.length()).append(':')
                .append(privateFile?.lastModified()).append('|')
            append(remoteFresh).append(':').append(remoteFile?.length()).append(':')
                .append(remoteFile?.lastModified()).append('|')
            append(if (!privateUsable && !remoteFresh) bundledCatalogHash else 0)
        }
        localSnapshot?.takeIf { it.key == key }?.let { return it.entries }
        val text = when {
            privateUsable -> runCatching { privateFile!!.readText(Charsets.UTF_8) }.getOrNull()
            remoteFresh -> runCatching { remoteFile!!.readText(Charsets.UTF_8) }.getOrNull()
            else -> runCatching { assetsLoader() }.getOrNull()
        } ?: return emptyList()
        val entries = runCatching { LocalCatalogParser.parse(text) }.getOrDefault(emptyList())
        localSnapshot = LocalSnapshot(key, entries)
        return entries
    }

    /**
     * Background refresh of the optional HTTPS curated snapshot (once per 6h,
     * silent on failure). Empty/non-HTTPS URL is a no-op; UI is never blocked.
     */
    internal fun syncRemoteCatalogIfDue(now: Long = clock()): Boolean {
        val url = remoteCatalogUrl.trim()
        if (url.isEmpty() || !ServerAddress.isHttpsUrl(url)) return false
        val dir = filesDir ?: return false
        val target = File(dir, REMOTE_FILE_NAME)
        if (target.isFile && target.length() <= MAX_REMOTE_BYTES &&
            now - target.lastModified() in 0..REMOTE_SYNC_TTL_MS
        ) {
            return false
        }
        val text = runCatching { remoteFetcher(url) }.getOrNull() ?: return false
        if (text.isBlank() || text.toByteArray(Charsets.UTF_8).size > MAX_REMOTE_BYTES) return false
        val parsed = runCatching { LocalCatalogParser.parse(text) }.getOrNull() ?: return false
        val filtered = parsed.filter { entry ->
            if (entry.kind == "WHITELIST") {
                entry.discordInvite.isNotEmpty() || entry.applyUrl.isNotEmpty() || entry.address.isNotEmpty()
            } else {
                ServerVersions.metadataSupport(entry) == true && entry.address.isNotEmpty()
            }
        }.take(MAX_REMOTE_SERVERS)
        if (filtered.isEmpty()) return false
        val serialized = JsonObject().apply {
            addProperty("v", 1)
            add("servers", JsonArray().apply {
                for (entry in filtered) add(JsonObject().apply {
                    addProperty("slug", entry.id)
                    addProperty("name", entry.name)
                    addProperty("address", entry.address)
                    addProperty("kind", entry.kind)
                    addProperty("discordInvite", entry.discordInvite)
                    addProperty("applyUrl", entry.applyUrl)
                    entry.members?.let { addProperty("members", it) }
                    add("genres", JsonArray().apply { entry.genres.forEach { add(it) } })
                    addProperty("version", entry.version)
                    addProperty("source", entry.source)
                    entry.attribution?.let { addProperty("attribution", it) }
                    addProperty("online", entry.online)
                })
            })
        }.toString().toByteArray(Charsets.UTF_8)
        if (serialized.size > MAX_REMOTE_BYTES) return false
        return synchronized(remoteSyncLock) {
            runCatching {
                if (!dir.isDirectory && !dir.mkdirs()) return@synchronized false
                val temp = File(dir, "$REMOTE_FILE_NAME.tmp")
                temp.writeBytes(serialized)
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
                target.setLastModified(now)
                localSnapshot = null
                true
            }.getOrDefault(false)
        }
    }

    private fun scheduleRemoteSyncIfDue() {
        if (!autoSyncRemote) return
        val url = remoteCatalogUrl.trim()
        if (url.isEmpty() || !ServerAddress.isHttpsUrl(url)) return
        val dir = filesDir ?: return
        val target = File(dir, REMOTE_FILE_NAME)
        val now = clock()
        val due = !target.isFile || target.length() > MAX_REMOTE_BYTES ||
            now - target.lastModified() >= REMOTE_SYNC_TTL_MS || target.lastModified() > now + 60_000L
        if (!due) return
        if (!remoteSyncInFlight.compareAndSet(false, true)) return
        val queued = runCatching {
            remoteSyncExecutor.execute {
                try {
                    syncRemoteCatalogIfDue(clock())
                } finally {
                    remoteSyncInFlight.set(false)
                }
            }
            true
        }.getOrDefault(false)
        if (!queued) remoteSyncInFlight.set(false)
    }

    private fun filterEntries(entries: List<ServerEntry>, query: String, filters: List<String>): List<ServerEntry> {
        val needle = query.lowercase()
        val wanted = filters.map { it.trim().uppercase() }.filter { it.isNotEmpty() && it != "ALL" }
        return entries.filter { entry ->
            val matchesQuery = needle.isEmpty() ||
                entry.name.lowercase().contains(needle) ||
                entry.motd.lowercase().contains(needle) ||
                entry.address.contains(needle) ||
                entry.version.lowercase().contains(needle) ||
                entry.tags.any { it.lowercase().contains(needle) } ||
                entry.genres.any { it.lowercase().contains(needle) } ||
                entry.kind.equals(needle, ignoreCase = true)
            if (!matchesQuery) return@filter false
            wanted.all { filter ->
                val minorTokens = ServerVersions.tokens(
                    listOfNotNull(
                        entry.version,
                        entry.name,
                        entry.tags.joinToString(" "),
                        entry.supportedVersions.joinToString(" "),
                    ).joinToString(" "),
                )
                when (filter) {
                    "26.3" -> minorTokens.any { it == "26.3" }
                    "26.4" -> minorTokens.any { it == "26.4" }
                    "ONLINE" -> entry.online
                    "WHITELIST" -> entry.kind == "WHITELIST"
                    else -> true
                }
            }
        }
    }

    companion object {
        const val SEARCH_PAGES = 2
        const val DISCOVER_PAGES = 2
        const val MAX_RESULTS = 60
        const val MAX_CURATED_RESULTS = 2000
        const val LOCAL_FILE_NAME = "servers-catalog.json"
        const val REMOTE_FILE_NAME = "curated-remote.json"
        const val REMOTE_SYNC_TTL_MS = 6L * 60 * 60 * 1000
        const val MAX_REMOTE_BYTES = 5 * 1024 * 1024
        const val MAX_REMOTE_SERVERS = 2000
        const val SUPPORT_CACHE_TTL_MS = 10 * 60 * 1000L
        const val VERSION_PING_TIMEOUT_MS = 1500
        const val PROBE_TIMEOUT_MS = 2500L
        const val PROBE_PARALLELISM = 6
    }
}

private fun fetchRemoteCatalogSnapshot(url: String): String? {
    if (!ServerAddress.isHttpsUrl(url)) return null
    return runCatching {
        val client = OkHttpClient.Builder()
            .connectTimeout(6, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .callTimeout(12, TimeUnit.SECONDS)
            .followRedirects(false)
            .build()
        client.newCall(
            Request.Builder().url(url).get()
                .header("Accept", "application/json")
                .header("User-Agent", OkHttpHttpClient.USER_AGENT)
                .build(),
        ).execute().use { response ->
            if (!response.isSuccessful) return@use null
            val body = response.body
            if (body.contentLength() > ServersBackend.MAX_REMOTE_BYTES) return@use null
            val text = body.string()
            if (text.length > ServersBackend.MAX_REMOTE_BYTES ||
                text.toByteArray(Charsets.UTF_8).size > ServersBackend.MAX_REMOTE_BYTES
            ) {
                return@use null
            }
            text.takeIf { it.isNotBlank() }
        }
    }.getOrNull()
}
