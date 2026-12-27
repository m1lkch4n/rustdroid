package dev.horizonlauncher.app.servers

import com.google.gson.JsonParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class LanProtocolTest {
    private fun fixture(name: String): String =
        File(requireNotNull(javaClass.classLoader?.getResource("servers/$name")).toURI()).readText()

    @Test
    fun parsesMulticastPacketsAndStripsFormatting() {
        val packets = JsonParser.parseString(fixture("lan.json")).asJsonObject
            .getAsJsonArray("packets").map { it.asString }
        val first = LanProtocol.parsePacket(packets[0], "192.168.1.20")
        assertEquals("192.168.1.20:25565", first?.address)
        assertEquals("Survival World", first?.name)
        assertEquals("Survival World", first?.motd)
        assertEquals("LAN", first?.source)
        assertEquals(true, first?.online)
        val second = LanProtocol.parsePacket(packets[1], "10.0.0.5")
        assertEquals("10.0.0.5:12345", second?.address)
        assertNull(LanProtocol.parsePacket(packets[2], "10.0.0.5"))
        assertNull(LanProtocol.parsePacket(packets[3], "10.0.0.5"))
        assertNull(LanProtocol.parsePacket("[MOTD]x[/MOTD][AD]1234[/AD]", "10.0.0.9", maxPacketBytes = 5))
    }

    @Test
    fun pruneDropsEntriesOlderThanTtl() {
        val entry = ServerEntry("id", "World", "10.0.0.5:25565", source = "LAN")
        val list = mutableListOf(
            LanProtocol.LanRecord(entry, lastSeen = 1_000),
            LanProtocol.LanRecord(entry.copy(address = "10.0.0.6:25565"), lastSeen = 9_500),
        )
        val pruned = LanProtocol.prune(list, now = 10_000, ttlMs = 5_000)
        assertEquals(1, pruned.size)
        assertEquals("10.0.0.6:25565", pruned.single().entry.address)
        assertTrue(LanProtocol.prune(mutableListOf(), 10_000, 5_000).isEmpty())
    }

    @Test
    fun multicastLockIsAcquiredAndReleasedEvenOnFailure() {
        var acquired = 0
        var released = 0
        val discovery = LanDiscovery(lockFactory = {
            object : LanMulticastLock {
                override fun acquire() { acquired += 1 }
                override fun release() { released += 1 }
            }
        })
        discovery.scan(timeoutMs = 50)
        assertEquals(1, acquired)
        assertEquals(1, released)

        val denied = LanDiscovery(lockFactory = {
            object : LanMulticastLock {
                override fun acquire() { throw SecurityException("missing permission") }
                override fun release() { released += 1 }
            }
        })
        denied.scan(timeoutMs = 50)
        assertEquals(1, released)
    }
}
