package dev.horizonlauncher.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DisplayModeChooserTest {
    private fun mode(id: Int, hz: Float, width: Int = 1264, height: Int = 2780) =
        DisplayModeInfo(modeId = id, width = width, height = height, refreshRate = hz)

    private val commonModes = listOf(
        mode(1, 60f),
        mode(2, 120f),
        mode(3, 144f),
        mode(4, 165f),
    )

    @Test
    fun preferredZeroPicksFastest() {
        assertEquals(mode(4, 165f), DisplayModeChooser.choose(1264, 2780, commonModes, 0))
    }

    @Test
    fun preferredSixty() {
        assertEquals(mode(1, 60f), DisplayModeChooser.choose(1264, 2780, commonModes, 60))
    }

    @Test
    fun preferredOneTwenty() {
        assertEquals(mode(2, 120f), DisplayModeChooser.choose(1264, 2780, commonModes, 120))
    }

    @Test
    fun preferredOneFortyFour() {
        assertEquals(mode(3, 144f), DisplayModeChooser.choose(1264, 2780, commonModes, 144))
    }

    @Test
    fun preferredOneSixtyFive() {
        assertEquals(mode(4, 165f), DisplayModeChooser.choose(1264, 2780, commonModes, 165))
    }

    @Test
    fun unavailablePreferenceFallsBackToNearest() {
        assertEquals(mode(3, 144f), DisplayModeChooser.choose(1264, 2780, commonModes, 150))
    }

    @Test
    fun tieBetweenModesGoesToTheFasterOne() {
        // 90 Hz is equally far from 60 and 120; the faster mode is safer for a game.
        assertEquals(mode(2, 120f), DisplayModeChooser.choose(1264, 2780, commonModes, 90))
    }

    @Test
    fun onlyModesOfTheCurrentSizeAreConsidered() {
        val modes = listOf(
            mode(1, 60f),
            mode(2, 120f),
            mode(9, 165f, width = 2560, height = 1440),
        )
        assertEquals(mode(2, 120f), DisplayModeChooser.choose(1264, 2780, modes, 0))
    }

    @Test
    fun noModeMatchesTheCurrentSize() {
        val modes = listOf(mode(9, 165f, width = 2560, height = 1440))
        assertNull(DisplayModeChooser.choose(1264, 2780, modes, 120))
    }

    @Test
    fun emptyModes() {
        assertNull(DisplayModeChooser.choose(1264, 2780, emptyList(), 120))
    }

    @Test
    fun unknownCurrentSizeConsidersEveryMode() {
        assertEquals(mode(4, 165f), DisplayModeChooser.choose(0, 0, commonModes, 0))
    }

    @Test
    fun sixtyHertzPanelStaysAtSixty() {
        val modes = listOf(mode(1, 60f), mode(2, 60f, width = 2560, height = 1440))
        assertEquals(mode(1, 60f), DisplayModeChooser.choose(1264, 2780, modes, 120))
    }
}
