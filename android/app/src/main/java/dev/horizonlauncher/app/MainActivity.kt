package dev.horizonlauncher.app

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import dev.horizonlauncher.app.auth.AuthRepository
import dev.horizonlauncher.app.auth.EncryptedTokenStore
import dev.horizonlauncher.app.auth.MinecraftAuthService
import dev.horizonlauncher.app.auth.MinecraftSessionRefresher
import dev.horizonlauncher.app.auth.MsalAccountProvider
import dev.horizonlauncher.app.auth.OfflineDevAccountProvider
import dev.horizonlauncher.app.auth.ProfileStore
import dev.horizonlauncher.app.bridge.BridgeResult
import dev.horizonlauncher.app.bridge.LocalAssetWebViewClient
import dev.horizonlauncher.app.bridge.NativeBridge
import dev.horizonlauncher.app.bridge.PickedInstanceFile
import dev.horizonlauncher.app.media.WallpaperStore
import dev.horizonlauncher.app.trends.DeepLinks
import android.provider.OpenableColumns

class MainActivity : ComponentActivity() {
    private lateinit var webView: WebView
    private lateinit var authRepository: AuthRepository
    private lateinit var nativeBridge: NativeBridge
    private lateinit var wallpaperStore: WallpaperStore
    private var warmTrendsWebView: WebView? = null
    private var pendingDeepLinkSlug: String? = null

    private var pendingWallpaper: ((BridgeResult) -> Unit)? = null
    private val openWallpaper =
        registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            completeWallpaperPick(uri)
        }
    private var pendingInstancePick: ((PickedInstanceFile?) -> Unit)? = null
    private val openInstanceFile =
        registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            completeInstancePick(uri)
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        configureImmersiveMode()

        val tokenStore = EncryptedTokenStore(applicationContext)
        val profileStore = ProfileStore(applicationContext)
        val authProvider = createAccountProvider(tokenStore, profileStore)
        val minecraftAuthService = MinecraftAuthService()
        authRepository = AuthRepository(
            provider = authProvider,
            tokenStore = tokenStore,
            profileStore = profileStore,
            refresher = MinecraftSessionRefresher { microsoftToken ->
                val freshToken = (authProvider as? MsalAccountProvider)
                    ?.freshMicrosoftAccessToken()
                    ?.takeIf { it.isNotBlank() }
                minecraftAuthService.authenticate(freshToken ?: microsoftToken)
            },
            emit = { type, payload -> emitNativeEvent(type, payload) },
        )
        wallpaperStore = WallpaperStore(applicationContext)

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
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                mediaPlaybackRequiresUserGesture = false
                loadsImagesAutomatically = true
            }
            webViewClient = LocalAssetWebViewClient(this@MainActivity, wallpaperStore)
        }

        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        nativeBridge = NativeBridge(
            activity = this,
            webView = webView,
            authRepository = authRepository,
            wallpaperSource = wallpaperStore,
            pickWallpaper = ::pickWallpaper,
            instanceFilePicker = ::pickInstanceFile,
            onExperimentalNoticeAcknowledged = ::flushPendingDeepLink,
        )
        webView.addJavascriptInterface(nativeBridge, NativeBridge.JS_INTERFACE_NAME)
        setContentView(webView)
        webView.loadUrl(LocalAssetWebViewClient.START_URL)
        configureBackHandling()
        scheduleTrendsWebViewWarmup()
        DeepLinks.fromIntentData(
            intent?.dataString,
            intent?.getStringExtra(DeepLinks.EXTRA_SLUG),
        )?.let(::openTrendsDeepLink)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        DeepLinks.fromIntentData(
            intent.dataString,
            intent.getStringExtra(DeepLinks.EXTRA_SLUG),
        )?.let(::openTrendsDeepLink)
    }

    private fun openTrendsDeepLink(slug: String) {
        if (!ExperimentalNoticeGate.isAcknowledged(this)) {
            // The first-run experimental-shaders notice must be acknowledged
            // before any MINETHREADS surface opens (deep links included).
            pendingDeepLinkSlug = slug
            return
        }
        runCatching {
            startActivity(
                Intent(this, TrendsActivity::class.java)
                    .putExtra(DeepLinks.EXTRA_SLUG, slug),
            )
        }
    }

    private fun flushPendingDeepLink() {
        val slug = pendingDeepLinkSlug ?: return
        if (!ExperimentalNoticeGate.isAcknowledged(this)) return
        pendingDeepLinkSlug = null
        openTrendsDeepLink(slug)
    }

    /** Low-priority hidden WebView warms Chromium without loading the app or network. */
    private fun scheduleTrendsWebViewWarmup() {
        Handler(Looper.getMainLooper()).postDelayed({
            if (isFinishing || isDestroyed || warmTrendsWebView != null) return@postDelayed
            runCatching {
                val warm = WebView(applicationContext)
                warm.setBackgroundColor(Color.rgb(8, 9, 12))
                warm.settings.javaScriptEnabled = false
                warm.settings.blockNetworkLoads = true
                warm.loadUrl("about:blank")
                warmTrendsWebView = warm
            }
        }, WARMUP_DELAY_MS)
    }

    override fun onResume() {
        super.onResume()
        if (::webView.isInitialized) webView.onResume()
        if (::nativeBridge.isInitialized) nativeBridge.onLauncherResumed()
        dev.horizonlauncher.app.trends.TrendsPendingStore.consume(this)?.let { payload ->
            if (::nativeBridge.isInitialized) nativeBridge.emit("trends.return", payload)
        }
        configureImmersiveMode()
    }

    override fun onPause() {
        if (::nativeBridge.isInitialized) nativeBridge.onLauncherPaused()
        if (::webView.isInitialized) webView.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        if (::nativeBridge.isInitialized) nativeBridge.close()
        pendingWallpaper = null
        pendingInstancePick = null
        warmTrendsWebView?.let { runCatching { it.destroy() } }
        warmTrendsWebView = null
        if (::webView.isInitialized) {
            webView.removeJavascriptInterface(NativeBridge.JS_INTERFACE_NAME)
            webView.stopLoading()
            webView.destroy()
        }
        super.onDestroy()
    }

    private fun createAccountProvider(
        tokenStore: EncryptedTokenStore,
        profileStore: ProfileStore,
    ): dev.horizonlauncher.app.auth.AccountProvider {
        val offline = { OfflineDevAccountProvider(allowSignIn = BuildConfig.DEBUG) }
        return when (BuildConfig.HORIZON_AUTH_MODE) {
            "offline" -> offline()
            "msal" -> MsalAccountProvider(this, tokenStore, profileStore)
            else -> if (BuildConfig.HORIZON_AUTH_CONFIGURED) {
                MsalAccountProvider(this, tokenStore, profileStore)
            } else {
                offline()
            }
        }
    }

    private fun pickWallpaper(callback: (BridgeResult) -> Unit) {
        if (pendingWallpaper != null) {
            callback(BridgeResult.error("E_BUSY", "Another wallpaper picker is already open"))
            return
        }
        pendingWallpaper = callback
        try {
            openWallpaper.launch(arrayOf("image/*", "video/*"))
        } catch (_: Exception) {
            pendingWallpaper = null
            callback(BridgeResult.error("E_MEDIA", "Could not open the file picker"))
        }
    }

    private fun pickInstanceFile(kind: String, callback: (PickedInstanceFile?) -> Unit) {
        if (pendingInstancePick != null) {
            callback(null)
            return
        }
        pendingInstancePick = callback
        try {
            // Extension (.jar/.zip) is validated natively; pickers report jars inconsistently.
            openInstanceFile.launch(arrayOf("*/*"))
        } catch (_: Exception) {
            pendingInstancePick = null
            callback(null)
        }
    }

    private fun completeInstancePick(uri: Uri?) {
        val callback = pendingInstancePick ?: return
        pendingInstancePick = null
        if (uri == null) {
            callback(null)
            return
        }
        var name: String? = null
        var size = -1L
        runCatching {
            contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                val nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (cursor.moveToFirst()) {
                    if (nameColumn >= 0 && !cursor.isNull(nameColumn)) {
                        name = cursor.getString(nameColumn)
                    }
                    if (sizeColumn >= 0 && !cursor.isNull(sizeColumn)) {
                        size = cursor.getLong(sizeColumn)
                    }
                }
            }
        }
        if (size <= 0) {
            size = runCatching {
                contentResolver.openAssetFileDescriptor(uri, "r")?.use { it.length }
            }.getOrNull() ?: -1L
        }
        val resolver = contentResolver
        callback(
            PickedInstanceFile(name, size) {
                runCatching { resolver.openInputStream(uri) }.getOrNull()
            },
        )
    }

    private fun completeWallpaperPick(uri: Uri?) {
        val callback = pendingWallpaper ?: return
        pendingWallpaper = null
        if (uri == null) {
            callback(BridgeResult.success(null))
            return
        }
        val granted = runCatching {
            contentResolver.takePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION,
            )
        }.isSuccess
        if (!granted) {
            callback(
                BridgeResult.error(
                    "E_PERMISSION",
                    "The selected file cannot be kept across restarts",
                ),
            )
            return
        }
        val result = wallpaperStore.adopt(uri)
        if (!result.ok) {
            runCatching {
                contentResolver.releasePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION,
                )
            }
            callback(BridgeResult.error(result.code ?: "E_MEDIA", result.message ?: "Invalid media"))
            return
        }
        val media = wallpaperStore.currentMedia()
        callback(
            BridgeResult.success(
                media?.let {
                    mapOf("name" to it.name, "kind" to it.kind, "size" to it.size, "url" to it.url)
                },
            ),
        )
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
                        "(function(){try{return window.__horizonOnBack?.() === true;}catch(_){return false;}})()",
                    ) { result ->
                        if (result == "true") return@evaluateJavascript
                        if (webView.canGoBack()) {
                            webView.goBack()
                        } else {
                            finish()
                        }
                    }
                }
            },
        )
    }

    private fun emitNativeEvent(type: String, payload: Any) {
        if (!::webView.isInitialized) return
        webView.post { nativeBridge.emit(type, payload) }
    }

    private companion object {
        const val WARMUP_DELAY_MS = 1200L
    }

}
