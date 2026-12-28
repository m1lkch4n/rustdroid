package dev.horizonlauncher.app.bridge

import com.google.gson.JsonObject
import dev.horizonlauncher.app.servers.ServerAddress
import java.io.File
import java.io.RandomAccessFile
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

internal data class LaunchRecord(
    val requestId: String,
    val instanceId: String,
    val state: String,
    val startedAt: Long,
    val stage: String? = null,
    val progress: Int? = null,
    /** Bytes of `events.jsonl` already consumed, up to the last complete line. */
    val offset: Long = 0,
    val abortRequested: Boolean = false,
)

internal interface LaunchRecordStore {
    fun load(): LaunchRecord?
    fun save(record: LaunchRecord)
    fun clear()
}

/**
 * Owns the `:engine` launch lifecycle (03_ENGINE_LIFECYCLE §2, §5, §6).
 *
 * Android-free dependencies ([startGame], [broadcastAbort], [processChecker],
 * [recordStore], [scheduler]) are injected so the whole lifecycle can be unit
 * tested on the JVM with a temporary directory.
 */
internal class EngineLaunchManager(
    private val filesDir: File,
    private val startGame: (String) -> Unit,
    private val broadcastAbort: (String) -> Unit,
    private val emitEvent: (String, Any) -> Unit,
    private val processChecker: EngineProcessChecker = FileLockProcessChecker,
    private val recordStore: LaunchRecordStore = InMemoryLaunchRecordStore(),
    private val resourceBundleProvider: () -> EngineResourceBundle? = { null },
    private val resourcesReady: (File) -> Boolean = { File(it, "horizon-resources.json").isFile },
    private val scheduler: ScheduledExecutorService = defaultScheduler(),
    private val clock: () -> Long = System::currentTimeMillis,
    private val instanceStore: InstanceStore = InstanceStore(filesDir),
) {
    private class ActiveLaunch(
        val requestId: String,
        val instanceId: String,
        val paths: EngineLaunchPaths,
        val startedAt: Long,
        var offset: Long = 0,
        var pendingBytes: ByteArray = ByteArray(0),
        var abortRequested: Boolean = false,
        var terminal: Boolean = false,
        var terminalCode: String? = null,
        var lastStage: String? = null,
        var progress: Int? = null,
        var lastTelemetryAt: Long = 0,
        var telemetry: Map<String, Any>? = null,
        var poll: ScheduledFuture<*>? = null,
        var stopTimeout: ScheduledFuture<*>? = null,
        var deathPoll: ScheduledFuture<*>? = null,
        var deathDeadline: Long = 0,
    )

    private val stateMachine = GameLaunchStateMachine()
    private var activeLaunch: ActiveLaunch? = null
    private var instanceId: String? = null
    private var error: String? = null
    @Volatile
    private var closed = false

    init {
        restore()
    }

    @Synchronized
    fun stateData(): Map<String, Any?> = buildMap {
        put("state", stateMachine.uiState)
        activeLaunch?.let { put("requestId", it.requestId) }
        (activeLaunch?.instanceId ?: instanceId)?.let { put("instanceId", it) }
        error?.let { put("error", it) }
    }

    @Synchronized
    fun snapshotData(): Map<String, Any?> = buildMap {
        putAll(stateData())
        put("managerState", stateMachine.state.name.lowercase())
        activeLaunch?.let { launch ->
            launch.lastStage?.let { put("stage", it) }
            launch.progress?.let { put("progress", it) }
            launch.telemetry?.let { put("telemetry", it) }
            put("since", launch.startedAt)
        }
    }

    @Synchronized
    fun isBusy(): Boolean =
        stateMachine.isActive ||
            activeLaunch?.terminal == false ||
            processChecker.isAlive(filesDir)

    @Synchronized
    fun launch(args: JsonObject, options: EngineLaunchOptions): BridgeResult {
        if (isBusy()) {
            return BridgeResult.error("E_BUSY", "A game launch is already active")
        }
        // A terminal launch whose process finally died: finish its cleanup
        // before reusing the state machine for a new request.
        activeLaunch?.takeIf { it.terminal }?.let { stale ->
            if (!processChecker.isAlive(filesDir)) cleanup(stale)
        }

        val unsupportedReason = when {
            options.present == EngineLaunchOptions.Present.MAILBOX ->
                "MAILBOX present mode is not supported on Android"
            options.msaa != EngineLaunchOptions.Msaa.OFF ->
                "MSAA is not implemented by the Android renderer"
            options.shaderCache ->
                "Persistent shader cache control is not implemented yet"
            options.validation ->
                "Runtime validation layers toggle is not implemented yet"
            else -> null
        }
        if (unsupportedReason != null) {
            return BridgeResult.error("E_UNSUPPORTED", unsupportedReason)
        }

        // `server` accepts a `host[:port]` string or `{ name?, address }`; the
        // legacy `serverId` contract name is accepted as a plain address alias.
        val rawServer = args.get("server") ?: args.get("serverId")
        val serverText = when {
            rawServer == null || rawServer.isJsonNull -> ""
            rawServer.isJsonPrimitive && rawServer.asJsonPrimitive.isString -> rawServer.asString
            rawServer.isJsonObject -> {
                val address = rawServer.asJsonObject.get("address")
                if (address == null || !address.isJsonPrimitive || !address.asJsonPrimitive.isString) {
                    return BridgeResult.error("E_INVALID_ARGUMENT", "server.address must be a string")
                }
                address.asString
            }
            else -> return BridgeResult.error("E_INVALID_ARGUMENT", "server must be an address string or object")
        }
        val server = if (serverText.trim().isEmpty()) {
            ""
        } else {
            val trimmed = serverText.trim()
            if (trimmed.contains("..")) {
                return BridgeResult.error("E_INVALID_ARGUMENT", "Invalid server address")
            }
            ServerAddress.normalize(trimmed)
                ?: return BridgeResult.error("E_INVALID_ARGUMENT", "Invalid server address")
        }

        val id = UUID.randomUUID().toString()
        val instanceArgument = args.get("instanceId")
        val requestedInstance = when {
            instanceArgument == null -> null
            instanceArgument.isJsonPrimitive && instanceArgument.asJsonPrimitive.isString ->
                instanceArgument.asString
            else -> return BridgeResult.error("E_ENGINE", "instanceId must be a string")
        }
        val targetInstance = requestedInstance ?: instanceStore.activeId()
        if (!instanceStore.exists(targetInstance)) {
            return BridgeResult.error("E_NOT_FOUND", "Game instance not found")
        }
        try {
            instanceStore.prepareLaunch(targetInstance)
        } catch (_: Exception) {
            return BridgeResult.error("E_ENGINE", "Could not prepare the game instance")
        }
        val paths = try {
            EngineLaunchRequest.preparePaths(filesDir, id, targetInstance)
        } catch (_: IllegalArgumentException) {
            return BridgeResult.error("E_ENGINE", "Invalid game profile identifier")
        } catch (_: Exception) {
            return BridgeResult.error("E_ENGINE", "Could not prepare private game storage")
        }

        // Experimental shader switches are persisted to the per-instance
        // horizon-graphics.txt before the engine process starts.
        try {
            HorizonGraphicsFile.patch(File(paths.gameHome, HorizonGraphicsFile.FILE_NAME), options)
        } catch (_: Exception) {
            discard(paths)
            return BridgeResult.error("E_ENGINE", "Could not write the game graphics settings")
        }

        val bundle = try {
            resourceBundleProvider()
        } catch (_: Exception) {
            discard(paths)
            return BridgeResult.error("E_ENGINE", "The packaged resource bundle descriptor is invalid")
        }
        if (!resourcesReady(paths.resources) && bundle == null) {
            discard(paths)
            return BridgeResult.error(
                "E_ENGINE",
                "Game resources are missing and no resource bundle is configured",
            )
        }

        val request = try {
            EngineLaunchRequest.serialize(
                requestId = id,
                paths = paths,
                offlineName = OFFLINE_PLAYER_NAME,
                options = options,
                resourceBundle = bundle,
                server = server,
            )
        } catch (_: Exception) {
            discard(paths)
            return BridgeResult.error("E_ENGINE", "Could not build a valid engine launch request")
        }

        if (!stateMachine.begin()) {
            // Never throw across the bridge: a stale persisted state can still
            // refuse the transition even after the busy check above.
            discard(paths)
            return BridgeResult.error("E_ENGINE", "Could not start a new game launch")
        }
        val launch = ActiveLaunch(
            requestId = id,
            instanceId = targetInstance,
            paths = paths,
            startedAt = clock(),
        )
        activeLaunch = launch
        instanceId = launch.instanceId
        error = null
        persist(launch)
        emitGameState("launching", launch.instanceId)

        return try {
            startGame(request)
            schedulePoll(launch)
            BridgeResult.success(mapOf("accepted" to true, "requestId" to id))
        } catch (_: Exception) {
            completeFailure(launch, "E_ENGINE", "Could not start the native game activity")
            BridgeResult.error("E_ENGINE", "Could not start the native game activity")
        }
    }

    @Synchronized
    fun abort(requestId: String? = null): BridgeResult {
        val launch = activeLaunch
            ?: return BridgeResult.success(mapOf("accepted" to true))
        if (requestId != null && requestId != launch.requestId) {
            return BridgeResult.success(mapOf("accepted" to true, "requestId" to launch.requestId))
        }
        if (launch.terminal) {
            return BridgeResult.success(mapOf("accepted" to true, "requestId" to launch.requestId))
        }
        if (launch.abortRequested) {
            // Idempotent: never reset the stop timeout.
            return BridgeResult.success(mapOf("accepted" to true, "requestId" to launch.requestId))
        }
        launch.abortRequested = true
        stateMachine.requestStop()
        try {
            launch.paths.stopFile.createNewFile()
        } catch (_: Exception) {
            // The package-private Activity signal still asks the engine to finish.
        }
        runCatching { broadcastAbort(launch.requestId) }
        persist(launch)
        scheduleStopTimeout(launch)
        return BridgeResult.success(mapOf("accepted" to true, "requestId" to launch.requestId))
    }

    @Synchronized
    fun onLauncherPaused() = Unit

    /**
     * Returning to the launcher never invents a `done`: a dead engine without a
     * terminal HOST event is a crash, a live engine keeps running.
     */
    fun onLauncherResumed() {
        val launch = synchronized(this) { activeLaunch?.takeUnless { it.terminal } } ?: return
        pollEvents(launch)
        synchronized(this) {
            if (activeLaunch !== launch || launch.terminal) return
            if (!processChecker.isAlive(filesDir)) {
                completeFailure(
                    launch,
                    "E_ENGINE",
                    "The native engine exited without a completion event",
                )
            }
        }
    }

    fun close() {
        closed = true
        val launch = synchronized(this) { activeLaunch }
        launch?.poll?.cancel(false)
        launch?.stopTimeout?.cancel(false)
        launch?.deathPoll?.cancel(false)
        try {
            scheduler.shutdownNow()
        } catch (_: RejectedExecutionException) {
            // Already shut down.
        }
    }

    private fun restore() {
        val record = runCatching { recordStore.load() }.getOrNull() ?: return
        if (!EngineLaunchRequest.isValidRequestId(record.requestId)) {
            recordStore.clear()
            return
        }
        if (!EngineLaunchRequest.isValidInstanceId(record.instanceId)) {
            recordStore.clear()
            stateMachine.restore(GameLaunchStateMachine.State.IDLE)
            return
        }
        val directory = EngineLaunchRequest.requestDirectory(filesDir, record.requestId)
        val savedState = runCatching {
            GameLaunchStateMachine.State.valueOf(record.state.uppercase())
        }.getOrNull() ?: GameLaunchStateMachine.State.CRASHED
        stateMachine.restore(savedState)
        instanceId = record.instanceId
        if (!directory.isDirectory) {
            recordStore.clear()
            stateMachine.restore(GameLaunchStateMachine.State.IDLE)
            return
        }
        val launch = ActiveLaunch(
            requestId = record.requestId,
            instanceId = record.instanceId,
            paths = EngineLaunchPaths(
                resources = File(filesDir, ".local/horizon-client/26.3"),
                gameHome = File(filesDir, "profiles/${record.instanceId}"),
                ipcDir = directory,
                eventFile = File(directory, EngineLaunchRequest.EVENT_FILE_NAME),
                stopFile = File(directory, EngineLaunchRequest.STOP_FILE_NAME),
            ),
            startedAt = record.startedAt,
            offset = record.offset.coerceAtLeast(0),
            abortRequested = record.abortRequested,
            lastStage = record.stage,
            progress = record.progress,
        )
        val persistedTerminal = savedState == GameLaunchStateMachine.State.STOPPED ||
            savedState == GameLaunchStateMachine.State.CRASHED
        if (processChecker.isAlive(filesDir)) {
            activeLaunch = launch
            if (persistedTerminal) {
                // The terminal event was already handled; only wait for exit.
                launch.terminal = true
                awaitProcessDeath(launch)
            } else {
                schedulePoll(launch)
                if (savedState == GameLaunchStateMachine.State.STOPPING ||
                    launch.abortRequested
                ) {
                    launch.abortRequested = true
                    // Re-create a lost marker and re-arm the stop timeout after
                    // Activity recreation instead of leaving the launch stuck.
                    runCatching { launch.paths.stopFile.createNewFile() }
                    scheduleStopTimeout(launch)
                    persist(launch)
                }
            }
            emitGameState(stateMachine.uiState, launch.instanceId)
        } else if (persistedTerminal) {
            cleanup(launch)
        } else {
            // The process is gone: read what it wrote before declaring a crash,
            // so a terminal `done`/`error` event is not lost.
            activeLaunch = launch
            val terminal = processLines(launch, readCompleteLines(launch).orEmpty())
            persist(launch)
            if (!terminal) {
                stateMachine.restore(GameLaunchStateMachine.State.CRASHED)
                error = "The native engine process exited unexpectedly"
                persist(launch)
                emitGameState("error", launch.instanceId, error)
                emitEvent(
                    "error",
                    mapOf("code" to "E_ENGINE", "message" to error.orEmpty(), "fatal" to true),
                )
            }
            cleanup(launch)
        }
    }

    private fun schedulePoll(launch: ActiveLaunch) {
        if (closed) return
        try {
            launch.poll = scheduler.schedule({
                pollEvents(launch)
                synchronized(this) {
                    if (activeLaunch === launch && !launch.terminal && !closed) {
                        schedulePoll(launch)
                    }
                }
            }, POLL_INTERVAL_MS, TimeUnit.MILLISECONDS)
        } catch (_: RejectedExecutionException) {
            // Manager is closing.
        }
    }

    @Synchronized
    private fun pollEvents(launch: ActiveLaunch) {
        if (closed) return
        val lines = readCompleteLines(launch) ?: return
        val terminalReached = processLines(launch, lines)
        // Remember how much was consumed so a recreated Activity does not
        // replay events that were already delivered to the UI. Skip empty
        // polls to avoid a SharedPreferences commit every 100 ms.
        if (lines.isNotEmpty()) persist(launch)
        if (terminalReached) {
            launch.poll?.cancel(false)
            awaitProcessDeath(launch)
        }
    }

    /** Applies complete event lines; true once a terminal state/event was seen. */
    private fun processLines(launch: ActiveLaunch, lines: List<String>): Boolean {
        var terminalReached = false
        for (line in lines) {
            val events = EngineHostEventMapper.parse(line, launch.requestId, launch.instanceId)
            for (event in events) {
                if (event.type == "gameState") {
                    val nextState = event.payload["state"] as? String ?: continue
                    var accepted = false
                    synchronized(this) {
                        if (activeLaunch !== launch || launch.terminal) return@synchronized
                        accepted = stateMachine.onHostState(nextState)
                        if (accepted) {
                            if (event.payload["error"] != null) {
                                error = (event.payload["error"] as? String)?.take(MAX_MESSAGE_LENGTH)
                            } else if (nextState == "error") {
                                error = "The game engine stopped unexpectedly"
                            } else if (nextState == "running" || nextState == "done") {
                                error = null
                            }
                            if (event.terminalState != null) {
                                launch.terminal = true
                                launch.terminalCode = event.payload["code"] as? String
                                terminalReached = true
                            }
                        }
                    }
                    if (!accepted) continue
                    emitEvent(event.type, event.payload + mapOf("requestId" to launch.requestId))
                } else {
                    if (event.type == "telemetry") {
                        val now = clock()
                        if (launch.terminal ||
                            now - launch.lastTelemetryAt < TELEMETRY_MIN_INTERVAL_MS
                        ) {
                            continue
                        }
                        launch.lastTelemetryAt = now
                        launch.telemetry = event.payload
                        emitEvent(event.type, event.payload + mapOf("requestId" to launch.requestId))
                        continue
                    }
                    val stage = event.payload["stage"] as? String
                    if (event.type == "bootStage" && !shouldEmitStage(launch, stage)) continue
                    val payload = event.payload + mapOf("requestId" to launch.requestId)
                    if (event.type == "progress") {
                        (payload["percent"] as? Number)?.let { launch.progress = it.toInt() }
                    }
                    emitEvent(event.type, payload)
                }
            }
            if (terminalReached) break
        }
        return terminalReached
    }

    private fun shouldEmitStage(launch: ActiveLaunch, stage: String?): Boolean {
        if (stage == null) return true
        synchronized(this) {
            if (launch.lastStage == stage) return false
            launch.lastStage = stage
            return true
        }
    }

    private fun awaitProcessDeath(launch: ActiveLaunch) {
        if (launch.deathPoll != null) return
        launch.deathDeadline = clock() + PROCESS_DEATH_TIMEOUT_MS
        scheduleDeathPoll(launch)
    }

    private fun scheduleDeathPoll(launch: ActiveLaunch) {
        if (closed) return
        try {
            launch.deathPoll = scheduler.schedule({
                if (processChecker.isAlive(filesDir)) {
                    synchronized(this) {
                        // Never turn a delivered DONE/ERROR into a timeout error.
                        if (!launch.terminal && clock() >= launch.deathDeadline) {
                            launch.terminal = true
                            if (!stateMachine.transition(GameLaunchStateMachine.State.CRASHED)) {
                                stateMachine.restore(GameLaunchStateMachine.State.CRASHED)
                            }
                            error = "The engine process did not exit in time"
                            persist(launch)
                            emitGameState("error", launch.instanceId, error)
                            emitEvent(
                                "error",
                                mapOf(
                                    "code" to "E_TIMEOUT",
                                    "message" to error.orEmpty(),
                                    "fatal" to true,
                                ),
                            )
                        }
                    }
                    // Keep waiting for the process to actually exit.
                    scheduleDeathPoll(launch)
                } else {
                    cleanup(launch)
                }
            }, PROCESS_DEATH_POLL_MS, TimeUnit.MILLISECONDS)
        } catch (_: RejectedExecutionException) {
            // Manager is closing.
        }
    }

    private fun scheduleStopTimeout(launch: ActiveLaunch) {
        if (launch.stopTimeout != null || closed) return
        try {
            launch.stopTimeout = scheduler.schedule({
                synchronized(this) {
                    if (activeLaunch === launch && !launch.terminal) {
                        pollEvents(launch)
                    }
                    if (activeLaunch === launch && !launch.terminal) {
                        if (!processChecker.isAlive(filesDir)) {
                            // Dead without a terminal event: this is a crash, not done.
                            completeFailure(launch, "E_ENGINE", "The native engine did not report completion")
                        } else {
                            launch.terminal = true
                            stateMachine.transition(GameLaunchStateMachine.State.CRASHED)
                            error = "The game did not stop in time"
                            persist(launch)
                            emitGameState("error", launch.instanceId, error)
                            emitEvent(
                                "error",
                                mapOf(
                                    "code" to "E_TIMEOUT",
                                    "message" to error.orEmpty(),
                                    "fatal" to true,
                                ),
                            )
                        }
                    }
                }
            }, STOP_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        } catch (_: RejectedExecutionException) {
            // Manager is closing.
        }
    }

    private fun completeFailure(launch: ActiveLaunch, code: String, message: String) {
        if (activeLaunch !== launch || launch.terminal) return
        launch.terminal = true
        launch.terminalCode = code
        stateMachine.transition(GameLaunchStateMachine.State.CRASHED)
        error = message.take(MAX_MESSAGE_LENGTH)
        persist(launch)
        launch.poll?.cancel(false)
        emitGameState("error", launch.instanceId, error)
        emitEvent("error", mapOf("code" to code, "message" to error.orEmpty(), "fatal" to true))
        awaitProcessDeath(launch)
    }

    private fun cleanup(launch: ActiveLaunch) {
        synchronized(this) {
            launch.poll?.cancel(false)
            launch.stopTimeout?.cancel(false)
            launch.deathPoll?.cancel(false)
            if (processChecker.isAlive(filesDir)) return
            try {
                if (isOwnRequestDirectory(launch.paths.ipcDir, launch.requestId)) {
                    launch.paths.ipcDir.deleteRecursively()
                }
            } catch (_: Exception) {
                // Cleanup is best effort and limited to this request directory.
            }
            recordStore.clear()
            stateMachine.markProcessDead()
            if (activeLaunch === launch) activeLaunch = null
            emitGameState(stateMachine.uiState, launch.instanceId)
        }
    }

    private fun discard(paths: EngineLaunchPaths) {
        runCatching {
            val requestId = paths.ipcDir.name
            if (EngineLaunchRequest.isValidRequestId(requestId) &&
                isOwnRequestDirectory(paths.ipcDir, requestId)
            ) {
                paths.ipcDir.deleteRecursively()
            }
        }
    }

    /**
     * Deletion is only ever allowed for `engine-ipc/<requestId>`, never for a
     * symlinked or otherwise redirected path that canonicalizes elsewhere.
     */
    private fun isOwnRequestDirectory(ipcDir: File, requestId: String): Boolean = try {
        val canonical = ipcDir.canonicalFile
        canonical.name == requestId &&
            canonical.parentFile == EngineLaunchRequest.ipcRoot(filesDir).canonicalFile
    } catch (_: Exception) {
        false
    }

    private fun persist(launch: ActiveLaunch) {
        runCatching {
            recordStore.save(
                LaunchRecord(
                    requestId = launch.requestId,
                    instanceId = launch.instanceId,
                    state = stateMachine.state.name,
                    startedAt = launch.startedAt,
                    stage = launch.lastStage,
                    progress = launch.progress,
                    // Only complete lines: an unfinished tail is re-read on restore.
                    offset = (launch.offset - launch.pendingBytes.size).coerceAtLeast(0),
                    abortRequested = launch.abortRequested,
                ),
            )
        }
    }

    private fun readCompleteLines(launch: ActiveLaunch): List<String>? = try {
        RandomAccessFile(launch.paths.eventFile, "r").use { file ->
            if (file.length() < launch.offset) {
                launch.offset = 0
                launch.pendingBytes = ByteArray(0)
            }
            file.seek(launch.offset)
            val available = (file.length() - launch.offset).coerceAtMost(MAX_EVENT_FILE_READ)
            if (available == 0L) return emptyList()
            val added = ByteArray(available.toInt())
            file.readFully(added)
            launch.offset += added.size
            val combined = launch.pendingBytes + added
            val lines = mutableListOf<String>()
            var start = 0
            combined.forEachIndexed { index, byte ->
                if (byte == '\n'.code.toByte()) {
                    if (index > start && index - start <= MAX_LINE_BYTES) {
                        lines += String(combined, start, index - start, StandardCharsets.UTF_8)
                    }
                    start = index + 1
                }
            }
            launch.pendingBytes = combined.copyOfRange(start, combined.size)
                .takeIf { it.size <= MAX_LINE_BYTES }
                ?: ByteArray(0)
            lines
        }
    } catch (_: Exception) {
        null
    }

    private fun emitGameState(nextState: String, id: String, message: String? = null) {
        val payload = mutableMapOf<String, Any>(
            "state" to nextState,
            "instanceId" to id,
        )
        activeLaunch?.let { payload["requestId"] = it.requestId }
        if (message != null) payload["error"] = message
        emitEvent("gameState", payload)
    }

    companion object {
        private const val OFFLINE_PLAYER_NAME = "Player"
        private const val POLL_INTERVAL_MS = 100L
        private const val PROCESS_DEATH_POLL_MS = 500L

        // 20 s save + 5 s death = the 25 s fallback in GameActivity.
        private const val PROCESS_DEATH_TIMEOUT_MS = 5_000L
        private const val STOP_TIMEOUT_MS = 20_000L
        private const val MAX_EVENT_FILE_READ = 256 * 1024L
        private const val MAX_LINE_BYTES = 16 * 1024
        private const val MAX_MESSAGE_LENGTH = 160
        private const val TELEMETRY_MIN_INTERVAL_MS = 1_000L

        fun defaultScheduler(): ScheduledExecutorService =
            Executors.newSingleThreadScheduledExecutor { runnable ->
                Thread(runnable, "horizon-engine-ipc").apply { isDaemon = true }
            }
    }
}

internal class InMemoryLaunchRecordStore : LaunchRecordStore {
    private var record: LaunchRecord? = null

    override fun load(): LaunchRecord? = record
    override fun save(record: LaunchRecord) {
        this.record = record
    }

    override fun clear() {
        record = null
    }
}
