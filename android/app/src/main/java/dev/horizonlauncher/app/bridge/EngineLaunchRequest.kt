package dev.horizonlauncher.app.bridge

import com.google.gson.JsonObject
import java.io.File
import java.nio.charset.StandardCharsets

internal data class EngineResourceBundle(
    val url: String,
    val sha256: String,
    val size: Long,
)

internal data class EngineLaunchPaths(
    val resources: File,
    val gameHome: File,
    val ipcDir: File,
    val eventFile: File,
    val stopFile: File,
)

internal object EngineLaunchRequest {
    const val INTENT_EXTRA = "dev.horizon.launcher.engine.REQUEST_V1"
    const val MAX_BYTES = 16 * 1024
    const val IPC_DIRECTORY = "engine-ipc"
    const val EVENT_FILE_NAME = "events.jsonl"
    const val STOP_FILE_NAME = "stop"
    const val PROCESS_LOCK_NAME = "process.lock"
    // Same shape as the Rust host: "." and ".." are forbidden path components.
    private val requestIdPattern = Regex("^(?!\\.{1,2}$)[A-Za-z0-9._-]{1,64}$")
    private val instanceIdPattern = Regex("^(?!\\.{1,2}$)[A-Za-z0-9._-]{1,48}$")

    fun isValidRequestId(requestId: String?): Boolean =
        requestId != null && requestIdPattern.matches(requestId)

    fun isValidInstanceId(instanceId: String?): Boolean =
        instanceId != null && instanceIdPattern.matches(instanceId)

    fun ipcRoot(filesDir: File): File = File(filesDir.canonicalFile, IPC_DIRECTORY)

    fun processLockFile(filesDir: File): File = File(ipcRoot(filesDir), PROCESS_LOCK_NAME)

    fun requestDirectory(filesDir: File, requestId: String): File {
        require(isValidRequestId(requestId)) { "Invalid request id" }
        return File(ipcRoot(filesDir), requestId)
    }

    fun preparePaths(
        filesDir: File,
        requestId: String,
        instanceId: String?,
    ): EngineLaunchPaths {
        require(requestIdPattern.matches(requestId)) { "Invalid request id" }
        val profile = instanceId ?: "default"
        require(instanceIdPattern.matches(profile)) { "Invalid instance id" }

        val root = filesDir.canonicalFile
        val profilesDir = File(root, "profiles")
        check(profilesDir.mkdirs() || profilesDir.isDirectory) {
            "Could not create game profiles directory"
        }
        val canonicalProfilesDir = profilesDir.canonicalFile
        check(canonicalProfilesDir.toPath().startsWith(root.toPath())) {
            "Game profiles directory escaped private storage"
        }
        val gameHome = File(root, "profiles/$profile")
        val ipcRoot = ipcRoot(root)
        check(ipcRoot.mkdirs() || ipcRoot.isDirectory) { "Could not create engine IPC directory" }
        val canonicalIpcRoot = ipcRoot.canonicalFile
        check(canonicalIpcRoot.toPath().startsWith(root.toPath())) {
            "Engine IPC directory escaped private storage"
        }

        val processLock = File(canonicalIpcRoot, PROCESS_LOCK_NAME)
        if (!processLock.exists()) {
            check(processLock.createNewFile()) { "Could not create engine process lock" }
        }

        val ipcDir = File(canonicalIpcRoot, requestId)
        check(!ipcDir.exists()) { "Engine IPC request directory already exists" }
        check(ipcDir.mkdirs()) { "Could not create engine IPC request directory" }
        val canonicalIpcDir = ipcDir.canonicalFile
        check(canonicalIpcDir.toPath().startsWith(canonicalIpcRoot.toPath())) {
            "Engine IPC request directory escaped private storage"
        }

        check(gameHome.mkdirs() || gameHome.isDirectory) { "Could not create game profile" }
        val canonicalGameHome = gameHome.canonicalFile
        check(canonicalGameHome.toPath().startsWith(canonicalProfilesDir.toPath())) {
            "Game profile escaped private storage"
        }

        val eventFile = File(canonicalIpcDir, EVENT_FILE_NAME)
        val stopFile = File(canonicalIpcDir, STOP_FILE_NAME)
        check(eventFile.createNewFile()) { "Could not create engine event file" }

        val resources = File(root, ".local/horizon-client/26.3").canonicalFile
        check(resources.toPath().startsWith(root.toPath())) {
            "Game resources escaped private storage"
        }
        return EngineLaunchPaths(
            resources = resources,
            gameHome = canonicalGameHome,
            ipcDir = canonicalIpcDir,
            eventFile = eventFile.canonicalFile,
            stopFile = stopFile.canonicalFile,
        )
    }

    fun serialize(
        requestId: String,
        paths: EngineLaunchPaths,
        offlineName: String,
        options: EngineLaunchOptions,
        resourceBundle: EngineResourceBundle?,
        server: String = "",
    ): String {
        require(requestIdPattern.matches(requestId)) { "Invalid request id" }
        require(offlineName.isNotBlank() && offlineName.length <= 16) {
            "Offline player name must contain 1–16 characters"
        }
        require(server.isEmpty() || (server.length <= 255 && !server.any { it.isWhitespace() || it.isISOControl() })) {
            "Server address must be a single host[:port] token"
        }

        val request = JsonObject().apply {
            addProperty("protocolVersion", 1)
            addProperty("requestId", requestId)
            addProperty("resources", paths.resources.absolutePath)
            addProperty("gameHome", paths.gameHome.absolutePath)
            addProperty("offlineName", offlineName)
            addProperty("server", server)
            addProperty("backend", options.backend.name)
            addProperty("mode", options.mode.name)
            addProperty("present", options.present.name)
            addProperty("msaa", "OFF")
            addProperty("shaderCache", options.shaderCache)
            addProperty("validation", options.validation)
            addProperty("eventFile", paths.eventFile.absolutePath)
            addProperty("stopFile", paths.stopFile.absolutePath)
            if (resourceBundle != null) {
                add("resourceBundle", JsonObject().apply {
                    addProperty("url", resourceBundle.url)
                    addProperty("sha256", resourceBundle.sha256)
                    addProperty("size", resourceBundle.size)
                })
            }
        }
        val payload = request.toString()
        require(payload.toByteArray(StandardCharsets.UTF_8).size <= MAX_BYTES) {
            "Engine launch request exceeds 16 KiB"
        }
        return payload
    }
}
