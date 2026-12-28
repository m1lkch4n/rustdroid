package dev.horizonlauncher.app

import android.app.Activity
import android.app.NativeActivity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Display
import android.view.Surface
import android.view.SurfaceHolder
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.google.gson.JsonParser
import dev.horizonlauncher.app.bridge.EngineLaunchRequest
import java.io.File
import java.io.RandomAccessFile

/**
 * `:engine` NativeActivity shell.
 *
 * Back/abort only request a cooperative stop (stop marker) and wait for the
 * engine's terminal event or process exit; the Activity is finished afterwards
 * by the engine exit or by a bounded fallback timeout (03_ENGINE_LIFECYCLE §4 B2).
 */
class GameActivity : NativeActivity() {
    private var requestId: String? = null
    private var stopFile: File? = null
    private var eventFile: File? = null
    private var receiverRegistered = false
    private var waitingForStop = false
    private var backCallback: Any? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private val abortReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val activeRequestId = requestId ?: return
            if (intent.getStringExtra(EXTRA_REQUEST_ID) == activeRequestId) {
                requestStopAndWait()
            }
        }
    }
    private val stopWatchdog = object : Runnable {
        override fun run() {
            if (!waitingForStop) return
            if (hasTerminalEvent() || stopDeadlinePassed()) {
                waitingForStop = false
                if (!isFinishing) finish()
                return
            }
            mainHandler.postDelayed(this, STOP_POLL_INTERVAL_MS)
        }
    }
    private var stopDeadline = 0L

    @Volatile
    private var preferredRefreshHz = 0

    @Volatile
    private var targetRefreshRate = 0f
    private var surfaceHolder: SurfaceHolder? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        readRequestPaths()
        super.onCreate(savedInstanceState)
        configureImmersiveMode()
        applyHighRefreshRate(this, preferredRefreshHz)
        ContextCompat.registerReceiver(
            this,
            abortReceiver,
            IntentFilter(ACTION_ABORT),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        receiverRegistered = true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) registerBackCallback()
    }

    override fun onResume() {
        super.onResume()
        applyHighRefreshRate(this, preferredRefreshHz)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            configureImmersiveMode()
            applyHighRefreshRate(this, preferredRefreshHz)
        }
    }

    override fun surfaceCreated(holder: SurfaceHolder) {
        super.surfaceCreated(holder)
        surfaceHolder = holder
        applySurfaceFrameRate(holder, targetRefreshRate)
    }

    override fun surfaceDestroyed(holder: SurfaceHolder) {
        if (surfaceHolder === holder) surfaceHolder = null
        super.surfaceDestroyed(holder)
    }

    @Deprecated("Used before Android 13; predictive back uses OnBackInvokedCallback")
    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            requestStopAndWait()
        } else {
            // The platform callback handles 33+; never let Back skip the stop path.
            requestStopAndWait()
        }
    }

    override fun onDestroy() {
        requestStop()
        waitingForStop = false
        mainHandler.removeCallbacks(stopWatchdog)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) unregisterBackCallback()
        backCallback = null
        if (receiverRegistered) unregisterReceiver(abortReceiver)
        super.onDestroy()
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun registerBackCallback() {
        val callback = OnBackInvokedCallback { requestStopAndWait() }
        backCallback = callback
        onBackInvokedDispatcher.registerOnBackInvokedCallback(
            OnBackInvokedDispatcher.PRIORITY_DEFAULT,
            callback,
        )
    }

    @androidx.annotation.RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun unregisterBackCallback() {
        val callback = backCallback as? OnBackInvokedCallback ?: return
        onBackInvokedDispatcher.unregisterOnBackInvokedCallback(callback)
    }

    private fun readRequestPaths() {
        val payload = intent.getStringExtra(EngineLaunchRequest.INTENT_EXTRA) ?: return
        val json = runCatching { JsonParser.parseString(payload) }
            .getOrNull()
            ?.takeIf { it.isJsonObject }
            ?.asJsonObject
            ?: return
        val id = json.get("requestId")
            ?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }
            ?.asString
            ?: return
        if (!EngineLaunchRequest.isValidRequestId(id)) return
        val requestDir = EngineLaunchRequest.requestDirectory(filesDir, id).canonicalFile
        val root = requestDir.toPath()

        fun privateFile(name: String, expectedName: String): File? {
            val raw = json.get(name)
                ?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }
                ?.asString
                ?: return null
            val candidate = File(raw).canonicalFile
            if (candidate.name != expectedName) return null
            if (!candidate.toPath().startsWith(root)) return null
            if (candidate.parentFile?.canonicalFile != requestDir) return null
            return candidate
        }

        requestId = id
        stopFile = privateFile("stopFile", EngineLaunchRequest.STOP_FILE_NAME)
        eventFile = privateFile("eventFile", EngineLaunchRequest.EVENT_FILE_NAME)
    }

    private fun requestStop() {
        try {
            stopFile?.createNewFile()
        } catch (_: Exception) {
            // The engine also checks the stop marker sent by the launcher.
        }
    }

    private fun requestStopAndWait() {
        requestStop()
        if (waitingForStop) return
        waitingForStop = true
        stopDeadline = System.currentTimeMillis() + STOP_FALLBACK_MS
        mainHandler.postDelayed(stopWatchdog, STOP_POLL_INTERVAL_MS)
    }

    private fun stopDeadlinePassed(): Boolean = System.currentTimeMillis() >= stopDeadline

    private fun hasTerminalEvent(): Boolean {
        val file = eventFile ?: return false
        return try {
            RandomAccessFile(file, "r").use { raf ->
                val length = raf.length().coerceAtMost(MAX_TERMINAL_SCAN_BYTES)
                val bytes = ByteArray(length.toInt())
                raf.readFully(bytes)
                val text = String(bytes, Charsets.UTF_8)
                TERMINAL_STATE_PATTERN.containsMatchIn(text)
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun configureImmersiveMode() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsetsCompat.Type.systemBars())
        }
    }

    companion object {
        const val ACTION_ABORT = "dev.horizonlauncher.app.action.ABORT_GAME"
        const val EXTRA_REQUEST_ID = "dev.horizonlauncher.app.extra.REQUEST_ID"
        private const val STOP_POLL_INTERVAL_MS = 300L
        private const val STOP_FALLBACK_MS = 25_000L
        private const val MAX_TERMINAL_SCAN_BYTES = 256L * 1024
        private const val TAG = "HorizonDisplay"
        private val TERMINAL_STATE_PATTERN =
            Regex("\"gameState\"\\s*:\\s*\"(done|error)\"")

        /**
         * Entry point for the engine's `platform::apply_high_refresh_rate`.
         *
         * The JNI call resolves exactly
         * `applyHighRefreshRate(Landroid/app/Activity;I)V` on the Activity class,
         * so keep this signature (static, [Activity] + int, returns void).
         */
        @JvmStatic
        fun applyHighRefreshRate(activity: Activity, preferredHz: Int) {
            if (activity is GameActivity) activity.preferredRefreshHz = preferredHz
            activity.runOnUiThread {
                try {
                    val window = activity.window ?: return@runOnUiThread
                    val display = resolveDisplay(activity) ?: return@runOnUiThread
                    val current = display.mode
                    val modes = display.supportedModes.map {
                        DisplayModeInfo(
                            modeId = it.modeId,
                            width = it.physicalWidth,
                            height = it.physicalHeight,
                            refreshRate = it.refreshRate,
                        )
                    }
                    val best = DisplayModeChooser.choose(
                        currentWidth = current?.physicalWidth ?: 0,
                        currentHeight = current?.physicalHeight ?: 0,
                        modes = modes,
                        preferredHz = preferredHz,
                    )
                    val attributes = window.attributes
                    val targetModeId = best?.modeId ?: attributes.preferredDisplayModeId
                    val targetRate = best?.refreshRate
                        ?: if (preferredHz > 0) preferredHz.toFloat() else attributes.preferredRefreshRate
                    if (attributes.preferredDisplayModeId != targetModeId ||
                        kotlin.math.abs(attributes.preferredRefreshRate - targetRate) > 0.01f
                    ) {
                        attributes.preferredDisplayModeId = targetModeId
                        attributes.preferredRefreshRate = targetRate
                        window.setAttributes(attributes)
                    }
                    if (activity is GameActivity) {
                        activity.targetRefreshRate = targetRate
                        applySurfaceFrameRate(activity.surfaceHolder, targetRate)
                    }
                    Log.i(
                        TAG,
                        "display mode ${best?.modeId ?: "unchanged"} ${targetRate} Hz " +
                            "(preferred=$preferredHz, available=${modes.joinToString("/") { it.refreshRate.toString() }})",
                    )
                } catch (t: Throwable) {
                    Log.w(TAG, "could not apply high refresh rate: ${t.javaClass.simpleName}")
                }
            }
        }

        @Suppress("DEPRECATION")
        private fun resolveDisplay(activity: Activity): Display? =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                activity.display
            } else {
                activity.windowManager?.defaultDisplay
            }

        private fun applySurfaceFrameRate(holder: SurfaceHolder?, rate: Float) {
            if (holder == null || rate <= 0f || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
            try {
                val surface = holder.surface
                if (surface == null || !surface.isValid) return
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    surface.setFrameRate(
                        rate,
                        Surface.FRAME_RATE_COMPATIBILITY_DEFAULT,
                        Surface.CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS,
                    )
                } else {
                    surface.setFrameRate(rate, Surface.FRAME_RATE_COMPATIBILITY_DEFAULT)
                }
            } catch (_: Throwable) {
                // External/virtual displays may not support frame-rate hints.
            }
        }
    }
}
