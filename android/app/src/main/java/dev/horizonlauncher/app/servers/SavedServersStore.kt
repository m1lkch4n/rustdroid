package dev.horizonlauncher.app.servers

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/**
 * Saved servers, stored in an app-private JSON file `files/servers.json`
 * (schema `{ "v": 1, "servers": [...] }`). This is additive to the engine's
 * `servers.dat`: the launcher owns this list and never writes the NBT file,
 * so there is a single writer per file and no path traversal surface (the
 * path is fixed under `filesDir`).
 */
class SavedServersStore(private val file: File) {
    data class SavedServer(
        val id: String,
        val name: String,
        val address: String,
        val addedAt: Long,
    ) {
        fun toMap(): Map<String, Any?> = linkedMapOf(
            "id" to id,
            "name" to name,
            "address" to address,
            "addedAt" to addedAt,
        )

        companion object {
            fun fromJson(obj: JsonObject, existing: List<SavedServer>): SavedServer? {
                val address = ServerAddress.normalize(CzechCraftParser.firstString(obj, "address"))
                    ?: return null
                if (existing.any { it.address == address }) return null
                val id = ServerText.clean(CzechCraftParser.firstString(obj, "id"), 64)
                    .ifEmpty { uniqueId(address, existing.map { it.id }) }
                val name = ServerText.clean(
                    CzechCraftParser.firstString(obj, "name", "title"),
                    48,
                ).ifEmpty { address }
                val addedAt = ServerEntry.boundedInt(
                    CzechCraftParser.firstElement(obj, "addedAt"),
                    0,
                    Int.MAX_VALUE,
                )?.toLong() ?: 0L
                return SavedServer(id = id, name = name, address = address, addedAt = addedAt)
            }

            fun uniqueId(address: String, taken: Collection<String>): String {
                val slug = ServerEntry.slugId(address).take(40)
                if (slug !in taken) return slug
                for (index in 2..99) {
                    val candidate = "$slug-$index"
                    if (candidate !in taken) return candidate
                }
                return "$slug-${System.currentTimeMillis().toString(36)}".take(64)
            }
        }
    }

    @Synchronized
    fun list(): List<SavedServer> = read()

    @Synchronized
    fun replace(raw: List<JsonObject>): List<SavedServer> {
        val out = ArrayList<SavedServer>()
        if (raw.size > MAX_SERVERS) throw IllegalArgumentException("Too many saved servers")
        for (obj in raw) {
            val server = SavedServer.fromJson(obj, out) ?: continue
            out.add(server)
        }
        write(out)
        return out
    }

    @Synchronized
    fun add(name: String?, rawAddress: String?): SavedServer {
        val current = read()
        if (current.size >= MAX_SERVERS) throw IllegalStateException("Saved server limit reached")
        val address = ServerAddress.normalize(rawAddress)
            ?: throw ServerAddressException("E_INVALID_ADDRESS")
        if (current.any { it.address == address }) throw DuplicateServerException()
        val server = SavedServer(
            id = SavedServer.uniqueId(address, current.map { it.id }),
            name = ServerText.clean(name, 48).ifEmpty { address },
            address = address,
            addedAt = System.currentTimeMillis(),
        )
        write(current + server)
        return server
    }

    @Synchronized
    fun remove(address: String?, id: String?): Boolean {
        val normalized = ServerAddress.normalize(address)
        val current = read()
        val next = current.filterNot { server ->
            (normalized != null && server.address == normalized) ||
                (!id.isNullOrEmpty() && server.id == id)
        }
        if (next.size == current.size) return false
        write(next)
        return true
    }

    private fun read(): List<SavedServer> {
        if (!file.isFile) return emptyList()
        if (file.length() > MAX_FILE_BYTES) return emptyList()
        val text = runCatching { file.readText(Charsets.UTF_8) }.getOrNull() ?: return emptyList()
        val root = ServerEntry.parseJson(text) ?: return emptyList()
        val array: JsonArray = when {
            root.isJsonArray -> root.asJsonArray
            root.isJsonObject -> root.asJsonObject.get("servers")?.takeIf { it.isJsonArray }?.asJsonArray
                ?: return emptyList()
            else -> return emptyList()
        }
        val out = ArrayList<SavedServer>()
        for (element in array) {
            if (!element.isJsonObject) continue
            val server = SavedServer.fromJson(element.asJsonObject, out) ?: continue
            if (out.size >= MAX_SERVERS) break
            out.add(server)
        }
        return out
    }

    private fun write(servers: List<SavedServer>) {
        val root = JsonObject().apply {
            addProperty("v", SCHEMA)
            add("servers", JsonArray().apply { servers.forEach { add(jsonOf(it)) } })
        }
        val parent = file.parentFile ?: throw IllegalStateException("No parent directory")
        if (!parent.exists() && !parent.mkdirs() && !parent.isDirectory) {
            throw IllegalStateException("Could not create saved servers directory")
        }
        val tmp = File(parent, "$FILE_NAME.tmp")
        val canonicalParent = parent.canonicalFile
        check(tmp.canonicalFile.toPath().startsWith(canonicalParent.toPath())) {
            "Saved servers path escaped private storage"
        }
        tmp.writeText(root.toString(), Charsets.UTF_8)
        Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
    }

    private fun jsonOf(server: SavedServer): JsonObject = JsonObject().apply {
        addProperty("id", server.id)
        addProperty("name", server.name)
        addProperty("address", server.address)
        addProperty("addedAt", server.addedAt)
    }

    class DuplicateServerException : IllegalArgumentException("E_DUPLICATE")

    companion object {
        const val FILE_NAME = "servers.json"
        const val SCHEMA = 1
        const val MAX_SERVERS = 500
        const val MAX_FILE_BYTES = 512 * 1024
    }
}
