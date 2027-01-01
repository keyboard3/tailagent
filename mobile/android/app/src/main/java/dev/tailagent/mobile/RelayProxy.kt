package dev.tailagent.mobile

import okhttp3.Call
import okhttp3.Cookie
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response
import okio.BufferedSink
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.SocketTimeoutException
import java.util.Locale
import java.util.concurrent.TimeUnit

internal class RelayProxy(
    endpoint: Endpoint,
    private val calls: Call.Factory = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .readTimeout(75, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()
) {
    private val base = endpoint.url.toHttpUrl()
    private val upstreamOrigin = endpoint.url.removeSuffix("/")
    // Browser cookies are shared across ports, so bind them to the selected upstream host.
    private val cookieSuffix = ".${endpoint.host}"
    private val localCookieNames = ownerCookies.associateBy { it + cookieSuffix }

    fun forward(request: GatewayRequest, input: InputStream, output: OutputStream, register: (Call) -> Unit) {
        val url = resolve(request.target)
        if (url == null) {
            sendError(output, request.method, 400, "Bad Request", "请求路径无效。")
            return
        }

        if (localOnly.containsMatchIn(url.encodedPath)) {
            sendError(output, request.method, 403, "Forbidden", "请在直连的 TailAgent 中管理设备、更新和通知。")
            return
        }
        val excluded = connectionHeaders(request.headers["connection"].orEmpty())
        val upstream = Request.Builder().url(url).header("Accept-Encoding", "identity")
        for ((name, value) in request.headers) {
            if (name in excluded || value.any { it != '\t' && it.code !in 0x20..0x7e }) continue
            when (name) {
                // The gateway has checked the browser Origin before reaching this code.
                "origin" -> upstream.header("Origin", upstreamOrigin)
                "cookie" -> {
                    val cookies = value.split(';').mapNotNull { field ->
                        val cookie = field.trim()
                        localCookieNames[cookie.substringBefore('=', "")]?.let { name ->
                            "$name=${cookie.substringAfter('=')}"
                        }
                    }
                    if (cookies.isNotEmpty()) upstream.header("Cookie", cookies.joinToString("; "))
                }
                in requestHeaders -> upstream.header(name, value)
            }
        }
        val body = if (request.method == "POST") UploadBody(input, request.length) else null
        val call = calls.newCall(upstream.method(request.method, body).build())
        register(call)

        val response = try {
            call.execute()
        } catch (_: SocketTimeoutException) {
            sendError(output, request.method, 504, "Gateway Timeout", "TailAgent 响应超时，请核对操作结果。")
            return
        } catch (_: IOException) {
            sendError(output, request.method, 502, "Bad Gateway", "TailAgent 连接中断，请核对操作结果。")
            return
        }
        response.use { relayResponse(request.method, url, it, output) }
    }

    private fun resolve(target: String): HttpUrl? {
        if (!target.startsWith('/') || target.startsWith("//") ||
            target.any { it == '\\' || it == '#' || it.code !in 0x21..0x7e }) return null
        return base.resolve(target)?.takeIf { isUpstream(it) && !it.encodedPath.startsWith("//") }
    }

    private fun isUpstream(url: HttpUrl): Boolean = url.scheme == base.scheme && url.host == base.host &&
        url.port == base.port && url.username.isEmpty() && url.password.isEmpty()

    private fun relayResponse(method: String, url: HttpUrl, response: Response, output: OutputStream) {
        val excluded = connectionHeaders(response.headers.values("Connection").joinToString(","))
        val locations = response.headers.values("Location")
        val redirect = if ((method == "GET" || method == "HEAD") && response.code in redirectCodes &&
            "location" !in excluded) {
            // A stale Vite asset can redirect to a fresh asset on this same origin.
            locations.singleOrNull()?.let(url::resolve)
                ?.takeIf { isUpstream(it) && !it.encodedPath.startsWith("//") }
                ?.let { target -> target.toString().removePrefix(upstreamOrigin) }
        } else null
        if (response.code < 200 || (response.code in 300..399 && response.code != 304 &&
                locations.isNotEmpty() && redirect == null)) {
            sendError(output, method, 502, "Bad Gateway", "TailAgent 返回了无效响应。")
            return
        }

        val noPayload = response.code == 204 || response.code == 205 || response.code == 304
        val body = response.body?.takeUnless { method == "HEAD" || noPayload }
        val length = when {
            body != null -> body.contentLength().takeIf { it >= 0L }
            response.code == 205 -> 0L
            response.code == 204 -> null
            else -> response.header("Content-Length")?.toLongOrNull()?.takeIf { it >= 0L }
        }
        val chunked = body != null && length == null
        val reason = response.message.filter { it.code in 0x20..0x7e }
        val head = StringBuilder("HTTP/1.1 ${response.code} $reason\r\n")
        head.append("Connection: close\r\nCache-Control: private, no-store\r\n")
        for (index in 0 until response.headers.size) {
            val name = response.headers.name(index)
            val value = response.headers.value(index)
            val key = name.lowercase(Locale.ROOT)
            if (key in excluded || value.any { it != '\t' && it.code !in 0x20..0xff || it.code == 0x7f }) continue
            val relayedValue = when (key) {
                in responseHeaders -> value
                "set-cookie" -> ownerCookie(url, value) ?: continue
                else -> continue
            }
            head.append(name).append(": ").append(relayedValue).append("\r\n")
        }
        if (redirect != null) head.append("Location: ").append(redirect).append("\r\n")
        if (length != null) head.append("Content-Length: ").append(length).append("\r\n")
        if (chunked) head.append("Transfer-Encoding: chunked\r\n")
        output.write(head.append("\r\n").toString().toByteArray(Charsets.ISO_8859_1))
        output.flush()

        if (body == null) return
        val bytes = ByteArray(DEFAULT_BUFFER_SIZE)
        val source = body.byteStream()
        while (true) {
            val count = source.read(bytes)
            if (count < 0) break
            if (count == 0) continue
            if (chunked) output.write((count.toString(16) + "\r\n").toByteArray(Charsets.US_ASCII))
            output.write(bytes, 0, count)
            if (chunked) output.write(crlf)
            output.flush()
        }
        // A failure after headers leaves the response incomplete when the gateway closes the socket.
        if (chunked) {
            output.write(lastChunk)
            output.flush()
        }
    }

    private fun ownerCookie(url: HttpUrl, value: String): String? {
        val cookie = Cookie.parse(url, value) ?: return null
        if (cookie.name !in ownerCookies || !cookie.secure || !cookie.httpOnly || !cookie.hostOnly ||
            cookie.path != "/api/owner/") return null
        return cookie.name + cookieSuffix + "=" + value.substringAfter('=')
    }

    private fun connectionHeaders(value: String): Set<String> =
        value.split(',').map { it.trim().lowercase(Locale.ROOT) }.toSet()

    private fun sendError(output: OutputStream, method: String, status: Int, reason: String, message: String) {
        val body = "{\"message\":\"$message\"}".toByteArray(Charsets.UTF_8)
        val head = "HTTP/1.1 $status $reason\r\nConnection: close\r\nCache-Control: private, no-store\r\n" +
            "Content-Type: application/json; charset=utf-8\r\nContent-Length: ${body.size}\r\n\r\n"
        output.write(head.toByteArray(Charsets.US_ASCII))
        if (method != "HEAD") output.write(body)
        output.flush()
    }

    private class UploadBody(private val input: InputStream, private val length: Long) : RequestBody() {
        override fun contentType(): MediaType? = null
        override fun contentLength(): Long = length
        override fun isOneShot(): Boolean = true

        override fun writeTo(sink: BufferedSink) {
            val bytes = ByteArray(DEFAULT_BUFFER_SIZE)
            var remaining = length
            while (remaining > 0) {
                val read = input.read(bytes, 0, minOf(remaining, bytes.size.toLong()).toInt())
                if (read < 0) throw EOFException("Incomplete gateway upload")
                sink.write(bytes, 0, read)
                remaining -= read
            }
        }
    }

    companion object {
        private val localOnly = Regex("^/(?:api/(?:owner/(?:devices|via|maintenance)|push|native)|sw[.]js)(?:/|$)")
        private val ownerCookies = setOf("__Secure-tailagent-owner", "__Secure-mobidesk-owner", "__Secure-md-device")
        private val requestHeaders = setOf(
            "accept", "accept-encoding", "accept-language", "content-type", "last-event-id",
            "sec-fetch-dest", "sec-fetch-mode", "sec-fetch-site", "sec-fetch-user", "x-mobile-request",
            "x-mobile-scope", "x-owner-generation", "x-reader-image", "x-shared-turn"
        )
        private val responseHeaders = setOf(
            "content-disposition", "content-encoding", "content-language", "content-security-policy",
            "content-type", "cross-origin-resource-policy", "referrer-policy", "retry-after", "server-timing",
            "vary", "x-accel-buffering", "x-artifact-name", "x-artifact-sha256", "x-content-type-options"
        )
        private val redirectCodes = setOf(301, 302, 303, 307, 308)
        private val crlf = "\r\n".toByteArray(Charsets.US_ASCII)
        private val lastChunk = "0\r\n\r\n".toByteArray(Charsets.US_ASCII)
    }
}
