package dev.horizonlauncher.app.bridge

import com.google.gson.JsonElement
import com.google.gson.JsonObject

data class EngineLaunchOptions(
    val backend: Backend = Backend.VULKAN,
    val mode: Mode = Mode.BATCHED,
    val present: Present = Present.AUTO,
    val msaa: Msaa = Msaa.OFF,
    val shaderCache: Boolean = false,
    val validation: Boolean = false,
    val postProcessing: Boolean = true,
    val reflections: Boolean = true,
    val ao: Boolean = true,
) {
    enum class Backend { VULKAN, WGPU }
    enum class Mode { BATCHED, COMPAT }
    enum class Present { AUTO, FIFO, IMMEDIATE, MAILBOX }
    enum class Msaa { OFF, TWO_X, FOUR_X }

    companion object {
        fun parse(element: JsonElement?): EngineLaunchOptions {
            if (element == null) return EngineLaunchOptions()
            if (!element.isJsonObject) {
                throw EngineLaunchOptionsException("options must be a JSON object")
            }

            val json = element.asJsonObject
            return EngineLaunchOptions(
                backend = json.enumValue("backend", Backend.VULKAN),
                mode = json.enumValue("mode", Mode.BATCHED),
                present = json.enumValue("present", Present.AUTO),
                msaa = json.msaaValue(),
                shaderCache = json.booleanValue("shaderCache", false),
                validation = json.booleanValue("validation", false),
                postProcessing = json.booleanValue("postProcessing", true),
                reflections = json.booleanValue("reflections", true),
                ao = json.booleanValue("ao", true),
            )
        }

        fun hasLegacyShaderPack(element: JsonElement?): Boolean {
            val json = element?.takeIf { it.isJsonObject }?.asJsonObject ?: return false
            val value = json.get("shaderPack") ?: return false
            return !value.isJsonNull
        }

        private inline fun <reified T : Enum<T>> JsonObject.enumValue(
            name: String,
            default: T,
        ): T {
            val value = get(name) ?: return default
            if (!value.isJsonPrimitive || !value.asJsonPrimitive.isString) {
                throw EngineLaunchOptionsException("options.$name must be a string")
            }

            val raw = value.asString
            return enumValues<T>().firstOrNull { it.name == raw }
                ?: throw EngineLaunchOptionsException(
                    "options.$name must be one of ${enumValues<T>().joinToString()}",
                )
        }

        private fun JsonObject.msaaValue(): Msaa {
            val value = get("msaa") ?: return Msaa.OFF
            if (!value.isJsonPrimitive || !value.asJsonPrimitive.isString) {
                throw EngineLaunchOptionsException("options.msaa must be a string")
            }
            return when (value.asString) {
                "OFF" -> Msaa.OFF
                "2X" -> Msaa.TWO_X
                "4X" -> Msaa.FOUR_X
                else -> throw EngineLaunchOptionsException(
                    "options.msaa must be one of OFF, 2X, 4X",
                )
            }
        }

        private fun JsonObject.booleanValue(name: String, default: Boolean): Boolean {
            val value = get(name) ?: return default
            if (!value.isJsonPrimitive || !value.asJsonPrimitive.isBoolean) {
                throw EngineLaunchOptionsException("options.$name must be a boolean")
            }
            return value.asBoolean
        }
    }
}

class EngineLaunchOptionsException(message: String) : IllegalArgumentException(message)
