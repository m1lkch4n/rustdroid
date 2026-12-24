package dev.horizonlauncher.app.bridge

import dev.horizonlauncher.app.bridge.GameLaunchStateMachine.State
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GameLaunchStateMachineTest {
    @Test
    fun serializesLaunchesAndAcceptsOnlyForwardLifecycleTransitions() {
        val machine = GameLaunchStateMachine()

        assertEquals(State.IDLE, machine.state)
        assertEquals("idle", machine.uiState)
        assertTrue(machine.begin())
        assertEquals(State.PREPARING, machine.state)
        assertEquals("launching", machine.uiState)
        assertFalse(machine.begin())
        assertTrue(machine.transition(State.RUNNING))
        assertEquals("running", machine.uiState)
        assertFalse(machine.transition(State.PREPARING))
        assertTrue(machine.requestStop())
        assertEquals(State.STOPPING, machine.state)
        assertTrue(machine.transition(State.STOPPED))
        assertEquals("done", machine.uiState)
        assertFalse(machine.isActive)
    }

    @Test
    fun mapsHostContractStatesOntoManagerStates() {
        val machine = GameLaunchStateMachine()
        assertTrue(machine.begin())
        assertTrue(machine.onHostState("preparing"))
        assertEquals(State.PREPARING, machine.state)
        assertTrue(machine.onHostState("running"))
        assertEquals(State.RUNNING, machine.state)
        // A running engine never jumps back to a pre-running stage.
        assertFalse(machine.onHostState("launching"))
        assertEquals(State.RUNNING, machine.state)
        assertTrue(machine.onHostState("done"))
        assertEquals(State.STOPPED, machine.state)
        assertFalse(machine.onHostState("invented-state"))
    }

    @Test
    fun stoppingOnlyReachesStoppedOrCrashed() {
        val machine = GameLaunchStateMachine()
        assertTrue(machine.begin())
        assertTrue(machine.transition(State.RUNNING))
        assertTrue(machine.requestStop())
        assertFalse(machine.transition(State.RUNNING))
        assertTrue(machine.transition(State.CRASHED))
        assertEquals("error", machine.uiState)
        assertTrue(machine.markProcessDead())
        assertEquals(State.IDLE, machine.state)
    }

    @Test
    fun allowsRelaunchFromTerminalStatesAndReturnsToIdleAfterCleanup() {
        val machine = GameLaunchStateMachine()
        assertTrue(machine.begin())
        assertTrue(machine.transition(State.RUNNING))
        assertTrue(machine.onHostState("done"))
        // The process-death guard lives in EngineLaunchManager; the machine itself
        // can start a new launch from a terminal state.
        assertTrue(machine.begin())
        assertEquals(State.PREPARING, machine.state)
        machine.restore(State.STOPPED)
        assertTrue(machine.markProcessDead())
        assertEquals(State.IDLE, machine.state)
    }

    @Test
    fun restoreRehydratesPersistedStateWithoutReplayingTransitions() {
        val machine = GameLaunchStateMachine()
        machine.restore(State.RUNNING)
        assertEquals(State.RUNNING, machine.state)
        machine.restore(State.STOPPING)
        assertEquals(State.STOPPING, machine.state)
    }
}
