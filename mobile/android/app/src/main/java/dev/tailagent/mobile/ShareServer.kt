package dev.tailagent.mobile

import okhttp3.Call
import java.io.Closeable
import java.io.DataInputStream
import java.io.IOException
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import kotlin.concurrent.thread

internal class ShareServer(
    context: SSLContext, ip: String, val prefix: Int, private val pairing: Pairing, private val proxy: RelayProxy
) : Closeable {
    private val authority = "$ip:8443"
    private val listener = (context.serverSocketFactory.createServerSocket() as SSLServerSocket).apply {
        reuseAddress = true
        enabledProtocols = supportedProtocols.filter { it == "TLSv1.2" || it == "TLSv1.3" }.toTypedArray()
        try {
            bind(InetSocketAddress(ip, 8443), 16)
        } catch (e: Exception) {
            close()
            throw e
        }
    }
    private val pool = ThreadPoolExecutor(0, 16, 30, TimeUnit.SECONDS, SynchronousQueue())
    private class Client(val socket: Socket) {
        var id: String? = null
        var call: Call? = null
        fun cancel() {
            call?.cancel()
            runCatching { socket.close() }
        }
    }
    private val clients = mutableSetOf<Client>()
    val running get() = !listener.isClosed

    init {
        thread(name = "TailAgent HTTPS") {
            try {
                while (running) {
                    val socket = listener.accept()
                    val client = Client(socket)
                    val peer = socket.inetAddress
                    val local = listener.inetAddress.address
                    if (peer !is Inet4Address || (0 until prefix).any { bit ->
                        val mask = 128 shr (bit % 8)
                        ((local[bit / 8].toInt() xor peer.address[bit / 8].toInt()) and mask) != 0
                    }) {
                        client.cancel()
                        continue
                    }
                    synchronized(clients) {
                        if (running) {
                            clients.add(client)
                            try {
                                pool.execute { serve(client) }
                            } catch (_: java.util.concurrent.RejectedExecutionException) {
                                clients.remove(client)
                                client.cancel()
                            }
                        } else client.cancel()
                    }
                }
            } catch (_: IOException) {
                // The service retries if the selected interface is still present.
            } finally {
                close()
            }
        }
    }

    private fun serve(client: Client) {
        try {
            val socket = client.socket
            socket.soTimeout = 15_000
            val input = DataInputStream(socket.getInputStream().buffered())
            val output = socket.getOutputStream()
            val req = try {
                GatewayRequest.read(input, authority)
            } catch (_: IllegalArgumentException) {
                return output.localResponse("400 Bad Request")
            }
            if (req.target == "/_share/pair" && req.method == "POST") {
                if (req.length != 11L ||
                    req.headers["content-type"]?.substringBefore(';') != "application/x-www-form-urlencoded")
                    return output.localResponse("400 Bad Request", pairingPage(true))
                val form = String(ByteArray(11).also { input.readFully(it) }, Charsets.US_ASCII)
                val token = pairing.exchange(form.removePrefix("code="), socket.inetAddress.hostAddress.orEmpty())
                    ?: return output.localResponse("403 Forbidden", pairingPage(true))
                return output.localResponse("303 See Other", extra = "Location: /\r\n" +
                    "Set-Cookie: ${Pairing.COOKIE}=$token; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Strict\r\n")
            }
            val allowed = synchronized(clients) {
                client.id = pairing.identify(req.headers["cookie"])
                client.id != null && running
            }
            if (!allowed) {
                if (req.method == "GET" && req.target.substringBefore('?') == "/")
                    output.localResponse("200 OK", pairingPage(false))
                else output.localResponse("401 Unauthorized")
                return
            }
            proxy.forward(req, input, output) { call ->
                synchronized(clients) {
                    if (running && client in clients && !socket.isClosed) client.call = call
                    else call.cancel()
                }
            }
        } catch (_: Exception) {
            // Abort this connection only. Never replay a partially forwarded request.
        } finally {
            synchronized(clients) { clients.remove(client) }
            client.cancel()
        }
    }

    fun revoke(id: String): Boolean {
        val disconnected = synchronized(clients) {
            if (!pairing.revoke(id)) return false
            clients.filter { it.id == id }.also { clients.removeAll(it.toSet()) }
        }
        disconnected.forEach { it.cancel() }
        return true
    }

    override fun close() {
        runCatching { listener.close() }
        pool.shutdownNow()
        val pending = synchronized(clients) { clients.toList().also { clients.clear() } }
        pending.forEach { it.cancel() }
    }
}
