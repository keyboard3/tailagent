package dev.tailagent.mobile

import java.net.URI
import java.util.Locale

/** 仅接受桌面端提供的私网 HTTPS 首页。扫码不会自动连接。 */
class Endpoint private constructor(val host: String) {
    val url = "https://$host:10443/"

    fun owns(target: String): Boolean {
        val uri = runCatching { URI(target) }.getOrNull() ?: return false
        return uri.scheme.equals("https", true) && uri.host.equals(host, true) &&
            uri.port == 10443 && uri.rawUserInfo == null && uri.rawPath in listOf("", "/")
    }

    companion object {
        private const val LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
        private val address = Regex("https://($LABEL\\.$LABEL\\.ts\\.net):10443/?")

        fun parse(value: String): Endpoint? {
            val raw = value.trim()
            if (raw.length > 160 || raw.any { it.code >= 128 }) return null
            val match = address.matchEntire(raw.lowercase(Locale.ROOT)) ?: return null
            return Endpoint(match.groupValues[1])
        }
    }
}
