package dev.horizonlauncher.app.bridge

/**
 * Authoritative launch state owned by the Android shell (03_ENGINE_LIFECYCLE §2).
 * The WebView contract still receives the v1 UI states via [uiState].
 */
internal class GameLaunchStateMachine {
    enum class State {
        IDLE,
        PREPARING,
        RUNNING,
        STOPPING,
        STOPPED,
        CRASHED,
        ;

        val isBusy: Boolean
            get() = this == PREPARING || this == RUNNING || this == STOPPING

        /** Contract-visible value from the v1/v2 `gameState` enum. */
        val uiState: String
            get() = when (this) {
                IDLE -> "idle"
                PREPARING -> "launching"
                RUNNING -> "running"
                STOPPING -> "running"
                STOPPED -> "done"
                CRASHED -> "error"
            }
    }

    var state: State = State.IDLE
        private set

    val isActive: Boolean
        get() = state.isBusy

    val uiState: String
        get() = state.uiState

    fun begin(): Boolean {
        if (state.isBusy) return false
        if (state != State.IDLE && state != State.STOPPED && state != State.CRASHED) return false
        state = State.PREPARING
        return true
    }

    fun transition(next: State): Boolean {
        if (next == state) return true
        if (next !in TRANSITIONS[state].orEmpty()) return false
        state = next
        return true
    }

    /** Rehydrates a persisted launch record without replaying the transition graph. */
    fun restore(next: State) {
        state = next
    }

    /** Maps a HOST-IPC / bridge contract state onto the manager state. */
    fun onHostState(uiState: String): Boolean {
        val next = when (uiState) {
            "downloading", "preparing", "launching" -> State.PREPARING
            "running" -> State.RUNNING
            "done" -> State.STOPPED
            "error" -> State.CRASHED
            else -> return false
        }
        return transition(next)
    }

    fun requestStop(): Boolean = transition(State.STOPPING)

    /** Only valid once the `:engine` process is confirmed dead. */
    fun markProcessDead(): Boolean {
        if (state == State.STOPPED || state == State.CRASHED) return transition(State.IDLE)
        return false
    }

    companion object {
        private val TRANSITIONS = mapOf(
            State.IDLE to setOf(State.PREPARING),
            State.PREPARING to setOf(State.RUNNING, State.STOPPING, State.STOPPED, State.CRASHED),
            State.RUNNING to setOf(State.STOPPING, State.STOPPED, State.CRASHED),
            State.STOPPING to setOf(State.STOPPED, State.CRASHED),
            State.STOPPED to setOf(State.IDLE, State.PREPARING),
            State.CRASHED to setOf(State.IDLE, State.PREPARING),
        )
    }
}
