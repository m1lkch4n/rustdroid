package dev.horizonlauncher.app.bridge

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SettingsStoreTest {
    @Test
    fun roundTripsNestedHorizonEngineJson() {
        val storage = MemorySettingsStorage()
        val store = SettingsStore(storage)
        val expected = JsonParser.parseString(
            """{
                "backend":"VULKAN",
                "render":{"mode":"BATCHED","present":"AUTO","msaa":"OFF"},
                "features":{"shaderCache":true,"validation":false},
                "presets":["balanced",{"enabled":true}],
                "optional":null
            }""",
        )

        store.set("horizon.engine", expected)

        assertEquals(expected, JsonParser.parseString(storage.values.getValue("horizon.engine")))
        assertEquals(expected, store.get("horizon.engine"))
    }

    @Test
    fun missingKeyReturnsNullAndNamespaceIsEnforced() {
        val store = SettingsStore(MemorySettingsStorage())

        assertNull(store.get("horizon.engine"))
        assertThrows(IllegalArgumentException::class.java) {
            store.set("engine", JsonParser.parseString("{}"))
        }
    }

    @Test
    fun rejectsValuesLargerThan256KibBeforeWriting() {
        val storage = MemorySettingsStorage()
        val store = SettingsStore(storage)

        assertThrows(IllegalArgumentException::class.java) {
            store.set(
                "horizon.engine",
                JsonParser.parseString("\"${"x".repeat(256 * 1024)}\""),
            )
        }
        assertNull(storage.values["horizon.engine"])
    }

    @Test
    fun acceptsLargeButValidValue() {
        val storage = MemorySettingsStorage()
        val store = SettingsStore(storage)
        val payload = JsonParser.parseString("\"${"y".repeat(128 * 1024)}\"")

        store.set("horizon.engine", payload)

        assertEquals(payload, store.get("horizon.engine"))
    }

    @Test
    fun rejectsSensitiveAndOverlongKeys() {
        val store = SettingsStore(MemorySettingsStorage())
        for (key in listOf(
            "horizon.auth.token",
            "horizon.SECRET",
            "horizon.password",
            "horizon.credential",
        )) {
            assertThrows(IllegalArgumentException::class.java) {
                store.set(key, JsonParser.parseString("{}"))
            }
        }
        assertThrows(IllegalArgumentException::class.java) {
            store.set("horizon.${"x".repeat(200)}", JsonParser.parseString("{}"))
        }
    }

    @Test
    fun corruptedStoredValueReturnsNull() {
        val storage = MemorySettingsStorage()
        storage.values["horizon.engine"] = "{not json"

        assertNull(SettingsStore(storage).get("horizon.engine"))
    }

    @Test
    fun removesExistingKeysAndReportsWhetherSomethingWasRemoved() {
        val storage = MemorySettingsStorage()
        val store = SettingsStore(storage)
        store.set("horizon.engine", JsonParser.parseString("{\"v\":2}"))

        assertTrue(store.remove("horizon.engine"))
        assertNull(store.get("horizon.engine"))
        assertFalse(store.remove("horizon.engine"))
    }

    @Test
    fun removeAppliesTheSameKeyRulesAsSet() {
        val store = SettingsStore(MemorySettingsStorage())
        assertThrows(IllegalArgumentException::class.java) {
            store.remove("engine")
        }
        assertThrows(IllegalArgumentException::class.java) {
            store.remove("horizon.auth.token")
        }
    }

    private class MemorySettingsStorage : SettingsStorage {
        val values = mutableMapOf<String, String>()

        override fun get(key: String): String? = values[key]

        override fun put(key: String, value: String): Boolean {
            values[key] = value
            return true
        }

        override fun remove(key: String): Boolean = values.remove(key) != null
    }
}
