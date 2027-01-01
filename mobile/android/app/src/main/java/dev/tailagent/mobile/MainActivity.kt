package dev.tailagent.mobile

import android.app.AlertDialog
import android.app.Dialog
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.inputmethod.EditorInfo
import android.webkit.WebView
import android.widget.*
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.core.content.edit
import androidx.core.graphics.toColorInt
import androidx.core.net.toUri
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.ViewCompat
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions

class MainActivity : ComponentActivity() {
    private lateinit var root: FrameLayout
    private lateinit var attachments: Attachments
    private lateinit var artifacts: Artifacts
    private var web: WebView? = null
    private var server: Endpoint? = null
    private var connection: View? = null
    private var field: EditText? = null
    private var shareDialog: Dialog? = null
    private val store by lazy { getSharedPreferences("relay", MODE_PRIVATE) }
    private val dark get() = resources.configuration.uiMode and
        Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    private val surface get() = (if (dark) "#17171C" else "#F6F7FC").toColorInt()
    private val ink get() = (if (dark) "#F3F3FA" else "#1A1A2F").toColorInt()
    private val secondary get() = (if (dark) "#C4C4D6" else "#55576C").toColorInt()
    private val scanner = registerForActivityResult(ScanContract()) { result ->
        val value = result.contents ?: return@registerForActivityResult
        val endpoint = Endpoint.parse(value)
        if (endpoint == null) field?.error = "未识别到有效的私网首页"
        else field?.apply {
            setText(endpoint.url)
            setSelection(text.length)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        attachments = Attachments(this)
        artifacts = Artifacts(this)
        root = FrameLayout(this).apply { setBackgroundColor(surface) }
        WindowCompat.setDecorFitsSystemWindows(window, false)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(root)
        onBackPressedDispatcher.addCallback(this) {
            when {
                connection != null && server != null -> closeConnection()
                connection != null -> moveTaskToBack(true)
                else -> settings()
            }
        }
        val saved = Endpoint.parse(store.getString("url", "").orEmpty())
        if (saved != null) connect(saved) else showConnection()
    }

    private fun dp(n: Int) = (resources.displayMetrics.density * n + 0.5f).toInt()

    private fun tile(color: Int) = GradientDrawable().apply {
        cornerRadius = dp(15).toFloat()
        setColor(color)
    }

    private fun textLabel(label: String, size: Float, title: Boolean = false) = TextView(this).apply {
        text = label
        gravity = Gravity.CENTER
        textSize = size
        setTextColor(if (title) ink else secondary)
        if (title) setTypeface(typeface, Typeface.BOLD)
        setPadding(0, dp(10), 0, dp(10))
    }

    private fun action(label: String, primary: Boolean = false, tap: () -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 16f
        setTextColor(if (primary) Color.WHITE else ink)
        background = tile(if (primary) Color.rgb(80, 72, 216) else if (dark) 0xff303039.toInt() else Color.WHITE)
        layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, dp(52)).apply { topMargin = dp(16) }
        setOnClickListener { tap() }
    }

    private fun panel(populate: LinearLayout.() -> Unit): View {
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(28), dp(30), dp(28), dp(30))
            populate()
        }
        val content = FrameLayout(this).apply {
            addView(column, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT, Gravity.CENTER))
        }
        return ScrollView(this).apply {
            setBackgroundColor(surface)
            isFillViewport = true
            addView(content)
        }
    }

    private fun showConnection() {
        if (connection != null) return
        val entry = EditText(this).apply {
            hint = "https://电脑.私网.ts.net:10443/"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            isSingleLine = true
            textSize = 16f
            imeOptions = EditorInfo.IME_ACTION_GO
            setTextColor(ink)
            setHintTextColor(secondary)
            setPadding(dp(10), dp(12), dp(10), dp(12))
        }
        field = entry
        fun submit() {
            val parsed = Endpoint.parse(entry.text.toString())
            if (parsed == null) {
                entry.error = "请输入端口为 10443 的 Tailscale HTTPS 首页地址。"
                return
            }
            AlertDialog.Builder(this).setTitle("连接这台电脑？").setMessage(parsed.url)
                .setPositiveButton("连接") { _, _ ->
                    WindowCompat.getInsetsController(window, root).hide(WindowInsetsCompat.Type.ime())
                    connect(parsed)
                }.setNegativeButton("取消", null).show()
        }
        entry.setOnEditorActionListener { _, id, _ ->
            if (id == EditorInfo.IME_ACTION_GO) { submit(); true } else false
        }
        connection = panel {
            addView(ImageView(context).apply { setImageResource(R.drawable.tailagent) }, dp(84), dp(84))
            addView(textLabel("TailAgent", 32f, true))
            addView(textLabel("手机与电脑接入同一 Tailscale 私网后，\n扫描电脑上「连接手机」的二维码。", 15f))
            addView(action("扫码连接", true) {
                scanner.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                    .setPrompt("扫描电脑上的 TailAgent 二维码").setBeepEnabled(false)
                    .setOrientationLocked(false))
            })
            addView(textLabel("或粘贴私网地址", 14f))
            addView(entry, MATCH_PARENT, WRAP_CONTENT)
            addView(action("连接电脑") { submit() })
            if (server != null) addView(action("取消") { closeConnection() })
        }
        root.addView(connection)
    }

    private fun closeConnection() {
        connection?.let(root::removeView)
        connection = null
        field = null
    }

    private fun settings() {
        val current = server ?: return
        val sheet = SettingsSheet(this, "连接设置")
        val share = Sharing.state()
        with(sheet) {
            row("切换电脑", "M4 4 H20 Q22 4 22 6 V15 Q22 17 20 17 H4 Q2 17 2 15 V6 Q2 4 4 4 Z M12 17 V21 M8 21 H16",
                current.host) { dismiss(); showConnection() }
            row("局域网共享", "M2 8 Q12 0 22 8 M5 12 Q12 6 19 12 M8 16 Q12 12 16 16 M12 20 v.1",
                if (share?.ready == true) "https://${share.address.ip}:8443/" else null,
                when { share == null -> "未开启"; share.ready -> "共享中"; else -> "等待中" }, share?.ready == true) {
                dismiss()
                shareDialog = SharePanel(this@MainActivity, current).show(::settings) { shareDialog = null }
            }
            divider()
            row("在浏览器中打开", "M14 3 H21 V10 M21 3 L11 13 M10 5 H5 Q3 5 3 7 V19 Q3 21 5 21 H17 Q19 21 19 19 V14") {
                dismiss()
                openExternal(current.url.toUri())
            }
            row("重新加载网页", "M20 10 A8 8 0 1 0 19 16 M20 4 V10 H14") {
                dismiss()
                AlertDialog.Builder(this@MainActivity).setTitle("重新加载网页？")
                    .setMessage("请先核对未发送的输入。此操作不会自动重发消息。")
                    .setPositiveButton("重新加载") { _, _ -> connect(current) }
                    .setNegativeButton("取消", null).show()
            }
            row("回到主屏幕", "M3 10 L12 3 L21 10 V20 H15 V14 H9 V20 H3 Z") { dismiss(); moveTaskToBack(true) }
            setOnDismissListener { if (shareDialog === sheet) shareDialog = null }
            shareDialog = sheet
            show()
        }
    }

    private fun connect(endpoint: Endpoint) {
        if (server?.url?.let { it != endpoint.url } == true) Sharing.stop(applicationContext)
        closeConnection()
        disposeWeb()
        root.removeAllViews()
        server = endpoint
        store.edit { putString("url", endpoint.url) }
        val view = WebView(this)
        web = view
        root.addView(view)
        val loading = panel {
            addView(ProgressBar(context))
            addView(textLabel("正在连接 " + endpoint.host.substringBefore('.'), 17f))
            addView(action("连接设置") { settings() })
        }
        root.addView(loading)
        val menu = TextView(this).apply {
            text = "⋮"
            textSize = 20f
            setTextColor(secondary)
            contentDescription = "连接设置"
            gravity = Gravity.CENTER
            background = tile(surface)
            elevation = dp(2).toFloat()
            setOnClickListener { settings() }
        }
        val menuParams = FrameLayout.LayoutParams(dp(30), dp(46), Gravity.END or Gravity.CENTER_VERTICAL)
        menuParams.marginEnd = dp(3)
        root.addView(menu, menuParams)
        menu.visibility = View.GONE
        view.configure(endpoint, attachments, artifacts, ready = {
            if (web === view) {
                root.removeView(loading)
                menu.visibility = View.VISIBLE
            }
        }, failed = { message ->
            if (web === view) {
                web = null
                root.removeView(view)
                root.post { view.destroy() }
                attachments.cancel()
                artifacts.cancel()
                root.removeView(loading)
                root.removeView(menu)
                root.addView(panel {
                    addView(textLabel("无法打开工作区", 23f, true))
                    addView(textLabel(message, 16f))
                    addView(action("重新连接", true) { connect(endpoint) })
                    addView(action("连接设置") { settings() })
                }, 0)
            }
        })
        view.loadUrl(endpoint.url)
    }

    private fun disposeWeb() {
        val old = web
        web = null
        attachments.cancel()
        artifacts.cancel()
        old?.let {
            root.removeView(it)
            it.destroy()
        }
    }

    override fun onDestroy() {
        shareDialog?.dismiss()
        disposeWeb()
        artifacts.close()
        super.onDestroy()
    }
}
