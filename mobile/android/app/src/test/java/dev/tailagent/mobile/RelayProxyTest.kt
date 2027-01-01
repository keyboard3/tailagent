package dev.tailagent.mobile

import okhttp3.Headers.Companion.headersOf
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.Source
import okio.Timeout
import okio.buffer
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.SocketTimeoutException

class RelayProxyTest {
    private val origin = "https://my-mac.tail123.ts.net:10443"
    private val endpoint = Endpoint.parse(origin)!!
    private val cookieSuffix = ".${endpoint.host}"

    @Test fun managementAndPushAreNotDelegated() {
        val relay = relay { error("unexpected upstream call") }
        for (path in listOf("/api/owner/devices", "/api/owner/via/other", "/api/push?subscribe",
            "/api/owner/devices/invoke", "/api/owner/threads/../maintenance", "/sw.js")) {
            val output = ByteArrayOutputStream()
            relay.forward(GatewayRequest("GET", path, emptyMap(), 0), ByteArrayInputStream(byteArrayOf()), output) {}
            assertTrue(path, output.toString().startsWith("HTTP/1.1 403"))
        }
    }

    @Test fun forwardsBrowserUploadToTheFixedServer() {
        val payload = "--separator\r\nContent-Disposition: form-data; name=\"payload\"\r\n\r\n{}\r\n--separator--\r\n"
        val type = "multipart/form-data; boundary=separator"
        val allowedCookie = "__Secure-tailagent-owner=upstream-ticket"
        val input = ByteArrayInputStream((payload + "extra").toByteArray())
        var registered = false
        val relay = relay { request ->
            assertTrue(registered)
            assertEquals("$origin/api/owner/threads?cursor=a%2Fb", request.url.toString())
            assertEquals("POST", request.method)
            assertEquals(origin, request.header("Origin"))
            assertEquals("same-origin", request.header("Sec-Fetch-Site"))
            assertEquals("1", request.header("X-Mobile-Request"))
            assertEquals("generation", request.header("X-Owner-Generation"))
            assertEquals(type, request.header("Content-Type"))
            assertEquals(allowedCookie, request.header("Cookie"))
            for (header in listOf("Host", "Authorization", "Proxy-Authorization", "Forwarded", "Connection",
                "Referer", "X-Mobile-Scope", "Tailscale-User-Login", "X-TailAgent-Link")) {
                assertNull(header, request.header(header))
            }
            val body = request.body!!
            assertEquals(payload.toByteArray().size.toLong(), body.contentLength())
            assertTrue(body.isOneShot())
            val received = Buffer()
            body.writeTo(received)
            assertEquals(payload, received.readUtf8())
            response(request).body("accepted".toResponseBody()).build()
        }
        val output = ByteArrayOutputStream()
        relay.forward(GatewayRequest("POST", "/api/owner/threads?cursor=a%2Fb", mapOf(
            "origin" to "https://192.168.1.2:8443", "host" to "other.example:443",
            "sec-fetch-site" to "same-origin", "x-mobile-request" to "1", "x-owner-generation" to "generation",
            "content-type" to type, "cookie" to "relay-pair=secret; __Secure-tailagent-owner$cookieSuffix=upstream-ticket; " +
                "__Secure-tailagent-owner.other.tail123.ts.net=other-ticket; __Secure-tailagent-owner=unscoped",
            "authorization" to "Basic secret", "proxy-authorization" to "Basic secret",
            "connection" to "X-Mobile-Scope", "x-mobile-scope" to "hop-scoped",
            "referer" to "https://192.168.1.2:8443/", "forwarded" to "host=spoofed.example",
            "tailscale-user-login" to "forged", "x-tailagent-link" to "1"
        ), payload.toByteArray().size.toLong()), input, output) { registered = true }
        assertEquals("extra", input.readBytes().toString(Charsets.UTF_8))
        assertTrue(output.wire().endsWith("Content-Length: 8\r\n\r\naccepted"))
    }

    @Test fun rejectsNonOriginFormWithoutOpeningAnUpstreamCall() {
        val relay = relay { error("Should not call upstream") }
        for (path in listOf("https://other.example/", "//other.example/", "/\\other.example/", "/#fragment")) {
            assertTrue(wire(relay, target = path).startsWith("HTTP/1.1 400 "))
        }
    }

    @Test fun relaysOnlyValidOwnerCookiesAndDoesNotCacheResponses() {
        val ticket = "__Secure-tailagent-owner=ticket; Secure; HttpOnly; Path=/api/owner/; SameSite=Strict"
        val device = "__Secure-md-device=browser; Secure; HttpOnly; Path=/api/owner/; SameSite=Strict"
        val relay = relay { request ->
            assertNull(request.header("Origin"))
            response(request).headers(headersOf(
                "Set-Cookie", ticket, "Set-Cookie", device,
                "Set-Cookie", "unrelated=value; Secure; HttpOnly; Path=/api/owner/",
                "Set-Cookie", "__Secure-md-device=invalid; Secure; HttpOnly; Path=/",
                "Content-Security-Policy", "default-src 'self'", "Cache-Control", "max-age=3600",
                "Connection", "Content-Language", "Content-Language", "en",
                "Content-Disposition", "attachment", "X-Artifact-SHA256", "digest",
                "Accept-Ranges", "none", "Alt-Svc", "h3=\":443\""
            )).build()
        }
        val response = wire(relay)
        assertTrue(response.contains("Set-Cookie: ${ticket.replaceFirst("=", "$cookieSuffix=")}\r\n"))
        assertTrue(response.contains("Set-Cookie: ${device.replaceFirst("=", "$cookieSuffix=")}\r\n"))
        assertTrue(response.contains("Cache-Control: private, no-store\r\n"))
        assertTrue(response.contains("Content-Security-Policy: default-src 'self'\r\n"))
        assertTrue(response.contains("Content-Disposition: attachment\r\n"))
        assertTrue(response.contains("X-Artifact-SHA256: digest\r\n"))
        for (excluded in listOf("unrelated", "invalid", "max-age", "Alt-Svc:", "Content-Language:")) {
            assertFalse(excluded, response.contains(excluded))
        }
    }

    @Test fun rewritesSameOriginAssetRedirectAndRejectsAnExternalRedirect() {
        var target = "$origin/assets/index-newentry.js?version=1#entry"
        val relay = relay { request -> response(request, 307).header("Location", target).build() }
        val safe = wire(relay, target = "/assets/index-oldentry.js")
        assertTrue(safe.startsWith("HTTP/1.1 307 "))
        assertTrue(safe.contains("Location: /assets/index-newentry.js?version=1#entry\r\n"))
        assertTrue(wire(relay, method = "POST").startsWith("HTTP/1.1 502 "))
        for (unsafe in listOf("https://other.example/", "//other.example/", "$origin//other.example/",
            "https://my-mac.tail123.ts.net:10444/", "http://my-mac.tail123.ts.net:10443/")) {
            target = unsafe
            val blocked = wire(relay)
            assertTrue(blocked.startsWith("HTTP/1.1 502 "))
            assertFalse(blocked.contains("Location:"))
        }
    }

    @Test fun streamsSseChunksAndHonorsHeadFraming() {
        val output = ByteArrayOutputStream()
        val first = "data: one\n\n"
        val second = ": heartbeat\n\n"
        val relay = relay { request ->
            if (request.method == "HEAD") response(request).header("Content-Length", "17").build()
            else response(request).header("Content-Type", "text/event-stream")
                .body(stream {
                    yield(first)
                    assertTrue(output.wire().endsWith("${first.length.toString(16)}\r\n$first\r\n"))
                    yield(second)
                }).build()
        }
        relay.forward(GatewayRequest("GET", "/api/list-events", emptyMap(), 0),
            ByteArrayInputStream(byteArrayOf()), output) { }
        val response = output.wire()
        assertTrue(response.contains("Content-Type: text/event-stream\r\n"))
        assertTrue(response.contains("Transfer-Encoding: chunked\r\n"))
        assertTrue(response.endsWith("${second.length.toString(16)}\r\n$second\r\n0\r\n\r\n"))
        assertTrue(wire(relay, method = "HEAD").endsWith("Content-Length: 17\r\n\r\n"))
    }

    @Test fun reportsUpstreamFailureWithoutMarkingTheWriteRejectedOrRepeatingIt() {
        var attempts = 0
        val relay = relay { request ->
            attempts++
            assertNull(request.header("Origin"))
            assertTrue(request.body!!.isOneShot())
            throw SocketTimeoutException("private error details")
        }
        val output = wire(relay, method = "POST")
        assertTrue(output.startsWith("HTTP/1.1 504 "))
        assertFalse(output.contains("private error details"))
        assertFalse(output.contains("rejected"))
        assertEquals(1, attempts)
    }

    @Test fun anInterruptedStreamHasNoFinalChunk() {
        val output = ByteArrayOutputStream()
        val relay = relay { request ->
            response(request).body(stream {
                yield("partial")
                throw IOException("upstream closed")
            }).build()
        }
        assertThrows(IOException::class.java) {
            relay.forward(GatewayRequest("GET", "/api/list-events", emptyMap(), 0),
                ByteArrayInputStream(byteArrayOf()), output) { }
        }
        assertTrue(output.wire().endsWith("\r\n7\r\npartial\r\n"))
    }

    private fun relay(respond: (Request) -> Response): RelayProxy = RelayProxy(endpoint,
        OkHttpClient.Builder().addInterceptor { chain -> respond(chain.request()) }.build())

    private fun response(request: Request, code: Int = 200): Response.Builder = Response.Builder()
        .request(request).protocol(Protocol.HTTP_1_1).code(code).message("Test").body("".toResponseBody())

    private fun wire(relay: RelayProxy, target: String = "/", method: String = "GET"): String {
        val output = ByteArrayOutputStream()
        relay.forward(GatewayRequest(method, target, emptyMap(), 0), ByteArrayInputStream(byteArrayOf()), output) { }
        return output.wire()
    }

    private fun stream(chunks: suspend SequenceScope<String>.() -> Unit): ResponseBody {
        val input = sequence(chunks).iterator()
        val source = object : Source {
            override fun read(sink: Buffer, byteCount: Long): Long {
                if (!input.hasNext()) return -1
                val bytes = input.next().toByteArray()
                assertTrue(bytes.size <= byteCount)
                sink.write(bytes)
                return bytes.size.toLong()
            }

            override fun timeout(): Timeout = Timeout.NONE
            override fun close() = Unit
        }.buffer()
        return object : ResponseBody() {
            override fun contentType(): MediaType? = null
            override fun contentLength(): Long = -1
            override fun source() = source
        }
    }

    private fun ByteArrayOutputStream.wire(): String = toByteArray().toString(Charsets.UTF_8)
}
