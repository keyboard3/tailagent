package dev.tailagent.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import android.os.SystemClock
import android.widget.Toast
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

internal data class ShareAddress(val name: String, val ip: String)
internal data class ShareState(
    val address: ShareAddress, val status: String, val fingerprint: String = "",
    val ready: Boolean = false,
    val pairingCode: String? = null, val codeExpiresAtElapsedMillis: Long = 0
)

internal object Sharing {
    @Volatile var active: ShareService? = null
    private val stores = mutableMapOf<String, Pairing>()

    @Synchronized fun store(context: Context, endpoint: Endpoint): Pairing = stores.getOrPut(endpoint.host) {
        val prefs = context.getSharedPreferences("trusted-" + endpoint.host, Context.MODE_PRIVATE)
        Pairing(prefs.all.mapValues { it.value.toString() }, SystemClock::elapsedRealtime) { devices ->
            val edit = prefs.edit().clear()
            devices.forEach { (key, value) -> edit.putString(key, value) }
            edit.commit()
        }
    }

    fun interfaces(): Map<ShareAddress, Int> = runCatching {
        NetworkInterface.getNetworkInterfaces().toList().filter {
            it.isUp && !it.isPointToPoint && !it.isLoopback &&
                !it.name.startsWith("rmnet") && !it.name.startsWith("tun")
        }.flatMap { network ->
            network.interfaceAddresses.mapNotNull { info ->
                val ip = info.address as? Inet4Address ?: return@mapNotNull null
                val prefix = info.networkPrefixLength.toInt()
                if (ip.isSiteLocalAddress && prefix in 8..30)
                    ShareAddress(network.name, ip.hostAddress!!) to prefix else null
            }
        }.toMap()
    }.getOrDefault(emptyMap())

    fun addresses() = interfaces().keys.sortedBy { it.name }
    fun state() = active?.snapshot()
    fun issueCode() = active?.issueCode()
    fun revoke(context: Context, endpoint: Endpoint, id: String) {
        val pairing = store(context, endpoint)
        val service = active
        if (service != null && service.pairing === pairing) service.revoke(id)
        else if (!pairing.revoke(id)) revokeFailed(context)
    }

    fun revokeFailed(context: Context) {
        Toast.makeText(context, "撤销未保存，请停止共享并重试", Toast.LENGTH_LONG).show()
    }

    fun start(context: Context, endpoint: Endpoint, address: ShareAddress) {
        if (active != null) return
        try {
            context.startForegroundService(Intent(context, ShareService::class.java)
                .putExtra("target", endpoint.url).putExtra("interface", address.name).putExtra("ip", address.ip))
        } catch (_: RuntimeException) {
            Toast.makeText(context, "无法启动共享服务，请返回应用重试", Toast.LENGTH_LONG).show()
        }
    }

    fun stop(context: Context) {
        val intent = Intent(context, ShareService::class.java)
        context.stopService(intent)
    }
}

class ShareService : Service() {
    private val worker = Executors.newSingleThreadScheduledExecutor()
    internal lateinit var pairing: Pairing
        private set
    private lateinit var address: ShareAddress
    private lateinit var proxy: RelayProxy
    private var identity: ShareIdentity? = null
    private var server: ShareServer? = null
    private var cpu: PowerManager.WakeLock? = null
    private var renewAt = 0L
    @Volatile private var state: ShareState? = null

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == "stop") {
            stopSelf()
            return START_NOT_STICKY
        }
        if (Sharing.active === this) return START_REDELIVER_INTENT
        val endpoint = Endpoint.parse(intent?.getStringExtra("target").orEmpty())
        if (endpoint == null || endpoint.url != getSharedPreferences("relay", MODE_PRIVATE).getString("url", "")) {
            stopSelf()
            return START_NOT_STICKY
        }
        address = ShareAddress(intent?.getStringExtra("interface").orEmpty(), intent?.getStringExtra("ip").orEmpty())
        val notifications = getSystemService(NotificationManager::class.java)
        notifications.createNotificationChannel(NotificationChannel("sharing", "局域网共享", NotificationManager.IMPORTANCE_LOW))
        val stop = PendingIntent.getService(this, 1, Intent(this, ShareService::class.java).setAction("stop"),
            PendingIntent.FLAG_IMMUTABLE)
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        startForeground(8443, Notification.Builder(this, "sharing")
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setOngoing(true).setContentTitle("TailAgent 局域网共享")
            .setContentText("仅限 ${address.ip}:8443 · 点击打开应用").setContentIntent(open)
            .addAction(Notification.Action.Builder(null, "停止共享", stop).build()).build())

        pairing = Sharing.store(this, endpoint)
        proxy = RelayProxy(endpoint)
        state = ShareState(address, "正在准备共享…")
        Sharing.active = this
        worker.scheduleWithFixedDelay(::refresh, 0, 3, TimeUnit.SECONDS)
        return START_REDELIVER_INTENT
    }

    internal fun snapshot(): ShareState? {
        val (code, until) = pairing.pending()
        return state?.copy(pairingCode = code, codeExpiresAtElapsedMillis = until)
    }

    internal fun issueCode() = if (state?.ready == true) pairing.issue() else null

    internal fun revoke(id: String) {
        worker.execute {
            val current = server
            if (!(current?.revoke(id) ?: pairing.revoke(id))) {
                android.os.Handler(mainLooper).post { Sharing.revokeFailed(applicationContext) }
            }
        }
    }

    private fun refresh() {
        val prefix = Sharing.interfaces()[address]
        if (prefix == null) {
            state = ShareState(address, "等待原网络地址恢复。若热点地址已变，请停止共享后重新选择。")
            disconnect()
            return
        }
        if (server?.running != true || server?.prefix != prefix) {
            disconnect()
            try {
                val keys = identity ?: ShareIdentity().also { identity = it }
                server = ShareServer(keys.tls, address.ip, prefix, pairing, proxy)
            } catch (_: Exception) {
                state = ShareState(address, if (identity == null) "无法加载手机证书，请停止共享后重试"
                    else "无法监听所选地址，请检查网络及端口 8443")
                return
            }
        }
        val now = SystemClock.elapsedRealtime()
        if (now < renewAt && cpu?.isHeld == true) return
        // Renew a bounded lease only while a listener is live, even between requests.
        // If this worker stalls, the system timeout still releases the CPU.
        try {
            val lock = cpu ?: getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "TailAgent:ShareServer")
                .apply { setReferenceCounted(false) }.also { cpu = it }
            lock.acquire(120_000L)
            renewAt = now + 60_000L
        } catch (_: SecurityException) {
            // Keep the gateway usable even when a device policy denies wake locks.
        }
        val message = if (cpu?.isHeld == true) "正在共享 · 已启用熄屏保活" else "正在共享 · 未能启用熄屏保活"
        state = ShareState(address, message, identity!!.fingerprint, ready = true)
    }

    private fun disconnect() {
        cpu?.let { if (it.isHeld) it.release() }
        renewAt = 0L
        server?.close()
        server = null
        pairing.clearCode()
    }

    override fun onDestroy() {
        if (Sharing.active === this) {
            Sharing.active = null
            worker.execute(::disconnect)
        }
        worker.shutdown()
        super.onDestroy()
    }
}
