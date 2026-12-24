package dev.horizonlauncher.app.trends

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import java.net.URI

/** Pure network classification for media prefetch (JVM-testable). */
object TrendsNetworkPolicy {
    data class LinkState(
        val hasInternet: Boolean = false,
        val validated: Boolean = false,
        val notMetered: Boolean = false,
        val wifi: Boolean = false,
        val ethernet: Boolean = false,
    )

    /** Unmetered Wi-Fi/Ethernet or a validated NOT_METERED link. */
    fun isUnmetered(state: LinkState): Boolean =
        state.wifi || state.ethernet || (state.notMetered && (state.validated || state.hasInternet))

    fun allowsPosterPrefetch(state: LinkState): Boolean = state.hasInternet

    fun allowsVideoPrefetch(state: LinkState): Boolean =
        state.hasInternet && isUnmetered(state)

    fun from(capabilities: NetworkCapabilities?): LinkState {
        if (capabilities == null) return LinkState()
        return LinkState(
            hasInternet = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET),
            validated = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED),
            notMetered = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED),
            wifi = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI),
            ethernet = capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET),
        )
    }

    fun currentLinkState(context: Context): LinkState = runCatching {
        val manager = context.applicationContext.getSystemService(ConnectivityManager::class.java)
        from(manager?.getNetworkCapabilities(manager.activeNetwork))
    }.getOrDefault(LinkState())
}

/** Validation for `trends.mediaPrefetch`: only local /media/tg/... media and allowed https posters. */
object TrendsMediaPrefetchPolicy {
    const val MAX_URLS = 6
    const val MAX_VIDEOS = 2
    const val MAX_URL_LENGTH = 1000
    private val POSTER_HOST_SUFFIXES = listOf(
        "ytimg.com",
        "ggpht.com",
        "googleusercontent.com",
        "gstatic.com",
        "tiktokcdn.com",
        "tiktokcdn-us.com",
        "tiktokcdn-eu.com",
        "ttwstatic.com",
        "telegram-cdn.org",
        "telesco.pe",
        "telegram.org",
        "redditmedia.com",
        "redditstatic.com",
    )

    data class Payload(val posters: List<String>, val videos: List<String>)

    fun isLocalMediaUrl(url: String): Boolean {
        val text = url.trim()
        if (text.isEmpty() || text.length > MAX_URL_LENGTH || text.contains("..")) return false
        val uri = runCatching { URI(text) }.getOrNull() ?: return false
        if (!uri.scheme.equals("http", true)) return false
        val host = uri.host?.lowercase() ?: return false
        if (host != "127.0.0.1" && host != "localhost") return false
        if ((uri.port.takeIf { it >= 0 } ?: 80) != 8790) return false
        if (uri.userInfo != null) return false
        return uri.path.orEmpty().startsWith("/media/tg/")
    }

    fun isAllowedPosterUrl(url: String): Boolean {
        val text = url.trim()
        if (text.isEmpty() || text.length > MAX_URL_LENGTH) return false
        if (isLocalMediaUrl(text)) return true
        val uri = runCatching { URI(text) }.getOrNull() ?: return false
        if (!uri.scheme.equals("https", true)) return false
        if (uri.userInfo != null) return false
        val host = uri.host?.lowercase() ?: return false
        if (host.isEmpty()) return false
        return POSTER_HOST_SUFFIXES.any { host == it || host.endsWith(".$it") }
    }

    /** Returns null on invalid URL/limits instead of silently dropping bad input. */
    fun sanitize(posters: List<String>, videos: List<String>): Payload? {
        val cleanPosters = LinkedHashSet<String>()
        val cleanVideos = LinkedHashSet<String>()
        for (raw in posters) {
            val url = raw.trim()
            if (!isAllowedPosterUrl(url)) return null
            cleanPosters.add(url)
        }
        for (raw in videos) {
            val url = raw.trim()
            if (!isLocalMediaUrl(url)) return null
            cleanVideos.add(url)
        }
        if (cleanPosters.size + cleanVideos.size > MAX_URLS) return null
        if (cleanVideos.size > MAX_VIDEOS) return null
        return Payload(cleanPosters.toList(), cleanVideos.toList())
    }
}
