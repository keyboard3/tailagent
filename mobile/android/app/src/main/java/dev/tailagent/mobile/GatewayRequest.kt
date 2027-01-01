package dev.tailagent.mobile

import java.io.InputStream
import java.io.OutputStream
import java.util.Locale

internal data class GatewayRequest(
    val method: String, val target: String, val headers: Map<String, String>, val length: Long
) {
    companion object {
        // Serve just one request per TLS connection. Never pass raw framing upstream.
        fun read(input: InputStream, authority: String): GatewayRequest {
            var remaining = 32 * 1024
            fun line(): String {
                val result = StringBuilder()
                while (--remaining > 0) {
                    val octet = input.read()
                    if (octet == 13) {
                        require(input.read() == 10)
                        return result.toString()
                    }
                    require(octet in 32..126 || octet == 9)
                    result.append(octet.toChar())
                }
                throw IllegalArgumentException()
            }
            val parts = line().split(' ')
            require(parts.size == 3 && parts[2] == "HTTP/1.1")
            val (method, target) = parts
            require(method in listOf("GET", "HEAD", "POST"))
            require(target.startsWith('/') && !target.startsWith("//") &&
                target.none { it == '\\' || it == '#' || it == '\t' })
            val headers = mutableMapOf<String, String>()
            while (true) {
                val raw = line()
                if (raw.isEmpty()) break
                val name = raw.substringBefore(':').lowercase(Locale.ROOT)
                require(':' in raw && name.matches(Regex("[a-z0-9_-]+")) && headers.size < 100)
                require(headers.put(name, raw.substringAfter(':').trim()) == null)
            }
            require(headers["host"] == authority)
            require("transfer-encoding" !in headers && "upgrade" !in headers && "expect" !in headers)
            val length = headers["content-length"]?.let {
                require(it.matches(Regex("[0-9]+")))
                it.toLong()
            } ?: 0L
            require(length in 0L..(21L * 1024 * 1024))
            if (method == "POST") require("content-length" in headers) else require(length == 0L)
            if (method == "POST" || "origin" in headers) require(headers["origin"] == "https://$authority")
            require(headers["sec-fetch-site"] in listOf(null, "none", "same-origin"))
            return GatewayRequest(method, target, headers, length)
        }
    }
}

internal fun OutputStream.localResponse(status: String, body: String = "", extra: String = "") {
    val bytes = body.toByteArray()
    write(("HTTP/1.1 $status\r\nConnection: close\r\nCache-Control: no-store\r\n" +
        "Content-Type: text/html; charset=utf-8\r\nReferrer-Policy: same-origin\r\n" +
        "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; " +
        "frame-ancestors 'none'; form-action 'self'\r\n" +
        "${extra}Content-Length: ${bytes.size}\r\n\r\n").toByteArray())
    write(bytes)
}

internal fun pairingPage(error: Boolean) = """
<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>连接 TailAgent</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#11131e;color:#f7f8ff;font:18px system-ui,sans-serif}
main{max-width:460px;margin:auto;padding:6vh 24px;text-align:center}
h1{letter-spacing:-1px;margin:0 0 12px}p{color:#c8cbe0;line-height:1.6}
input,button{width:100%;padding:14px;border-radius:14px;border:0;font-size:22px}
input{text-align:center;letter-spacing:.32em;background:#24283a;color:white;border:1px solid #8286ac}
button{margin:16px 0;background:#6759ee;color:white;font-weight:bold}
small{color:#b7bdd4}
</style><main><h1>TailAgent</h1>
<p>在手机「局域网共享」中生成配对码</p>
${if (error) "<p role=alert>配对失败，请检查配对码或重新生成。</p>" else ""}
<form method="post" action="/_share/pair">
<input aria-label="六位配对码" type="password" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="off" placeholder="••••••">
<button>配对并信任此浏览器</button></form>
<small>仅在自己的设备上配对。可随时在手机上撤销授权。</small></main></html>
""".trimIndent()
