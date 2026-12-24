package dev.horizonlauncher.app.bridge

import android.view.HapticFeedbackConstants
import android.view.View

/** Lightweight haptic type map shared by the launcher and MineThreads bridges. */
enum class HapticType(val wire: String, val constant: Int) {
    LIGHT("light", HapticFeedbackConstants.CLOCK_TICK),
    MEDIUM("medium", HapticFeedbackConstants.VIRTUAL_KEY),
    HEAVY("heavy", HapticFeedbackConstants.LONG_PRESS),
    TICK("tick", HapticFeedbackConstants.KEYBOARD_TAP),
}

object Haptics {
    fun resolve(type: String?): HapticType? {
        val key = type?.trim()?.lowercase().orEmpty()
        if (key.isEmpty()) return null
        return HapticType.values().firstOrNull { it.wire == key }
    }

    /** Never throws; disabled preference or missing View is a silent no-op. */
    fun perform(view: View?, type: String?, enabled: Boolean = true): Boolean {
        if (!enabled) return false
        val haptic = resolve(type) ?: return false
        return runCatching { view?.performHapticFeedback(haptic.constant) == true }.getOrDefault(false)
    }
}
