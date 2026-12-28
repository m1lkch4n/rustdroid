package dev.horizonlauncher.app.bridge

import android.view.HapticFeedbackConstants
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HapticsTest {
    @Test
    fun resolvesWireTypesToPlatformConstants() {
        assertEquals(HapticFeedbackConstants.CLOCK_TICK, Haptics.resolve("light")?.constant)
        assertEquals(HapticFeedbackConstants.VIRTUAL_KEY, Haptics.resolve("medium")?.constant)
        assertEquals(HapticFeedbackConstants.LONG_PRESS, Haptics.resolve("heavy")?.constant)
        assertEquals(HapticFeedbackConstants.KEYBOARD_TAP, Haptics.resolve("tick")?.constant)
        assertEquals(HapticType.HEAVY, Haptics.resolve("  HEAVY "))
        assertNull(Haptics.resolve("buzz"))
        assertNull(Haptics.resolve(""))
        assertNull(Haptics.resolve(null))
    }

    @Test
    fun performIsNoOpWhenDisabledOrViewMissing() {
        assertFalse(Haptics.perform(null, "light", enabled = true))
        assertFalse(Haptics.perform(null, "light", enabled = false))
        assertTrue(Haptics.resolve("tick") != null)
    }
}
