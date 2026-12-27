package dev.horizonlauncher.app.bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EngineHostEventMapperTest {
    @Test
    fun mapsAcceptedProgressAndRunningEventsToBridgeContract() {
        val events = EngineHostEventMapper.parse(
            """{"schema":1,"requestId":"req-1","event":"state","gameState":"accepted","bootStage":"REQUEST_ACCEPTED","progress":0}""",
            requestId = "req-1",
            instanceId = "survival",
        )

        assertEquals(listOf("bootStage", "progress", "gameState"), events.map { it.type })
        assertEquals(mapOf("stage" to "REQUEST_ACCEPTED", "instanceId" to "survival"), events[0].payload)
        assertEquals(0, events[1].payload["percent"])
        assertEquals("launching", events[2].payload["state"])

        val running = EngineHostEventMapper.parse(
            """{"schema":1,"requestId":"req-1","event":"state","gameState":"running","bootStage":"RUNNING"}""",
            requestId = "req-1",
            instanceId = "survival",
        )
        assertEquals("running", running.last().payload["state"])
    }

    @Test
    fun acceptsSpacedBootStagesAndKeepsThemOnProgress() {
        val events = EngineHostEventMapper.parse(
            """{"schema":1,"requestId":"req-1","event":"progress","bootStage":"  LOADING   ASSETS  ","progress":42}""",
            "req-1",
            "survival",
        )
        assertEquals(listOf("bootStage", "progress"), events.map { it.type })
        assertEquals("LOADING ASSETS", events[0].payload["stage"])
        assertEquals("LOADING ASSETS", events[1].payload["stage"])
        assertEquals(42, events[1].payload["percent"])

        val accepted = EngineHostEventMapper.parse(
            """{"schema":1,"requestId":"req-1","event":"state","gameState":"accepted","bootStage":"REQUEST_ACCEPTED"}""",
            "req-1",
            "survival",
        )
        assertEquals("REQUEST_ACCEPTED", accepted.first { it.type == "bootStage" }.payload["stage"])
    }

    @Test
    fun rejectsInvalidBootStages() {
        for (garbage in listOf("loading assets", "LOADING ASSETS!", "<script>", "A".repeat(65), "")) {
            val line =
                """{"schema":1,"requestId":"req-1","event":"progress","bootStage":"$garbage","progress":10}"""
            val events = EngineHostEventMapper.parse(line, "req-1", "survival")
            assertFalse("stage should be rejected: $garbage", events.any { it.type == "bootStage" })
        }
    }

    @Test
    fun ignoresMalformedForeignAndUnsupportedEventData() {
        assertTrue(EngineHostEventMapper.parse("not-json", "req-1", "default").isEmpty())
        assertTrue(
            EngineHostEventMapper.parse(
                """{"schema":1,"requestId":"other","event":"state","gameState":"running"}""",
                "req-1",
                "default",
            ).isEmpty(),
        )
        assertTrue(
            EngineHostEventMapper.parse(
                """{"schema":1,"requestId":"req-1","event":"renderer-log","gameState":"running"}""",
                "req-1",
                "default",
            ).isEmpty(),
        )
        val events = EngineHostEventMapper.parse(
            """{"schema":1,"requestId":"req-1","event":"progress","progress":1000,"message":"secret-token"}""",
            "req-1",
            "default",
        )
        assertFalse(events.any { it.type == "progress" })
        assertFalse(events.any { it.payload.values.any { value -> value.toString().contains("secret-token") } })
    }

    @Test
    fun mapsTerminalEventsAndNeverForwardsRawEngineErrorText() {
        val done = EngineHostEventMapper.parse(
            """{"schema":1,"requestId":"req-1","event":"state","gameState":"done","bootStage":"DONE"}""",
            "req-1",
            "default",
        )
        assertEquals("done", done.last().terminalState)

        val failed = EngineHostEventMapper.parse(
            """{"schema":1,"requestId":"req-1","event":"error","gameState":"error","code":"E_ENGINE","message":"private /data/user/0/token=secret"}""",
            "req-1",
            "default",
        )
        assertEquals("error", failed.first { it.type == "gameState" }.terminalState)
        assertEquals("E_ENGINE", failed.last().payload["code"])
        assertFalse(failed.last().payload.values.any { it.toString().contains("secret") })
    }

    @Test
    fun unknownRequestIdRejectionIsSurfacedForTheActiveLaunch() {
        val events = EngineHostEventMapper.parse(
            """{"schema":1,"requestId":"unknown","event":"error","code":"E_INVALID_REQUEST"}""",
            requestId = "req-1",
            instanceId = "default",
        )
        assertEquals(listOf("gameState", "error"), events.map { it.type })
        assertEquals("error", events.first().payload["state"])
        assertEquals("E_INVALID_REQUEST", events.first().payload["code"])
        assertEquals("error", events.first().terminalState)
    }

    @Test
    fun errorEventWithoutGameStateIsStillMapped() {
        val events = EngineHostEventMapper.parse(
            """{"schema":1,"requestId":"req-1","event":"error","code":"E_UNSUPPORTED"}""",
            "req-1",
            "default",
        )
        assertEquals("error", events.first { it.type == "gameState" }.payload["state"])
        assertEquals("E_UNSUPPORTED", events.last().payload["code"])
        assertEquals("error", events.last().terminalState)
    }

    @Test
    fun mapsTelemetryWithoutTouchingStateOrTerminal() {
        val events = EngineHostEventMapper.parse(
            """{"schema":1,"requestId":"req-1","event":"telemetry","fps":118.5,"frameMs":8.44,"displayHz":120.0,"backend":"VULKAN","gameState":null,"bootStage":null,"progress":null,"code":null,"message":null}""",
            requestId = "req-1",
            instanceId = "survival",
        )

        assertEquals(listOf("telemetry"), events.map { it.type })
        val payload = events.single().payload
        assertEquals(118.5, payload["fps"])
        assertEquals(8.44, payload["frameMs"])
        assertEquals(120.0, payload["displayHz"])
        assertEquals("VULKAN", payload["backend"])
        assertEquals("engine", payload["source"])
        assertEquals("survival", payload["instanceId"])
        assertEquals(null, events.single().terminalState)
        assertFalse(payload.containsKey("state"))
    }

    @Test
    fun telemetryWithBrokenValuesKeepsOnlyValidFields() {
        val events = EngineHostEventMapper.parse(
            """{"schema":1,"requestId":"req-1","event":"telemetry","fps":-1,"frameMs":"fast","displayHz":null,"backend":"OPENGL","futureField":{"nested":true}}""",
            "req-1",
            "default",
        )

        assertEquals(listOf("telemetry"), events.map { it.type })
        val payload = events.single().payload
        assertFalse(payload.containsKey("fps"))
        assertFalse(payload.containsKey("frameMs"))
        assertFalse(payload.containsKey("displayHz"))
        assertFalse(payload.containsKey("backend"))
        assertEquals("engine", payload["source"])
        assertEquals(null, events.single().terminalState)
    }

    @Test
    fun telemetryNeverCarriesAGameStateEvenIfTheLineHasOne() {
        val events = EngineHostEventMapper.parse(
            """{"schema":1,"requestId":"req-1","event":"telemetry","fps":60,"gameState":"done","backend":"wgpu"}""",
            "req-1",
            "default",
        )

        assertEquals(listOf("telemetry"), events.map { it.type })
        assertEquals("WGPU", events.single().payload["backend"])
        assertEquals(null, events.single().terminalState)
    }

    @Test
    fun oversizedLinesAreRejectedWithoutParsing() {
        val huge = "x".repeat(EngineHostEventMapper.MAX_LINE_CHARS + 1)
        val line = """{"schema":1,"requestId":"req-1","event":"state","gameState":"running","message":"$huge"}"""
        assertTrue(EngineHostEventMapper.parse(line, "req-1", "default").isEmpty())
    }
}
