package dev.tailagent.mobile

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.Locale

internal data class ShareDevice(val id: String, val label: String)

internal class Pairing(
    initial: Map<String, String>,
    private val now: () -> Long,
    private val persist: (Map<String, String>) -> Boolean
) {
    private val random = SecureRandom()
    private var devices = initial.toMap()
    private var code: String? = null
    private var expires = 0L
    private var attempts = 0

    @Synchronized fun issue(): String {
        expires = now() + 120_000
        attempts = 5
        return "%06d".format(Locale.ROOT, random.nextInt(1_000_000)).also { code = it }
    }

    @Synchronized fun clearCode() { code = null }

    @Synchronized fun pending(): Pair<String?, Long> =
        if (now() >= expires || code == null) null to 0L else code to expires

    @Synchronized fun list() = devices.map { ShareDevice(it.key, it.value) }

    @Synchronized fun exchange(value: String, label: String): String? {
        val expected = pending().first ?: return null
        if (value != expected) {
            if (--attempts <= 0) clearCode()
            return null
        }
        clearCode()
        val token = encode(ByteArray(32).also(random::nextBytes))
        val id = digest(token)
        val updated = devices + (id to "$label · ${id.take(6)}")
        if (!persist(updated)) return null
        devices = updated
        return token
    }

    @Synchronized fun identify(cookie: String?): String? {
        val token = cookie?.split(';')?.map { it.trim() }
            ?.singleOrNull { it.startsWith("$COOKIE=") }?.substringAfter('=') ?: return null
        if (token.length != 43) return null
        return digest(token).takeIf { it in devices }
    }

    @Synchronized fun revoke(id: String): Boolean {
        val updated = devices - id
        if (!persist(updated)) return false
        devices = updated
        return true
    }

    private fun digest(token: String) = encode(MessageDigest.getInstance("SHA-256").digest(token.toByteArray()))
    private fun encode(bytes: ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    companion object {
        const val COOKIE = "__Host-TailAgentShare"
    }
}
