import SwiftUI
import AVFoundation
import VisionKit

@main
struct TailAgentApp: App {
    @UIApplicationDelegateAdaptor(NotificationDelegate.self) private var delegate
    var body: some Scene {
        WindowGroup { RootView() }
    }
}

struct RootView: View {
    @Environment(\.scenePhase) private var phase
    @StateObject private var notifications = TaskNotifications.shared
    @AppStorage("relay") private var address = ""
    @State private var state = PageState.loading
    @State private var page = UUID()
    @State private var settings = false
    @State private var askReload = false

    var body: some View {
        Group {
            if let server = Endpoint(address) {
                ZStack {
                    Workspace(server: server, state: $state, fragment: $notifications.fragment)
                        .id(page)
                        .ignoresSafeArea(.container)
                    switch state {
                    case .loading:
                        VStack(spacing: 20) {
                            ProgressView()
                            Text("正在连接 " + server.host.components(separatedBy: ".")[0])
                                .foregroundStyle(.secondary)
                            Button("连接设置") { settings = true }
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
                    case .ready:
                        // 保持网页全屏，侧边入口避开顶部操作栏和底部输入框。
                        GeometryReader { geo in
                            Button { settings = true } label: {
                                Image(systemName: "ellipsis")
                                    .font(.system(size: 15, weight: .bold))
                                    .rotationEffect(.degrees(90))
                                    .frame(width: 24, height: 42)
                                    .background(.regularMaterial, in: Capsule())
                                    .foregroundStyle(.secondary)
                                    .shadow(color: .black.opacity(0.10), radius: 3)
                                    .frame(width: 36, height: 46, alignment: .trailing)
                                    .contentShape(Rectangle())
                            }
                            .accessibilityLabel("连接设置")
                            .position(x: geo.size.width - 21, y: geo.size.height * 0.3)
                        }
                    case let .failed(message):
                        VStack(spacing: 18) {
                            Image(systemName: "laptopcomputer.trianglebadge.exclamationmark")
                                .font(.largeTitle).foregroundStyle(.secondary)
                            Text("无法打开工作区").font(.title2.bold())
                            Text(message).foregroundStyle(.secondary).multilineTextAlignment(.center)
                            Button("重新连接", action: reload).buttonStyle(.borderedProminent)
                            Button("连接设置") { settings = true }
                        }
                        .padding(32)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
                    }
                }
                .sheet(isPresented: $settings) {
                    NavigationStack {
                        List {
                            Section {
                                Toggle("任务通知", isOn: Binding(get: { notifications.alerts },
                                    set: { value in Task { await notifications.setAlerts(value) } }))
                                Toggle("锁屏与灵动岛", isOn: Binding(get: { notifications.live },
                                    set: { value in Task { await notifications.setLive(value) } }))
                                Toggle("显示任务标题", isOn: Binding(get: { notifications.titles },
                                    set: { value in Task { await notifications.setTitles(value) } }))
                                if notifications.alerts {
                                    Button(notifications.remote ? "测试远程通知" : "测试本机通知") {
                                        Task { await notifications.test() }
                                    }.disabled(notifications.testing)
                                }
                                Button("预览灵动岛") { Task { await notifications.preview() } }
                                    .disabled(notifications.previewing)
                                if notifications.denied {
                                    Button("打开系统设置") {
                                        UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!)
                                    }
                                }
                            } header: { Text("Codex 任务") } footer: {
                                VStack(alignment: .leading, spacing: 6) {
                                    Text(notifications.status)
                                    if let date = notifications.lastTaskPush {
                                        Text("上次收到任务推送  \(date.formatted(date: .abbreviated, time: .standard))")
                                        if let title = notifications.lastTaskTitle { Text(title).lineLimit(1) }
                                    }
                                    if let date = notifications.lastLivePush {
                                        Text("实时活动推送时间  \(date.formatted(date: .abbreviated, time: .standard))")
                                    }
                                    if !notifications.message.isEmpty {
                                        Text(notifications.message).foregroundStyle(.indigo)
                                    }
                                    Text("任务完成 5 秒后仍未读才提醒。失败、待批准和待回答会直接提醒。")
                                    Text("开启后，Apple 推送和锁屏会显示简短的会话标题。关闭后仅显示任务编号。")
                                }
                            }.disabled(notifications.busy)
                            Section("已保存的电脑") {
                                Text(server.url.absoluteString).font(.callout).textSelection(.enabled)
                                Button("在浏览器中打开") { UIApplication.shared.open(server.url) }
                                Button("重新加载网页") { askReload = true }
                            }
                            Section {
                                NavigationLink("切换电脑") {
                                    ConnectView { endpoint in
                                        Task {
                                            let ready = endpoint == server ? true : await notifications.disconnect()
                                            if ready {
                                                address = endpoint.url.absoluteString
                                                reload()
                                            }
                                            settings = false
                                        }
                                    }
                                }
                            } footer: {
                                Text("切换或重新加载前，请核对未完成的发送和未保存的输入。")
                            }
                        }
                        .navigationTitle("连接设置").navigationBarTitleDisplayMode(.inline)
                        .toolbar { Button("完成") { settings = false } }
                        .alert("重新加载网页？", isPresented: $askReload) {
                            Button("取消", role: .cancel) {}
                            Button("重新加载") { settings = false; reload() }
                        } message: { Text("请先核对未发送的输入。此操作不会自动重发消息。") }
                    }
                .presentationDetents([.large])
                }
            } else {
                ConnectView { address = $0.url.absoluteString }
            }
        }
        .tint(.indigo)
        .onOpenURL { url in
            if url.absoluteString == "tailagent://inbox" { notifications.open("inbox") }
        }
        .onChange(of: notifications.fragment) { value in if value != nil { settings = false } }
        .onChange(of: phase) { value in notifications.connect(address, active: value == .active) }
        .onChange(of: address) { value in notifications.connect(value, active: phase == .active) }
        .onAppear {
            notifications.connect(address, active: phase == .active)
            #if DEBUG
            // 仅在新安装的调试版本中，允许启动器传入已核实的私网地址。
            if address.isEmpty, let raw = ProcessInfo.processInfo.environment["TAILAGENT_URL"],
               let endpoint = Endpoint(raw) { address = endpoint.url.absoluteString }
            #endif
        }
    }

    private func reload() {
        state = .loading
        page = UUID()
    }
}

private struct ConnectView: View {
    let connect: (Endpoint) -> Void
    @State private var input = ""
    @State private var scanning = false
    @State private var warning: String?
    @FocusState private var focused: Bool

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                Image("Logo").resizable().frame(width: 82, height: 82)
                    .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .shadow(color: .indigo.opacity(0.12), radius: 10, y: 5)
                Text("TailAgent").font(.system(size: 32, weight: .bold))
                Text("手机与电脑接入同一 Tailscale 私网后，\n扫描电脑上「连接手机」的二维码。")
                    .foregroundStyle(.secondary).multilineTextAlignment(.center).font(.subheadline)
                Button(action: scan) {
                    Label("扫码连接", systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity)
                }.buttonStyle(.borderedProminent).controlSize(.large)
                VStack(alignment: .leading, spacing: 10) {
                    Text("或粘贴私网地址").font(.subheadline.weight(.medium))
                    TextField("https://电脑.私网.ts.net:10443/", text: $input)
                        .keyboardType(.URL).textInputAutocapitalization(.never)
                        .autocorrectionDisabled().focused($focused).submitLabel(.go)
                        .onSubmit(submit).onChange(of: input) { _ in warning = nil }
                        .padding(14).background(Color(uiColor: .secondarySystemGroupedBackground),
                                                in: RoundedRectangle(cornerRadius: 12))
                    if let warning { Text(warning).font(.footnote).foregroundStyle(.red) }
                    if let endpoint = Endpoint(input) {
                        Text("请确认是自己的电脑\n" + endpoint.host).font(.footnote).foregroundStyle(.secondary)
                    }
                }
                Button(action: submit) { Text("连接电脑").frame(maxWidth: .infinity) }
                    .buttonStyle(.bordered).controlSize(.large).disabled(input.isEmpty)
            }
            .frame(maxWidth: 410).padding(.horizontal, 26).padding(.vertical, 48)
            .frame(maxWidth: .infinity)
        }
        .background(Color(uiColor: .systemGroupedBackground).ignoresSafeArea())
        .scrollDismissesKeyboard(.interactively)
        .fullScreenCover(isPresented: $scanning) {
            ZStack(alignment: .bottom) {
                Scanner { code in
                    scanning = false
                    guard let code, let server = Endpoint(code) else {
                        warning = "未识别到有效的私网首页，请重新扫码或粘贴地址。"
                        return
                    }
                    warning = nil
                    input = server.url.absoluteString
                }.ignoresSafeArea()
                Button("取消") { scanning = false }
                    .padding().background(.regularMaterial, in: Capsule())
            }
        }
    }

    private func submit() {
        guard let server = Endpoint(input) else {
            warning = "请使用电脑给出的 HTTPS 首页地址，端口为 10443。"
            return
        }
        connect(server)
    }

    private func scan() {
        focused = false
        Task { @MainActor in
            guard DataScannerViewController.isSupported,
                  await AVCaptureDevice.requestAccess(for: .video),
                  DataScannerViewController.isAvailable else {
                warning = "相机不可用。请检查相机权限，或直接粘贴地址。"
                return
            }
            scanning = true
        }
    }
}
