package dev.horizonlauncher.app.servers

import java.net.DatagramPacket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.MulticastSocket
import java.net.SocketTimeoutException

/**
 * One-shot LAN discovery: listens on 224.0.2.60:4445 for
 * `[MOTD]..[/MOTD][AD]port[/AD]` announcements for `timeoutMs`, keeps the
 * socket open only during the scan and closes it before returning. Entries
 * older than `ttlMs` are pruned between scans; nothing is cached forever and
 * no server is exposed outward.
 */
interface LanMulticastLock {
    fun acquire()
    fun release()
}

class LanDiscovery(
    private val group: String = LanProtocol.GROUP,
    private val port: Int = LanProtocol.PORT,
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val lockFactory: () -> LanMulticastLock? = { null },
) {
    private val known = LinkedHashMap<String, LanProtocol.LanRecord>()

    @Synchronized
    fun scan(timeoutMs: Int = DEFAULT_TIMEOUT_MS, ttlMs: Long = DEFAULT_TTL_MS): List<ServerEntry> {
        val now = clock()
        known.entries.removeAll { now - it.value.lastSeen > ttlMs }

        val deadline = System.nanoTime() + timeoutMs.coerceIn(50, 5000) * 1_000_000L
        val buffer = ByteArray(LanProtocol.MAX_PACKET_BYTES + 1)
        var socket: MulticastSocket? = null
        var lock: LanMulticastLock? = null
        try {
            lock = runCatching { lockFactory() }.getOrNull()
            if (lock != null && runCatching { lock.acquire() }.isFailure) lock = null
            socket = MulticastSocket(null).apply {
                reuseAddress = true
                bind(InetSocketAddress(port))
                soTimeout = 120
                joinGroup(InetSocketAddress(InetAddress.getByName(group), port), null)
            }
            while (System.nanoTime() < deadline) {
                val packet = DatagramPacket(buffer, buffer.size)
                try {
                    socket.receive(packet)
                } catch (_: SocketTimeoutException) {
                    continue
                }
                if (packet.length > LanProtocol.MAX_PACKET_BYTES) continue
                val text = String(packet.data, packet.offset, packet.length, Charsets.UTF_8)
                val ip = packet.address?.hostAddress ?: continue
                val entry = LanProtocol.parsePacket(text, ip) ?: continue
                val seenAt = clock()
                val existing = known[entry.address]
                known[entry.address] = LanProtocol.LanRecord(
                    entry = if (existing != null) existing.entry else entry,
                    lastSeen = seenAt,
                )
            }
        } catch (_: Exception) {
            // No multicast permission/network: honest empty list, UI shows NO LAN WORLDS FOUND.
        } finally {
            runCatching { socket?.close() }
            if (lock != null) runCatching { lock?.release() }
        }
        val cutoff = clock() - ttlMs
        known.entries.removeAll { it.value.lastSeen < cutoff }
        return known.values.map { it.entry }
    }

    companion object {
        const val DEFAULT_TIMEOUT_MS = 1500
        const val DEFAULT_TTL_MS = 10_000L
    }
}
