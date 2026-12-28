package dev.horizonlauncher.app.bridge

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.nio.charset.StandardCharsets
import java.nio.file.FileVisitResult
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.SimpleFileVisitor
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.BasicFileAttributes
import java.util.Locale

/** One file returned by the Android SAF picker (already resolved metadata). */
class PickedInstanceFile(
    val name: String?,
    val size: Long,
    val open: () -> InputStream?,
)

/**
 * Isolated per-instance profiles. The game directory of instance `<id>` is the
 * same app-private `files/profiles/<id>` directory the engine already uses,
 * so the default profile keeps its data; mod metadata lives beside it under
 * `files/instances/<id>/`.
 *
 * Layout:
 *   files/instances/registry.json         registry + activeId
 *   files/instances/<id>/meta.json        resource-pack order
 *   files/profiles/<id>/options.txt       QUICK / MAX profile keys (merged)
 *   files/profiles/<id>/horizon-mods/     enabled content mods (*.hmod)
 *   files/profiles/<id>/horizon-mods.txt  mod.<id>:true/false switches
 *   files/profiles/<id>/horizon-mods-disabled/
 *   files/profiles/<id>/mods-disabled/    toggled-off mods
 *   files/profiles/<id>/resourcepacks/    enabled packs (*.zip)
 *   files/profiles/<id>/resourcepacks-disabled/
 */
internal class InstanceStore(
    filesDir: File,
    private val legacyInstances: JsonElement? = null,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private val root: File = filesDir.canonicalFile
    private val instancesRoot: File = File(root, INSTANCES_DIR)
    private val profilesRoot: File = File(root, PROFILES_DIR)

    private data class Record(
        var id: String,
        var name: String,
        var mode: String,
        var status: String,
        var createdAt: Long,
        var updatedAt: Long,
    )

    private val records = mutableListOf<Record>()
    private var activeId: String = DEFAULT_ID

    init {
        synchronized(this) {
            ensureDirectories()
            loadRegistry()
        }
    }

    // ------------------------------------------------------------ public API

    @Synchronized
    fun activeId(): String = activeId

    @Synchronized
    fun exists(instanceId: String): Boolean =
        isValidId(instanceId) && records.any { it.id == instanceId }

    @Synchronized
    fun listData(): Map<String, Any?> = mapOf(
        "activeId" to activeId,
        "instances" to records.map(::summaryData),
    )

    @Synchronized
    fun get(instanceId: String?): BridgeResult {
        val record = find(instanceId) ?: return notFound()
        return runCatching { BridgeResult.success(detailData(record)) }
            .getOrElse { storageError(it) }
    }

    @Synchronized
    fun create(rawName: String?, rawMode: String?): BridgeResult {
        if (records.size >= MAX_INSTANCES) {
            return BridgeResult.error("E_LIMIT", "Too many instances")
        }
        val name = validateName(rawName, null) ?: return nameError(rawName)
        val mode = parseMode(rawMode ?: MODE_MAX) ?: return modeError()
        val id = generateId(name)
        val now = clock()
        val record = Record(id, name, mode, STATUS_NEEDS_BUILD, now, now)
        return runCatching {
            val gameDir = ensureInstanceLayout(id)
            applyProfileOptions(gameDir, mode)
            ensureInstanceMeta(id)
            records += record
            saveRegistry()
            BridgeResult.success(detailData(record))
        }.getOrElse { error ->
            records.removeAll { it.id == id }
            storageError(error)
        }
    }

    @Synchronized
    fun update(instanceId: String?, rawName: String?, rawMode: String?): BridgeResult {
        val record = find(instanceId) ?: return notFound()
        if (rawName == null && rawMode == null) {
            return BridgeResult.error("E_INVALID_ARGUMENT", "Nothing to update")
        }
        var newName: String? = null
        if (rawName != null) {
            newName = validateName(rawName, record.id) ?: return nameError(rawName)
        }
        val newMode = rawMode?.let { parseMode(it) ?: return modeError() }
        return runCatching {
            val gameDir = ensureInstanceLayout(record.id)
            if (newName != null) record.name = newName
            if (newMode != null && newMode != record.mode) {
                record.mode = newMode
                applyProfileOptions(gameDir, newMode)
                record.status = STATUS_NEEDS_BUILD
            }
            record.updatedAt = clock()
            saveRegistry()
            BridgeResult.success(detailData(record))
        }.getOrElse { storageError(it) }
    }

    /** Validate/apply the profile (options + layout) and mark the build READY. */
    @Synchronized
    fun build(instanceId: String?): BridgeResult {
        val record = find(instanceId) ?: return notFound()
        return runCatching {
            val gameDir = ensureInstanceLayout(record.id)
            applyProfileOptions(gameDir, record.mode)
            ensureInstanceMeta(record.id)
            // Touch scans to verify the mod/pack directories are readable.
            modsData(record.id)
            packsData(record.id)
            record.status = STATUS_READY
            record.updatedAt = clock()
            saveRegistry()
            BridgeResult.success(detailData(record))
        }.getOrElse { storageError(it) }
    }

    @Synchronized
    fun delete(instanceId: String?): BridgeResult {
        if (instanceId == DEFAULT_ID) {
            return BridgeResult.error("E_PROTECTED", "The default instance cannot be deleted")
        }
        val record = find(instanceId) ?: return notFound()
        return runCatching {
            val gameDir = gameDir(record.id)
            val metaDir = metaDir(record.id)
            deleteTree(gameDir)
            deleteTree(metaDir)
            records.remove(record)
            if (activeId == record.id) activeId = DEFAULT_ID
            saveRegistry()
            BridgeResult.success(mapOf("deleted" to true, "activeId" to activeId))
        }.getOrElse { storageError(it) }
    }

    @Synchronized
    fun select(instanceId: String?): BridgeResult {
        val record = find(instanceId) ?: return notFound()
        return runCatching {
            activeId = record.id
            saveRegistry()
            BridgeResult.success(mapOf("activeId" to activeId))
        }.getOrElse { storageError(it) }
    }

    @Synchronized
    fun modsList(instanceId: String?): BridgeResult {
        val record = find(instanceId) ?: return notFound()
        return runCatching { BridgeResult.success(mapOf("mods" to modsData(record.id))) }
            .getOrElse { storageError(it) }
    }

    @Synchronized
    fun packsList(instanceId: String?): BridgeResult {
        val record = find(instanceId) ?: return notFound()
        return runCatching { BridgeResult.success(mapOf("packs" to packsData(record.id))) }
            .getOrElse { storageError(it) }
    }

    @Synchronized
    fun addMod(
        instanceId: String?,
        rawName: String?,
        declaredSize: Long,
        open: () -> InputStream?,
    ): BridgeResult = addEntry(instanceId, rawName, declaredSize, open, KIND_MOD)

    @Synchronized
    fun addPack(
        instanceId: String?,
        rawName: String?,
        declaredSize: Long,
        open: () -> InputStream?,
    ): BridgeResult = addEntry(instanceId, rawName, declaredSize, open, KIND_PACK)

    @Synchronized
    fun removeMod(instanceId: String?, rawFileName: String?): BridgeResult =
        removeEntry(instanceId, rawFileName, KIND_MOD)

    @Synchronized
    fun removePack(instanceId: String?, rawFileName: String?): BridgeResult =
        removeEntry(instanceId, rawFileName, KIND_PACK)

    @Synchronized
    fun toggleMod(instanceId: String?, rawFileName: String?, rawEnabled: Boolean?): BridgeResult =
        toggleEntry(instanceId, rawFileName, rawEnabled, KIND_MOD)

    @Synchronized
    fun togglePack(instanceId: String?, rawFileName: String?, rawEnabled: Boolean?): BridgeResult =
        toggleEntry(instanceId, rawFileName, rawEnabled, KIND_PACK)

    @Synchronized
    fun movePack(instanceId: String?, rawFileName: String?, direction: String?): BridgeResult {
        val record = find(instanceId) ?: return notFound()
        if (rawFileName == DEFAULT_PACK_ID) {
            return BridgeResult.error("E_PROTECTED", "The default resource pack is locked")
        }
        val fileName = validateFileName(rawFileName, KIND_PACK) ?: return fileNameError()
        val delta = when (direction) {
            "up" -> -1
            "down" -> 1
            else -> return BridgeResult.error("E_INVALID_ARGUMENT", "direction must be up or down")
        }
        return runCatching {
            val enabled = enabledFiles(gameDir(record.id), DIR_PACKS)
                .filter { validateFileName(it, KIND_PACK) != null }
            val disabled = enabledFiles(gameDir(record.id), DIR_PACKS_DISABLED)
                .filter { validateFileName(it, KIND_PACK) != null }
            val stored = loadPackOrder(record.id)
            val all = (stored + (enabled + disabled).filter { it !in stored }).toMutableList()
            val current = all.indexOf(fileName)
            if (current < 0) {
                return@runCatching BridgeResult.error("E_NOT_FOUND", "Resource pack not found")
            }
            val target = current + delta
            if (target in all.indices) {
                val moved = all.removeAt(current)
                all.add(target, moved)
            }
            savePackOrder(record.id, all)
            refreshPacks(record)
            touch(record)
            BridgeResult.success(mapOf("packs" to packsData(record.id)))
        }.getOrElse { storageError(it) }
    }

    /** Called by the launch manager: ensures layout exists and returns the profile mode. */
    @Synchronized
    fun prepareLaunch(instanceId: String): String? {
        val record = find(instanceId) ?: return null
        runCatching {
            val gameDir = ensureInstanceLayout(record.id)
            if (!File(gameDir, "options.txt").isFile) applyProfileOptions(gameDir, record.mode)
        }
        return record.mode
    }

    // -------------------------------------------------------- migration / io

    private fun ensureDirectories() {
        check(instancesRoot.mkdirs() || instancesRoot.isDirectory)
        check(profilesRoot.mkdirs() || profilesRoot.isDirectory)
        check(canonicalUnder(instancesRoot, root))
        check(canonicalUnder(profilesRoot, root))
    }

    private fun loadRegistry() {
        val registryFile = File(instancesRoot, REGISTRY_FILE)
        val loaded = if (registryFile.isFile) {
            runCatching { parseRegistry(registryFile.readText(StandardCharsets.UTF_8)) }.getOrNull()
        } else {
            null
        }
        if (loaded != null) {
            records.clear()
            records.addAll(loaded.first)
            activeId = loaded.second
            if (records.none { it.id == DEFAULT_ID }) {
                records.add(0, defaultRecord())
                saveRegistry()
            }
            if (records.none { it.id == activeId }) {
                activeId = DEFAULT_ID
                saveRegistry()
            }
            ensureInstanceLayout(DEFAULT_ID)
            return
        }
        // First run (or unreadable registry): import the legacy horizon.instances
        // payload once, keep the existing profiles/<id> directories intact and
        // always provide the default profile.
        records.clear()
        val now = clock()
        records += defaultRecord(now)
        var importedActive: String? = null
        val legacy = legacyInstances
        if (legacy != null && legacy.isJsonObject) {
            val payload = legacy.asJsonObject
            val active = payload.stringOrNull("activeId")
            val builds = payload.get("builds")?.takeIf { it.isJsonArray }?.asJsonArray
            if (builds != null) {
                for (element in builds) {
                    if (records.size >= MAX_INSTANCES) break
                    val item = element.takeIf { it.isJsonObject }?.asJsonObject ?: continue
                    val rawId = item.stringOrNull("id")?.trim()?.lowercase(Locale.ROOT) ?: continue
                    if (!isValidId(rawId) || rawId == DEFAULT_ID) continue
                    if (records.any { it.id == rawId }) continue
                    val rawName = item.stringOrNull("name")
                    val name = validateName(rawName, null) ?: continue
                    val mode = parseMode(item.stringOrNull("mode") ?: MODE_MAX) ?: MODE_MAX
                    val status = normalizeStatus(item.stringOrNull("status"))
                    records += Record(rawId, name, mode, status, now, now)
                    if (rawId == active) importedActive = rawId
                }
            }
            if (active == DEFAULT_ID) importedActive = DEFAULT_ID
        }
        activeId = importedActive ?: DEFAULT_ID
        for (record in records) {
            val dir = ensureInstanceLayout(record.id)
            val options = File(dir, "options.txt")
            // Preserve an existing default profile's options.txt verbatim.
            if (!options.isFile) {
                applyProfileOptions(dir, record.mode)
            }
            ensureInstanceMeta(record.id)
        }
        saveRegistry()
    }

    private fun defaultRecord(now: Long = clock()) = Record(
        id = DEFAULT_ID,
        name = DEFAULT_NAME,
        mode = MODE_MAX,
        status = STATUS_READY,
        createdAt = now,
        updatedAt = now,
    )

    private fun parseRegistry(text: String): Pair<List<Record>, String>? {
        val payload = JsonParser.parseString(text).takeIf { it.isJsonObject }?.asJsonObject
            ?: return null
        if (payload.intOrNull("v") != SCHEMA) return null
        val array = payload.get("instances")?.takeIf { it.isJsonArray }?.asJsonArray
            ?: return null
        val out = mutableListOf<Record>()
        val seenIds = mutableSetOf<String>()
        val seenNames = mutableSetOf<String>()
        for (element in array) {
            val item = element.takeIf { it.isJsonObject }?.asJsonObject ?: continue
            val id = item.stringOrNull("id")?.lowercase(Locale.ROOT) ?: continue
            if (!isValidId(id) || !seenIds.add(id)) continue
            val name = validateName(item.stringOrNull("name"), null) ?: continue
            if (!seenNames.add(name.lowercase(Locale.ROOT))) continue
            out += Record(
                id = id,
                name = if (id == DEFAULT_ID) DEFAULT_NAME else name,
                mode = parseMode(item.stringOrNull("mode") ?: MODE_MAX) ?: MODE_MAX,
                status = normalizeStatus(item.stringOrNull("status")),
                createdAt = item.longOrNull("createdAt") ?: 0L,
                updatedAt = item.longOrNull("updatedAt") ?: 0L,
            )
        }
        if (out.isEmpty()) return null
        val storedActive = payload.stringOrNull("activeId")
        val active = storedActive?.takeIf { id -> out.any { it.id == id } }
            ?: if (out.any { it.id == DEFAULT_ID }) DEFAULT_ID else out.first().id
        return out to active
    }

    private fun saveRegistry() {
        val payload = JsonObject().apply {
            addProperty("v", SCHEMA)
            addProperty("activeId", activeId)
            add("instances", JsonArray().apply {
                for (record in records) {
                    add(JsonObject().apply {
                        addProperty("id", record.id)
                        addProperty("name", record.name)
                        addProperty("mode", record.mode)
                        addProperty("status", record.status)
                        addProperty("createdAt", record.createdAt)
                        addProperty("updatedAt", record.updatedAt)
                    })
                }
            })
        }
        writeAtomically(File(instancesRoot, REGISTRY_FILE), payload.toString())
    }

    private fun summaryData(record: Record): Map<String, Any?> = mapOf(
        "id" to record.id,
        "name" to record.name,
        "mode" to record.mode,
        "status" to record.status,
        "createdAt" to record.createdAt,
        "updatedAt" to record.updatedAt,
        "active" to (record.id == activeId),
        "modsCount" to modsData(record.id).count { it["enabled"] == true },
        "packsCount" to packsData(record.id).count {
            it["enabled"] == true && it["locked"] != true
        },
    )

    private fun detailData(record: Record): Map<String, Any?> = mapOf(
        "id" to record.id,
        "name" to record.name,
        "mode" to record.mode,
        "status" to record.status,
        "createdAt" to record.createdAt,
        "updatedAt" to record.updatedAt,
        "active" to (record.id == activeId),
        "profile" to mapOf(
            "mode" to record.mode,
            "options" to profileOptions(record.mode),
        ),
        "mods" to modsData(record.id),
        "packs" to packsData(record.id),
    )

    // ------------------------------------------------------------- validation

    private fun validateName(raw: String?, selfId: String?): String? {
        if (raw == null || raw.isBlank()) return null
        if (INVALID_NAME_CHARS.containsMatchIn(raw)) return null
        val name = raw.replace(Regex("\\s+"), " ").trim()
        if (name.isEmpty() || name.length > MAX_NAME) return null
        if (name.all { it == '.' }) return null
        val key = name.lowercase(Locale.ROOT)
        if (records.any { it.id != selfId && it.name.lowercase(Locale.ROOT) == key }) return null
        return name
    }

    private fun nameError(raw: String?): BridgeResult {
        if (raw == null || raw.isBlank()) {
            return BridgeResult.error("E_INVALID_ARGUMENT", "Name is required")
        }
        if (raw.length > MAX_NAME || INVALID_NAME_CHARS.containsMatchIn(raw)) {
            return BridgeResult.error(
                "E_INVALID_ARGUMENT",
                "Name must be 1..$MAX_NAME characters without slashes or control characters",
            )
        }
        val name = raw.replace(Regex("\\s+"), " ").trim()
        if (name.isEmpty() || name.length > MAX_NAME || name.all { it == '.' }) {
            return BridgeResult.error(
                "E_INVALID_ARGUMENT",
                "Name must be 1..$MAX_NAME characters without slashes or control characters",
            )
        }
        val key = name.lowercase(Locale.ROOT)
        if (records.any { it.name.lowercase(Locale.ROOT) == key }) {
            return BridgeResult.error("E_CONFLICT", "Name already in use")
        }
        return BridgeResult.error("E_INVALID_ARGUMENT", "Invalid name")
    }

    private fun parseMode(raw: String?): String? = when (raw) {
        MODE_QUICK -> MODE_QUICK
        MODE_MAX -> MODE_MAX
        else -> null
    }

    private fun modeError() =
        BridgeResult.error("E_INVALID_ARGUMENT", "mode must be QUICK or MAX")

    private fun normalizeStatus(raw: String?): String = when (raw) {
        STATUS_READY -> STATUS_READY
        STATUS_ERROR -> STATUS_ERROR
        STATUS_BUILDING, STATUS_NEEDS_BUILD -> STATUS_NEEDS_BUILD
        else -> STATUS_READY
    }

    private fun validateFileName(raw: String?, kind: String): String? {
        if (raw == null) return null
        val name = raw.trim()
        if (name.isEmpty() || name.length > MAX_FILE_NAME) return null
        if (name.contains('/') || name.contains('\\') || name.contains("..")) return null
        if (name.startsWith(".") || INVALID_NAME_CHARS.containsMatchIn(name)) return null
        val allowed = if (kind == KIND_MOD) HMOD_NAME else ZIP_NAME
        if (!allowed.matches(name)) return null
        return name
    }

    private fun fileNameError() = BridgeResult.error(
        "E_INVALID_ARGUMENT",
        "Invalid file name; only safe .hmod (content mods) or .zip (resource packs) names are allowed",
    )

    private fun isValidId(id: String?): Boolean =
        id != null && id.length in 1..MAX_ID && ID_PATTERN.matches(id) && !id.contains("..")

    private fun find(instanceId: String?): Record? {
        if (!isValidId(instanceId)) return null
        return records.firstOrNull { it.id == instanceId }
    }

    private fun notFound() = BridgeResult.error("E_NOT_FOUND", "Instance not found")

    private fun generateId(name: String): String {
        val base = name.lowercase(Locale.ROOT)
            .replace(Regex("[^a-z0-9]+"), "-")
            .trim('-')
            .take(28)
            .ifEmpty { "build" }
        if (records.none { it.id == base }) return base
        for (index in 2..999) {
            val candidate = "$base-$index"
            if (records.none { it.id == candidate }) return candidate
        }
        return "$base-${clock().toString(36).takeLast(8)}"
    }

    // ---------------------------------------------------------------- paths

    private fun gameDir(id: String): File {
        require(isValidId(id)) { "Invalid instance id" }
        val dir = File(profilesRoot, id)
        check(!Files.isSymbolicLink(dir.toPath())) { "Instance directory must not be a symlink" }
        val canonical = dir.canonicalFile
        check(canonicalUnder(canonical, profilesRoot)) { "Instance escaped private storage" }
        return canonical
    }

    private fun metaDir(id: String): File {
        require(isValidId(id)) { "Invalid instance id" }
        val dir = File(instancesRoot, id)
        check(!Files.isSymbolicLink(dir.toPath())) { "Instance metadata must not be a symlink" }
        val canonical = dir.canonicalFile
        check(canonicalUnder(canonical, instancesRoot)) { "Instance metadata escaped private storage" }
        return canonical
    }

    private fun ensureInstanceLayout(id: String): File {
        val gameDir = gameDir(id)
        ensureSafeDir(gameDir, profilesRoot)
        for (sub in listOf(DIR_MODS, DIR_MODS_DISABLED, DIR_PACKS, DIR_PACKS_DISABLED)) {
            val child = File(gameDir, sub)
            ensureSafeDir(child, gameDir)
        }
        return gameDir
    }

    private fun ensureInstanceMeta(id: String): File {
        val dir = metaDir(id)
        ensureSafeDir(dir, instancesRoot)
        return dir
    }

    private fun ensureSafeDir(dir: File, parent: File): File {
        check(!Files.isSymbolicLink(dir.toPath())) { "Directory must not be a symlink" }
        if (!dir.mkdirs() && !dir.isDirectory) {
            throw IllegalStateException("Could not create directory")
        }
        val canonical = dir.canonicalFile
        check(canonicalUnder(canonical, parent)) { "Directory escaped private storage" }
        return canonical
    }

    private fun canonicalUnder(child: File, parent: File): Boolean =
        child.toPath().startsWith(parent.canonicalFile.toPath())

    private fun subdir(id: String, name: String): File {
        val gameDir = gameDir(id)
        val dir = File(gameDir, name)
        return ensureSafeDir(dir, gameDir)
    }

    private fun safeChild(dir: File, fileName: String): File {
        val candidate = File(dir, fileName)
        check(!Files.isSymbolicLink(candidate.toPath())) { "File must not be a symlink" }
        check(candidate.parentFile?.canonicalFile == dir.canonicalFile) { "Invalid file path" }
        check(candidate.toPath().normalize().startsWith(dir.toPath().normalize())) {
            "File escaped instance directory"
        }
        return candidate
    }

    // ------------------------------------------------------------ mods/packs

    private fun modsData(id: String): List<Map<String, Any?>> {
        val enabled = enabledFiles(gameDir(id), DIR_MODS).filter { validateFileName(it, KIND_MOD) != null }
        val disabled = enabledFiles(gameDir(id), DIR_MODS_DISABLED)
            .filter { validateFileName(it, KIND_MOD) != null }
        return (enabled.map { entry(id, it, KIND_MOD, true) } + disabled.map { entry(id, it, KIND_MOD, false) })
            .sortedWith(compareBy({ it["enabled"] != true }, { it["name"].toString().lowercase(Locale.ROOT) }))
    }

    private fun packsData(id: String): List<Map<String, Any?>> {
        val enabled = enabledFiles(gameDir(id), DIR_PACKS).filter { validateFileName(it, KIND_PACK) != null }
        val disabled = enabledFiles(gameDir(id), DIR_PACKS_DISABLED)
            .filter { validateFileName(it, KIND_PACK) != null }
        val order = loadPackOrder(id)
        fun rank(name: String): Int {
            val index = order.indexOf(name)
            return if (index >= 0) index else Int.MAX_VALUE
        }
        val local = (
            enabled.sortedWith(compareBy({ rank(it) }, { it.lowercase(Locale.ROOT) })).map {
                entry(id, it, KIND_PACK, true)
            } + disabled.sortedWith(compareBy({ rank(it) }, { it.lowercase(Locale.ROOT) })).map {
                entry(id, it, KIND_PACK, false)
            }
            ).toMutableList()
        local += mapOf(
            "id" to DEFAULT_PACK_ID,
            "name" to "DEFAULT",
            "version" to "",
            "kind" to KIND_PACK,
            "source" to "local",
            "enabled" to true,
            "installed" to true,
            "updateAvailable" to false,
            "summary" to "BASE",
            "locked" to true,
            "fileName" to "",
        )
        return local
    }

    private fun entry(
        instanceId: String,
        fileName: String,
        kind: String,
        enabled: Boolean,
    ): Map<String, Any?> {
        val sub = when {
            kind == KIND_MOD && enabled -> DIR_MODS
            kind == KIND_MOD -> DIR_MODS_DISABLED
            enabled -> DIR_PACKS
            else -> DIR_PACKS_DISABLED
        }
        val size = runCatching {
            val file = safeChild(File(gameDir(instanceId), sub), fileName)
            if (file.isFile) file.length() else 0L
        }.getOrDefault(0L)
        return mapOf(
            "id" to fileName,
            "name" to fileName,
            "version" to "",
            "kind" to kind,
            "source" to "local",
            "enabled" to enabled,
            "installed" to true,
            "updateAvailable" to false,
            "summary" to "",
            "fileName" to fileName,
            "size" to size,
        )
    }

    private fun enabledFiles(gameDir: File, sub: String): List<String> {
        val dir = File(gameDir, sub)
        if (!dir.isDirectory || Files.isSymbolicLink(dir.toPath())) return emptyList()
        return dir.listFiles()
            ?.filter { it.isFile && !Files.isSymbolicLink(it.toPath()) }
            ?.map { it.name }
            ?.sorted()
            ?: emptyList()
    }

    private fun addEntry(
        instanceId: String?,
        rawName: String?,
        declaredSize: Long,
        open: () -> InputStream?,
        kind: String,
    ): BridgeResult {
        val record = find(instanceId) ?: return notFound()
        val fileName = validateFileName(rawName, kind) ?: return fileNameError()
        val maxBytes = if (kind == KIND_MOD) MAX_MOD_BYTES else MAX_PACK_BYTES
        if (declaredSize > maxBytes) {
            return BridgeResult.error("E_INVALID_ARGUMENT", "File exceeds the size limit")
        }
        return runCatching {
            val gameDir = ensureInstanceLayout(record.id)
            val enabledDir = subdir(record.id, if (kind == KIND_MOD) DIR_MODS else DIR_PACKS)
            val disabledDir = subdir(
                record.id,
                if (kind == KIND_MOD) DIR_MODS_DISABLED else DIR_PACKS_DISABLED,
            )
            val target = safeChild(enabledDir, fileName)
            val disabledTarget = safeChild(disabledDir, fileName)
            if (target.exists() || disabledTarget.exists()) {
                return@runCatching BridgeResult.error("E_CONFLICT", "A file with this name already exists")
            }
            val temp = File(enabledDir, ".import-${clock()}-${fileName.hashCode()}.tmp")
            var copied = 0L
            try {
                val stream = open() ?: throw IllegalStateException("Could not open picked file")
                stream.use { input ->
                    FileOutputStream(temp).use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            copied += read
                            if (copied > maxBytes) {
                                throw InstanceFileTooLarge()
                            }
                            output.write(buffer, 0, read)
                        }
                    }
                }
                if (copied <= 0L) {
                    temp.delete()
                    return@runCatching BridgeResult.error("E_INVALID_ARGUMENT", "File is empty")
                }
                if (declaredSize > 0 && declaredSize != copied) {
                    temp.delete()
                    return@runCatching BridgeResult.error("E_INVALID_ARGUMENT", "File size mismatch")
                }
                val validation = if (kind == KIND_MOD) {
                    ArchiveValidator.validateContentMod(temp)
                } else {
                    ArchiveValidator.validateResourcePack(temp)
                }
                if (!validation.ok) {
                    temp.delete()
                    return@runCatching BridgeResult.error(
                        validation.code.ifBlank { "E_FORMAT" },
                        validation.message.ifBlank { "Archive failed validation" },
                    )
                }
                check(Files.isSymbolicLink(temp.toPath()).not()) { "Temporary file must not be a symlink" }
                Files.move(temp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE)
                if (kind == KIND_MOD) {
                    val modId = (validation.value as? ArchiveValidator.ContentMod)?.id
                    if (modId != null) setModEnabled(gameDir, modId, true)
                }
            } catch (error: InstanceFileTooLarge) {
                temp.delete()
                return@runCatching BridgeResult.error("E_INVALID_ARGUMENT", "File exceeds the size limit")
            } catch (error: Exception) {
                temp.delete()
                throw error
            }
            if (kind == KIND_PACK) {
                val order = loadPackOrder(record.id).toMutableList()
                if (fileName !in order) order += fileName
                savePackOrder(record.id, order)
                refreshPacks(record)
            }
            touch(record)
            if (kind == KIND_MOD) {
                BridgeResult.success(
                    mapOf(
                        "added" to entry(record.id, fileName, KIND_MOD, true),
                        "mods" to modsData(record.id),
                    ),
                )
            } else {
                BridgeResult.success(
                    mapOf(
                        "added" to entry(record.id, fileName, KIND_PACK, true),
                        "packs" to packsData(record.id),
                    ),
                )
            }
        }.getOrElse { storageError(it) }
    }

    private fun removeEntry(instanceId: String?, rawFileName: String?, kind: String): BridgeResult {
        val record = find(instanceId) ?: return notFound()
        if (kind == KIND_PACK && rawFileName == DEFAULT_PACK_ID) {
            return BridgeResult.error("E_PROTECTED", "The default resource pack is locked")
        }
        val fileName = validateFileName(rawFileName, kind) ?: return fileNameError()
        return runCatching {
            val gameDir = ensureInstanceLayout(record.id)
            val dirs = if (kind == KIND_MOD) {
                listOf(DIR_MODS, DIR_MODS_DISABLED)
            } else {
                listOf(DIR_PACKS, DIR_PACKS_DISABLED)
            }
            var removed = false
            val modId = if (kind == KIND_MOD) contentModId(gameDir, fileName) else null
            for (sub in dirs) {
                val file = safeChild(File(gameDir, sub), fileName)
                if (file.exists()) {
                    check(file.isFile) { "Not a regular file" }
                    Files.delete(file.toPath())
                    removed = true
                }
            }
            if (!removed) return@runCatching notFound()
            if (kind == KIND_MOD && modId != null) setModEnabled(gameDir, modId, false)
            if (kind == KIND_PACK) {
                savePackOrder(record.id, loadPackOrder(record.id).filter { it != fileName })
                refreshPacks(record)
            }
            touch(record)
            if (kind == KIND_MOD) {
                BridgeResult.success(mapOf("mods" to modsData(record.id)))
            } else {
                BridgeResult.success(mapOf("packs" to packsData(record.id)))
            }
        }.getOrElse { storageError(it) }
    }

    private fun toggleEntry(
        instanceId: String?,
        rawFileName: String?,
        rawEnabled: Boolean?,
        kind: String,
    ): BridgeResult {
        val record = find(instanceId) ?: return notFound()
        if (kind == KIND_PACK && rawFileName == DEFAULT_PACK_ID) {
            return BridgeResult.error("E_PROTECTED", "The default resource pack is locked")
        }
        val fileName = validateFileName(rawFileName, kind) ?: return fileNameError()
        return runCatching {
            val gameDir = ensureInstanceLayout(record.id)
            val enabledDir = subdir(record.id, if (kind == KIND_MOD) DIR_MODS else DIR_PACKS)
            val disabledDir = subdir(
                record.id,
                if (kind == KIND_MOD) DIR_MODS_DISABLED else DIR_PACKS_DISABLED,
            )
            val enabledFile = safeChild(enabledDir, fileName)
            val disabledFile = safeChild(disabledDir, fileName)
            val currentlyEnabled = enabledFile.exists()
            val isDisabled = disabledFile.exists()
            if (!currentlyEnabled && !isDisabled) return@runCatching notFound()
            val desired = rawEnabled ?: !currentlyEnabled
            if (desired != currentlyEnabled) {
                if (desired) {
                    check(disabledFile.isFile) { "Not a regular file" }
                    Files.move(disabledFile.toPath(), enabledFile.toPath(), StandardCopyOption.ATOMIC_MOVE)
                } else {
                    check(enabledFile.isFile) { "Not a regular file" }
                    Files.move(enabledFile.toPath(), disabledFile.toPath(), StandardCopyOption.ATOMIC_MOVE)
                }
                touch(record)
            }
            if (kind == KIND_MOD) {
                val modId = contentModId(gameDir, fileName)
                if (modId != null) setModEnabled(gameDir, modId, desired)
            }
            if (kind == KIND_PACK) {
                refreshPacks(record)
                BridgeResult.success(mapOf("packs" to packsData(record.id)))
            } else {
                BridgeResult.success(mapOf("mods" to modsData(record.id)))
            }
        }.getOrElse { storageError(it) }
    }

    private fun touch(record: Record) {
        record.updatedAt = clock()
        record.status = STATUS_NEEDS_BUILD
        saveRegistry()
    }

    private fun contentModId(gameDir: File, fileName: String): String? {
        for (sub in listOf(DIR_MODS, DIR_MODS_DISABLED)) {
            val file = File(File(gameDir, sub), fileName)
            if (file.isFile) {
                return ArchiveValidator.validateContentMod(file).value?.id
            }
        }
        return null
    }

    /** Horizon reads content mod switches from horizon-mods.txt (mod.<id>:true). */
    private fun setModEnabled(gameDir: File, modId: String, enabled: Boolean) {
        val file = File(gameDir, HORIZON_MODS_TXT)
        check(!Files.isSymbolicLink(file.toPath())) { "Mod settings must not be a symlink" }
        val lines = if (file.isFile) {
            file.readLines(StandardCharsets.UTF_8).toMutableList()
        } else {
            mutableListOf()
        }
        val key = "mod.$modId"
        var replaced = false
        for (index in lines.indices) {
            val lineKey = lines[index].substringBefore(':', "").trim()
            if (lineKey == key) {
                lines[index] = "$key:$enabled"
                replaced = true
            }
        }
        if (!replaced) lines += "$key:$enabled"
        writeAtomically(file, lines.joinToString("\n") + "\n")
    }

    // -------------------------------------------------------- profile options

    private fun applyProfileOptions(gameDir: File, mode: String) {
        val options = profileOptions(mode)
        mergeOptionsFile(File(gameDir, "options.txt"), options)
    }

    private fun mergeOptionsFile(file: File, values: Map<String, String>) {
        val lines = if (file.isFile) file.readLines(StandardCharsets.UTF_8).toMutableList() else mutableListOf()
        val pending = LinkedHashMap(values)
        for (index in lines.indices) {
            val key = lines[index].substringBefore(':', "").trim()
            if (key.isNotEmpty() && pending.containsKey(key)) {
                lines[index] = "$key:${pending.remove(key)}"
            }
        }
        for ((key, value) in pending) lines += "$key:$value"
        writeAtomically(file, lines.joinToString("\n").let { if (it.isEmpty()) it else "$it\n" })
    }

    private fun writeResourcePacks(gameDir: File, enabledPacks: List<String>) {
        val file = File(gameDir, "options.txt")
        val list = JsonArray().apply { enabledPacks.forEach { add("file/$it") } }
        mergeOptionsFile(file, mapOf("resourcePacks" to list.toString()))
    }

    private fun refreshPacks(record: Record) {
        val gameDir = ensureInstanceLayout(record.id)
        val enabled = enabledFiles(gameDir, DIR_PACKS).filter { validateFileName(it, KIND_PACK) != null }
        val order = loadPackOrder(record.id)
        fun rank(name: String): Int {
            val index = order.indexOf(name)
            return if (index >= 0) index else Int.MAX_VALUE
        }
        val ordered = enabled.sortedWith(compareBy({ rank(it) }, { it.lowercase(Locale.ROOT) }))
        writeResourcePacks(gameDir, ordered)
    }

    private fun loadPackOrder(id: String): List<String> {
        val meta = readMeta(id)
        val array = meta.get("packOrder")?.takeIf { it.isJsonArray }?.asJsonArray ?: return emptyList()
        return array.mapNotNull { element ->
            element.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }
                ?.asString
                ?.takeIf { validateFileName(it, KIND_PACK) != null }
        }
    }

    private fun savePackOrder(id: String, order: List<String>) {
        val meta = readMeta(id)
        meta.add("packOrder", toJsonArray(order))
        writeMeta(id, meta)
    }

    private fun readMeta(id: String): JsonObject {
        val file = File(metaDir(id), META_FILE)
        if (!file.isFile) return JsonObject()
        return runCatching {
            JsonParser.parseString(file.readText(StandardCharsets.UTF_8))
                .takeIf { it.isJsonObject }?.asJsonObject
        }.getOrNull()?.deepCopy() ?: JsonObject()
    }

    private fun writeMeta(id: String, meta: JsonObject) {
        val dir = ensureInstanceMeta(id)
        writeAtomically(File(dir, META_FILE), meta.toString())
    }

    private fun toJsonArray(values: List<String>): JsonArray =
        JsonArray().apply { values.forEach(::add) }

    private fun writeAtomically(file: File, text: String) {
        val parent = file.parentFile ?: throw IllegalStateException("Missing parent directory")
        if (!parent.isDirectory) parent.mkdirs()
        val temp = File(parent, ".${file.name}.tmp")
        temp.writeText(text, StandardCharsets.UTF_8)
        Files.move(
            temp.toPath(),
            file.toPath(),
            StandardCopyOption.REPLACE_EXISTING,
            StandardCopyOption.ATOMIC_MOVE,
        )
    }

    private fun deleteTree(dir: File) {
        if (!dir.exists() && !Files.isSymbolicLink(dir.toPath())) return
        val path = dir.toPath()
        Files.walkFileTree(path, object : SimpleFileVisitor<Path>() {
            override fun visitFile(file: Path, attrs: BasicFileAttributes): FileVisitResult {
                Files.deleteIfExists(file)
                return FileVisitResult.CONTINUE
            }

            override fun postVisitDirectory(directory: Path, error: java.io.IOException?): FileVisitResult {
                if (error != null) throw error
                Files.deleteIfExists(directory)
                return FileVisitResult.CONTINUE
            }
        })
    }

    private fun storageError(error: Throwable): BridgeResult {
        val message = when (error) {
            is InstanceFileTooLarge -> "File exceeds the size limit"
            else -> "Instance storage error"
        }
        return BridgeResult.error("E_INSTANCE", message)
    }

    private class InstanceFileTooLarge : Exception()

    private fun JsonObject.stringOrNull(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun JsonObject.intOrNull(name: String): Int? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }
            ?.asInt

    private fun JsonObject.longOrNull(name: String): Long? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }
            ?.asLong

    companion object {
        const val LEGACY_SETTINGS_KEY = "horizon.instances"
        const val ROOT_DIR = "instances"
        const val PROFILES_DIR = "profiles"
        const val DEFAULT_ID = "default"
        const val DEFAULT_NAME = "DEFAULT"
        const val DEFAULT_PACK_ID = "default"
        const val MODE_QUICK = "QUICK"
        const val MODE_MAX = "MAX"
        const val STATUS_READY = "READY"
        const val STATUS_NEEDS_BUILD = "NEEDS BUILD"
        const val STATUS_BUILDING = "BUILDING"
        const val STATUS_ERROR = "ERROR"
        const val KIND_MOD = "mod"
        const val KIND_PACK = "resourcepack"

        const val MAX_NAME = 32
        const val MAX_ID = 48
        const val MAX_FILE_NAME = 96
        const val MAX_INSTANCES = 64
        const val MAX_MOD_BYTES = 64L * 1024 * 1024
        const val MAX_PACK_BYTES = 256L * 1024 * 1024

        private const val SCHEMA = 1
        private const val INSTANCES_DIR = "instances"
        private const val REGISTRY_FILE = "registry.json"
        private const val META_FILE = "meta.json"
        private const val DIR_MODS = "horizon-mods"
        private const val DIR_MODS_DISABLED = "horizon-mods-disabled"
        private const val DIR_PACKS = "resourcepacks"
        private const val DIR_PACKS_DISABLED = "resourcepacks-disabled"
        private const val HORIZON_MODS_TXT = "horizon-mods.txt"

        private val ID_PATTERN = Regex("^[a-z0-9][a-z0-9._-]{0,47}$")
        private val INVALID_NAME_CHARS = Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]")
        private val HMOD_NAME = Regex("^[A-Za-z0-9][A-Za-z0-9._ ()+,-]*\\.hmod$", RegexOption.IGNORE_CASE)
        private val ZIP_NAME = Regex("^[A-Za-z0-9][A-Za-z0-9._ ()+,-]*\\.zip$", RegexOption.IGNORE_CASE)

        /**
         * Real renderer keys from horizon-client-render `options_file.rs`,
         * merged into profiles/<id>/options.txt. Unknown/user keys are kept.
         */
        val QUICK_OPTIONS: Map<String, String> = linkedMapOf(
            "graphicsPreset" to "fast",
            "renderDistance" to "6",
            "simulationDistance" to "5",
            "maxFps" to "60",
            "particles" to "2",
            "entityDistanceScaling" to "0.5",
            "mipmapLevels" to "0",
            "renderClouds" to "false",
            "ao" to "false",
            "entityShadows" to "false",
            "cutoutLeaves" to "false",
            "enableVsync" to "true",
        )

        val MAX_OPTIONS: Map<String, String> = linkedMapOf(
            "graphicsPreset" to "fancy",
            "renderDistance" to "16",
            "simulationDistance" to "12",
            "maxFps" to "260",
            "particles" to "0",
            "entityDistanceScaling" to "1.5",
            "mipmapLevels" to "4",
            "renderClouds" to "fast",
            "ao" to "true",
            "entityShadows" to "true",
            "cutoutLeaves" to "true",
            "enableVsync" to "false",
        )

        fun profileOptions(mode: String): Map<String, String> =
            if (mode == MODE_QUICK) QUICK_OPTIONS else MAX_OPTIONS
    }
}
