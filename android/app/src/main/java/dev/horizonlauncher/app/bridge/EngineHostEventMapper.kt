package dev.horizonlauncher.app.bridge

import com.google.gson.JsonElement
import com.google.gson.JsonParser

internal data class EngineUiEvent(
    val type: String,
    val payload: Map<String, Any>,
    val terminalState: String? = null,
)

internal object EngineHostEventMapper {
    const val MAX_LINE_CHARS = 16 * 1024
    private val WHITESPACE_RUN = Regex("\\s+")
    private const val UNKNOWN_REQUEST_ID = "unknown"
    private val allowedEvents = setOf("state", "stage", "progress", "telemetry", "error")
    private val allowedStates =
        setOf("accepted", "downloading", "preparing", "launching", "running", "done", "error")
    private val allowedErrorCodes = setOf("E_INVALID_REQUEST", "E_UNSUPPORTED", "E_ENGINE")
    private val allowedBackends = setOf("VULKAN", "WGPU")

    fun parse(line: String, requestId: String, instanceId: String): List<EngineUiEvent> {
        if (line.length > MAX_LINE_CHARS) return emptyList()
        val event = runCatching { JsonParser.parseString(line) }
            .getOrNull()
            ?.takeIf(JsonElement::isJsonObject)
            ?.asJsonObject
            ?: return emptyList()

        if (event.intValue("schema") != 1) return emptyList()
        val rawRequestId = event.stringValue("requestId") ?: return emptyList()
        val rejected = rawRequestId == UNKNOWN_REQUEST_ID
        if (!rejected && rawRequestId != requestId) return emptyList()
        if (event.stringValue("event") !in allowedEvents) return emptyList()

        val mapped = mutableListOf<EngineUiEvent>()
        if (rejected) {
            val code = event.stringValue("code")
                ?.takeIf { it in allowedErrorCodes }
                ?: "E_ENGINE"
            mapped += EngineUiEvent(
                "gameState",
                mapOf("state" to "error", "instanceId" to instanceId, "code" to code),
                terminalState = "error",
            )
            mapped += EngineUiEvent(
                "error",
                mapOf(
                    "code" to code,
                    "message" to "The engine rejected the launch request",
                    "fatal" to true,
                ),
                terminalState = "error",
            )
            return mapped
        }

        // Telemetry is a live metric sample: it never carries a state, stage or
        // terminal meaning, so it is mapped on its own and returns early.
        if (event.stringValue("event") == "telemetry") {
            return listOf(mapTelemetry(event, instanceId))
        }

        // HOST stages are uppercase tokens, but the engine may separate words
        // with spaces ("LOADING ASSETS"). Trim and collapse whitespace; the UI
        // normalizes spaces/hyphens to '_' (prototype/src/lib/lifecycle.js).
        val stage = event.stringValue("bootStage")
            ?.trim()
            ?.replace(WHITESPACE_RUN, " ")
            ?.takeIf {
                it.isNotEmpty() && it.length <= 64 && it.all { c ->
                    c in 'A'..'Z' || c in '0'..'9' || c == '_' || c == ' '
                }
            }
        if (stage != null) {
            mapped += EngineUiEvent(
                "bootStage",
                mapOf("stage" to stage, "instanceId" to instanceId),
            )
        }

        val progress = event.intValue("progress")?.takeIf { it in 0..100 }
        if (progress != null) {
            mapped += EngineUiEvent(
                "progress",
                mapOf(
                    "percent" to progress,
                    "instanceId" to instanceId,
                ) + listOfNotNull(stage?.let { "stage" to it }).toMap(),
            )
        }

        val rawState = event.stringValue("gameState")
            ?: if (event.stringValue("event") == "error") "error" else null
        val state = when (rawState) {
            "accepted" -> "launching"
            "downloading", "preparing", "launching", "running", "done", "error" -> rawState
            else -> null
        }
        if (state != null && state in allowedStates) {
            mapped += EngineUiEvent(
                "gameState",
                mapOf("state" to state, "instanceId" to instanceId),
                terminalState = state.takeIf { it == "done" || it == "error" },
            )
            if (state == "error") {
                val code = event.stringValue("code")
                    ?.takeIf { it in allowedErrorCodes }
                    ?: "E_ENGINE"
                mapped += EngineUiEvent(
                    "error",
                    mapOf(
                        "code" to code,
                        "message" to safeErrorMessage(code),
                        "fatal" to true,
                    ),
                    terminalState = "error",
                )
            }
        }
        return mapped
    }

    private fun mapTelemetry(event: com.google.gson.JsonObject, instanceId: String): EngineUiEvent {
        val payload = mutableMapOf<String, Any>(
            "source" to "engine",
            "instanceId" to instanceId,
        )
        event.doubleValue("fps")?.let { payload["fps"] = it }
        event.doubleValue("frameMs")?.let { payload["frameMs"] = it }
        event.doubleValue("displayHz")?.let { payload["displayHz"] = it }
        event.stringValue("backend")
            ?.uppercase()
            ?.takeIf { it in allowedBackends }
            ?.let { payload["backend"] = it }
        return EngineUiEvent("telemetry", payload)
    }

    private fun safeErrorMessage(code: String): String = when (code) {
        "E_INVALID_REQUEST" -> "The engine rejected the launch request"
        "E_UNSUPPORTED" -> "The engine does not support a requested option"
        else -> "The game engine stopped unexpectedly"
    }

    private fun com.google.gson.JsonObject.stringValue(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun com.google.gson.JsonObject.intValue(name: String): Int? =
        get(name)?.takeIf {
            it.isJsonPrimitive && it.asJsonPrimitive.isNumber
        }?.let { runCatching { it.asInt }.getOrNull() }

    private fun com.google.gson.JsonObject.doubleValue(name: String): Double? =
        get(name)?.takeIf {
            it.isJsonPrimitive && it.asJsonPrimitive.isNumber
        }?.let { runCatching { it.asDouble }.getOrNull() }
            ?.takeIf { it.isFinite() && it >= 0.0 }
}
