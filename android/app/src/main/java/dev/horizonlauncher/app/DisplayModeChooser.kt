package dev.horizonlauncher.app

import kotlin.math.abs

/**
 * One display mode as the platform reports it.
 *
 * Decoupled from `android.view.Display.Mode` so the choice is pure JVM logic and
 * can be unit tested without a device.
 */
data class DisplayModeInfo(
    val modeId: Int,
    val width: Int,
    val height: Int,
    val refreshRate: Float,
)

/**
 * Picks the display mode a game window should request.
 *
 * Only modes with the current physical size are considered: switching the
 * resolution as a side effect of asking for a higher refresh rate would be
 * worse than staying at the current rate. With [preferredHz] <= 0 the fastest
 * mode wins; otherwise the mode closest to the preference wins (ties go to the
 * faster mode).
 */
object DisplayModeChooser {
    fun choose(
        currentWidth: Int,
        currentHeight: Int,
        modes: List<DisplayModeInfo>,
        preferredHz: Int,
    ): DisplayModeInfo? {
        if (modes.isEmpty()) return null
        val candidates = if (currentWidth > 0 && currentHeight > 0) {
            modes.filter { it.width == currentWidth && it.height == currentHeight }
        } else {
            modes
        }
        if (candidates.isEmpty()) return null

        if (preferredHz <= 0) {
            return candidates.maxWithOrNull(
                compareBy<DisplayModeInfo> { it.refreshRate }.thenBy { it.modeId },
            )
        }
        return candidates.minWithOrNull(
            compareBy<DisplayModeInfo> { abs(it.refreshRate - preferredHz) }
                .thenByDescending { it.refreshRate }
                .thenBy { it.modeId },
        )
    }
}
