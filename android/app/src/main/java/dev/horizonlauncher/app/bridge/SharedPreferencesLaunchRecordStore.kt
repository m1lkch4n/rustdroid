package dev.horizonlauncher.app.bridge

import android.content.Context

/** Persists the active launch so a recreated MainActivity or a restarted launcher process can recover it. */
internal class SharedPreferencesLaunchRecordStore(context: Context) : LaunchRecordStore {
    private val preferences =
        context.applicationContext.getSharedPreferences(FILE_NAME, Context.MODE_PRIVATE)

    override fun load(): LaunchRecord? {
        val requestId = preferences.getString(KEY_REQUEST_ID, null) ?: return null
        return LaunchRecord(
            requestId = requestId,
            instanceId = preferences.getString(KEY_INSTANCE_ID, null) ?: "default",
            state = preferences.getString(KEY_STATE, null) ?: "CRASHED",
            startedAt = preferences.getLong(KEY_STARTED_AT, 0L),
            stage = preferences.getString(KEY_STAGE, null),
            progress = if (preferences.contains(KEY_PROGRESS)) {
                preferences.getInt(KEY_PROGRESS, 0)
            } else {
                null
            },
            offset = preferences.getLong(KEY_OFFSET, 0L),
            abortRequested = preferences.getBoolean(KEY_ABORT_REQUESTED, false),
        )
    }

    override fun save(record: LaunchRecord) {
        preferences.edit()
            .putString(KEY_REQUEST_ID, record.requestId)
            .putString(KEY_INSTANCE_ID, record.instanceId)
            .putString(KEY_STATE, record.state)
            .putLong(KEY_STARTED_AT, record.startedAt)
            .putString(KEY_STAGE, record.stage)
            .putLong(KEY_OFFSET, record.offset)
            .putBoolean(KEY_ABORT_REQUESTED, record.abortRequested)
            .apply {
                if (record.progress != null) putInt(KEY_PROGRESS, record.progress)
                else remove(KEY_PROGRESS)
            }
            .commit()
    }

    override fun clear() {
        preferences.edit().clear().commit()
    }

    private companion object {
        const val FILE_NAME = "horizon_engine_launch_private"
        const val KEY_REQUEST_ID = "requestId"
        const val KEY_INSTANCE_ID = "instanceId"
        const val KEY_STATE = "state"
        const val KEY_STARTED_AT = "startedAt"
        const val KEY_STAGE = "stage"
        const val KEY_PROGRESS = "progress"
        const val KEY_OFFSET = "offset"
        const val KEY_ABORT_REQUESTED = "abortRequested"
    }
}
