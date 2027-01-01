package dev.tailagent.mobile

import android.app.Activity
import android.app.Dialog
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.Window
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.graphics.PathParser

internal class SettingsSheet(val host: Activity, title: String, private val back: (() -> Unit)? = null) : Dialog(host) {
    private val dark = host.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    val ink = if (dark) 0xfff3f3f3.toInt() else 0xff191919.toInt()
    val muted = if (dark) 0xffababab.toInt() else 0xff696969.toInt()
    val surface = if (dark) 0xff202020.toInt() else Color.WHITE
    val subtle = if (dark) 0xff303030.toInt() else 0xfff4f4f4.toInt()
    private val rule = if (dark) 0xff393939.toInt() else 0xffe9e9e9.toInt()
    val content = column()
    private val scroll = ScrollView(host)
    private var origin = 0f
    private var dragging = false
    private var canDrag = false
    private val slop = ViewConfiguration.get(host).scaledTouchSlop

    init {
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        val panel = column().apply {
            background = pill(surface, 26)
            clipToOutline = true
            addView(View(host).apply { background = pill(if (dark) 0xff565656.toInt() else 0xffd5d5d5.toInt(), 2) },
                LinearLayout.LayoutParams(dp(36), dp(4)).apply { gravity = Gravity.CENTER_HORIZONTAL; topMargin = dp(10) })
            val bar = LinearLayout(host).apply {
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(8), dp(3), dp(8), 0)
            }
            if (back != null) bar.addView(icon("M15 5 L8 12 L15 19").apply {
                contentDescription = "返回连接设置"
                background = ripple()
                setOnClickListener { dismiss(); back() }
            }, dp(48), dp(48))
            bar.addView(text(title, 18, ink, true).apply {
                if (back == null) setPadding(dp(14), 0, 0, 0)
            }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            bar.addView(icon("M6 6 L18 18 M18 6 L6 18").apply {
                contentDescription = "关闭"
                background = ripple()
                setOnClickListener { dismiss() }
            }, dp(48), dp(48))
            addView(bar)
            content.setPadding(dp(20), 0, dp(20), dp(16))
            scroll.addView(content, MATCH_PARENT, WRAP_CONTENT)
            addView(scroll, MATCH_PARENT, WRAP_CONTENT)
        }
        setContentView(panel)
        setCanceledOnTouchOutside(true)
        window?.apply {
            setBackgroundDrawableResource(android.R.color.transparent)
            setGravity(Gravity.BOTTOM)
            setDimAmount(.38f)
            setLayout(minOf(host.window.decorView.width - dp(16), dp(480)), WRAP_CONTENT)
            attributes = attributes.apply { y = dp(8) }
        }

    }

    @Deprecated("Dialog back callback")
    override fun onBackPressed() {
        dismiss()
        back?.invoke()
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        val panel = window!!.decorView
        val distance = event.rawY - origin
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                origin = event.rawY
                dragging = false
                canDrag = event.y < scroll.top || !scroll.canScrollVertically(-1)
            }
            MotionEvent.ACTION_MOVE -> {
                if (distance < -slop) canDrag = false
                if (canDrag && !dragging && distance > slop) {
                    dragging = true
                    val cancel = MotionEvent.obtain(event)
                    cancel.action = MotionEvent.ACTION_CANCEL
                    super.dispatchTouchEvent(cancel)
                    cancel.recycle()
                }
                if (dragging) {
                    panel.translationY = distance.coerceAtLeast(0f)
                    return true
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> if (dragging) {
                dragging = false
                if (event.actionMasked == MotionEvent.ACTION_UP && distance > dp(72)) dismiss()
                else panel.animate().translationY(0f).setDuration(150).start()
                return true
            }
        }
        return super.dispatchTouchEvent(event)
    }

    fun dp(n: Int) = (host.resources.displayMetrics.density * n + .5f).toInt()
    fun column() = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
    fun pill(color: Int, radius: Int = 24) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
    }
    fun ripple() = RippleDrawable(ColorStateList.valueOf(if (dark) 0x22ffffff else 0x14000000), null, pill(Color.WHITE, 12))
    fun text(value: String, size: Int = 14, color: Int = muted, medium: Boolean = false) = TextView(host).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(color)
        if (medium) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        includeFontPadding = false
        setLineSpacing(dp(2).toFloat(), 1f)
    }
    fun icon(data: String, color: Int = ink) = object : View(host) {
        val path = PathParser.createPathFromPathData(data)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            this.color = color
            style = Paint.Style.STROKE
            strokeWidth = 1.7f
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        override fun onDraw(canvas: Canvas) {
            val size = dp(21)
            canvas.translate((width-size)/2f, (height-size)/2f)
            canvas.scale(size / 24f, size / 24f)
            canvas.drawPath(path, paint)
        }
    }
    fun divider() = content.addView(View(host).apply { setBackgroundColor(rule) },
        LinearLayout.LayoutParams(MATCH_PARENT, 1).apply { topMargin = dp(9); bottomMargin = dp(9) })

    fun row(title: String, path: String, detail: String? = null, status: String? = null,
            live: Boolean = false, tap: (() -> Unit)? = null) {
        val line = LinearLayout(host).apply {
            gravity = Gravity.CENTER_VERTICAL
            background = ripple()
            minimumHeight = dp(52)
            setPadding(dp(2), dp(10), dp(2), dp(10))
            if (tap != null) {
                isFocusable = true
                setOnClickListener { tap() }
            }
        }
        line.addView(icon(path), dp(22), dp(22))
        val labels = column().apply {
            addView(text(title, 16, ink))
            if (detail != null) addView(text(detail, 13).apply { setPadding(0, dp(4), 0, 0) })
        }
        line.addView(labels, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply {
            marginStart = dp(14); marginEnd = dp(8)
        })
        if (status != null) {
            line.addView(View(host).apply { background = pill(if (live) 0xff29b47c.toInt() else muted) }, dp(7), dp(7))
            line.addView(text(status, 13).apply { setPadding(dp(6), 0, 0, 0) })
        }
        content.addView(line)
    }
}
