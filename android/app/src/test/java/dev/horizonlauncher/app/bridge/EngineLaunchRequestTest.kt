package dev.horizonlauncher.app.bridge

import com.google.gson.JsonParser
import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EngineLaunchRequestTest {
    @Test
    fun serializesSchemaOnePathsSettingsAndOptionalResourceBundle() {
        val filesDir = Files.createTempDirectory("horizon-launch-request").toFile()
        try {
            val paths = EngineLaunchRequest.preparePaths(filesDir, "launch-01", "survival")
            val options = EngineLaunchOptions(
                backend = EngineLaunchOptions.Backend.WGPU,
                mode = EngineLaunchOptions.Mode.COMPAT,
                present = EngineLaunchOptions.Present.FIFO,
            )
            val payload = EngineLaunchRequest.serialize(
                requestId = "launch-01",
                paths = paths,
                offlineName = "Player",
                options = options,
                resourceBundle = EngineResourceBundle(
                    url = "http://127.0.0.1:8123/26.3.zip",
                    sha256 = "a".repeat(64),
                    size = 52_695_462,
                ),
            )
            val json = JsonParser.parseString(payload).asJsonObject

            assertEquals(1, json.get("protocolVersion").asInt)
            assertEquals("launch-01", json.get("requestId").asString)
            assertEquals("Player", json.get("offlineName").asString)
            assertEquals("", json.get("server").asString)
            assertEquals("WGPU", json.get("backend").asString)
            assertEquals("COMPAT", json.get("mode").asString)
            assertEquals("FIFO", json.get("present").asString)
            assertEquals("OFF", json.get("msaa").asString)
            assertEquals(false, json.get("shaderCache").asBoolean)
            assertEquals(paths.resources.absolutePath, json.get("resources").asString)
            assertEquals(paths.gameHome.absolutePath, json.get("gameHome").asString)
            assertEquals(paths.eventFile.absolutePath, json.get("eventFile").asString)
            assertEquals(paths.stopFile.absolutePath, json.get("stopFile").asString)
            assertEquals(52_695_462, json.getAsJsonObject("resourceBundle").get("size").asLong)
            assertFalse(json.has("sessionFile"))
            assertTrue(paths.eventFile.isFile)
            assertFalse(paths.stopFile.exists())
            assertTrue(payload.toByteArray(Charsets.UTF_8).size <= EngineLaunchRequest.MAX_BYTES)
        } finally {
            filesDir.deleteRecursively()
        }
    }

    @Test
    fun omitsResourceBundleWhenNoBootstrapWasPackaged() {
        val filesDir = Files.createTempDirectory("horizon-launch-request").toFile()
        try {
            val paths = EngineLaunchRequest.preparePaths(filesDir, "launch-02", null)
            val json = JsonParser.parseString(
                EngineLaunchRequest.serialize(
                    requestId = "launch-02",
                    paths = paths,
                    offlineName = "Player",
                    options = EngineLaunchOptions(),
                    resourceBundle = null,
                ),
            ).asJsonObject

            assertFalse(json.has("resourceBundle"))
            assertEquals("default", paths.gameHome.name)
        } finally {
            filesDir.deleteRecursively()
        }
    }

    @Test
    fun usesPerRequestDirectoriesAndRefusesToReuseThem() {
        val filesDir = Files.createTempDirectory("horizon-launch-request").toFile()
        try {
            val paths = EngineLaunchRequest.preparePaths(filesDir, "launch-06", null)
            val expected = File(filesDir, "engine-ipc/launch-06").canonicalFile
            assertEquals(expected, paths.ipcDir)
            assertEquals(paths.ipcDir, paths.eventFile.parentFile)
            assertEquals("events.jsonl", paths.eventFile.name)
            assertEquals("stop", paths.stopFile.name)
            assertTrue(EngineLaunchRequest.processLockFile(filesDir).isFile)

            try {
                EngineLaunchRequest.preparePaths(filesDir, "launch-06", null)
                throw AssertionError("Expected request directory reuse to be rejected")
            } catch (error: IllegalStateException) {
                assertTrue(error.message.orEmpty().contains("already exists"))
            }
        } finally {
            filesDir.deleteRecursively()
        }
    }

    @Test
    fun rejectsUnsafeIdsAndInvalidOfflineNames() {
        val filesDir = Files.createTempDirectory("horizon-launch-request").toFile()
        try {
            try {
                EngineLaunchRequest.preparePaths(filesDir, "launch-03", "../escape")
                throw AssertionError("Expected unsafe instance id to be rejected")
            } catch (error: IllegalArgumentException) {
                assertTrue(error.message.orEmpty().contains("instance id"))
            }

            val paths = EngineLaunchRequest.preparePaths(filesDir, "launch-04", "safe")
            try {
                EngineLaunchRequest.serialize(
                    requestId = "launch-04",
                    paths = paths,
                    offlineName = "this-name-is-too-long",
                    options = EngineLaunchOptions(),
                    resourceBundle = null,
                )
                throw AssertionError("Expected invalid offline player name to be rejected")
            } catch (error: IllegalArgumentException) {
                assertTrue(error.message.orEmpty().contains("Offline player name"))
            }
        } finally {
            filesDir.deleteRecursively()
        }
    }

    @Test
    fun rejectsDotAndDotDotIdentifiers() {
        assertTrue(EngineLaunchRequest.isValidRequestId("launch-01"))
        assertFalse(EngineLaunchRequest.isValidRequestId("."))
        assertFalse(EngineLaunchRequest.isValidRequestId(".."))
        assertFalse(EngineLaunchRequest.isValidRequestId("../etc"))
        assertFalse(EngineLaunchRequest.isValidRequestId("a/b"))
        assertTrue(EngineLaunchRequest.isValidInstanceId("survival"))
        assertFalse(EngineLaunchRequest.isValidInstanceId("."))
        assertFalse(EngineLaunchRequest.isValidInstanceId(".."))

        val filesDir = Files.createTempDirectory("horizon-launch-request").toFile()
        try {
            for (bad in listOf(".", "..")) {
                try {
                    EngineLaunchRequest.preparePaths(filesDir, bad, "safe")
                    throw AssertionError("Expected request id '$bad' to be rejected")
                } catch (_: IllegalArgumentException) {
                    // expected
                }
                try {
                    EngineLaunchRequest.preparePaths(filesDir, "launch-06", bad)
                    throw AssertionError("Expected instance id '$bad' to be rejected")
                } catch (_: IllegalArgumentException) {
                    // expected
                }
            }
        } finally {
            filesDir.deleteRecursively()
        }
    }

    @Test
    fun rejectsProfileDirectorySymlinkOutsidePrivateStorage() {
        val filesDir = Files.createTempDirectory("horizon-launch-request").toFile()
        val outside = Files.createTempDirectory("horizon-outside-profile")
        val profiles = filesDir.toPath().resolve("profiles")
        try {
            Files.createSymbolicLink(profiles, outside)
            try {
                EngineLaunchRequest.preparePaths(filesDir, "launch-05", "safe")
                throw AssertionError("Expected private-root symlink to be rejected")
            } catch (error: IllegalStateException) {
                assertTrue(error.message.orEmpty().contains("escaped private storage"))
            }
        } finally {
            Files.deleteIfExists(profiles)
            filesDir.deleteRecursively()
            outside.toFile().deleteRecursively()
        }
    }

    @Test
    fun serializesServerAddressAndRejectsInvalidServerTokens() {
        val filesDir = Files.createTempDirectory("horizon-launch-request-server").toFile()
        try {
            val paths = EngineLaunchRequest.preparePaths(filesDir, "launch-07", null)
            val json = JsonParser.parseString(
                EngineLaunchRequest.serialize(
                    requestId = "launch-07",
                    paths = paths,
                    offlineName = "Player",
                    options = EngineLaunchOptions(),
                    resourceBundle = null,
                    server = "play.example.org:25565",
                ),
            ).asJsonObject
            assertEquals("play.example.org:25565", json.get("server").asString)
            try {
                EngineLaunchRequest.serialize(
                    requestId = "launch-07",
                    paths = paths,
                    offlineName = "Player",
                    options = EngineLaunchOptions(),
                    resourceBundle = null,
                    server = "bad server",
                )
                throw AssertionError("Expected whitespace to be rejected")
            } catch (_: IllegalArgumentException) {
                // expected
            }
        } finally {
            filesDir.deleteRecursively()
        }
    }
}
