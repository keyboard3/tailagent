import Foundation

/// 只接受 Relay 生成的 HTTPS 首页地址。扫码不会授予系统权限。
struct Endpoint: Equatable {
    let url: URL
    var host: String { url.host! }

    init?(_ input: String) {
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let label = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
        let pattern = "^https://\(label)\\.\(label)\\.ts\\.net:10443/?$"
        guard value.utf8.count <= 160,
              value.utf8.allSatisfy({ $0 < 128 }),
              value.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil,
              let host = URLComponents(string: value)?.host?.lowercased(),
              let url = URL(string: "https://\(host):10443/") else { return nil }
        self.url = url
    }

    func owns(_ target: URL) -> Bool {
        target.scheme?.lowercased() == "https" && target.host?.lowercased() == host &&
        target.port == 10443 && target.user == nil && target.password == nil &&
        (target.path == "/" || target.path.isEmpty)
    }
}
