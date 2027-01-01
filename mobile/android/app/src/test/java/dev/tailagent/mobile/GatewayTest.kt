package dev.tailagent.mobile

import java.io.ByteArrayInputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class GatewayTest {
    private val authority = "my-mac.tail123.ts.net:10443"
    private val origin = "https://$authority"
    private var now = 1_000L
    private var stored = emptyMap<String, String>()
    private var storageAvailable = true
    private val pairing = newPairing()

    @Test
    fun codeIsSingleUseAndOnlyTheDeviceIdIsPersisted() {
        val code = pairing.issue()
        assertTrue(code.matches(Regex("[0-9]{6}")))
        val token = pairing.exchange(code, "Desktop")!!
        val device = pairing.list().single()

        assertTrue(token.matches(Regex("[A-Za-z0-9_-]{43}")))
        assertEquals(mapOf(device.id to device.label), stored)
        assertTrue(device.id != token)
        assertEquals(device.id, pairing.identify("other=value; ${cookie(token)}"))
        assertNull(pairing.identify("${cookie(token)}; ${cookie(token)}"))
        assertNull(pairing.identify(cookie(device.id)))
        assertNull(pairing.identify(cookie("short")))
        assertNull(pairing.exchange(code, "Another browser"))
        assertEquals(null to 0L, pairing.pending())
    }

    @Test
    fun codeExpiresAtTwoMinutesAndCanBeClearedImmediately() {
        val code = pairing.issue()
        val expiry = now + 120_000
        now = expiry - 1
        assertEquals(code to expiry, pairing.pending())
        now = expiry
        assertEquals(null to 0L, pairing.pending())
        assertNull(pairing.exchange(code, "Desktop"))

        val nextCode = pairing.issue()
        pairing.clearCode()
        assertNull(pairing.exchange(nextCode, "Desktop"))
        assertTrue(stored.isEmpty())
    }

    @Test
    fun fifthWrongGuessInvalidatesCodeAndIssuingResetsAttempts() {
        val code = pairing.issue()
        val wrong = if (code == "000000") "111111" else "000000"
        repeat(4) { assertNull(pairing.exchange(wrong, "Desktop")) }
        assertEquals(code, pairing.pending().first)
        assertNull(pairing.exchange(wrong, "Desktop"))
        assertNull(pairing.exchange(code, "Desktop"))

        val nextCode = pairing.issue()
        val nextWrong = if (nextCode == "000000") "111111" else "000000"
        repeat(4) { assertNull(pairing.exchange(nextWrong, "Desktop")) }
        assertNotNull(pairing.exchange(nextCode, "Desktop"))
    }

    @Test
    fun restartingRestoresDevicesButNotPendingCodesAndRevocationPersists() {
        val first = pairing.exchange(pairing.issue(), "Desktop")!!
        val second = pairing.exchange(pairing.issue(), "Laptop")!!
        val firstId = pairing.identify(cookie(first))!!
        val secondId = pairing.identify(cookie(second))!!
        val pending = pairing.issue()

        val restarted = newPairing()
        assertEquals(null to 0L, restarted.pending())
        assertNull(restarted.exchange(pending, "New browser"))
        assertEquals(firstId, restarted.identify(cookie(first)))
        assertEquals(secondId, restarted.identify(cookie(second)))
        assertTrue(restarted.revoke(firstId))
        assertNull(restarted.identify(cookie(first)))
        assertNull(newPairing().identify(cookie(first)))
        assertEquals(secondId, newPairing().identify(cookie(second)))
    }

    @Test
    fun failedStorageCannotAuthorizeANewDeviceOrReportSuccessfulRevocation() {
        val active = pairing.exchange(pairing.issue(), "Desktop")!!
        val activeId = pairing.identify(cookie(active))!!
        storageAvailable = false
        val code = pairing.issue()

        assertNull(pairing.exchange(code, "New browser"))
        assertEquals(listOf(activeId), pairing.list().map { it.id })
        storageAvailable = true
        assertNull(pairing.exchange(code, "New browser"))
        storageAvailable = false
        assertFalse(pairing.revoke(activeId))
        assertEquals(activeId, pairing.identify(cookie(active)))
        assertEquals(activeId, newPairing().identify(cookie(active)))
    }

    @Test
    fun readsOriginFormAndLeavesBodyUnread() {
        val input = ByteArrayInputStream((request("POST /api/upload?mode=file HTTP/1.1",
            "Origin: $origin", "Sec-Fetch-Site: same-origin", "Content-Length: 3") + "abc").toByteArray())
        val parsed = GatewayRequest.read(input, authority)

        assertEquals("POST", parsed.method)
        assertEquals("/api/upload?mode=file", parsed.target)
        assertEquals(origin, parsed.headers["origin"])
        assertEquals(3L, parsed.length)
        assertEquals("abc", input.readBytes().decodeToString())
        assertEquals(0L, read(request("HEAD / HTTP/1.1", "Content-Length: 0")).length)
        assertEquals(0L, read(request("GET / HTTP/1.1", "Sec-Fetch-Site: none")).length)
    }

    @Test
    fun rejectsUnexpectedRequestLinesAndHeaderFraming() {
        for (line in listOf("PUT / HTTP/1.1", "GET / HTTP/1.0", "GET  / HTTP/1.1",
            "GET https://$authority/ HTTP/1.1", "GET //example.test/ HTTP/1.1", "GET * HTTP/1.1",
            "GET /\\path HTTP/1.1", "GET /#fragment HTTP/1.1", "GET /\tpath HTTP/1.1")) {
            assertRejected(request(line))
        }

        assertRejected(request().replace("\r\n", "\n"))
        assertRejected(request().dropLast(2))
        assertRejected(request("GET / HTTP/1.1", "missing-colon"))
        assertRejected(request("GET / HTTP/1.1", " Host: $authority"))
        assertRejected(request("GET / HTTP/1.1", "X-Test: illegal\u0000value"))
        assertRejected(request("GET / HTTP/1.1", "X-Test: ${"a".repeat(32 * 1024)}"))
        val moreHeaders = List(100) { "X-Test-$it: value" }
        assertEquals(100, read(request("GET / HTTP/1.1", *moreHeaders.take(99).toTypedArray())).headers.size)
        assertRejected(request("GET / HTTP/1.1", *moreHeaders.toTypedArray()))
    }

    @Test
    fun limitsBodyLengthAndRejectsAmbiguousFraming() {
        val post = "POST / HTTP/1.1"
        val validOrigin = "Origin: $origin"
        val max = 21L * 1024 * 1024
        assertEquals(max, read(request(post, validOrigin, "Content-Length: $max")).length)
        assertRejected(request(post, validOrigin))
        for (length in listOf("-1", "+0", "1, 1", "${max + 1}", "9223372036854775808")) {
            assertRejected(request(post, validOrigin, "Content-Length: $length"))
        }
        assertRejected(request(post, validOrigin, "Content-Length: 0", "content-length: 0"))
        for (header in listOf("Transfer-Encoding: chunked", "Upgrade: websocket", "Expect: 100-continue")) {
            assertRejected(request(post, validOrigin, "Content-Length: 0", header))
        }
        assertRejected(request("GET / HTTP/1.1", "Content-Length: 1"))
        assertRejected(request("HEAD / HTTP/1.1", "Content-Length: 1"))
    }

    @Test
    fun requiresExactHostAndSameOriginForPosts() {
        assertRejected("GET / HTTP/1.1\r\n\r\n")
        assertRejected(request().replace(authority, "example.test:10443"))
        assertRejected(request().replace(authority, authority.substringBefore(':')))
        assertRejected(request("GET / HTTP/1.1", "hOsT: $authority"))
        assertRejected(request("POST / HTTP/1.1", "Content-Length: 0"))
        for (otherOrigin in listOf("null", "http://$authority", "$origin/", "https://example.test:10443")) {
            assertRejected(request("POST / HTTP/1.1", "Content-Length: 0", "Origin: $otherOrigin"))
            assertRejected(request("GET / HTTP/1.1", "Origin: $otherOrigin"))
        }
        for (site in listOf("cross-site", "same-site")) {
            assertRejected(request("GET / HTTP/1.1", "Origin: $origin", "Sec-Fetch-Site: $site"))
        }
    }

    private fun newPairing() = Pairing(stored, { now }) { updated ->
        if (storageAvailable) stored = updated
        storageAvailable
    }

    private fun cookie(token: String) = "${Pairing.COOKIE}=$token"

    private fun request(line: String = "GET / HTTP/1.1", vararg headers: String) =
        (listOf(line, "Host: $authority") + headers).joinToString("\r\n", postfix = "\r\n\r\n")

    private fun read(raw: String) = GatewayRequest.read(ByteArrayInputStream(raw.toByteArray()), authority)

    private fun assertRejected(raw: String) {
        try {
            read(raw)
            fail("Accepted request: ${raw.take(200)}")
        } catch (_: IllegalArgumentException) {
        }
    }
}
