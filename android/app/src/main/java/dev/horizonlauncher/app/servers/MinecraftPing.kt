package dev.horizonlauncher.app.servers

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.IOException
import java.io.InputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException

class ServerPingException(val code: String, message: String, cause: Throwable? = null) :
    IOException(message, cause)

/**
 * Java Edition status ping (handshake with next state = 1, status request,
 * then a ping/pong round trip for latency). Mirrors the protocol handled by
 * `horizon-client::net::ping`; kept in Kotlin because the Android engine JNI
 * library does not expose multiplayer status calls yet.
 */
class MinecraftPing(
    private val handshakeProtocol: Int = PROTOCOL_VERSION,
    private val maxJsonBytes: Int = 1 shl 20,
) {
    fun ping(address: String, timeoutMs: Int = DEFAULT_TIMEOUT_MS): ServerEntry {
        val normalized = ServerAddress.normalize(address)
            ?: throw ServerPingException("E_INVALID_ADDRESS", "Invalid server address")
        val host = ServerAddress.host(normalized).removePrefix("[").removeSuffix("]")
        val port = ServerAddress.port(normalized)
        val started = System.nanoTime()
        val socket = Socket()
        try {
            socket.tcpNoDelay = true
            socket.soTimeout = timeoutMs.coerceIn(100, 15_000)
            socket.connect(InetSocketAddress(host, port), socket.soTimeout)
            val out = socket.getOutputStream()
            val input = DataInputStream(socket.getInputStream())
            val handshake = ByteArrayOutputStream()
            writeVarInt(handshake, 0x00)
            writeVarInt(handshake, handshakeProtocol)
            writeString(handshake, host)
            writeShort(handshake, port)
            writeVarInt(handshake, 1)
            val handshakePayload = handshake.toByteArray()
            writePacket(out, handshakePayload)
            writePacket(out, byteArrayOf(0x01, 0x00))
            out.flush()

            val length = readVarInt(input, max = maxJsonBytes)
            if (length <= 0 || length > maxJsonBytes) {
                throw ServerPingException("E_PROTOCOL", "Invalid status response length")
            }
            val payload = ByteArray(length)
            input.readFully(payload)
            val jsonText = readStringFromPayload(payload, maxJsonBytes)
                ?: throw ServerPingException("E_PROTOCOL", "Missing status JSON")
            val json = ServerEntry.parseJson(jsonText)
                ?: throw ServerPingException("E_PROTOCOL", "Invalid status JSON")
            if (!json.isJsonObject) throw ServerPingException("E_PROTOCOL", "Invalid status JSON")

            val pingStarted = System.nanoTime()
            val pingOut = ByteArrayOutputStream()
            writeVarInt(pingOut, 0x01)
            writeLong(pingOut, System.nanoTime())
            val pingPayload = pingOut.toByteArray()
            writePacket(out, pingPayload)
            out.flush()
            val pongLength = readVarInt(input, max = 16)
            if (pongLength <= 0 || pongLength > 16) {
                throw ServerPingException("E_PROTOCOL", "Invalid pong packet")
            }
            val pong = ByteArray(pongLength)
            input.readFully(pong)
            val latency = ((System.nanoTime() - pingStarted) / 1_000_000L).toInt()
                .coerceIn(0, 100_000)

            return parseStatus(json.asJsonObject, normalized, latency)
        } catch (error: ServerPingException) {
            throw error
        } catch (error: SocketTimeoutException) {
            throw ServerPingException("E_TIMEOUT", "Server did not answer in ${socket.soTimeout} ms", error)
        } catch (error: IOException) {
            throw ServerPingException(
                "E_NETWORK",
                "Could not reach server (${(System.nanoTime() - started) / 1_000_000L} ms)",
                error,
            )
        } finally {
            runCatching { socket.close() }
        }
    }

    fun parseStatus(json: JsonObject, address: String, latency: Int): ServerEntry {
        val versionObj = json.get("version")?.takeIf { it.isJsonObject }?.asJsonObject
        val version = ServerText.clean(ServerEntry.string(versionObj?.get("name")), 32)
        val playersObj = json.get("players")?.takeIf { it.isJsonObject }?.asJsonObject
        val players = ServerEntry.boundedInt(playersObj?.get("online"))
        val maxPlayers = ServerEntry.boundedInt(playersObj?.get("max"))
        val motd = ServerText.clean(
            describeComponent(json.get("description")),
            160,
        )
        val icon = ServerEntry.safeIcon(ServerEntry.string(json.get("favicon")))
        return ServerEntry(
            id = ServerEntry.slugId(address, "ping"),
            name = motd.ifEmpty { address },
            address = address,
            motd = motd,
            version = version,
            players = players,
            maxPlayers = maxPlayers,
            ping = latency.coerceAtLeast(0),
            online = true,
            source = "PING",
            icon = icon,
            iconDescription = if (icon != null) "64x64 PNG favicon data URI" else null,
            attributionUrl = null,
        )
    }

    private fun describeComponent(element: JsonElement?): String {
        if (element == null || element.isJsonNull) return ""
        if (element.isJsonPrimitive) {
            return if (element.asJsonPrimitive.isString) element.asString else element.toString()
        }
        if (element.isJsonArray) {
            return element.asJsonArray.joinToString("") { describeComponent(it) }
        }
        if (!element.isJsonObject) return ""
        val obj = element.asJsonObject
        val builder = StringBuilder()
        ServerEntry.string(obj.get("text"))?.let { builder.append(it) }
        obj.get("extra")?.takeIf { it.isJsonArray }?.asJsonArray?.forEach {
            builder.append(describeComponent(it))
        }
        return builder.toString()
    }

    private fun readStringFromPayload(payload: ByteArray, max: Int): String? {
        val stream = ByteArrayInputStreamCompat(payload)
        val id = readVarInt(stream, max = 8)
        if (id != 0x00) return null
        val length = readVarInt(stream, max = max)
        if (length < 0 || length > max || length > stream.remaining()) return null
        val bytes = ByteArray(length)
        stream.readFully(bytes)
        return String(bytes, Charsets.UTF_8)
    }

    private class ByteArrayInputStreamCompat(private val bytes: ByteArray) {
        private var pos = 0
        fun read(): Int = if (pos >= bytes.size) -1 else bytes[pos++].toInt() and 0xFF
        fun remaining(): Int = bytes.size - pos
        fun readFully(out: ByteArray) {
            if (out.size > remaining()) throw ServerPingException("E_PROTOCOL", "Truncated packet")
            System.arraycopy(bytes, pos, out, 0, out.size)
            pos += out.size
        }
    }

    companion object {
        const val PROTOCOL_VERSION = 777 // horizon-core 26.3 protocol; status accepts any
        const val DEFAULT_TIMEOUT_MS = 3000

        private fun writeVarInt(out: ByteArrayOutputStream, value: Int) {
            var v = value
            do {
                var b = v and 0x7F
                v = v ushr 7
                if (v != 0) b = b or 0x80
                out.write(b)
            } while (v != 0)
        }

        private fun writeString(out: ByteArrayOutputStream, value: String) {
            val bytes = value.toByteArray(Charsets.UTF_8)
            writeVarInt(out, bytes.size)
            out.write(bytes)
        }

        private fun writeShort(out: ByteArrayOutputStream, value: Int) {
            out.write((value ushr 8) and 0xFF)
            out.write(value and 0xFF)
        }

        private fun writeLong(out: ByteArrayOutputStream, value: Long) {
            for (shift in 56 downTo 0 step 8) out.write(((value ushr shift) and 0xFF).toInt())
        }

        private fun writePacket(out: java.io.OutputStream, payload: ByteArray) {
            val framed = ByteArrayOutputStream()
            writeVarInt(framed, payload.size)
            framed.write(payload)
            out.write(framed.toByteArray())
        }

        private fun readVarInt(input: InputStream, max: Int): Int {
            var result = 0
            var shift = 0
            while (true) {
                val b = input.read()
                if (b < 0) throw ServerPingException("E_PROTOCOL", "Unexpected end of stream")
                result = result or ((b and 0x7F) shl shift)
                if ((b and 0x80) == 0) return result
                shift += 7
                if (shift > 35) throw ServerPingException("E_PROTOCOL", "VarInt too large")
                if (result > max && max > 0 && shift > 28) {
                    throw ServerPingException("E_PROTOCOL", "Packet too large")
                }
            }
        }

        private fun readVarInt(stream: ByteArrayInputStreamCompat, max: Int): Int {
            var result = 0
            var shift = 0
            while (true) {
                val b = stream.read()
                if (b < 0) throw ServerPingException("E_PROTOCOL", "Unexpected end of packet")
                result = result or ((b and 0x7F) shl shift)
                if ((b and 0x80) == 0) return result
                shift += 7
                if (shift > 35) throw ServerPingException("E_PROTOCOL", "VarInt too large")
            }
        }
    }
}
