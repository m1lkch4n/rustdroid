package dev.horizonlauncher.app.bridge

import java.io.File
import java.io.RandomAccessFile
import java.nio.channels.OverlappingFileLockException

/**
 * Process-ownership probe for `:engine` (03_ENGINE_LIFECYCLE §6).
 * The engine holds an exclusive lock on `engine-ipc/process.lock` for its whole
 * lifetime, so acquiring the lock means the process is gone.
 *
 * Compatibility: Java's [java.nio.channels.FileChannel.tryLock] is a POSIX
 * record lock (`fcntl(F_SETLK)`) on Android/Linux. The Rust engine must hold the
 * same kind of lock (`fcntl`/`F_SETLK`), not BSD `flock`: the kernel keeps the
 * two lock spaces independent, so an `flock`-held file would look unlocked here
 * and a live engine could be cleaned up as dead. The file is opened read-write
 * because POSIX write locks require a writable descriptor.
 */
internal interface EngineProcessChecker {
    /** True when the `:engine` process still holds the lock. */
    fun isAlive(filesDir: File): Boolean
}

internal object FileLockProcessChecker : EngineProcessChecker {
    override fun isAlive(filesDir: File): Boolean {
        val lockFile = EngineLaunchRequest.processLockFile(filesDir)
        if (!lockFile.isFile) return false
        return try {
            RandomAccessFile(lockFile, "rw").use { file ->
                val channel = file.channel
                val lock = try {
                    channel.tryLock()
                } catch (_: OverlappingFileLockException) {
                    // Another thread in this JVM holds it: treat as alive.
                    return true
                } catch (_: Exception) {
                    return true
                }
                if (lock == null) {
                    true
                } else {
                    runCatching { lock.release() }
                    false
                }
            }
        } catch (_: Exception) {
            // Cannot even open the lock: be conservative and do not delete files.
            true
        }
    }
}
