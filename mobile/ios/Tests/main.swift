import Foundation

let host = "my-mac.tail123.ts.net"
let origin = "https://\(host):10443"
let server = Endpoint("  \(origin.uppercased())/\n")!
precondition(server.url.absoluteString == origin + "/")
precondition(server == Endpoint(origin))
for value in [
    "http://\(host):10443/", "https://user@\(host):10443/",
    "https://\(host):10444", "https://\(host).evil.org:10443/",
    "https://\(host)", "\(origin)/#inbox", "\(origin)/?redirect=1",
    "\(origin)/api/shared/status", "file:///etc", "https://-wrong.tail.ts.net:10443/",
    "https://my%2emac.tail123.ts.net:10443/", "https://127.0.0.1:10443/"
] {
    precondition(Endpoint(value) == nil, value)
}
precondition(server.owns(URL(string: origin + "/#inbox")!))
precondition(server.owns(URL(string: origin + "/?reload=1")!))
for value in ["https://other.tail123.ts.net:10443/", "https://\(host):10444/",
              "\(origin)/api/push", "https://a@\(host):10443/", "javascript:alert(1)"] {
    precondition(!server.owns(URL(string: value)!), value)
}
print("iOS 连接地址与导航边界通过")
