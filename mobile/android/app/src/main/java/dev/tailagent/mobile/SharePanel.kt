package dev.tailagent.mobile

import android.app.Dialog
import android.content.res.ColorStateList
import android.app.Activity
import android.Manifest
import android.content.Intent
import android.provider.Settings
import android.widget.Toast
import android.os.Build
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup

import android.widget.TextView

internal class SharePanel(private val context: Activity, private val endpoint: Endpoint) {
    private lateinit var sheet: SettingsSheet

    fun show(back: () -> Unit, onDismiss: () -> Unit): Dialog {
        sheet = SettingsSheet(context, "局域网共享", back)
        val app = context.applicationContext
        val content = sheet.content
        val status = label().apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        val options = column()
        val addressList = RadioGroup(context).apply { orientation = LinearLayout.VERTICAL }
        val noAddresses = label("未找到可用的热点或局域网 IPv4 地址。请先开启手机热点，或让手机接入可信局域网。")
        var selected: ShareAddress? = null
        val start = action("开启共享", true) {
            selected?.let { Sharing.start(app, endpoint, it) }
            if (Build.VERSION.SDK_INT >= 33 &&
                context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                context.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 8443)
        }
        options.addView(label("选择热点或局域网地址", heading = true))
        options.addView(addressList)
        options.addView(noAddresses)
        options.addView(start)

        val active = column()
        val url = label(heading = true).apply { setTextIsSelectable(true) }
        val fingerprint = label().apply {
            textSize = 12f
            typeface = Typeface.MONOSPACE
            setTextIsSelectable(true)
        }
        val pairing = column()
        val code = label(heading = true).apply { textSize = 32f; letterSpacing = .15f; gravity = Gravity.CENTER }
        val remaining = label().apply { gravity = Gravity.CENTER }
        val issueCode = action("生成配对码", true) { Sharing.issueCode() }
        val devices = column()

        active.addView(label("在同一网络的车机浏览器中打开"))
        active.addView(url)
        fingerprint.visibility = View.GONE
        active.addView(label("首次配对前核对证书指纹  ›").apply {
            minHeight = dp(48)
            gravity = Gravity.CENTER_VERTICAL
            background = sheet.ripple()
            setTextColor(sheet.ink)
            isFocusable = true
            setOnClickListener {
                val expand = fingerprint.visibility == View.GONE
                fingerprint.visibility = if (expand) View.VISIBLE else View.GONE
                text = if (expand) "自签名证书 SHA-256 指纹  ⌄" else "首次配对前核对证书指纹  ›"
            }
        })
        active.addView(fingerprint)
        active.addView(pairing)
        active.addView(action("停止共享") { Sharing.stop(app) })


        pairing.addView(label("配对码一次有效，2 分钟后或输错 5 次即失效。"))
        pairing.addView(code)
        pairing.addView(remaining)
        pairing.addView(issueCode)

        sheet.row(endpoint.host.substringBefore('.'), "M4 4 H20 Q22 4 22 6 V15 Q22 17 20 17 H4 Q2 17 2 15 V6 Q2 4 4 4 Z M12 17 V21 M8 21 H16",
            endpoint.host)
        content.addView(status)
        sheet.divider()
        content.addView(label("仅在可信网络中共享。授权设备可完整访问这台电脑的工作区。"))
        content.addView(options)
        content.addView(active)
        sheet.divider()
        content.addView(label("已授权设备", heading = true))
        content.addView(devices)
        content.addView(label("浏览器最多记住一年。地址变更或清除 Cookie 后需重新配对。"))
        sheet.divider()
        sheet.row("电池优化设置", "M3 6 H18 Q20 6 20 8 V16 Q20 18 18 18 H3 Q1 18 1 16 V8 Q1 6 3 6 Z M23 10 V14 M6 10 V14 M10 10 V14",
            "熄屏保活会增加耗电。断连时检查 TailAgent 和 Tailscale 的后台限制。") {
            try {
                context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            } catch (_: android.content.ActivityNotFoundException) {
                Toast.makeText(context, "请在系统设置中搜索「电池优化」", Toast.LENGTH_LONG).show()
            }
        }
        val trust = Sharing.store(app, endpoint)

        var shownAddresses: List<ShareAddress>? = null
        var shownDevices: List<ShareDevice>? = null

        fun render() {
            val state = Sharing.state()
            status.updateText(state?.status ?: "共享已停止")
            options.visibility = if (state == null) View.VISIBLE else View.GONE
            active.visibility = if (state == null) View.GONE else View.VISIBLE
            val trusted = trust.list()
            if (shownDevices != trusted) {
                shownDevices = trusted
                devices.removeAllViews()
                if (trusted.isEmpty()) devices.addView(label("暂无已授权设备"))
                trusted.forEach { device ->
                    if (devices.childCount > 0) devices.addView(View(context).apply {
                        setBackgroundColor(sheet.subtle)
                    }, MATCH_PARENT, 1)
                    devices.addView(LinearLayout(context).apply {
                        gravity = Gravity.CENTER_VERTICAL
                        minimumHeight = dp(54)
                        val address = device.label.substringBefore(" · ")
                        val tag = device.label.removePrefix(address)
                        addView(sheet.text(address, 15, sheet.ink).apply {
                            append(android.text.SpannableString(tag).apply {
                                setSpan(android.text.style.ForegroundColorSpan(sheet.muted), 0, length, 0)
                                setSpan(android.text.style.RelativeSizeSpan(.88f), 0, length, 0)
                            })
                        }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                        addView(Button(context).apply {
                            text = "撤销"
                            textSize = 14f
                            setTextColor(if (sheet.surface == android.graphics.Color.WHITE) 0xffbd3030.toInt() else 0xffff8989.toInt())
                            background = sheet.ripple()
                            stateListAnimator = null
                            minWidth = dp(56)
                            setPadding(dp(10), 0, dp(6), 0)
                            contentDescription = "撤销 ${device.label} 的授权"
                            setOnClickListener { Sharing.revoke(app, endpoint, device.id) }
                        }, WRAP_CONTENT, dp(48))
                    }, MATCH_PARENT, WRAP_CONTENT)
                }
            }
            if (state == null) {
                val addresses = Sharing.addresses()
                if (shownAddresses != addresses) {
                    shownAddresses = addresses
                    selected = selected?.takeIf(addresses::contains)
                    addressList.removeAllViews()
                    addressList.clearCheck()
                    addresses.forEach { address ->
                        val option = RadioButton(context).apply {
                            id = View.generateViewId()
                            text = "${address.ip}   ·   ${address.name}"
                            setTextColor(sheet.ink)
                            buttonTintList = ColorStateList.valueOf(sheet.ink)
                            minHeight = dp(48)
                            background = sheet.ripple()
                            setOnClickListener {
                                selected = address
                                start.isEnabled = true
                            }
                        }
                        addressList.addView(option, MATCH_PARENT, WRAP_CONTENT)
                        if (address == selected) addressList.check(option.id)
                    }
                    noAddresses.visibility = if (addresses.isEmpty()) View.VISIBLE else View.GONE
                }
                start.isEnabled = selected != null
                start.alpha = if (start.isEnabled) 1f else .42f
                return
            }

            url.updateText("https://${state.address.ip}:8443/")
            fingerprint.updateText(state.fingerprint.ifBlank { "暂无指纹" })
            pairing.visibility = if (state.ready) View.VISIBLE else View.GONE
            val seconds = (state.codeExpiresAtElapsedMillis - SystemClock.elapsedRealtime() + 999) / 1000
            val currentCode = state.pairingCode?.takeIf { seconds > 0 }
            code.visibility = if (currentCode == null) View.GONE else View.VISIBLE
            remaining.visibility = code.visibility
            code.updateText(currentCode.orEmpty())
            remaining.updateText("剩余 ${seconds} 秒")
            issueCode.updateText(if (currentCode == null) "生成配对码" else "生成新配对码")

        }

        val dialog = sheet
        val handler = Handler(Looper.getMainLooper())
        val refresh = object : Runnable {
            override fun run() {
                if (!dialog.isShowing) return
                render()
                handler.postDelayed(this, 500)
            }
        }
        dialog.setOnDismissListener {
            handler.removeCallbacks(refresh)
            onDismiss()
        }
        dialog.show()
        refresh.run()
        return dialog
    }

    private fun dp(value: Int) = sheet.dp(value)
    private fun column() = sheet.column()
    private fun label(value: String = "", heading: Boolean = false) =
        sheet.text(value, if (heading) 16 else 14, if (heading) sheet.ink else sheet.muted, heading)
            .apply { setPadding(0, dp(5), 0, dp(6)) }

    private fun action(value: String, primary: Boolean = false, tap: () -> Unit) = Button(context).apply {
        text = value
        isAllCaps = false
        textSize = 15f
        stateListAnimator = null
        setTextColor(if (primary) sheet.surface else sheet.ink)
        background = android.graphics.drawable.RippleDrawable(ColorStateList.valueOf(0x40777777),
            sheet.pill(if (primary) sheet.ink else sheet.subtle), null)
        layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, dp(48)).apply {
            topMargin = dp(8); bottomMargin = dp(4)
        }
        setOnClickListener { tap() }
    }

    private fun TextView.updateText(value: String) {
        if (text.toString() != value) text = value
    }
}
