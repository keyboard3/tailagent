package dev.tailagent.mobile

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.webkit.CookieManager
import android.widget.ProgressBar
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException
import java.net.URI
import java.net.URL
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.concurrent.Executors
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

class ArtifactFileProvider : FileProvider()

internal const val APK_MIME = "application/vnd.android.package-archive"
private const val MAX_ARTIFACT_BYTES = 134_217_728L
private val token = Regex("[A-Za-z0-9_-]{43}")
private val uuid = Regex("[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
private val sha256 = Regex("[0-9a-fA-F]{64}")

private fun decodeComponent(value: String): String = URLDecoder.decode(value.replace("+", "%2B"), "UTF-8")

internal data class ArtifactLink(
    val session: String,
    val artifact: String,
    val epoch: String,
    val generation: String,
    val install: Boolean,
    val name: String
) {
    companion object {
        fun parse(raw: String): ArtifactLink? = runCatching {
            require(raw.length <= 4096)
            val uri = URI(raw)
            require(uri.scheme == "tailagent-artifact" && uri.rawAuthority == "download" &&
                uri.rawPath.isEmpty() && uri.rawFragment == null)
            val pairs = uri.rawQuery.orEmpty().split('&').map { it.split('=', limit = 2) }
            require(pairs.size == 6 && pairs.all { it.size == 2 })
            val params = pairs.associate { it[0] to URLDecoder.decode(it[1], "UTF-8") }
            val session = params.getValue("session").also { require(token.matches(it)) }
            val artifact = params.getValue("artifact").also { require(token.matches(it)) }
            val epoch = params.getValue("epoch").also { require(uuid.matches(it)) }
            val generation = params.getValue("generation").also { require(uuid.matches(it)) }
            val mode = params.getValue("mode").also { require(it == "install" || it == "save") }
            val name = params.getValue("name").also { name ->
                require(name.isNotBlank() && name != "." && name != ".." &&
                    name.toByteArray(Charsets.UTF_8).size <= 255 &&
                    name.none { it == '/' || it == '\\' || it.isISOControl() })
            }
            require(mode != "install" || name.endsWith(".apk", ignoreCase = true))
            ArtifactLink(session, artifact, epoch, generation, mode == "install", name)
        }.getOrNull()
    }
}

class Artifacts(private val activity: ComponentActivity) {
    private class Transfer(val link: ArtifactLink, val file: File) {
        @Volatile var cancelled = false
        var mime = "application/octet-stream"
    }

    private val worker = Executors.newSingleThreadExecutor()
    private var current: Transfer? = null
    private var dialog: AlertDialog? = null
    private var pendingSave: Transfer? = null
    private var pendingInstallPermission: Transfer? = null
    private val installerDir = File(activity.cacheDir, "verified-apks")
    private val saveDir = File(activity.cacheDir, "artifact-downloads")

    private val save = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val transfer = pendingSave
        pendingSave = null
        if (transfer == null || current !== transfer) return@registerForActivityResult
        val target = result.data?.data
        if (result.resultCode == Activity.RESULT_OK && target?.scheme == "content") {
            saveTo(transfer, target)
        } else cancel()
    }

    private val allowInstall = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        val transfer = pendingInstallPermission
        pendingInstallPermission = null
        if (transfer == null || current !== transfer) return@registerForActivityResult
        if (activity.packageManager.canRequestPackageInstalls()) launchInstaller(transfer)
        else fail("系统尚未允许从 TailAgent 安装应用。")
    }

    fun open(endpoint: Endpoint, uri: Uri) {
        if (current != null || pendingSave != null || pendingInstallPermission != null) {
            return notify("请先完成当前文件操作。")
        }
        val link = ArtifactLink.parse(uri.toString()) ?: return notify("文件链接无效。")
        val origin = endpoint.url.removeSuffix("/")
        val url = "$origin/api/owner/platforms/dshphone/${link.session}"
        val cookie = CookieManager.getInstance().getCookie(url)
        val directory = if (link.install) installerDir else saveDir
        val file = runCatching {
            directory.mkdirs()
            directory.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 86_400_000L }
                ?.forEach { it.delete() }
            File.createTempFile("artifact-", if (link.install) ".apk" else ".download", directory)
        }.getOrElse { return fail("无法创建下载文件，请检查手机存储空间。") }
        val transfer = Transfer(link, file)
        current = transfer
        val progress = ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply { max = 100 }
        dialog = AlertDialog.Builder(activity).setTitle("正在下载").setMessage(link.name).setView(progress)
            .setNegativeButton("取消") { _, _ -> cancel() }.setOnCancelListener { cancel() }.show()
        worker.execute {
            val result = runCatching {
                download(transfer, url, origin, cookie) { percent ->
                    activity.runOnUiThread { if (current === transfer) progress.progress = percent }
                }
            }
            activity.runOnUiThread {
                if (current !== transfer) return@runOnUiThread
                result.onSuccess { confirm(transfer) }.onFailure {
                    fail((it as? DownloadError)?.message ?: "下载失败，请检查私网连接和手机存储后重试。")
                }
            }
        }
    }

    private class DownloadError(message: String) : IOException(message)

    private fun download(transfer: Transfer, url: String, origin: String, cookie: String?, progress: (Int) -> Unit) {
        if (transfer.cancelled) return
        val link = transfer.link
        val connection = URL(url).openConnection() as HttpsURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 20_000
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setRequestProperty("X-Mobile-Request", "1")
            connection.setRequestProperty("X-Owner-Generation", link.generation)
            connection.setRequestProperty("Origin", origin)
            if (!cookie.isNullOrBlank()) connection.setRequestProperty("Cookie", cookie)
            connection.setRequestProperty("Content-Type", "application/json")
            connection.setRequestProperty("Accept-Encoding", "identity")
            val body = JSONObject().put("action", "download").put("epoch", link.epoch)
                .put("artifact", link.artifact).toString().toByteArray(Charsets.UTF_8)
            connection.setFixedLengthStreamingMode(body.size)
            connection.outputStream.use { it.write(body) }
            val status = connection.responseCode
            if (status != 200) throw DownloadError("电脑未能提供文件（HTTP $status），请刷新后重试。")
            val size = connection.getHeaderField("Content-Length")?.toLongOrNull()
            val hash = connection.getHeaderField("X-Artifact-SHA256").orEmpty()
            val name = runCatching { decodeComponent(connection.getHeaderField("X-Artifact-Name").orEmpty()) }
                .getOrNull()
            val encoding = connection.getHeaderField("Content-Encoding")
            val mime = connection.contentType?.substringBefore(';')?.trim()?.lowercase().orEmpty()
            if (size == null || size !in 1..MAX_ARTIFACT_BYTES || !sha256.matches(hash) || name != link.name ||
                (encoding != null && !encoding.equals("identity", ignoreCase = true)) ||
                (link.install && mime != APK_MIME)) {
                throw DownloadError("文件信息校验失败，请刷新会话后重试。")
            }
            transfer.mime = mime.takeIf { '/' in it } ?: "application/octet-stream"
            val digest = MessageDigest.getInstance("SHA-256")
            var received = 0L
            var shown = 0
            connection.inputStream.use { input ->
                transfer.file.outputStream().buffered().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (!transfer.cancelled) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        received += count
                        if (received > size) throw DownloadError("文件长度与电脑提供的信息不符。")
                        digest.update(buffer, 0, count)
                        output.write(buffer, 0, count)
                        val percent = (received * 100 / size).toInt()
                        if (percent != shown) {
                            shown = percent
                            progress(percent)
                        }
                    }
                }
            }
            if (transfer.cancelled) return
            val actual = digest.digest().joinToString("") { "%02x".format(it) }
            if (received != size || !hash.equals(actual, ignoreCase = true)) {
                throw DownloadError("文件完整性校验失败，请重新下载。")
            }
            if (link.install && activity.packageManager.getPackageArchiveInfo(transfer.file.path, 0) == null) {
                throw DownloadError("系统无法识别这个 APK 文件。")
            }
        } finally {
            connection.disconnect()
            if (transfer.cancelled) transfer.file.delete()
        }
    }

    private fun confirm(transfer: Transfer) {
        dialog?.dismiss()
        val isApkInstall = transfer.link.install
        dialog = AlertDialog.Builder(activity).setTitle(if (isApkInstall) "安装此应用？" else "保存此文件？")
            .setMessage(transfer.link.name)
            .setPositiveButton(if (isApkInstall) "安装" else "保存") { _, _ ->
                if (isApkInstall) install(transfer) else chooseSaveLocation(transfer)
            }.setNegativeButton("取消") { _, _ -> cancel() }.setOnCancelListener { cancel() }.show()
    }

    private fun chooseSaveLocation(transfer: Transfer) {
        pendingSave = transfer
        runCatching {
            save.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = transfer.mime
                putExtra(Intent.EXTRA_TITLE, transfer.link.name)
            })
        }.onFailure {
            pendingSave = null
            fail("无法打开系统文件保存界面。")
        }
    }

    private fun saveTo(transfer: Transfer, target: Uri) {
        dialog = AlertDialog.Builder(activity).setTitle("正在保存").setMessage(transfer.link.name)
            .setCancelable(false).show()
        worker.execute {
            val result = runCatching {
                val resolver = activity.contentResolver
                val output = resolver.openOutputStream(target, "w") ?: throw IOException()
                output.use { transfer.file.inputStream().use { input -> input.copyTo(it) } }
            }
            activity.runOnUiThread {
                if (current !== transfer) return@runOnUiThread
                result.onSuccess {
                    cancel()
                    notify("已保存文件。")
                }
                    .onFailure { fail("保存失败，目标位置可能有未写完整的文件。") }
            }
        }
    }

    private fun install(transfer: Transfer) {
        if (activity.packageManager.canRequestPackageInstalls()) return launchInstaller(transfer)
        pendingInstallPermission = transfer
        runCatching {
            allowInstall.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.fromParts("package", activity.packageName, null)))
        }.onFailure {
            pendingInstallPermission = null
            fail("无法打开系统安装权限设置。")
        }
    }

    private fun launchInstaller(transfer: Transfer) {
        runCatching {
            val file = FileProvider.getUriForFile(activity, activity.packageName + ".artifacts", transfer.file)
            val intent = Intent(Intent.ACTION_VIEW).setDataAndType(file, APK_MIME)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            val installer = activity.packageManager.queryIntentActivities(intent,
                PackageManager.MATCH_SYSTEM_ONLY or PackageManager.MATCH_DEFAULT_ONLY)
                .firstOrNull()?.activityInfo ?: throw IOException()
            activity.startActivity(intent.setClassName(installer.packageName, installer.name))
            current = null
            dialog = null
        }.onFailure { fail("无法打开系统安装器。") }
    }

    fun cancel() {
        current?.let {
            it.cancelled = true
            it.file.delete()
        }
        current = null
        dialog?.dismiss()
        dialog = null
    }

    fun close() {
        cancel()
        worker.shutdownNow()
    }

    private fun fail(message: String) {
        cancel()
        notify(message)
    }

    private fun notify(message: String) = Toast.makeText(activity, message, Toast.LENGTH_LONG).show()
}
