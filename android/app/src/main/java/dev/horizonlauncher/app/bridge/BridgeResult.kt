package dev.horizonlauncher.app.bridge

data class BridgeResult(
    val ok: Boolean,
    val data: Any? = null,
    val errorCode: String? = null,
    val errorMessage: String? = null,
) {
    fun toContractMap(): Map<String, Any?> = if (ok) {
        mapOf("ok" to true, "data" to data)
    } else {
        mapOf(
            "ok" to false,
            "error" to mapOf("code" to errorCode, "message" to errorMessage),
        )
    }

    companion object {
        fun success(data: Any?) = BridgeResult(ok = true, data = data)
        fun error(code: String, message: String) =
            BridgeResult(ok = false, errorCode = code, errorMessage = message)
    }
}
