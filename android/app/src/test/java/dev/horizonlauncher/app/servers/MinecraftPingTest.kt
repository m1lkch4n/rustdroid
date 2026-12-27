package dev.horizonlauncher.app.servers

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.ServerSocket
import java.net.Socket
import kotlin.concurrent.thread

class MinecraftPingTest {
    private fun fixture(name: String): String =
        File(requireNotNull(javaClass.classLoader?.getResource("servers/$name")).toURI()).readText()

    private fun writeVarInt(out: ByteArrayOutputStream, value: Int) {
        var v = value
        do {
            var b = v and 0x7F
            v = v ushr 7
            if (v != 0) b = b or 0x80
            out.write(b)
        } while (v != 0)
    }

    private fun readVarInt(input: java.io.InputStream): Int {
        var result = 0
        var shift = 0
        while (true) {
            val b = input.read()
            if (b < 0) return -1
            result = result or ((b and 0x7F) shl shift)
            if ((b and 0x80) == 0) return result
            shift += 7
        }
    }

    private fun readFully(input: java.io.InputStream, size: Int): ByteArray {
        val buf = ByteArray(size)
        var read = 0
        while (read < size) {
            val n = input.read(buf, read, size - read)
            if (n < 0) break
            read += n
        }
        return buf
    }

    private fun startMockServer(replyJson: String?, silent: Boolean = false): Pair<ServerSocket, Thread> {
        val server = ServerSocket(0)
        val worker = thread(isDaemon = true) {
            val client: Socket = try { server.accept() } catch (_: Exception) { return@thread }
            client.use { socket ->
                if (silent) {
                    Thread.sleep(2000)
                    return@use
                }
                val input = socket.getInputStream()
                val out = socket.getOutputStream()
                repeat(2) {
                    val length = readVarInt(input)
                    if (length < 0) return@use
                    readFully(input, length)
                }
                val json = replyJson!!
                val payload = ByteArrayOutputStream().apply {
                    writeVarInt(this, 0x00)
                    val bytes = json.toByteArray(Charsets.UTF_8)
                    writeVarInt(this, bytes.size)
                    write(bytes)
                }.toByteArray()
                val framed = ByteArrayOutputStream().apply {
                    writeVarInt(this, payload.size)
                    write(payload)
                }
                out.write(framed.toByteArray())
                out.flush()
                val pingLength = readVarInt(input)
                if (pingLength >= 0) {
                    val ping = readFully(input, pingLength)
                    val pong = ByteArrayOutputStream().apply {
                        writeVarInt(this, ping.size)
                        write(ping)
                    }
                    out.write(pong.toByteArray())
                    out.flush()
                }
            }
        }
        return server to worker
    }

    @Test
    fun pingsRealStatusHandshakeAgainstLocalMock() {
        val (server, worker) = startMockServer(fixture("status.json"))
        try {
            val entry = MinecraftPing().ping("127.0.0.1:${server.localPort}", timeoutMs = 2000)
            assertTrue(entry.online)
            assertEquals("127.0.0.1:${server.localPort}", entry.address)
            assertEquals("Horizon 26.3", entry.version)
            assertEquals(3, entry.players)
            assertEquals(20, entry.maxPlayers)
            assertEquals("Hello world!", entry.motd)
            assertNotNull(entry.icon)
            assertNotNull(entry.iconDescription)
            assertNotNull(entry.ping)
            assertTrue(entry.ping!! >= 0)
        } finally {
            server.close()
            worker.join(1000)
        }
    }

    @Test
    fun timeoutAndInvalidAddressAreReportedHonestly() {
        val (server, worker) = startMockServer(null, silent = true)
        try {
            val error = assertThrows(ServerPingException::class.java) {
                MinecraftPing().ping("127.0.0.1:${server.localPort}", timeoutMs = 200)
            }
            assertEquals("E_TIMEOUT", error.code)
        } finally {
            server.close()
            worker.join(1000)
        }
        val invalid = assertThrows(ServerPingException::class.java) {
            MinecraftPing().ping("bad address", timeoutMs = 100)
        }
        assertEquals("E_INVALID_ADDRESS", invalid.code)
    }

    @Test
    fun invalidJsonIsProtocolError() {
        val (server, worker) = startMockServer("not json")
        try {
            val error = assertThrows(ServerPingException::class.java) {
                MinecraftPing().ping("127.0.0.1:${server.localPort}", timeoutMs = 1000)
            }
            assertEquals("E_PROTOCOL", error.code)
        } finally {
            server.close()
            worker.join(1000)
        }
    }
}
