package dev.horizonlauncher.app.bridge

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.wifi.WifiManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.google.gson.Gson
import com.google.gson.GsonBuilder
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import dev.horizonlauncher.app.BuildConfig
import dev.horizonlauncher.app.GameActivity
import dev.horizonlauncher.app.TrendsActivity
import dev.horizonlauncher.app.auth.AuthMode
import dev.horizonlauncher.app.trends.TrendsPendingStore
import dev.horizonlauncher.app.worlds.WorldsStore
import dev.horizonlauncher.app.auth.AuthRepository
import dev.horizonlauncher.app.media.WallpaperBridgeSource
import dev.horizonlauncher.app.servers.CatalogException
import dev.horizonlauncher.app.servers.LanDiscovery
import dev.horizonlauncher.app.servers.LanMulticastLock
import dev.horizonlauncher.app.servers.RateLimitException
import dev.horizonlauncher.app.servers.SavedServersStore
import dev.horizonlauncher.app.servers.ServerAddressException
import dev.horizonlauncher.app.servers.ServerEntry
import dev.horizonlauncher.app.servers.ServerPingException
import dev.horizonlauncher.app.servers.ServersBackend
import java.io.File
import java.util.concurrent.Executors

class NativeBridge(
    private val activity: Activity,
    private val webView: WebView,
    private val authRepository: AuthRepository,
    private val wallpaperSource: WallpaperBridgeSource? = null,
    private val pickWallpaper: (((BridgeResult) -> Unit) -> Unit)? = null,
    private val instanceFilePicker: (((kind: String, callback: (PickedInstanceFile?) -> Unit) -> Unit))? = null,
    private val onExperimentalNoticeAcknowledged: () -> Unit = {},
) {
    private val gson: Gson = GsonBuilder().serializeNulls().create()
    private val settingsStore = SettingsStore(activity.applicationContext)
    private val serversBackend = ServersBackend(
        assetsLoader = { loadCatalogSnapshot() },
        filesDir = File(activity.applicationContext.filesDir, "servers"),
        remoteCatalogUrl = BuildConfig.HORIZON_CATALOG_URL,
        lan = LanDiscovery(
            lockFactory = {
                val wifi = activity.applicationContext
                    .getSystemService(Context.WIFI_SERVICE) as? WifiManager
                val lock = wifi?.createMulticastLock("horizon-lan")?.apply {
                    setReferenceCounted(false)
                } ?: return@LanDiscovery null
                object : LanMulticastLock {
                    override fun acquire() {
                        lock.acquire()
                    }

                    override fun release() {
                        if (lock.isHeld) lock.release()
                    }
                }
            },
        ),
    )
    private val serversExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "horizon-servers").apply { isDaemon = true }
    }
    private val catalogExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "horizon-catalog").apply { isDaemon = true }
    }
    private val modCatalog = ModCatalog(activity.applicationContext.filesDir)
    private val worldsStore = WorldsStore(activity.filesDir)
    private val instanceStore = InstanceStore(
        filesDir = activity.filesDir,
        legacyInstances = runCatching {
            settingsStore.get("horizon.instances")
        }.getOrNull(),
    )
    private val engineLaunchManager = EngineLaunchManager(
        filesDir = activity.filesDir,
        startGame = { request ->
            activity.startActivity(
                Intent(activity, GameActivity::class.java)
                    .putExtra(EngineLaunchRequest.INTENT_EXTRA, request),
            )
        },
        broadcastAbort = { requestId ->
            activity.sendBroadcast(
                Intent(GameActivity.ACTION_ABORT)
                    .setPackage(activity.packageName)
                    .putExtra(GameActivity.EXTRA_REQUEST_ID, requestId),
            )
        },
        emitEvent = ::emit,
        processChecker = FileLockProcessChecker,
        recordStore = SharedPreferencesLaunchRecordStore(activity),
        resourceBundleProvider = { EngineResourceBundleReader.read(activity.assets) },
        resourcesReady = EngineResourceBundleReader::resourcesReady,
        instanceStore = instanceStore,
    )

    @JavascriptInterface
    fun invoke(requestId: String?, method: String?, argumentsJson: String?) {
        if (requestId == null ||
            !EngineLaunchRequest.isValidRequestId(requestId) ||
            requestId.length > MAX_REQUEST_ID_LENGTH
        ) {
            return
        }
        webView.post {
            if (!LocalAssetWebViewClient.isTrustedOrigin(webView.url)) {
                respond(
                    requestId,
                    BridgeResult.error(
                        "E_UNSUPPORTED",
                        "Native bridge is limited to local app content",
                    ),
                )
                return@post
            }

            val methodName = method.orEmpty()
            if (!withinArgumentsLimit(methodName, argumentsJson)) {
                respond(
                    requestId,
                    BridgeResult.error("E_INVALID_ARGUMENT", "Request arguments are too large"),
                )
                return@post
            }
            val args = parseArguments(argumentsJson)
            if (args == null) {
                val errorCode = when {
                    methodName.startsWith("storage.") -> "E_STORAGE"
                    methodName.startsWith("auth.") -> "E_AUTH"
                    methodName.startsWith("instances.") -> "E_INVALID_ARGUMENT"
                    methodName == "game.launch" -> "E_ENGINE"
                    else -> "E_UNSUPPORTED"
                }
                respond(
                    requestId,
                    BridgeResult.error(errorCode, "Invalid request arguments"),
                )
                return@post
            }

            when (methodName) {
                "version", "apiVersion" -> respond(requestId, BridgeResult.success(API_VERSION))
                "capabilities" -> respond(requestId, BridgeResult.success(capabilitiesData()))
                "auth.status" ->
                    respond(requestId, BridgeResult.success(authRepository.statusData()))
                "auth.signIn" -> respond(requestId, authRepository.signIn(activity))
                "auth.signOut" ->
                    authRepository.signOut { result -> respond(requestId, result) }
                "profile.get" -> {
                    val profile = authRepository.profileData()
                    if (profile == null) {
                        respond(
                            requestId,
                            BridgeResult.error("E_NO_ACCOUNT", "No signed-in Minecraft profile"),
                        )
                    } else {
                        respond(requestId, BridgeResult.success(profile))
                    }
                }
                "notice.acknowledge" -> {
                    dev.horizonlauncher.app.ExperimentalNoticeGate.acknowledge(activity)
                    respond(requestId, BridgeResult.success(mapOf("acknowledged" to true)))
                    onExperimentalNoticeAcknowledged()
                }
                "notice.reset" -> {
                    dev.horizonlauncher.app.ExperimentalNoticeGate.reset(activity)
                    respond(requestId, BridgeResult.success(mapOf("acknowledged" to false)))
                }
                "haptic", "haptics.perform" -> {
                    val type = args.string("type") ?: args.string("kind")
                    val performed = Haptics.perform(webView, type, hapticsEnabled())
                    respond(requestId, BridgeResult.success(mapOf("performed" to performed)))
                }
                "game.state" ->
                    respond(requestId, BridgeResult.success(engineLaunchManager.stateData()))
                "game.snapshot" ->
                    respond(requestId, BridgeResult.success(engineLaunchManager.snapshotData()))
                "game.launch" -> gameLaunch(requestId, args)
                "game.abort" -> {
                    val abortRequestId = args.string("requestId")
                    respond(requestId, engineLaunchManager.abort(abortRequestId))
                }
                "storage.get" -> storageGet(requestId, args)
                "storage.set" -> storageSet(requestId, args)
                "storage.remove" -> storageRemove(requestId, args)
                "wallpaper.pick" -> wallpaperPick(requestId)
                "wallpaper.get" -> wallpaperGet(requestId)
                "wallpaper.clear" -> wallpaperClear(requestId)
                "servers.search", "servers.discover", "servers.ping", "servers.lan",
                "servers.saved.list", "servers.saved.replace", "servers.saved.save",
                "servers.saved.add", "servers.saved.remove" ->
                    serversExecutor.execute {
                        val result = runCatching { handleServers(methodName, args) }
                            .getOrElse { error -> mapServersError(error) }
                        respond(requestId, result)
                    }
                "trends.open" -> {
                    TrendsPendingStore.markOpened(activity)
                    activity.startActivity(Intent(activity, TrendsActivity::class.java))
                    respond(requestId, BridgeResult.success(mapOf("opened" to true)))
                }
                "worlds.list" -> serversExecutor.execute {
                    val result = runCatching { BridgeResult.success(worldsStore.listData()) }
                        .getOrElse { BridgeResult.error("E_WORLDS", "Could not scan worlds") }
                    respond(requestId, result)
                }
                "trends.config" -> respond(
                    requestId,
                    BridgeResult.success(
                        mapOf(
                            "apiBase" to BuildConfig.HORIZON_TRENDS_API,
                            "enabled" to true,
                            "attribution" to "Data: Czech-Craft.eu",
                            "product" to "RUSTDROID MineThreads",
                        ),
                    ),
                )
                "instances.list" -> respond(requestId, BridgeResult.success(instanceStore.listData()))
                "instances.get" -> respond(requestId, instanceStore.get(args.string("instanceId")))
                "instances.create" -> {
                    val result = instanceStore.create(args.string("name"), args.string("mode"))
                    respondInstanceMutation(requestId, result, "created", null)
                }
                "instances.update" -> instancesUpdate(requestId, args)
                "instances.rename" -> {
                    if (args.has("name") && args.string("name") == null) {
                        respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "name must be a string"))
                    } else {
                        val result = instanceStore.update(
                            args.string("instanceId"),
                            args.string("name"),
                            null,
                        )
                        respondInstanceMutation(requestId, result, "updated", args.string("instanceId"))
                    }
                }
                "instances.build" -> {
                    val result = instanceStore.build(args.string("instanceId"))
                    respondInstanceMutation(requestId, result, "built", args.string("instanceId"))
                }
                "instances.delete" -> instancesDelete(requestId, args)
                "instances.select" -> {
                    val result = instanceStore.select(args.string("instanceId"))
                    respondInstanceMutation(requestId, result, "selected", args.string("instanceId"))
                }
                "mods.catalog" -> {
                    val query = args.string("query")
                    val kind = args.string("kind")
                    catalogExecutor.execute {
                        val result = runCatching {
                            BridgeResult.success(mapOf("entries" to modCatalog.search(query, kind)))
                        }.getOrElse(::mapCatalogError)
                        respond(requestId, result)
                    }
                }
                "instances.mods.list" -> respond(
                    requestId,
                    instanceStore.modsList(args.string("instanceId")),
                )
                "instances.packs.list" -> respond(
                    requestId,
                    instanceStore.packsList(args.string("instanceId")),
                )
                "instances.mods.add" -> instancesAdd(requestId, args, InstanceStore.KIND_MOD)
                "instances.packs.add" -> instancesAdd(requestId, args, InstanceStore.KIND_PACK)
                "instances.mods.install" -> instancesInstall(requestId, args, InstanceStore.KIND_MOD)
                "instances.packs.install" -> instancesInstall(requestId, args, InstanceStore.KIND_PACK)
                "instances.mods.remove" -> {
                    val result = instanceStore.removeMod(
                        args.string("instanceId"),
                        args.string("fileName"),
                    )
                    respondInstanceMutation(requestId, result, "mods", args.string("instanceId"))
                }
                "instances.packs.remove" -> {
                    val result = instanceStore.removePack(
                        args.string("instanceId"),
                        args.string("fileName"),
                    )
                    respondInstanceMutation(requestId, result, "packs", args.string("instanceId"))
                }
                "instances.mods.toggle" -> instancesToggle(requestId, args, InstanceStore.KIND_MOD)
                "instances.packs.toggle" -> instancesToggle(requestId, args, InstanceStore.KIND_PACK)
                "instances.packs.move" -> {
                    val result = instanceStore.movePack(
                        args.string("instanceId"),
                        args.string("fileName"),
                        args.string("direction"),
                    )
                    respondInstanceMutation(requestId, result, "packs", args.string("instanceId"))
                }
                else ->
                    respond(
                        requestId,
                        BridgeResult.error("E_UNSUPPORTED", "Unknown native method"),
                    )
            }
        }
    }

    fun onLauncherPaused() = engineLaunchManager.onLauncherPaused()

    fun onLauncherResumed() = engineLaunchManager.onLauncherResumed()

    fun close() {
        engineLaunchManager.close()
        serversExecutor.shutdownNow()
        catalogExecutor.shutdownNow()
    }

    fun emit(type: String, payload: Any) {
        webView.post {
            if (!LocalAssetWebViewClient.isTrustedOrigin(webView.url)) return@post
            val eventType = gson.toJson(type)
            val payloadJson = gson.toJson(payload)
            val payloadLiteral = gson.toJson(payloadJson)
            webView.evaluateJavascript(
                "window.__horizonEmit && window.__horizonEmit($eventType, JSON.parse($payloadLiteral));",
                null,
            )
        }
    }

    private fun hapticsEnabled(): Boolean = runCatching {
        val settings = settingsStore.get("horizon.engine")?.takeIf { it.isJsonObject }
            ?.asJsonObject?.get("settings")?.takeIf { it.isJsonObject }?.asJsonObject
        val other = settings?.get("other")?.takeIf { it.isJsonObject }?.asJsonObject
        other?.get("haptics")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }
            ?.asString != "OFF"
    }.getOrDefault(true)

    /**
     * Bundled curated 26.3/26.4 snapshot. Remote HTTPS refresh
     * (`BuildConfig.HORIZON_CATALOG_URL`) is synced in the background by
     * ServersBackend; missing/empty assets fall back to network providers.
     */
    private fun loadCatalogSnapshot(): String? {
        for (name in listOf("servers-curated.json", "servers-catalog.json")) {
            val text = runCatching {
                activity.assets.open(name).bufferedReader(Charsets.UTF_8).use { it.readText() }
            }.getOrNull()
            if (!text.isNullOrBlank()) return text
        }
        return null
    }

    private fun capabilitiesData(): Map<String, Any?> = mapOf(
        "apiVersion" to API_VERSION,
        "engine" to mapOf(
            "backend" to listOf("VULKAN", "WGPU"),
            "mode" to listOf("BATCHED", "COMPAT"),
            "present" to listOf("AUTO", "FIFO", "IMMEDIATE"),
            "msaa" to listOf("OFF"),
            "shaderCache" to false,
            "validation" to false,
        ),
        "auth" to mapOf(
            "mode" to authRepository.mode.name,
            "configured" to authRepository.isConfigured(),
        ),
        "wallpaper" to mapOf(
            "pick" to (pickWallpaper != null),
            "persist" to (wallpaperSource != null),
        ),
        "servers" to mapOf(
            "providers" to listOf("CURATED", "CZECHCRAFT"),
            "attribution" to "Data: Czech-Craft.eu / Modrinth / Telegram",
            "ping" to true,
            "lan" to true,
            "saved" to true,
        ),
        "instances" to mapOf(
            "filePicker" to (instanceFilePicker != null),
            "modes" to listOf(InstanceStore.MODE_QUICK, InstanceStore.MODE_MAX),
            "maxModBytes" to InstanceStore.MAX_MOD_BYTES,
            "maxPackBytes" to InstanceStore.MAX_PACK_BYTES,
        ),
        "trends" to mapOf(
            "enabled" to true,
            "orientation" to "portrait",
            "apiBase" to BuildConfig.HORIZON_TRENDS_API,
            "attribution" to "Data: Czech-Craft.eu",
        ),
        // The raw-Vulkan renderer is a compile-time engine flag this bridge
        // cannot observe, so report the conservative default instead of lying.
        "graphics" to mapOf("rawVulkan" to false),
    )

    private fun gameLaunch(requestId: String, args: JsonObject) {
        // Contract order: busy first, then legacy/unsupported arguments, then parsing.
        if (engineLaunchManager.isBusy()) {
            respond(requestId, BridgeResult.error("E_BUSY", "A game launch is already active"))
            return
        }
        val optionsElement = args.get("options")
        if (EngineLaunchOptions.hasLegacyShaderPack(optionsElement)) {
            respond(
                requestId,
                BridgeResult.error(
                    "E_UNSUPPORTED",
                    "Classic shader packs are not supported on Android",
                ),
            )
            return
        }
        val options = try {
            EngineLaunchOptions.parse(optionsElement)
        } catch (error: EngineLaunchOptionsException) {
            respond(
                requestId,
                BridgeResult.error("E_INVALID_ARGUMENT", error.message ?: "Invalid engine options"),
            )
            return
        }

        respond(requestId, engineLaunchManager.launch(args, options))
    }

    private fun storageGet(requestId: String, args: JsonObject) {
        val key = args.string("key")
        if (key == null) {
            respond(requestId, BridgeResult.error("E_STORAGE", "Invalid storage key"))
            return
        }
        val value = runCatching { settingsStore.get(key) }.getOrElse {
            respond(requestId, BridgeResult.error("E_STORAGE", "Invalid storage key"))
            return
        }
        respond(
            requestId,
            BridgeResult.success(
                mapOf("value" to HorizonSettingsValidator.normalizeForRead(key, value)),
            ),
        )
    }

    private fun storageSet(requestId: String, args: JsonObject) {
        val key = args.string("key")
        val value = args.get("value")
        if (key == null || value == null) {
            respond(requestId, BridgeResult.error("E_STORAGE", "Invalid storage value"))
            return
        }
        runCatching { settingsStore.set(key, value) }
            .onSuccess {
                respond(requestId, BridgeResult.success(mapOf("ok" to true)))
            }
            .onFailure {
                respond(requestId, BridgeResult.error("E_STORAGE", "Could not save setting"))
            }
    }

    private fun storageRemove(requestId: String, args: JsonObject) {
        val key = args.string("key")
        if (key == null) {
            respond(requestId, BridgeResult.error("E_STORAGE", "Invalid storage key"))
            return
        }
        runCatching { settingsStore.remove(key) }
            .onSuccess { removed ->
                respond(requestId, BridgeResult.success(mapOf("removed" to removed)))
            }
            .onFailure {
                respond(requestId, BridgeResult.error("E_STORAGE", "Could not remove setting"))
            }
    }

    private fun wallpaperPick(requestId: String) {
        val picker = pickWallpaper
        if (picker == null) {
            respond(
                requestId,
                BridgeResult.error("E_UNSUPPORTED", "Wallpaper picking is not available"),
            )
            return
        }
        picker { result -> respond(requestId, result) }
    }

    private fun wallpaperGet(requestId: String) {
        val source = wallpaperSource
        if (source == null) {
            // Contract: wallpaper.* is unsupported in v1-native builds.
            respond(requestId, BridgeResult.error("E_UNSUPPORTED", "Wallpaper is not available"))
            return
        }
        val media = source.currentMedia()
        val data = media?.let {
            mapOf("name" to it.name, "kind" to it.kind, "size" to it.size, "url" to it.url)
        }
        respond(requestId, BridgeResult.success(data))
    }

    private fun wallpaperClear(requestId: String) {
        val source = wallpaperSource
        if (source == null) {
            respond(requestId, BridgeResult.error("E_UNSUPPORTED", "Wallpaper is not available"))
            return
        }
        respond(requestId, BridgeResult.success(mapOf("cleared" to source.clear())))
    }

    private fun handleServers(method: String, args: JsonObject): BridgeResult {
        return when (method) {
            "servers.search" -> {
                val query = args.string("query").orEmpty().take(80)
                val filters = args.get("filters")?.takeIf { it.isJsonArray }?.asJsonArray
                    ?.mapNotNull { element ->
                        if (element.isJsonPrimitive && element.asJsonPrimitive.isString) {
                            element.asString
                        } else null
                    }?.take(8) ?: emptyList()
                val entries = serversBackend.search(query, filters)
                BridgeResult.success(entries.map { it.toMap() })
            }
            "servers.discover" -> BridgeResult.success(
                serversBackend.discover().map { it.toMap() },
            )
            "servers.ping" -> {
                val address = args.string("address")
                if (address == null) {
                    BridgeResult.error("E_INVALID_ARGUMENT", "Server address is required")
                } else {
                    try {
                        BridgeResult.success(serversBackend.ping(address).toMap())
                    } catch (error: ServerPingException) {
                        if (error.code == "E_NETWORK" || error.code == "E_PROTOCOL") {
                            // Reachable failure: report an honest offline entry rather than guessing.
                            val normalized = dev.horizonlauncher.app.servers.ServerAddress.normalize(address)
                            if (normalized != null) {
                                BridgeResult.success(
                                    ServerEntry(
                                        id = ServerEntry.slugId(normalized, "ping"),
                                        name = normalized,
                                        address = normalized,
                                        source = "PING",
                                        online = false,
                                    ).toMap(),
                                )
                            } else {
                                BridgeResult.error("E_INVALID_ADDRESS", "Invalid server address")
                            }
                        } else {
                            mapServersError(error)
                        }
                    }
                }
            }
            "servers.lan" -> {
                val timeout = args.get("timeoutMs")?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isNumber }
                    ?.asInt
                BridgeResult.success(serversBackend.lan(timeout).map { it.toMap() })
            }
            "servers.saved.list" -> savedData(serversBackend.savedList())
            "servers.saved.replace", "servers.saved.save" -> {
                val array = args.get("servers")
                if (array == null || !array.isJsonArray) {
                    BridgeResult.error("E_INVALID_ARGUMENT", "servers array is required")
                } else {
                    val objects = array.asJsonArray.mapNotNull { element ->
                        element.takeIf { it.isJsonObject }?.asJsonObject
                    }
                    savedData(serversBackend.savedReplace(objects))
                }
            }
            "servers.saved.add" -> {
                val saved = serversBackend.savedAdd(args.string("name"), args.string("address"))
                BridgeResult.success(saved.toMap())
            }
            "servers.saved.remove" -> BridgeResult.success(
                mapOf("removed" to serversBackend.savedRemove(args.string("address"), args.string("id"))),
            )
            else -> BridgeResult.error("E_UNSUPPORTED", "Unknown native method")
        }
    }

    private fun savedData(servers: List<SavedServersStore.SavedServer>): BridgeResult =
        BridgeResult.success(mapOf("servers" to servers.map { it.toMap() }, "count" to servers.size))

    private fun mapServersError(error: Throwable): BridgeResult = when (error) {
        is ServerPingException -> BridgeResult.error(error.code, error.message ?: "Server ping failed")
        is CatalogException -> BridgeResult.error(error.code, error.message ?: "Catalog unavailable")
        is RateLimitException -> BridgeResult.error("E_RATE_LIMIT", error.message ?: "Catalog rate limit")
        is SavedServersStore.DuplicateServerException ->
            BridgeResult.error("E_DUPLICATE", "Server is already saved")
        is ServerAddressException -> BridgeResult.error("E_INVALID_ADDRESS", "Invalid server address")
        is IllegalArgumentException ->
            BridgeResult.error("E_INVALID_ARGUMENT", error.message ?: "Invalid argument")
        is IllegalStateException -> {
            val message = error.message.orEmpty()
            when {
                message == "E_UNSUPPORTED" -> BridgeResult.error("E_UNSUPPORTED", "Servers store is unavailable")
                message.contains("limit", ignoreCase = true) ->
                    BridgeResult.error("E_STORAGE", "Saved server limit reached")
                else -> BridgeResult.error("E_STORAGE", "Could not update saved servers")
            }
        }
        else -> BridgeResult.error("E_NETWORK", "Server request failed")
    }

    private fun instancesUpdate(requestId: String, args: JsonObject) {
        if (args.has("name") && args.string("name") == null) {
            respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "name must be a string"))
            return
        }
        if (args.has("mode") && args.string("mode") == null) {
            respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "mode must be a string"))
            return
        }
        val hasName = args.has("name")
        val hasMode = args.has("mode")
        val result = instanceStore.update(
            args.string("instanceId"),
            if (hasName) args.string("name") else null,
            if (hasMode) args.string("mode") else null,
        )
        respondInstanceMutation(requestId, result, "updated", args.string("instanceId"))
    }

    private fun instancesDelete(requestId: String, args: JsonObject) {
        if (engineLaunchManager.isBusy()) {
            respond(requestId, BridgeResult.error("E_BUSY", "A game launch is already active"))
            return
        }
        val result = instanceStore.delete(args.string("instanceId"))
        respondInstanceMutation(requestId, result, "deleted", args.string("instanceId"))
    }

    private fun instancesToggle(requestId: String, args: JsonObject, kind: String) {
        val enabledArg = args.get("enabled")
        val enabled = when {
            enabledArg == null || enabledArg.isJsonNull -> null
            enabledArg.isJsonPrimitive && enabledArg.asJsonPrimitive.isBoolean ->
                enabledArg.asBoolean
            else -> {
                respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "enabled must be a boolean"))
                return
            }
        }
        val result = if (kind == InstanceStore.KIND_MOD) {
            instanceStore.toggleMod(args.string("instanceId"), args.string("fileName"), enabled)
        } else {
            instanceStore.togglePack(args.string("instanceId"), args.string("fileName"), enabled)
        }
        respondInstanceMutation(
            requestId,
            result,
            if (kind == InstanceStore.KIND_MOD) "mods" else "packs",
            args.string("instanceId"),
        )
    }

    private fun instancesAdd(requestId: String, args: JsonObject, kind: String) {
        val instanceId = args.string("instanceId")
        if (instanceId == null) {
            respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "instanceId is required"))
            return
        }
        if (!instanceStore.exists(instanceId)) {
            respond(requestId, BridgeResult.error("E_NOT_FOUND", "Instance not found"))
            return
        }
        val picker = instanceFilePicker
        if (picker == null) {
            respond(
                requestId,
                BridgeResult.error("E_UNSUPPORTED", "Instance file picking is not available"),
            )
            return
        }
        val callback: (PickedInstanceFile?) -> Unit = { picked ->
            if (picked == null) {
                val current = if (kind == InstanceStore.KIND_MOD) {
                    instanceStore.modsList(instanceId)
                } else {
                    instanceStore.packsList(instanceId)
                }
                if (!current.ok) {
                    respond(requestId, current)
                } else {
                    @Suppress("UNCHECKED_CAST")
                    val list = current.data as Map<String, Any?>
                    respond(
                        requestId,
                        BridgeResult.success(mapOf("cancelled" to true) + list),
                    )
                }
            } else {
                val result = if (kind == InstanceStore.KIND_MOD) {
                    instanceStore.addMod(instanceId, picked.name, picked.size) { picked.open() }
                } else {
                    instanceStore.addPack(instanceId, picked.name, picked.size) { picked.open() }
                }
                respondInstanceMutation(
                    requestId,
                    result,
                    if (kind == InstanceStore.KIND_MOD) "mods" else "packs",
                    instanceId,
                )
            }
        }
        try {
            picker(kind, callback)
        } catch (_: Exception) {
            respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "Could not open the file picker"))
        }
    }

    private fun mapCatalogError(error: Throwable): BridgeResult = when (error) {
        is CatalogException -> BridgeResult.error(error.code, error.message ?: "Catalog error")
        else -> BridgeResult.error("E_NETWORK", error.message ?: "Catalog unavailable")
    }

    private fun instancesInstall(requestId: String, args: JsonObject, kind: String) {
        val instanceId = args.string("instanceId")
        if (instanceId == null) {
            respond(requestId, BridgeResult.error("E_INVALID_ARGUMENT", "instanceId is required"))
            return
        }
        if (!instanceStore.exists(instanceId)) {
            respond(requestId, BridgeResult.error("E_NOT_FOUND", "Instance not found"))
            return
        }
        val source = args.string("source") ?: return respond(
            requestId,
            BridgeResult.error("E_INVALID_ARGUMENT", "source is required"),
        )
        val projectId = args.string("projectId") ?: return respond(
            requestId,
            BridgeResult.error("E_INVALID_ARGUMENT", "projectId is required"),
        )
        val version = args.string("version")
        catalogExecutor.execute {
            val result = runCatching {
                modCatalog.install(instanceStore, instanceId, kind, source, projectId, version)
            }.getOrElse(::mapCatalogError)
            respondInstanceMutation(
                requestId,
                result,
                if (kind == InstanceStore.KIND_MOD) "mods" else "packs",
                instanceId,
            )
        }
    }

    private fun respondInstanceMutation(
        requestId: String,
        result: BridgeResult,
        action: String,
        instanceId: String?,
    ) {
        if (result.ok) {
            val fromData = (result.data as? Map<*, *>)?.get("id") as? String
            val createdId = fromData ?: instanceId
            emit(
                "instances",
                mapOf(
                    "action" to action,
                    "instanceId" to createdId,
                    "activeId" to instanceStore.activeId(),
                    "instances" to instanceStore.listData()["instances"],
                ),
            )
        } else {
            emit(
                "error",
                mapOf(
                    "code" to (result.errorCode ?: "E_INSTANCE"),
                    "message" to (result.errorMessage ?: "Instance operation failed"),
                    "fatal" to false,
                ),
            )
        }
        respond(requestId, result)
    }

    private fun withinArgumentsLimit(method: String, argumentsJson: String?): Boolean {
        if (argumentsJson == null) return true
        val bytes = argumentsJson.toByteArray(Charsets.UTF_8).size
        return bytes <= argumentLimit(method)
    }

    private fun argumentLimit(method: String): Int = when {
        method.startsWith("storage.") -> MAX_STORAGE_ARGUMENTS_BYTES
        method.startsWith("servers.saved.") -> MAX_STORAGE_ARGUMENTS_BYTES
        method.startsWith("wallpaper.") -> MAX_WALLPAPER_ARGUMENTS_BYTES
        else -> MAX_ARGUMENTS_BYTES
    }

    private fun parseArguments(value: String?): JsonObject? {
        if (value.isNullOrBlank()) return JsonObject()
        return runCatching {
            JsonParser.parseString(value)
                .takeIf(JsonElement::isJsonObject)
                ?.asJsonObject
        }.getOrNull()
    }

    private fun JsonObject.string(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun respond(requestId: String, result: BridgeResult) {
        webView.post {
            if (!LocalAssetWebViewClient.isTrustedOrigin(webView.url)) return@post
            val idLiteral = gson.toJson(requestId)
            val responseLiteral = gson.toJson(gson.toJson(result.toContractMap()))
            webView.evaluateJavascript(
                "window.__horizonResolve && window.__horizonResolve($idLiteral, JSON.parse($responseLiteral));",
                null,
            )
        }
    }

    companion object {
        const val JS_INTERFACE_NAME = "__HorizonNativeBridge"
        const val API_VERSION = "2"
        private const val MAX_REQUEST_ID_LENGTH = 128
        private const val MAX_ARGUMENTS_BYTES = 16 * 1024
        private const val MAX_STORAGE_ARGUMENTS_BYTES = 256 * 1024
        private const val MAX_WALLPAPER_ARGUMENTS_BYTES = 4 * 1024
    }
}
