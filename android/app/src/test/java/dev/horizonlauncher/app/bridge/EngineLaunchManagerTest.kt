package dev.horizonlauncher.app.bridge

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import java.io.File
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class EngineLaunchManagerTest {
    private val filesDir: File = Files.createTempDirectory("horizon-engine-manager").toFile()
    private val managers = mutableListOf<EngineLaunchManager>()

    @After
    fun tearDown() {
        managers.forEach { runCatching { it.close() } }
        filesDir.deleteRecursively()
    }

    private class FakeChecker(@Volatile var alive: Boolean = false) : EngineProcessChecker {
        override fun isAlive(filesDir: File): Boolean = alive
    }

    private fun manager(
        checker: EngineProcessChecker,
        store: LaunchRecordStore,
        events: MutableList<Pair<String, Any>>,
        onStart: (String) -> Unit = {},
        clock: () -> Long = System::currentTimeMillis,
        instanceStore: InstanceStore = InstanceStore(filesDir),
    ): EngineLaunchManager {
        val manager = EngineLaunchManager(
            filesDir = filesDir,
            startGame = onStart,
            broadcastAbort = {},
            emitEvent = { type, payload -> events += type to payload },
            processChecker = checker,
            recordStore = store,
            resourceBundleProvider = { null },
            resourcesReady = { true },
            clock = clock,
            instanceStore = instanceStore,
        )
        managers += manager
        return manager
    }

    private fun launchId(result: BridgeResult): String {
        assertTrue("launch failed: ${result.errorCode}", result.ok)
        return (result.data as Map<*, *>)["requestId"] as String
    }

    private fun appendEvent(requestId: String, line: String) {
        val file = File(filesDir, "engine-ipc/$requestId/${EngineLaunchRequest.EVENT_FILE_NAME}")
        file.appendText(line + "\n")
    }

    private fun await(timeoutMs: Long = 5_000, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return
            Thread.sleep(20)
        }
        fail("Condition was not met within $timeoutMs ms")
    }

    private fun eventsOf(events: List<Pair<String, Any>>, type: String, state: String? = null) =
        events.filter { (eventType, payload) ->
            eventType == type && (state == null || (payload as Map<*, *>)["state"] == state)
        }

    @Test
    fun launchWritesShaderFlagsToInstanceGraphicsFileAndPreservesOtherKeys() {
        val manager = manager(FakeChecker(), InMemoryLaunchRecordStore(), mutableListOf())
        val profile = File(filesDir, "profiles/default")
        profile.mkdirs()
        val graphics = File(profile, HorizonGraphicsFile.FILE_NAME)
        graphics.writeText("preset:high\n# keep\nindistinguishable:yes\n")

        val result = manager.launch(
            JsonObject(),
            EngineLaunchOptions(postProcessing = false, reflections = true, ao = false),
        )
        launchId(result)

        val text = graphics.readText()
        assertTrue(text.contains("preset:high\n"))
        assertTrue(text.contains("# keep\n"))
        assertTrue(text.contains("indistinguishable:yes\n"))
        assertTrue(text.contains("postProcessing:off\n"))
        assertTrue(text.contains("reflections:true\n"))
        assertTrue(text.contains("ao:false\n"))

        val second = manager.launch(JsonObject(), EngineLaunchOptions())
        assertEquals("E_BUSY", second.errorCode)
    }

    @Test
    fun launchCreatesGraphicsFileWithDefaultsWhenMissing() {
        val manager = manager(FakeChecker(), InMemoryLaunchRecordStore(), mutableListOf())
        launchId(manager.launch(JsonObject(), EngineLaunchOptions()))
        val graphics = File(filesDir, "profiles/default/" + HorizonGraphicsFile.FILE_NAME)
        assertTrue(graphics.isFile)
        assertEquals(
            "postProcessing:m3\nreflections:true\nao:true\n",
            graphics.readText(),
        )
    }

    @Test
    fun rejectsSecondLaunchWhileActiveAndAllowsItAfterConfirmedDeath() {
        val checker = FakeChecker()
        val store = InMemoryLaunchRecordStore()
        val events = CopyOnWriteArrayList<Pair<String, Any>>()
        val manager = manager(checker, store, events)

        val firstId = launchId(manager.launch(JsonObject(), EngineLaunchOptions()))
        assertEquals("E_BUSY", manager.launch(JsonObject(), EngineLaunchOptions()).errorCode)
        assertTrue(File(filesDir, "engine-ipc/$firstId").isDirectory)

        appendEvent(firstId, """{"schema":1,"requestId":"$firstId","event":"state","gameState":"done"}""")
        await { eventsOf(events, "gameState", "done").isNotEmpty() }
        await { store.load() == null }

        val secondId = launchId(manager.launch(JsonObject(), EngineLaunchOptions()))
        assertNotEquals(firstId, secondId)
        assertFalse(File(filesDir, "engine-ipc/$firstId").exists())
        assertTrue(File(filesDir, "engine-ipc/$secondId").isDirectory)
    }

    @Test
    fun liveEngineProcessBlocksLaunchEvenWithoutAnActiveRecord() {
        val checker = FakeChecker(alive = true)
        val manager = manager(checker, InMemoryLaunchRecordStore(), mutableListOf())
        assertEquals("E_BUSY", manager.launch(JsonObject(), EngineLaunchOptions()).errorCode)
    }

    @Test
    fun deadEngineWithoutTerminalEventIsACrashNotDone() {
        val checker = FakeChecker(alive = false)
        val events = CopyOnWriteArrayList<Pair<String, Any>>()
        val manager = manager(checker, InMemoryLaunchRecordStore(), events)

        launchId(manager.launch(JsonObject(), EngineLaunchOptions()))
        manager.onLauncherResumed()

        await { eventsOf(events, "gameState", "error").isNotEmpty() }
        assertTrue(eventsOf(events, "gameState", "done").isEmpty())
        val error = events.last { it.first == "error" }.second as Map<*, *>
        assertEquals("E_ENGINE", error["code"])
    }

    @Test
    fun unknownRequestIdRejectionSurfacesAsError() {
        val events = CopyOnWriteArrayList<Pair<String, Any>>()
        val manager = manager(FakeChecker(), InMemoryLaunchRecordStore(), events)
        val id = launchId(manager.launch(JsonObject(), EngineLaunchOptions()))

        appendEvent(id, """{"schema":1,"requestId":"unknown","event":"error","code":"E_INVALID_REQUEST"}""")

        await { eventsOf(events, "error").isNotEmpty() }
        val error = eventsOf(events, "error").first().second as Map<*, *>
        assertEquals("E_INVALID_REQUEST", error["code"])
        assertTrue(eventsOf(events, "gameState", "done").isEmpty())
    }

    @Test
    fun abortIsIdempotentAndWritesTheStopMarkerOnce() {
        val manager = manager(FakeChecker(), InMemoryLaunchRecordStore(), mutableListOf())
        val id = launchId(manager.launch(JsonObject(), EngineLaunchOptions()))

        val first = manager.abort()
        val second = manager.abort()
        assertTrue(first.ok)
        assertTrue(second.ok)
        assertEquals(id, (first.data as Map<*, *>)["requestId"])
        assertTrue(File(filesDir, "engine-ipc/$id/${EngineLaunchRequest.STOP_FILE_NAME}").isFile)
    }

    @Test
    fun duplicateBootStagesAreEmittedOnce() {
        val events = CopyOnWriteArrayList<Pair<String, Any>>()
        val manager = manager(FakeChecker(), InMemoryLaunchRecordStore(), events)
        val id = launchId(manager.launch(JsonObject(), EngineLaunchOptions()))

        appendEvent(
            id,
            """{"schema":1,"requestId":"$id","event":"progress","bootStage":"LOADING_ASSETS","progress":10}""",
        )
        appendEvent(
            id,
            """{"schema":1,"requestId":"$id","event":"progress","bootStage":"LOADING_ASSETS","progress":20}""",
        )

        await { events.count { it.first == "bootStage" } == 1 }
        assertEquals(2, events.count { it.first == "progress" })
    }

    @Test
    fun telemetryIsThrottledToOncePerSecondAndKeptInTheSnapshot() {
        val events = CopyOnWriteArrayList<Pair<String, Any>>()
        var now = 1_000L
        val manager = manager(
            FakeChecker(),
            InMemoryLaunchRecordStore(),
            events,
            clock = { now },
        )
        val id = launchId(manager.launch(JsonObject(), EngineLaunchOptions()))

        appendEvent(
            id,
            """{"schema":1,"requestId":"$id","event":"telemetry","fps":118.5,"frameMs":8.44,"displayHz":120.0,"backend":"VULKAN"}""",
        )
        await { eventsOf(events, "telemetry").isNotEmpty() }

        // Same clock second: dropped, but the progress line proves both were read.
        appendEvent(
            id,
            """{"schema":1,"requestId":"$id","event":"telemetry","fps":60.0,"backend":"VULKAN"}""",
        )
        appendEvent(id, """{"schema":1,"requestId":"$id","event":"progress","progress":5}""")
        await { eventsOf(events, "progress").isNotEmpty() }
        assertEquals(1, eventsOf(events, "telemetry").size)

        now += 1_000
        appendEvent(
            id,
            """{"schema":1,"requestId":"$id","event":"telemetry","fps":119.0,"backend":"WGPU"}""",
        )
        await { eventsOf(events, "telemetry").size == 2 }

        val snapshotTelemetry = manager.snapshotData()["telemetry"] as Map<*, *>
        assertEquals(119.0, snapshotTelemetry["fps"])
        assertEquals("WGPU", snapshotTelemetry["backend"])
        assertTrue(eventsOf(events, "gameState", "done").isEmpty())
        assertTrue(eventsOf(events, "gameState", "error").isEmpty())
    }

    @Test
    fun restoresAnActiveLaunchAfterActivityRecreation() {
        val checker = FakeChecker(alive = false)
        val store = InMemoryLaunchRecordStore()
        val firstEvents = CopyOnWriteArrayList<Pair<String, Any>>()
        val first = manager(checker, store, firstEvents)
        val id = launchId(first.launch(JsonObject(), EngineLaunchOptions()))
        checker.alive = true
        first.close()

        val secondEvents = CopyOnWriteArrayList<Pair<String, Any>>()
        val second = manager(checker, store, secondEvents)
        assertEquals(id, second.snapshotData()["requestId"])
        // A relaunch is still busy while the engine process holds the lock.
        assertEquals("E_BUSY", second.launch(JsonObject(), EngineLaunchOptions()).errorCode)

        appendEvent(id, """{"schema":1,"requestId":"$id","event":"state","gameState":"done"}""")
        await { eventsOf(secondEvents, "gameState", "done").isNotEmpty() }
        checker.alive = false
        await { store.load() == null }
    }

    private fun requestDir(requestId: String): File =
        File(filesDir, "engine-ipc/$requestId").apply { mkdirs() }

    private fun requestEventFile(requestId: String): File =
        File(requestDir(requestId), EngineLaunchRequest.EVENT_FILE_NAME)

    private fun stateEvent(requestId: String, state: String): String =
        """{"schema":1,"requestId":"$requestId","event":"state","gameState":"$state"}"""

    @Test
    fun restoreDrainsTerminalEventBeforeDeclaringCrash() {
        val id = "req-drain-1"
        requestEventFile(id).writeText(stateEvent(id, "done") + "\n")
        val store = InMemoryLaunchRecordStore().apply {
            save(LaunchRecord(id, "default", "RUNNING", 1L))
        }
        val events = CopyOnWriteArrayList<Pair<String, Any>>()

        manager(FakeChecker(alive = false), store, events)

        assertTrue(eventsOf(events, "gameState", "done").isNotEmpty())
        assertTrue(eventsOf(events, "gameState", "error").isEmpty())
        assertNull(store.load())
    }

    @Test
    fun restoreFromSavedOffsetDoesNotReplayConsumedEvents() {
        val id = "req-offset-1"
        val firstLine = stateEvent(id, "running") + "\n"
        requestEventFile(id).writeText(firstLine + stateEvent(id, "done") + "\n")
        val store = InMemoryLaunchRecordStore().apply {
            save(
                LaunchRecord(
                    id,
                    "default",
                    "RUNNING",
                    1L,
                    offset = firstLine.toByteArray().size.toLong(),
                ),
            )
        }
        val events = CopyOnWriteArrayList<Pair<String, Any>>()

        manager(FakeChecker(alive = false), store, events)

        assertTrue(eventsOf(events, "gameState", "running").isEmpty())
        assertTrue(eventsOf(events, "gameState", "done").isNotEmpty())
    }

    @Test
    fun restoreKeepsStoppingStateAndStopTimeout() {
        val id = "req-stopping-1"
        val dir = requestDir(id)
        File(dir, EngineLaunchRequest.EVENT_FILE_NAME).createNewFile()
        val store = InMemoryLaunchRecordStore().apply {
            save(LaunchRecord(id, "default", "STOPPING", 1L, abortRequested = true))
        }
        val manager = manager(FakeChecker(alive = true), store, mutableListOf())

        assertEquals("stopping", manager.snapshotData()["managerState"])
        assertTrue(File(dir, EngineLaunchRequest.STOP_FILE_NAME).isFile)
        // Idempotent abort keeps the already scheduled stop timeout.
        val result = manager.abort(id)
        assertTrue(result.ok)
        assertEquals(id, (result.data as Map<*, *>)["requestId"])
    }

    @Test
    fun restoreRejectsTraversalInstanceId() {
        val store = InMemoryLaunchRecordStore().apply {
            save(LaunchRecord("req-instance-1", "..", "RUNNING", 1L))
        }
        val manager = manager(FakeChecker(alive = true), store, mutableListOf())
        assertEquals("idle", manager.stateData()["state"])
        assertNull(store.load())
    }

    @Test
    fun launchUsesSelectedInstanceDirectoryAndRejectsUnknownInstance() {
        val instances = InstanceStore(filesDir)
        val created = instances.create("Survival", "QUICK")
        assertTrue(created.ok)
        val instanceId = (created.data as Map<*, *>)["id"] as String
        assertTrue(instances.select(instanceId).ok)

        val events = CopyOnWriteArrayList<Pair<String, Any>>()
        val manager = manager(
            FakeChecker(),
            InMemoryLaunchRecordStore(),
            events,
            instanceStore = instances,
        )
        val requestId = launchId(manager.launch(JsonObject(), EngineLaunchOptions()))
        assertTrue(File(filesDir, "profiles/$instanceId").isDirectory)
        assertTrue(File(filesDir, "profiles/$instanceId/options.txt").isFile)
        assertTrue(File(filesDir, "profiles/$instanceId/horizon-mods").isDirectory)
        // Server-side unknown ids are refused instead of silently creating a profile.
        val unknown = InstanceStore(filesDir)
        val manager2 = manager(
            FakeChecker(),
            InMemoryLaunchRecordStore(),
            mutableListOf(),
            instanceStore = unknown,
        )
        val args = JsonObject().apply { addProperty("instanceId", "missing-instance") }
        assertEquals("E_NOT_FOUND", manager2.launch(args, EngineLaunchOptions()).errorCode)
        assertTrue(requestId.isNotEmpty())
    }

    @Test
    fun staleRecordWithoutDirectoryReturnsToIdle() {
        val store = InMemoryLaunchRecordStore().apply {
            save(LaunchRecord("missing-request", "default", "RUNNING", 1L))
        }
        val manager = manager(FakeChecker(), store, mutableListOf())
        assertEquals("idle", manager.stateData()["state"])
        assertNull(store.load())
    }

    @Test
    fun launchForwardsValidatedServerAddressToEngineRequest() {
        fun requestFor(args: JsonObject): JsonObject {
            val captured = ArrayList<String>()
            val manager = manager(
                FakeChecker(),
                InMemoryLaunchRecordStore(),
                mutableListOf(),
                onStart = { captured += it },
            )
            launchId(manager.launch(args, EngineLaunchOptions()))
            assertEquals(1, captured.size)
            return JsonParser.parseString(captured.single()).asJsonObject
        }

        val stringAddress = requestFor(JsonObject().apply { addProperty("server", "PLAY.Example.org") })
        assertEquals("play.example.org:25565", stringAddress.get("server").asString)

        val objectAddress = requestFor(
            JsonObject().apply {
                add("server", JsonObject().apply {
                    addProperty("name", "Example")
                    addProperty("address", "mc.example.org:25570")
                })
            },
        )
        assertEquals("mc.example.org:25570", objectAddress.get("server").asString)

        val aliasAddress = requestFor(JsonObject().apply { addProperty("serverId", "alias.example.org") })
        assertEquals("alias.example.org:25565", aliasAddress.get("server").asString)

        val noServer = requestFor(JsonObject())
        assertEquals("", noServer.get("server").asString)
    }

    @Test
    fun launchRejectsInvalidServerAddressesAsInvalidArgument() {
        for (bad in listOf("bad address", "host..example.org", "../escape", "host:70000", "http://x/")) {
            val manager = manager(FakeChecker(), InMemoryLaunchRecordStore(), mutableListOf())
            val result = manager.launch(JsonObject().apply { addProperty("server", bad) }, EngineLaunchOptions())
            assertEquals("E_INVALID_ARGUMENT", result.errorCode)
        }
        val manager = manager(FakeChecker(), InMemoryLaunchRecordStore(), mutableListOf())
        val objectResult = manager.launch(
            JsonObject().apply { add("server", JsonObject().apply { addProperty("name", "NoAddress") }) },
            EngineLaunchOptions(),
        )
        assertEquals("E_INVALID_ARGUMENT", objectResult.errorCode)
    }
}
