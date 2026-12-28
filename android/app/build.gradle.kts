import java.io.RandomAccessFile
import java.util.Base64
import java.util.Properties
import java.util.zip.ZipFile
import org.gradle.api.DefaultTask
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.TaskAction
import org.gradle.api.tasks.Sync

plugins {
    id("com.android.application")
}

abstract class GenerateMsalConfigTask : DefaultTask() {
    @get:Input
    abstract val clientId: Property<String>

    @get:Input
    abstract val redirectSignature: Property<String>

    @get:OutputDirectory
    abstract val outputDirectory: DirectoryProperty

    @TaskAction
    fun generate() {
        val configFile = outputDirectory.file("raw/msal_config.json").get().asFile
        configFile.parentFile.mkdirs()
        configFile.writeText(
            """
            {
              "client_id": "${clientId.get()}",
              "redirect_uri": "msauth://dev.horizonlauncher.app/${redirectSignature.get()}",
              "authorization_user_agent": "BROWSER",
              "account_mode": "SINGLE",
              "authorities": [
                {
                  "type": "AAD",
                  "audience": {
                    "type": "PersonalMicrosoftAccount"
                  },
                  "default": true
                }
              ],
              "logging": {
                "pii_enabled": false,
                "log_level": "ERROR",
                "logcat_enabled": false
              }
            }
            """.trimIndent(),
            Charsets.UTF_8,
        )
    }
}

val localProperties = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.isFile) {
        file.inputStream().use(::load)
    }
}

val placeholderClientId = "00000000-0000-0000-0000-000000000000"
val placeholderRedirectSignature = "REPLACE_WITH_BASE64_SIGNATURE_HASH"
val guidRegex = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
fun validClientId(raw: String?): Boolean {
    val value = raw?.trim().orEmpty()
    return value.isNotEmpty() && value != placeholderClientId && guidRegex.matches(value)
}
fun validRedirectSignature(raw: String?): Boolean {
    val value = raw?.trim().orEmpty()
    if (value.isEmpty() || value == placeholderRedirectSignature) return false
    return runCatching {
        Base64.getDecoder().decode(value).size == 20
    }.getOrDefault(false)
}
val rawClientId = providers.gradleProperty("HORIZON_MS_CLIENT_ID").orNull
    ?: localProperties.getProperty("HORIZON_MS_CLIENT_ID")
val clientIdConfigured = validClientId(rawClientId)
val configuredClientId = if (clientIdConfigured) rawClientId!!.trim() else placeholderClientId

val rawRedirectSignature = providers.gradleProperty("HORIZON_MS_REDIRECT_SIGNATURE").orNull
    ?: localProperties.getProperty("HORIZON_MS_REDIRECT_SIGNATURE")
val redirectConfigured = validRedirectSignature(rawRedirectSignature)
val configuredRedirectSignature =
    if (redirectConfigured) rawRedirectSignature!!.trim() else placeholderRedirectSignature
val authConfigured = clientIdConfigured && redirectConfigured

val rawAuthMode = providers.gradleProperty("HORIZON_AUTH_MODE").orNull
    ?: localProperties.getProperty("HORIZON_AUTH_MODE")
    ?: "auto"
val configuredAuthMode = rawAuthMode.trim().lowercase().takeIf {
    it in setOf("auto", "msal", "offline")
} ?: "auto"

// RUSTDROID Trends API base URL (local PC server via `adb reverse tcp:8790 tcp:8790`).
val rawTrendsApi = providers.gradleProperty("HORIZON_TRENDS_API").orNull
    ?: localProperties.getProperty("HORIZON_TRENDS_API")
    ?: "http://127.0.0.1:8790"
val configuredTrendsApi = rawTrendsApi.trim().trimEnd('/').takeIf {
    Regex("^https?://[A-Za-z0-9.\\-:\\[\\]]+(/[A-Za-z0-9._~\\-/]*)?$").matches(it)
} ?: "http://127.0.0.1:8790"

// Optional future remote curated SERVERS snapshot (HTTPS). Empty = bundled asset only.
val rawCatalogUrl = providers.gradleProperty("HORIZON_CATALOG_URL").orNull
    ?: localProperties.getProperty("HORIZON_CATALOG_URL")
    ?: ""
val configuredCatalogUrl = rawCatalogUrl.trim().takeIf {
    it.isEmpty() || Regex("^https://[A-Za-z0-9.\\-]+(:\\d+)?(/[A-Za-z0-9._~\\-/]*)?$").matches(it)
} ?: ""

val generatedPrototypeAssets = layout.buildDirectory.dir("generated/prototype-assets/main")
val generatedStaticAssets = layout.buildDirectory.dir("generated/static-assets/main")
val prototypeDist = rootProject.file("../prototype/dist")
val engineAssetStaging = rootProject.file("../engine/.local/android/launcher-assets")
val engineJniStaging = rootProject.file("../engine/.local/android/launcher-jni")
val prototypeAssetSource = providers.provider {
    if (prototypeDist.resolve("index.html").isFile) {
        prototypeDist
    } else {
        file("src/main/placeholder")
    }
}
val preparePrototypeAssets = tasks.register<Sync>("preparePrototypeAssets") {
    from(prototypeAssetSource) {
        exclude("**/*.bak-*")
    }
    into(generatedPrototypeAssets)
}

val prepareStaticAssets = tasks.register<Sync>("prepareStaticAssets") {
    from(file("src/main/assets")) {
        exclude("**/*.bak-*")
    }
    into(generatedStaticAssets)
}

val generatedEngineAssets = layout.buildDirectory.dir("generated/engine-assets/main")
val prepareEngineAssets = tasks.register<Sync>("prepareEngineAssets") {
    from(engineAssetStaging) {
        include("engine-data.zip", "LICENSE.txt", "THIRD_PARTY_NOTICES.md", "resource-bootstrap.json")
    }
    into(generatedEngineAssets)
}

val verifyEnginePackageInputs = tasks.register("verifyEnginePackageInputs") {
    val requiredFiles = listOf(
        engineAssetStaging.resolve("engine-data.zip"),
        engineAssetStaging.resolve("LICENSE.txt"),
        engineAssetStaging.resolve("THIRD_PARTY_NOTICES.md"),
        engineJniStaging.resolve("arm64-v8a/libhorizon_android.so"),
    )
    inputs.files(requiredFiles)
    doLast {
        val missing = requiredFiles.filterNot { it.isFile && it.length() > 0 }
        check(missing.isEmpty()) {
            "Missing engine APK inputs: ${missing.joinToString { it.relativeTo(rootProject.projectDir).path }}"
        }

        val nativeLibrary = requiredFiles.last()
        val elfHeader = ByteArray(4)
        RandomAccessFile(nativeLibrary, "r").use { it.readFully(elfHeader) }
        check(
            elfHeader.contentEquals(
                byteArrayOf(0x7F.toByte(), 'E'.code.toByte(), 'L'.code.toByte(), 'F'.code.toByte()),
            ),
        ) { "Engine JNI library is not an ELF binary: ${nativeLibrary.name}" }

        val engineData = requiredFiles.first()
        val allowedTopLevel = setOf(
            "attributes.json",
            "biome-parameters",
            "block-behaviours.json",
            "cached-collision.nbt",
            "command-registries.json",
            "commands.json",
            "creative-inventory.json",
            "damage-catalog.json",
            "entity-models.json",
            "entity-types.json",
            "facts.json",
            "gameplay-facts.json",
            "horizon-resources.json",
            "items.json",
            "landing-definitions.json",
            "mob-data.json",
            "model-states.json",
            "movement-properties.nbt",
            "occlusion.nbt",
            "player-float-ids.json",
            "registries.json",
            "render-definitions.json",
            "worldgen",
        )
        ZipFile(engineData).use { zip ->
            val entries = zip.entries().asSequence().filterNot { it.isDirectory }.toList()
            check(entries.isNotEmpty()) { "engine-data.zip is empty" }
            for (entry in entries) {
                val name = entry.name
                check(!name.startsWith("/") && !name.contains("..") && !name.contains('\\')) {
                    "engine-data.zip contains an unsafe path: $name"
                }
                val topLevel = name.substringBefore('/')
                check(topLevel in allowedTopLevel) {
                    "engine-data.zip contains a file outside the public allowlist: $name"
                }
            }
        }

        val notices = requiredFiles[2]
        check(!notices.readText().contains("PLACEHOLDER", ignoreCase = true)) {
            "THIRD_PARTY_NOTICES.md is a placeholder"
        }
        val license = requiredFiles[1]
        check(!license.readText().contains("PLACEHOLDER", ignoreCase = true)) {
            "LICENSE.txt is a placeholder"
        }
    }
}

val verifyReleasePackageInputs = tasks.register("verifyReleasePackageInputs") {
    val prototypeIndex = prototypeDist.resolve("index.html")
    val bootstrap = engineAssetStaging.resolve("resource-bootstrap.json")
    inputs.files(prototypeIndex)
    doLast {
        // v1.0 ships with the offline profile and MSAL // SOON; a real Entra
        // client id/signature is required only for online auth builds.
        check((authConfigured && redirectConfigured) || configuredAuthMode == "offline") {
            "Release build requires real Microsoft auth (HORIZON_MS_CLIENT_ID + " +
                "HORIZON_MS_REDIRECT_SIGNATURE) or explicit offline release mode " +
                "(HORIZON_AUTH_MODE=offline)"
        }
        check(prototypeIndex.isFile) {
            "Release build requires a real WebView UI: run 'npm run build' in prototype/ first"
        }
        val html = prototypeIndex.readText()
        check(!html.contains("Horizon UI is not built yet")) {
            "Release build must not package the placeholder WebView UI"
        }
        if (bootstrap.isFile) {
            val text = bootstrap.readText()
            check(
                !text.contains("example.com") &&
                    !text.contains("\"sha256\": \"0000") &&
                    !text.contains("\"sha256\":\"0000"),
            ) { "Release build must not package a placeholder resource-bootstrap.json" }
        }
    }
}

val generatedMsalResources = layout.buildDirectory.dir("generated/msal-res")
val generateMsalConfig = tasks.register<GenerateMsalConfigTask>("generateMsalConfig") {
    clientId.set(configuredClientId)
    redirectSignature.set(configuredRedirectSignature)
    outputDirectory.set(generatedMsalResources)
}

android {
    namespace = "dev.horizonlauncher.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.horizonlauncher.app"
        minSdk = 29
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"

        buildConfigField("String", "HORIZON_MS_CLIENT_ID", "\"$configuredClientId\"")
        buildConfigField("String", "HORIZON_MS_REDIRECT_SIGNATURE", "\"$configuredRedirectSignature\"")
        buildConfigField("boolean", "HORIZON_AUTH_CONFIGURED", authConfigured.toString())
        buildConfigField("String", "HORIZON_AUTH_MODE", "\"$configuredAuthMode\"")
        buildConfigField("String", "HORIZON_TRENDS_API", "\"$configuredTrendsApi\"")
        buildConfigField("String", "HORIZON_CATALOG_URL", "\"$configuredCatalogUrl\"")
        manifestPlaceholders["msalRedirectSignature"] = configuredRedirectSignature

        ndk {
            abiFilters += "arm64-v8a"
        }
    }

    sourceSets.getByName("main") {
        assets.directories.clear()
        jniLibs.directories.add(engineJniStaging.absolutePath)
    }

    buildFeatures {
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

androidComponents.onVariants { variant ->
    variant.sources.assets?.addGeneratedSourceDirectory(
        preparePrototypeAssets,
        Sync::getDestinationDirectory,
    )
    variant.sources.assets?.addGeneratedSourceDirectory(
        prepareStaticAssets,
        Sync::getDestinationDirectory,
    )
    variant.sources.assets?.addGeneratedSourceDirectory(
        prepareEngineAssets,
        Sync::getDestinationDirectory,
    )
    variant.sources.res?.addGeneratedSourceDirectory(
        generateMsalConfig,
        GenerateMsalConfigTask::outputDirectory,
    )
}

tasks.named("preBuild").configure {
    dependsOn(preparePrototypeAssets, generateMsalConfig)
}

tasks.configureEach {
    if (name == "assembleDebug") {
        dependsOn(verifyEnginePackageInputs, prepareEngineAssets)
    }
    // Both APK (assembleRelease) and AAB (bundleRelease) packaging, for every
    // release variant, must pass the same input verification.
    if (name.endsWith("Release") && (name.startsWith("assemble") || name.startsWith("bundle"))) {
        dependsOn(verifyEnginePackageInputs, verifyReleasePackageInputs, prepareEngineAssets)
    }
}

tasks.register<JavaExec>("verifyProfileFixtures") {
    dependsOn("compileDebugUnitTestKotlin")
    classpath = files(
        layout.buildDirectory.dir(
            "intermediates/built_in_kotlinc/debug/compileDebugKotlin/classes",
        ),
        layout.buildDirectory.dir(
            "intermediates/built_in_kotlinc/debugUnitTest/compileDebugUnitTestKotlin/classes",
        ),
    ) + configurations.getByName("debugRuntimeClasspath")
    mainClass = "dev.horizonlauncher.app.auth.MinecraftProfileParserFixtureChecks"
    systemProperty("horizon.fixtureDir", file("src/test/resources").absolutePath)
}

dependencies {
    implementation("androidx.activity:activity:1.13.1")
    implementation("androidx.core:core-ktx:1.18.0")
    implementation("androidx.webkit:webkit:1.18.0")
    implementation("com.microsoft.identity.client:msal:8.7.1") {
        // This optional foldable-display helper is only published to Microsoft's
        // credentialed feed; standard Android devices do not use that MSAL path.
        exclude(group = "com.microsoft.device.display", module = "display-mask")
    }
    implementation("com.squareup.okhttp3:okhttp:5.4.0")
    implementation("com.google.code.gson:gson:2.15.0")

    testImplementation("junit:junit:4.13.2")
}
