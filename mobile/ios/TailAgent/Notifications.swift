import ActivityKit
import SwiftUI
import UserNotifications

private extension Data {
    var hex: String { map { String(format: "%02x", $0) }.joined() }
}

final class NotificationDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        #if DEBUG
        if ProcessInfo.processInfo.environment["TAILAGENT_NOTIFICATION_CHECK"] == "1" {
            Task { @MainActor in await TaskNotifications.shared.verifyLocalDelivery() }
        }
        #endif
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        TaskNotifications.shared.registered(token.hex)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        TaskNotifications.shared.registered(nil)
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completion: @escaping (UNNotificationPresentationOptions) -> Void) {
        Task { @MainActor in
            TaskNotifications.shared.received(notification)
            completion(TaskNotifications.shared.alerts ? [.banner, .list, .sound, .badge] : [])
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completion: @escaping () -> Void) {
        let id = response.notification.request.content.userInfo["route"] as? String ?? "inbox"
        Task { @MainActor in
            TaskNotifications.shared.received(response.notification)
            TaskNotifications.shared.open(id)
            completion()
        }
    }
}

@MainActor final class TaskNotifications: ObservableObject {
    static let shared = TaskNotifications()
    private let center = UNUserNotificationCenter.current()
    private let prefs = UserDefaults.standard
    @Published private(set) var alerts = UserDefaults.standard.bool(forKey: "taskAlerts")
    @Published private(set) var live = UserDefaults.standard.bool(forKey: "taskLive")
    @Published private(set) var titles: Bool = {
        let prefs = UserDefaults.standard
        #if DEBUG && TAILAGENT_INITIAL_TITLES
        // 仅用于用户已明确选择显示标题的单机升级。保留已有选择和新安装的默认值。
        if prefs.object(forKey: "taskTitles") == nil && prefs.bool(forKey: "registeredIOS") {
            prefs.set(true, forKey: "taskTitles")
        }
        #endif
        return prefs.bool(forKey: "taskTitles")
    }()
    @Published private(set) var status = "仅在开启后读取任务状态"
    @Published private(set) var message = ""
    @Published private(set) var denied = false
    @Published private(set) var remote = false
    @Published private(set) var busy = false
    @Published private(set) var previewing = false
    @Published private(set) var testing = false
    @Published private(set) var lastTaskPush: Date?
    @Published private(set) var lastTaskTitle: String?
    @Published private(set) var lastLivePush: Date?
    private var lastTestPush: Date?
    @Published var fragment: String?
    private var client: NotificationClient?
    private var foreground = false
    private var route: String?
    private var polling: Task<Void, Never>?
    private var tokenUpdates: Task<Void, Never>?
    private var contentUpdates: Task<Void, Never>?
    private var activity: Activity<TaskActivity>?
    private var activityRemote = false
    private var lastContent = Date.distantPast
    private var seen: Set<String>?
    private var scope = ""
    private var generation: String?
    private var alertToken: String?
    private var liveToken: String?
    private var askedApple = false
    private var registration = ""
    private var renewed = Date.distantPast
    private var revision = 0
    private let signedForPush = !(Bundle.main.object(forInfoDictionaryKey: "TailAgentPushEntitlements") as? String ?? "").isEmpty
    private var needsRemoval: Bool {
        get { prefs.bool(forKey: "registeredIOS") }
        set { prefs.set(newValue, forKey: "registeredIOS") }
    }

    func received(_ notification: UNNotification) {
        guard alerts, notification.request.trigger is UNPushNotificationTrigger,
              let target = notification.request.content.userInfo["route"] as? String else { return }
        if target == "inbox" {
            lastTestPush = max(notification.date, lastTestPush ?? .distantPast)
        } else if target.count == 43 && notification.date > (lastTaskPush ?? .distantPast) {
            lastTaskPush = notification.date
            lastTaskTitle = titles ? notification.request.content.title : nil
        }
        reportRemote()
    }

    private func receivedLive(_ state: TaskActivity.ContentState) {
        guard let timestamp = state.pushedAt else { return }
        let date = Date(timeIntervalSince1970: TimeInterval(timestamp))
        if date > (lastLivePush ?? .distantPast) { lastLivePush = date }
        reportRemote()
    }

    private func reportRemote() {
        #if DEBUG
        guard ProcessInfo.processInfo.environment["TAILAGENT_NOTIFICATION_CHECK"] == "1" else { return }
        // 只记录推送类型和时间，便于真机验收时确认本次事件。
        let times = [lastTestPush, lastTaskPush, lastLivePush].map { Int($0?.timeIntervalSince1970 ?? 0) }
        let result = "test=\(times[0]) task=\(times[1]) live=\(times[2])"
        let url = URL.cachesDirectory.appending(path: "TailAgentRemoteCheck.txt")
        try? result.write(to: url, atomically: true, encoding: .utf8)
        #endif
    }

    private func inspectNotifications() async {
        for notification in await center.deliveredNotifications() { received(notification) }
    }

    #if DEBUG
    // 真机回归只验证用户已经开启的本机通知，绝不注册新的 Relay 或申请权限。
    func verifyLocalDelivery() async {
        let file = URL.cachesDirectory.appending(path: "TailAgentNotificationCheck.txt")
        func report(_ value: String) {
            try? value.write(to: file, atomically: true, encoding: .utf8)
        }
        let permission = await center.notificationSettings().authorizationStatus
        guard alerts && permission == .authorized else { report("disabled"); return }
        if signedForPush { UIApplication.shared.registerForRemoteNotifications() }
        let id = "test-" + UUID().uuidString
        do {
            try await notify("本机通知送达测试", route: id, after: 2)
            report("scheduled")
            for _ in 0..<12 {
                try await Task.sleep(for: .seconds(1))
                let shown = await center.deliveredNotifications().contains { $0.request.identifier == id }
                let active = Activity<TaskActivity>.activities.contains {
                    $0.attributes.installation != "preview" && $0.activityState == .active
                }
                report("delivered=\(shown) apnsToken=\(alertToken != nil) live=\(active)")
                if shown && alertToken != nil && (active || !live) { return }
            }
        } catch { report("unavailable") }
    }
    #endif

    func connect(_ address: String, active: Bool) {
        foreground = active
        guard let server = Endpoint(address) else { return }
        if client?.server != server {
            let key = "installation." + server.host
            let installation = prefs.string(forKey: key) ?? UUID().uuidString.lowercased()
            prefs.set(installation, forKey: key)
            client = NotificationClient(server: server, installation: installation)
            if live {
                activity = Activity<TaskActivity>.activities.first {
                    $0.attributes.installation == installation && [.active, .stale].contains($0.activityState)
                }
                activityRemote = prefs.bool(forKey: "liveRemote")
                if let activity, activityRemote { observe(activity) }
            }
        }
        if active {
            askedApple = false
            if let activity { receivedLive(activity.content.state) }
            if alerts { Task { await inspectNotifications() } }
        }
        restart()
    }

    func registered(_ token: String?) {
        guard alerts else { return }
        alertToken = token
        restart()
    }

    func open(_ id: String) {
        route = id
        restart()
    }

    func setAlerts(_ value: Bool) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        message = ""
        if value {
            let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) == true
            denied = !granted
            guard granted else { message = "请在系统设置中允许 TailAgent 发送通知。"; return }
        } else {
            guard await remove() else { return }
            center.removeAllDeliveredNotifications()
            center.removeAllPendingNotificationRequests()
            try? await center.setBadgeCount(0)
            alertToken = nil
            lastTaskPush = nil
            lastTaskTitle = nil
            lastTestPush = nil
            askedApple = false
        }
        alerts = value
        prefs.set(value, forKey: "taskAlerts")
        seen = nil
        restart()
    }

    func setLive(_ value: Bool) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        message = ""
        if value && !ActivityAuthorizationInfo().areActivitiesEnabled {
            message = "请在系统设置中允许 TailAgent 显示实时活动。"
            denied = true
            return
        }
        if !value {
            guard await remove() else { return }
            await endActivity()
            lastLivePush = nil
        }
        live = value
        prefs.set(value, forKey: "taskLive")
        restart()
    }

    func setTitles(_ value: Bool) async {
        guard !busy, titles != value else { return }
        busy = true
        defer { busy = false }
        message = ""
        if !value {
            // 先确认旧订阅已撤销，避免断网时手机显示已关闭而电脑仍在发标题。
            guard await remove() else { return }
            await endActivity()
            center.removeAllDeliveredNotifications()
            lastTaskTitle = nil
            lastTaskPush = nil
            lastLivePush = nil
        }
        titles = value
        prefs.set(value, forKey: "taskTitles")
        restart()
    }

    func disconnect() async -> Bool {
        guard !busy else { return false }
        busy = true
        defer { busy = false }
        guard await remove() else { return false }
        await endActivity()
        alerts = false
        live = false
        prefs.set(false, forKey: "taskAlerts")
        prefs.set(false, forKey: "taskLive")
        client = nil
        titles = false
        prefs.set(false, forKey: "taskTitles")
        lastTaskTitle = nil
        lastTaskPush = nil
        lastTestPush = nil
        lastLivePush = nil
        route = nil
        fragment = nil
        seen = nil
        scope = ""
        alertToken = nil
        center.removeAllDeliveredNotifications()
        center.removeAllPendingNotificationRequests()
        try? await center.setBadgeCount(0)
        return true
    }

    private func remove() async -> Bool {
        revision += 1
        polling?.cancel()
        registration = ""
        remote = false
        guard needsRemoval, let client else { return true }
        do {
            try await client.post("remove")
            needsRemoval = false
            return true
        } catch {
            message = "暂时无法取消电脑上的推送订阅，请先恢复私网连接再试。"
            restart()
            return false
        }
    }

    private func restart() {
        revision += 1
        let n = revision
        polling?.cancel()
        guard foreground, let client else { return }
        if route == "inbox" || route?.hasPrefix("test-") == true {
            route = nil
            fragment = "inbox"
        }
        guard alerts || live || route != nil else {
            status = "仅在开启后读取任务状态"
            return
        }
        polling = Task {
            repeat {
                var delay = 6000
                do {
                    let snapshot = try await client.snapshot(titles: titles)
                    guard n == revision else { return }
                    if let route {
                        fragment = snapshot.fragment(for: route)
                        self.route = nil
                    }
                    try await sync(snapshot, client, n)
                    if alerts && !remote {
                        delay = max(150, min(snapshot.retryAfterMs ?? 4000, 4000))
                    }
                } catch {
                    guard n == revision else { return }
                    status = "任务状态暂不可用，请检查私网和电脑上的 Relay。"
                }
                if !alerts && !live && route == nil { return }
                try? await Task.sleep(for: .milliseconds(delay))
            } while !Task.isCancelled && n == revision
        }
    }

    private func sync(_ snap: TaskSnapshot, _ client: NotificationClient, _ n: Int) async throws {
        if scope != snap.scope {
            if !scope.isEmpty { await endActivity() }
            scope = snap.scope
            seen = nil
            registration = ""
        }
        generation = snap.generation
        let canPush = signedForPush && snap.remote
        if live { await show(snap.state, client: client, push: canPush) }
        guard n == revision else { return }
        if alerts && signedForPush && !askedApple {
            askedApple = true
            UIApplication.shared.registerForRemoteNotifications()
        }
        let alert = alerts ? alertToken : nil
        let activityToken = live ? liveToken : nil
        let key = [snap.generation, alert ?? "", activityToken ?? "", titles ? "1" : "0"].joined(separator: ".")
        let hasToken = alert != nil || activityToken != nil
        if canPush && hasToken && (registration != key || Date().timeIntervalSince(renewed) > 3600) {
            needsRemoval = true
            do {
                try await client.post("register", generation: snap.generation, alert: alert, live: activityToken, titles: titles)
                guard n == revision else { return }
                registration = key
                renewed = Date()
            } catch {
                guard n == revision else { return }
                registration = ""
                message = "电脑尚未确认订阅，将自动重试。"
            }
        }
        remote = canPush && alert != nil && registration == key
        if alerts {
            try? await center.setBadgeCount(max(0, snap.badge))
            if !remote, let seen {
                for event in snap.events.filter({ $0.ready && !seen.contains($0.id) }).prefix(4) {
                    guard let label = event.label, n == revision else { continue }
                    try? await notify(label, route: event.id, title: event.title)
                }
            }
            let prior = seen
            seen = Set(snap.events.compactMap { event in
                // 首次订阅只记录基线。等待复查的新增事件不能提前标为已投递。
                if event.delivery == "pending" && prior?.contains(event.id) == false && !remote { return nil }
                return event.id
            })
        }
        var info: [String] = []
        if alerts { info.append(remote ? "已注册 Apple 开发推送" : "仅前台提醒") }
        if live {
            info.append(activityToken != nil && registration == key ? "实时活动可后台更新" : "实时活动仅前台更新")
            info.append(snap.state.total == 0 ? "暂无进行中的任务" : snap.state.summary)
        }
        if !signedForPush { info.append("此版本未启用推送签名") }
        else if !snap.remote {
            if alerts && alertToken != nil { info.append("已取得 Apple 设备令牌") }
            info.append("电脑尚未配置 APNs 沙盒密钥")
        } else if alerts && alertToken == nil { info.append("等待 Apple 设备令牌") }
        status = info.joined(separator: " · ")
    }

    private func notify(_ body: String, route: String, after: TimeInterval? = nil, title: String? = nil) async throws {
        let content = UNMutableNotificationContent()
        content.title = title ?? "TailAgent"
        content.body = body
        content.sound = .default
        content.userInfo = ["route": route]
        let trigger = after.map { UNTimeIntervalNotificationTrigger(timeInterval: $0, repeats: false) }
        try await center.add(UNNotificationRequest(identifier: route, content: content, trigger: trigger))
    }

    func test() async {
        guard !testing else { return }
        testing = true
        defer { testing = false }
        do {
            if remote, let generation, let client {
                let started = Date()
                message = "正在请求 Apple 开发推送…"
                try await client.post("test", generation: generation)
                message = "Apple 已接受，等待设备确认…"
                for _ in 0..<12 {
                    guard alerts, self.client?.installation == client.installation else { return }
                    await inspectNotifications()
                    if let lastTestPush, lastTestPush >= started {
                        message = "这台 iPhone 已收到本次远程测试通知。"
                        return
                    }
                    try await Task.sleep(for: .seconds(1))
                }
                message = "Apple 已接受，暂未在这台 iPhone 上确认送达。"
            } else {
                let id = "test-" + UUID().uuidString
                try await notify("本机测试通知已送达", route: id, after: 3)
                message = "3 秒后发送本机测试通知，可切到主屏幕查看。"
                try await Task.sleep(for: .seconds(5))
                if await center.deliveredNotifications().contains(where: { $0.request.identifier == id }) {
                    message = "已在 iOS 通知中心确认本机测试通知。"
                }
            }
        } catch { message = "测试通知未能发送，请检查通知权限和电脑端配置。" }
    }

    private func observe(_ item: Activity<TaskActivity>) {
        tokenUpdates?.cancel()
        contentUpdates?.cancel()
        contentUpdates = Task {
            for await update in item.contentUpdates {
                guard !Task.isCancelled, item.id == activity?.id else { return }
                receivedLive(update.state)
            }
        }
        liveToken = item.pushToken?.hex
        tokenUpdates = Task {
            for await token in item.pushTokenUpdates {
                guard !Task.isCancelled, item.id == activity?.id else { return }
                liveToken = token.hex
                restart()
            }
        }
    }

    private func endActivity(_ final: TaskActivity.ContentState? = nil) async {
        tokenUpdates?.cancel()
        contentUpdates?.cancel()
        liveToken = nil
        let old = activity
        activity = nil
        let content = final.map { ActivityContent(state: $0, staleDate: nil) }
        await old?.end(content, dismissalPolicy: final == nil ? .immediate : .after(Date().addingTimeInterval(45)))
    }

    private func show(_ state: TaskActivity.ContentState, client: NotificationClient, push: Bool) async {
        if let current = activity, ![.active, .stale].contains(current.activityState) || activityRemote != push {
            await endActivity()
        }
        guard state.total > 0 else {
            if activity != nil { await endActivity(state) }
            return
        }
        let content = ActivityContent(state: state, staleDate: Date().addingTimeInterval(push ? 180 : 40))
        if let activity {
            var current = activity.content.state
            receivedLive(current)
            current.pushedAt = nil
            if current != state || Date().timeIntervalSince(lastContent) > (push ? 100 : 20) {
                await activity.update(content)
                lastContent = Date()
            }
        } else if foreground && live && !previewing {
            do {
                let item = try Activity.request(attributes: TaskActivity(installation: client.installation),
                                                content: content, pushType: push ? .token : nil)
                activity = item
                activityRemote = push
                prefs.set(push, forKey: "liveRemote")
                lastContent = Date()
                if push { observe(item) }
            } catch { message = "无法启动实时活动，请检查系统权限。" }
        }
    }

    func preview() async {
        guard !previewing, activity == nil else {
            message = "已有真实任务正在显示，可直接查看灵动岛。"
            return
        }
        previewing = true
        defer { previewing = false }
        do {
            let title = titles ? "演示 · 检查构建结果" : "任务 #DEMO"
            let demo = TaskActivity.ContentState(running: 1, approval: 0, answer: 0, result: "",
                tasks: [.init(title: title, kind: "running")])
            let item = try Activity.request(attributes: TaskActivity(installation: "preview"),
                content: ActivityContent(state: demo, staleDate: Date().addingTimeInterval(20)))
            message = "正在演示实时活动，回到主屏幕可查看灵动岛。"
            try? await Task.sleep(for: .seconds(5))
            let wait = TaskActivity.ContentState(running: 0, approval: 1, answer: 0, result: "",
                tasks: [.init(title: title, kind: "approval")])
            await item.update(ActivityContent(state: wait, staleDate: Date().addingTimeInterval(15)))
            try? await Task.sleep(for: .seconds(7))
            await item.end(nil, dismissalPolicy: .immediate)
            message = "演示已结束，未发送任何会话消息。"
        } catch { message = "无法启动演示，请检查系统的实时活动权限。" }
    }
}
