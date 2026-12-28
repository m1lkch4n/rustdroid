package dev.horizonlauncher.app

import android.content.BroadcastReceiver
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import android.graphics.Color
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import dev.horizonlauncher.app.trends.DeepLinks
import dev.horizonlauncher.app.trends.PerfThrottle
import dev.horizonlauncher.app.trends.TrendsBridge
import dev.horizonlauncher.app.trends.TrendsLifecycleCommand
import dev.horizonlauncher.app.trends.TrendsLifecycleGate
import dev.horizonlauncher.app.trends.TrendsLifecyclePolicy
import dev.horizonlauncher.app.trends.TrendsMediaCache
import dev.horizonlauncher.app.trends.TrendsPerfPolicy
import dev.horizonlauncher.app.trends.TrendsUserAgent
import dev.horizonlauncher.app.trends.TrendsWebViewClient
import dev.horizonlauncher.app.trends.TrendsWebViewConfig

/**
 * Portrait "MineThreads" app: a separate WebView over the local `/trends.html`
 * bundle (vertical short-video HUD). Back returns to the launcher, which stays
 * landscape and keeps its own WebView state untouched.
 */
class TrendsActivity : ComponentActivity(), ComponentCallbacks2 {
    private lateinit var webView: WebView
    private lateinit var bridge: TrendsBridge
    private lateinit var mediaCache: TrendsMediaCache
    private val lifecycleGate = TrendsLifecycleGate()
    private var screenReceiver: BroadcastReceiver? = null
    private var audioModeListener: Any? = null
    private var activityResumed = false
    private var screenInteractive = true

    private val perfThrottle = PerfThrottle()
    private var memoryPressureLow = false
    private var backgroundLow = false
    private var thermalLow = false
    private var webViewLowMode = false
    private var pageReady = false
    private var deepLinkSlug: String? = null
    private var thermalListener: PowerManager.OnThermalStatusChangedListener? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        configureImmersiveMode()
        title = "RUSTDROID MINETHREADS"
        deepLinkSlug = DeepLinks.fromIntentData(
            intent?.dataString,
            intent?.getStringExtra(DeepLinks.EXTRA_SLUG),
        )
        if (!ExperimentalNoticeGate.isAcknowledged(this)) {
            // Never expose MINETHREADS before the mandatory first-run
            // experimental-shaders notice has been acknowledged.
            runCatching {
                startActivity(
                    Intent(this, MainActivity::class.java)
                        .putExtra(DeepLinks.EXTRA_SLUG, deepLinkSlug)
                        .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                )
            }
            finish()
            return
        }
        webViewLowMode = TrendsPerfPolicy.needsLowWebView(
            runCatching { WebView.getCurrentWebViewPackage()?.versionName }.getOrNull(),
        )

        mediaCache = TrendsMediaCache(java.io.File(applicationContext.filesDir, TrendsMediaCache.DIR_NAME))
        webView = WebView(this).apply {
            setBackgroundColor(Color.rgb(8, 9, 12))
            overScrollMode = View.OVER_SCROLL_NEVER
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                javaScriptCanOpenWindowsAutomatically = false
                setSupportMultipleWindows(false)
                // Loopback HTTP Telegram media/posters must load inside the HTTPS page.
                mixedContentMode = TrendsWebViewConfig.MIXED_CONTENT_MODE
                mediaPlaybackRequiresUserGesture = false
                loadsImagesAutomatically = true
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
                // Keep the HTTP cache for posters/media embeds; never clearCache.
                cacheMode = WebSettings.LOAD_DEFAULT
                // Present as standard Chrome Android (no `; wv)` / `Version/4.0`)
                // so YouTube/TikTok embeds do not trigger sign-in/bot checks.
                userAgentString = TrendsUserAgent.chromeUserAgent(userAgentString)
            }
            webViewClient = TrendsWebViewClient(this@TrendsActivity, mediaCache) { url ->
                pageReady = true
                applyDeepLink()
                applyPerf(force = true)
            }
        }
        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
        bridge = TrendsBridge(
            activity = this,
            webView = webView,
            finishActivity = { finish() },
            cache = mediaCache,
        )
        webView.addJavascriptInterface(bridge, TrendsBridge.JS_INTERFACE_NAME)
        setContentView(webView)
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        webView.post {
            cookieManager.setAcceptThirdPartyCookies(webView, true)
            cookieManager.flush()
        }
        webView.loadUrl(DeepLinks.urlWithSlug(TrendsWebViewClient.TRENDS_URL, deepLinkSlug))
        configureBackHandling()
        registerDeviceSignals()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val slug = DeepLinks.fromIntentData(intent.dataString, intent.getStringExtra(DeepLinks.EXTRA_SLUG))
        if (slug != null) {
            deepLinkSlug = slug
            applyDeepLink()
        }
    }

    private fun registerDeviceSignals() {
        runCatching { application.registerComponentCallbacks(this) }
        // Screen-off pauses immediately; screen-on never resumes by itself.
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                when (intent?.action) {
                    TrendsLifecyclePolicy.ACTION_SCREEN_OFF -> {
                        screenInteractive = false
                        if (lifecycleGate.onScreenOff() == TrendsLifecycleCommand.PAUSE) {
                            pauseForLifecycle()
                        }
                    }
                    TrendsLifecyclePolicy.ACTION_SCREEN_ON -> {
                        screenInteractive = true
                        lifecycleGate.onScreenOn()
                    }
                }
            }
        }
        screenReceiver = receiver
        runCatching {
            val filter = IntentFilter().apply {
                addAction(TrendsLifecyclePolicy.ACTION_SCREEN_OFF)
                addAction(TrendsLifecyclePolicy.ACTION_SCREEN_ON)
            }
            ContextCompat.registerReceiver(
                this,
                receiver,
                filter,
                ContextCompat.RECEIVER_NOT_EXPORTED,
            )
        }
        // Call interruption: AudioManager mode listener exists on API 31+; on API 29-30
        // Activity.onPause is the documented call/background pause path.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            runCatching {
                val audio = getSystemService(AudioManager::class.java) ?: return@runCatching
                val listener = AudioManager.OnModeChangedListener { mode ->
                    runOnUiThread { handleAudioMode(mode) }
                }
                audioModeListener = listener
                audio.addOnModeChangedListener(mainExecutor, listener)
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            runCatching {
                val power = getSystemService(PowerManager::class.java)
                thermalLow = TrendsPerfPolicy.isLowThermal(power.currentThermalStatus)
                val listener = PowerManager.OnThermalStatusChangedListener { status ->
                    thermalLow = TrendsPerfPolicy.isLowThermal(status)
                    runOnUiThread { applyPerf() }
                }
                thermalListener = listener
                power.addThermalStatusListener(listener)
            }
        }
    }

    private fun unregisterDeviceSignals() {
        runCatching { application.unregisterComponentCallbacks(this) }
        screenReceiver?.let { receiver -> runCatching { unregisterReceiver(receiver) } }
        screenReceiver = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val listener = audioModeListener as? AudioManager.OnModeChangedListener
            if (listener != null) {
                runCatching {
                    getSystemService(AudioManager::class.java)?.removeOnModeChangedListener(listener)
                }
            }
        }
        audioModeListener = null
        lifecycleGate.dispose()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val listener = thermalListener
            if (listener != null) {
                runCatching {
                    getSystemService(PowerManager::class.java).removeThermalStatusListener(listener)
                }
            }
            thermalListener = null
        }
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        when {
            level == ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN -> {
                backgroundLow = true
                applyPerf()
            }
            TrendsPerfPolicy.isLowMemoryTrim(level) -> {
                memoryPressureLow = true
                applyPerf()
            }
            TrendsPerfPolicy.clearsMemoryTrim(level) -> {
                memoryPressureLow = false
                backgroundLow = false
                applyPerf()
            }
        }
    }

    override fun onLowMemory() {
        super.onLowMemory()
        memoryPressureLow = true
        applyPerf()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
    }

    override fun onResume() {
        super.onResume()
        activityResumed = true
        screenInteractive = isScreenInteractive()
        runCatching { CookieManager.getInstance().flush() }
        if (backgroundLow) {
            backgroundLow = false
            applyPerf()
        }
        if (lifecycleGate.onActivityResume(screenInteractive) == TrendsLifecycleCommand.RESUME) {
            resumeForLifecycle()
        }
        if (::bridge.isInitialized) bridge.onResume()
        configureImmersiveMode()
    }

    override fun onPause() {
        activityResumed = false
        runCatching { CookieManager.getInstance().flush() }
        if (lifecycleGate.onActivityPause() == TrendsLifecycleCommand.PAUSE) {
            pauseForLifecycle()
        }
        super.onPause()
    }

    override fun onStop() {
        activityResumed = false
        if (lifecycleGate.onActivityPause() == TrendsLifecycleCommand.PAUSE) {
            pauseForLifecycle()
        }
        super.onStop()
    }

    private fun isScreenInteractive(): Boolean = runCatching {
        getSystemService(PowerManager::class.java)?.isInteractive ?: true
    }.getOrDefault(true)

    @Suppress("NewApi")
    private fun handleAudioMode(mode: Int) {
        val interactive = screenInteractive && isScreenInteractive()
        when (lifecycleGate.onAudioMode(mode, activityResumed, interactive)) {
            TrendsLifecycleCommand.PAUSE -> pauseForLifecycle()
            TrendsLifecycleCommand.RESUME -> resumeForLifecycle()
            TrendsLifecycleCommand.NONE -> Unit
        }
    }

    private fun pauseForLifecycle() {
        if (::webView.isInitialized) {
            webView.evaluateJavascript(
                "window.__trendsLifecycle && window.__trendsLifecycle(false);",
                null,
            )
            webView.onPause()
            webView.pauseTimers()
        }
        if (::bridge.isInitialized) bridge.onPause()
    }

    private fun resumeForLifecycle() {
        if (!::webView.isInitialized) return
        webView.onResume()
        webView.resumeTimers()
        webView.evaluateJavascript(
            "window.__trendsLifecycle && window.__trendsLifecycle(true);",
            null,
        )
    }

    override fun onDestroy() {
        unregisterDeviceSignals()
        if (::bridge.isInitialized) bridge.close()
        if (::webView.isInitialized) {
            webView.removeJavascriptInterface(TrendsBridge.JS_INTERFACE_NAME)
            webView.stopLoading()
            webView.destroy()
        }
        super.onDestroy()
    }

    private fun applyPerf(force: Boolean = false) {
        if (!::webView.isInitialized || !pageReady) return
        val low = webViewLowMode || memoryPressureLow || backgroundLow || thermalLow
        val next = perfThrottle.next(low, force) ?: return
        runCatching {
            webView.evaluateJavascript(TrendsPerfPolicy.perfJs(next), null)
        }
    }

    /** After the page loads, hand a deep-linked slug to the UI (or keep it in the hash). */
    private fun applyDeepLink() {
        val slug = deepLinkSlug ?: return
        if (!pageReady || !::webView.isInitialized) return
        val script = DeepLinks.openServerJs(slug)
        if (script.isNotEmpty()) {
            runCatching { webView.evaluateJavascript(script, null) }
        }
    }

    private fun configureImmersiveMode() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
    }

    private fun configureBackHandling() {
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (!::webView.isInitialized) {
                        finish()
                        return
                    }
                    webView.evaluateJavascript(
                        "(function(){try{return window.__trendsBack?.() === true;}catch(_){return false;}})()",
                    ) { result ->
                        if (result == "true") return@evaluateJavascript
                        finish()
                    }
                }
            },
        )
    }
}
