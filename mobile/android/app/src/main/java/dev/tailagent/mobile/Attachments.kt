package dev.tailagent.mobile

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.webkit.MimeTypeMap
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import java.io.File

/** 系统文件选择器限定读取范围，相机只共享本次拍照的文件。 */
class Attachments(private val activity: ComponentActivity) {
    private var callback: ValueCallback<Array<Uri>>? = null
    private var cameraUri: Uri? = null
    private val cameraDir = File(activity.cacheDir, "camera")
    private val authority = activity.packageName + ".camera"

    private val picker = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (it.resultCode != Activity.RESULT_OK) return@registerForActivityResult cancel()
        val files = buildList {
            it.data?.data?.let(::add)
            it.data?.clipData?.let { clip ->
                for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let(::add)
            }
        }.distinct().filter { uri ->
            uri.scheme == "content" && uri.authority != authority &&
                activity.contentResolver.getType(uri) != null
        }
        finish(files.toTypedArray().takeIf { result -> result.isNotEmpty() })
    }

    private val takePhoto = activity.registerForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        finish(cameraUri?.takeIf { ok }?.let { arrayOf(it) })
    }

    private val permission = activity.registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        if (it && callback != null) startCamera() else cancel()
    }

    fun open(result: ValueCallback<Array<Uri>>, params: FileChooserParams) {
        cancel()
        callback = result
        runCatching {
            if (params.isCaptureEnabled) {
                permission.launch(Manifest.permission.CAMERA)
            } else {
                val types = params.acceptTypes.flatMap { it.split(",") }.mapNotNull {
                    val type = it.trim()
                    if ('/' in type) type else MimeTypeMap.getSingleton()
                        .getMimeTypeFromExtension(type.removePrefix(".").lowercase())
                }.distinct()
                picker.launch(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = types.singleOrNull() ?: "*/*"
                    if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                })
            }
        }.onFailure { cancel() }
    }

    private fun startCamera() {
        runCatching {
            cameraDir.mkdirs()
            cameraDir.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 86_400_000L }
                ?.forEach { it.delete() }
            val file = File.createTempFile("capture-", ".jpg", cameraDir)
            val uri = FileProvider.getUriForFile(activity, authority, file)
            cameraUri = uri
            takePhoto.launch(uri)
        }.onFailure { cancel() }
    }

    private fun finish(result: Array<Uri>?) {
        val pending = callback
        callback = null
        cameraUri = null
        pending?.onReceiveValue(result)
    }

    fun cancel() = finish(null)
}
