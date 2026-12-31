package dev.tailagent.mobile

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast

fun Context.openExternal(uri: Uri) {
    if (uri.scheme !in listOf("http", "https") || uri.host == null || uri.userInfo != null) return
    runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)) }
        .onFailure { Toast.makeText(this, "未找到可用浏览器", Toast.LENGTH_SHORT).show() }
}

@SuppressLint("SetJavaScriptEnabled")
fun WebView.configure(
    endpoint: Endpoint,
    attachments: Attachments,
    artifacts: Artifacts,
    ready: () -> Unit,
    failed: (String) -> Unit
) {
    settings.apply {
        javaScriptEnabled = true
        domStorageEnabled = true
        allowFileAccess = false
        allowContentAccess = false
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        javaScriptCanOpenWindowsAutomatically = false
        userAgentString += " TailAgentMobile/0.1 TailAgentArtifacts/1"
    }
    webChromeClient = object : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, result: ValueCallback<Array<Uri>>,
                                       params: FileChooserParams): Boolean {
            if (endpoint.owns(view.url.orEmpty())) attachments.open(result, params)
            else result.onReceiveValue(null)
            return true
        }
    }
    webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return true
            if (request.url.scheme.equals("tailagent-artifact", ignoreCase = true)) {
                if (request.hasGesture() && !request.isRedirect && request.method == "GET" &&
                    endpoint.owns(view.url.orEmpty())) {
                    artifacts.open(endpoint, request.url)
                }
                return true
            }
            if (endpoint.owns(request.url.toString()) && request.method == "GET") return false
            if (request.hasGesture() && !request.isRedirect) context.openExternal(request.url)
            else if (request.isRedirect) failed("已阻止跳转到其他地址，请核对电脑上的私网入口。")
            return true
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (endpoint.owns(url)) ready()
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            failed(if (error.errorCode == ERROR_FAILED_SSL_HANDSHAKE)
                "HTTPS 连接失败，请检查私网域名、证书和代理设置。"
            else "请确认电脑已唤醒、Relay 正在运行，手机已接入同一 Tailscale 私网。")
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest,
                                         errorResponse: WebResourceResponse) {
            if (request.isForMainFrame) failed("电脑返回 HTTP " + errorResponse.statusCode +
                "。请检查 Relay 和私网访问权限。")
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            failed("系统已回收网页。请重新连接，核对上一条消息后再操作。")
            return true
        }
    }
}
