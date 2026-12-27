package dev.horizonlauncher.app.bridge

import java.io.RandomAccessFile
import java.nio.channels.OverlappingFileLockException
import java.nio.file.Files
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class EngineProcessCheckerTest {
    @Test
    fun absentLockMeansNoEngineProcess() {
        val filesDir = Files.createTempDirectory("horizon-process-check").toFile()
        try {
            assertFalse(FileLockProcessChecker.isAlive(filesDir))
        } finally {
            filesDir.deleteRecursively()
        }
    }

    @Test
    fun heldExclusiveLockMeansTheEngineIsAlive() {
        val filesDir = Files.createTempDirectory("horizon-process-check").toFile()
        try {
            val lockFile = EngineLaunchRequest.processLockFile(filesDir)
            lockFile.parentFile?.mkdirs()
            assertTrue(lockFile.createNewFile())
            assertFalse(FileLockProcessChecker.isAlive(filesDir))

            RandomAccessFile(lockFile, "rw").use { file ->
                val lock = file.channel.tryLock()
                try {
                    assertTrue(FileLockProcessChecker.isAlive(filesDir))
                } finally {
                    lock?.release()
                }
            }
            assertFalse(FileLockProcessChecker.isAlive(filesDir))
        } finally {
            filesDir.deleteRecursively()
        }
    }

    @Test
    fun secondLockIsRefusedWhileTheFirstIsHeldAndGrantedAfterRelease() {
        val filesDir = Files.createTempDirectory("horizon-process-check").toFile()
        try {
            val lockFile = EngineLaunchRequest.processLockFile(filesDir)
            lockFile.parentFile?.mkdirs()
            assertTrue(lockFile.createNewFile())

            RandomAccessFile(lockFile, "rw").use { first ->
                val lock = first.channel.tryLock()
                try {
                    // Same JVM: a second descriptor overlaps the first lock.
                    RandomAccessFile(lockFile, "rw").use { second ->
                        assertThrows(OverlappingFileLockException::class.java) {
                            second.channel.tryLock()
                        }
                    }
                    assertTrue(FileLockProcessChecker.isAlive(filesDir))
                } finally {
                    lock.release()
                }
            }

            // After release the lock can be taken again (engine is gone).
            RandomAccessFile(lockFile, "rw").use { file ->
                val lock = file.channel.tryLock()
                assertTrue(lock != null)
                lock.release()
            }
            assertFalse(FileLockProcessChecker.isAlive(filesDir))
        } finally {
            filesDir.deleteRecursively()
        }
    }
}
