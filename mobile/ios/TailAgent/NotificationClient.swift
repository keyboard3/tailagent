import Foundation

struct Signal: Decodable {
    let id: String
    let thread: String
    let kind: String
    let title: String?
    let delivery: String?

    var ready: Bool { kind != "completed" || delivery == "send" }

    var label: String? {
        switch kind {
        case "approval": return "有任务需要你批准"
        case "answer": return "有任务需要你回答"
        case "completed": return "任务已完成"
        case "failed": return "任务失败，请打开会话查看"
        default: return nil
        }
    }
}

struct TaskSnapshot: Decodable {
    let generation: String
    let scope: String
    let remote: Bool
    let state: TaskActivity.ContentState
    let badge: Int
    let events: [Signal]
    let retryAfterMs: Int?

    func fragment(for id: String) -> String {
        guard let event = events.first(where: { $0.id == id }),
              scope.range(of: #"^[\w-]{43}$"#, options: .regularExpression) != nil,
              UUID(uuidString: event.thread) != nil else { return "inbox" }
        return "native=" + scope + "." + event.thread
    }
}

// 不共享 WebView 的 Cookie、缓存或凭据，不跟随跨站及同站重定向。
private final class DirectOnly: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct NotificationClient {
    let server: Endpoint
    let installation: String
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.urlCredentialStorage = nil
        return URLSession(configuration: config, delegate: DirectOnly(), delegateQueue: nil)
    }()

    private func request(body: [String: String]? = nil, generation: String? = nil, titles: Bool = false) async throws -> Data {
        let url = server.url.appending(path: "api/native/ios")
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        req.setValue("1", forHTTPHeaderField: "X-Mobile-Request")
        req.setValue(Bundle.main.bundleIdentifier, forHTTPHeaderField: "X-TailAgent-iOS")
        if titles { req.setValue("1", forHTTPHeaderField: "X-TailAgent-Titles") }
        if var body {
            body["installation"] = installation
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue(generation, forHTTPHeaderField: "X-Owner-Generation")
            req.httpBody = try JSONEncoder().encode(body)
        }
        let (data, response) = try await Self.session.data(for: req)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == url,
              http.mimeType == "application/json", data.count < 64000 else { throw URLError(.badServerResponse) }
        return data
    }

    func snapshot(titles: Bool) async throws -> TaskSnapshot {
        try JSONDecoder().decode(TaskSnapshot.self, from: await request(titles: titles))
    }

    func post(_ action: String, generation: String? = nil, alert: String? = nil, live: String? = nil,
              titles: Bool = false) async throws {
        var body = ["action": action]
        body["alert"] = alert
        body["live"] = live
        if action == "register" { body["titles"] = titles ? "1" : "0" }
        let data = try await request(body: body, generation: generation)
        guard try JSONDecoder().decode([String: Bool].self, from: data)["ok"] == true else {
            throw URLError(.badServerResponse)
        }
    }
}
