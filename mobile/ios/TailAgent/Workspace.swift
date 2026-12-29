import SwiftUI
import WebKit

enum PageState: Equatable {
    case loading, ready, failed(String)
}

struct Workspace: UIViewRepresentable {
    let server: Endpoint
    @Binding var state: PageState
    @Binding var fragment: String?

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        #if DEBUG
        context.coordinator.report("loading")
        #endif
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.applicationNameForUserAgent = "TailAgentMobile/0.3"
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.allowsLinkPreview = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.load(URLRequest(url: server.url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20))
        return view
    }

    // SwiftUI 重绘和回到前台时都保留当前网页，避免丢失输入或重复提交。
    func updateUIView(_ view: WKWebView, context: Context) {
        guard state == .ready, let fragment, let url = view.url, server.owns(url),
              !context.coordinator.opening else { return }
        let coordinator = context.coordinator
        coordinator.opening = true
        // 仅向当前页面传递导航目标。会话 ID 不进入 URL、历史记录或日志。
        let script = """
        for (let i = 0; i < 30; i++) {
            const event = new CustomEvent('tailagent-open', { detail: target, cancelable: true })
            if (!window.dispatchEvent(event)) return
            await new Promise(resolve => setTimeout(resolve, 100))
        }
        location.hash = 'inbox'
        """
        view.callAsyncJavaScript(script, arguments: ["target": fragment],
                                in: nil, in: .page) { result in
            coordinator.opening = false
            if case .success = result, self.fragment == fragment { self.fragment = nil }
        }
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.stopLoading()
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var opening = false
        private let workspace: Workspace
        init(_ workspace: Workspace) { self.workspace = workspace }

        private func fail(_ message: String) {
            workspace.state = .failed(message)
        }

        #if DEBUG
        // 真机验收仅记录页面状态，避免把地址、正文、账号或会话 ID 写进诊断。
        func report(_ status: String) {
            guard ProcessInfo.processInfo.environment["TAILAGENT_CHECK"] == "1" else { return }
            let file = URL.cachesDirectory.appending(path: "TailAgentCheck.txt")
            try? status.write(to: file, atomically: true, encoding: .utf8)
        }
        #endif

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url else { return decisionHandler(.cancel) }
            if action.targetFrame?.isMainFrame == true, workspace.server.owns(url),
               action.request.httpMethod == "GET" {
                return decisionHandler(.allow)
            }
            decisionHandler(.cancel)
            // 新窗口只允许用户主动点击的网页链接，留在系统浏览器中打开。
            if action.navigationType == .linkActivated, action.sourceFrame.isMainFrame,
               ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
               url.host != nil, url.user == nil, url.password == nil {
                UIApplication.shared.open(url)
            } else if action.targetFrame?.isMainFrame == true {
                fail("已阻止跳转到连接地址以外的页面。请核对电脑上的 TailAgent 地址。")
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            guard response.isForMainFrame, let http = response.response as? HTTPURLResponse,
                  let url = http.url, workspace.server.owns(url),
                  (200...299).contains(http.statusCode), http.mimeType == "text/html" else {
                let code = (response.response as? HTTPURLResponse)?.statusCode
                #if DEBUG
                report("http \(code ?? 0)")
                #endif
                fail(code == 403 ? "访问被拒绝。请核对私网账号和电脑的访问权限。" :
                     "电脑没有返回 TailAgent 网页。请检查 Relay 和私网入口。")
                return decisionHandler(.cancel)
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            workspace.state = .ready
            #if DEBUG
            if ProcessInfo.processInfo.environment["TAILAGENT_CHECK"] == "1" {
                report("document")
                let script = """
                document.querySelector('.phone-workspace') ? 'workspace' :
                  (document.querySelector('#app[data-v-app]') && !document.getElementById('startup')
                    ? 'mounted' : 'startup')
                """
                for delay in [0.1, 3.0, 10.0] {
                    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self, weak webView] in
                        webView?.evaluateJavaScript(script, in: nil, in: .defaultClient) { result in
                            self?.report((try? result.get() as? String) ?? "unavailable")
                        }
                    }
                }
            }
            #endif
        }

        private func loadFailed(_ error: Error) {
            let e = error as NSError
            if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return }
            if case .failed = workspace.state { return }
            #if DEBUG
            report("network \(e.code)")
            #endif
            if e.domain == NSURLErrorDomain && (-1206 ... -1200).contains(e.code) {
                fail("无法验证 HTTPS 连接。请核对私网域名、证书和代理设置。")
            } else if e.domain == NSURLErrorDomain && e.code == NSURLErrorNotConnectedToInternet {
                fail("网络不可用。请在 iPhone 设置中允许 TailAgent 使用无线局域网与蜂窝数据，并检查私网连接。")
            } else {
                fail("请确认电脑已唤醒、Relay 正在运行，手机已接入同一 Tailscale 私网。")
            }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            loadFailed(error)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                     withError error: Error) { loadFailed(error) }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            fail("系统已回收网页。请重新连接，核对上一条消息后再操作。")
        }

        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
            guard frame.isMainFrame, let url = frame.request.url, workspace.server.owns(url),
                  let presenter = webView.window?.rootViewController, presenter.presentedViewController == nil
            else { return completionHandler(false) }
            let alert = UIAlertController(title: "TailAgent", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler(true) })
            presenter.present(alert, animated: true)
        }
    }
}
