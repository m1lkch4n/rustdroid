package dev.horizonlauncher.app.auth

import android.content.Context
import com.google.gson.GsonBuilder

class ProfileStore(context: Context) : AuthProfileStore {
    private val preferences = context.getSharedPreferences(FILE_NAME, Context.MODE_PRIVATE)
    private val gson = GsonBuilder().serializeNulls().create()

    @Synchronized
    override fun save(profile: MinecraftProfile, accountId: String?) {
        check(
            preferences.edit()
                .putString(PROFILE_KEY, gson.toJson(profile))
                .putString(ACCOUNT_ID_KEY, accountId)
                .commit(),
        )
    }

    @Synchronized
    override fun get(expectedAccountId: String?): MinecraftProfile? {
        if (expectedAccountId.isNullOrBlank()) return null
        if (preferences.getString(ACCOUNT_ID_KEY, null) != expectedAccountId) return null
        val stored = preferences.getString(PROFILE_KEY, null) ?: return null
        return runCatching { gson.fromJson(stored, MinecraftProfile::class.java) }.getOrNull()
    }

    @Synchronized
    override fun clear() {
        preferences.edit().clear().commit()
    }

    private companion object {
        const val FILE_NAME = "horizon_profile_private"
        const val PROFILE_KEY = "profile"
        const val ACCOUNT_ID_KEY = "account_id"
    }
}
