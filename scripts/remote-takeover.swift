import Cocoa

var stopping: sig_atomic_t = 0

func report(_ line: String) {
    print(line)
    fflush(stdout)
}

struct Failure: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

func pauseFor(_ seconds: TimeInterval) {
    RunLoop.current.run(until: Date(timeIntervalSinceNow: seconds))
}

struct Lease {
    let path: String
    let inode: ino_t
    let deadline = ContinuousClock.now + .seconds(7200)

    init(_ path: String) throws {
        var info = stat()
        guard path.hasPrefix("/"), lstat(path, &info) == 0 else { throw Failure("接管凭据不可用") }
        self.path = path
        inode = info.st_ino
        guard valid else { throw Failure("接管凭据过期或权限不正确") }
    }

    var valid: Bool {
        var info = stat()
        guard stopping == 0, ContinuousClock.now < deadline, lstat(path, &info) == 0, info.st_ino == inode,
              info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFREG,
              info.st_mode & 0o077 == 0 else { return false }
        let age = Date().timeIntervalSince1970 - Double(info.st_mtimespec.tv_sec)
            - Double(info.st_mtimespec.tv_nsec) / 1e9
        return (0..<10).contains(age)
    }
}

typealias Display = CGDirectDisplayID
func screenID(_ screen: NSScreen) -> Display {
    (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
}

struct Layout {
    let main = CGMainDisplayID()
    let phone: Display
    let bounds: [Display: CGRect]

    init() throws {
        let screens = NSScreen.screens
        let candidates = screens.filter { $0.localizedName == "TailRemote Display" }
        guard candidates.count == 1, let target = candidates.first else {
            throw Failure("未找到唯一的 TailRemote 虚拟屏")
        }
        phone = screenID(target)
        let ids = screens.map(screenID)
        guard main != phone, ids.contains(main), Set(ids).count == ids.count,
              ids.allSatisfy({ $0 != 0 && CGDisplayIsInMirrorSet($0) == 0 }) else {
            throw Failure("请先在 Mac 上设置独立的实体主屏和扩展屏")
        }
        bounds = Dictionary(uniqueKeysWithValues: ids.map { ($0, CGDisplayBounds($0)) })
    }

    var mirrored: Bool {
        CGDisplayMirrorsDisplay(main) == phone && CGDisplayBounds(phone).origin == .zero
            && CGDisplayBounds(phone).size == bounds[phone]?.size
    }

    var restored: Bool {
        CGMainDisplayID() == main && CGDisplayIsInMirrorSet(main) == 0
            && bounds.allSatisfy { CGDisplayBounds($0.key) == $0.value }
    }

    func apply() throws {
        var config: CGDisplayConfigRef?
        let failure = Failure("Mac 未能启用临时屏幕镜像")
        guard restored, CGBeginDisplayConfiguration(&config) == .success else { throw failure }
        func check(_ result: CGError) throws {
            if result != .success {
                CGCancelDisplayConfiguration(config)
                throw failure
            }
        }
        try check(CGConfigureDisplayOrigin(config, phone, 0, 0))
        // Preserve the shared edge of displays immediately to the right of the main screen.
        for (id, rect) in bounds where id != phone && rect.minX == bounds[main]?.maxX {
            try check(CGConfigureDisplayOrigin(config, id, Int32(bounds[phone]!.width), Int32(rect.minY)))
        }
        try check(CGConfigureDisplayMirrorOfDisplay(config, main, phone))
        // kCGConfigureForAppOnly is zero. WindowServer reverts when this process dies.
        guard CGCompleteDisplayConfiguration(config, CGConfigureOption(rawValue: 0)) == .success else {
            throw failure
        }
    }
}

func attr(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

func frame(_ window: AXUIElement) -> CGRect? {
    var rect = CGRect.zero
    guard let p = attr(window, kAXPositionAttribute), let s = attr(window, kAXSizeAttribute),
          CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID(),
          AXValueGetValue(p as! AXValue, .cgPoint, &rect.origin),
          AXValueGetValue(s as! AXValue, .cgSize, &rect.size),
          !rect.isEmpty, !rect.isInfinite else { return nil }
    return rect
}

func ordinary(_ window: AXUIElement) -> Bool {
    AXUIElementSetMessagingTimeout(window, 0.15)
    return attr(window, kAXSubroleAttribute) as? String == kAXStandardWindowSubrole
        && attr(window, kAXMinimizedAttribute) as? Bool == false
        && attr(window, "AXFullScreen") as? Bool != true
}

func application(_ app: NSRunningApplication) -> AXUIElement {
    let element = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(element, 0.2)
    return element
}

struct Saved {
    let window: AXUIElement
    let rect: CGRect
}

func snapshot() -> [Saved] {
    let end = ContinuousClock.now + .seconds(3)
    var saved: [Saved] = []
    for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular {
        if ContinuousClock.now >= end { break }
        guard let windows = attr(application(app), kAXWindowsAttribute) as? [AXUIElement] else { continue }
        for window in windows {
            if ContinuousClock.now >= end { return saved }
            if ordinary(window), let rect = frame(window) { saved.append(Saved(window: window, rect: rect)) }
        }
    }
    return saved
}

func place(_ window: AXUIElement, _ target: CGRect, until deadline: ContinuousClock.Instant) {
    var origin = target.origin, size = target.size
    guard let position = AXValueCreate(.cgPoint, &origin), let dimensions = AXValueCreate(.cgSize, &size) else { return }
    for (key, value) in [(kAXPositionAttribute, position), (kAXSizeAttribute, dimensions),
                         (kAXPositionAttribute, position), (kAXSizeAttribute, dimensions)] {
        guard ContinuousClock.now < deadline, let rect = frame(window), rect != target else { break }
        if key == kAXPositionAttribute ? rect.origin == origin : rect.size == size { continue }
        AXUIElementSetAttributeValue(window, key as CFString, value)
        pauseFor(0.17)
    }
}

func fitFront(_ layout: Layout, _ last: AXUIElement?, _ saved: [Saved]) -> AXUIElement? {
    guard let app = NSWorkspace.shared.frontmostApplication, app.activationPolicy == .regular,
          let value = attr(application(app), kAXFocusedWindowAttribute),
          CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    let window = value as! AXUIElement
    if let last, CFEqual(window, last) { return last }
    guard saved.contains(where: { CFEqual($0.window, window) }), ordinary(window), let screen = NSScreen.screens.first(where: { screenID($0) == layout.phone }),
          layout.mirrored else { return nil }
    let f = screen.visibleFrame
    let top = max(30, screen.frame.maxY - f.maxY)
    let target = CGRect(x: f.minX, y: top, width: f.width, height: screen.frame.maxY - f.minY - top)
    // Keep the left edge and title bar accessible even for apps enforcing a larger minimum size.
    place(window, target, until: .now + .seconds(1))
    return window
}

func restore(_ saved: [Saved]) throws {
    let end = ContinuousClock.now + .seconds(8)
    for attempt in 1...3 {
        var pending = false
        for item in saved {
            guard ContinuousClock.now < end else { throw Failure("窗口恢复超时，请在 Mac 上检查布局") }
            guard let current = frame(item.window) else {
                var value: CFTypeRef?
                if AXUIElementCopyAttributeValue(item.window, kAXRoleAttribute as CFString, &value) != .invalidUIElement {
                    pending = true
                }
                continue
            }
            guard current != item.rect else { continue }
            pending = true
            guard ordinary(item.window) else { continue }
            if attempt < 3 { place(item.window, item.rect, until: end) }
        }
        if !pending { return }
        pauseFor(0.3)
    }
    throw Failure("部分窗口未恢复到原位置，请在 Mac 上检查布局")
}

func start(_ lease: Lease) throws {
    signal(SIGTERM) { _ in stopping = 1 }
    signal(SIGINT) { _ in stopping = 1 }
    signal(SIGHUP) { _ in stopping = 1 }
    let layout = try Layout()
    let saved = snapshot()
    guard lease.valid, layout.restored else { throw Failure("接管凭据或屏幕布局已变化") }
    let child = Process()
    child.executableURL = Bundle.main.executableURL
    child.arguments = ["hold", lease.path, String(getpid()), String(layout.main), String(layout.phone)]
    child.standardOutput = FileHandle.nullDevice
    try child.run()
    let deadline = ContinuousClock.now + .seconds(3)
    while child.isRunning && lease.valid && !layout.mirrored && ContinuousClock.now < deadline { pauseFor(0.1) }
    let ready = child.isRunning && lease.valid && layout.mirrored
    if ready {
        report("ready")
        var last: AXUIElement?
        while child.isRunning && lease.valid && layout.mirrored && AXIsProcessTrusted() {
            last = autoreleasepool { fitFront(layout, last, saved) }
            pauseFor(0.4)
        }
    }
    let interrupted = lease.valid
    if child.isRunning { child.terminate() }
    child.waitUntilExit()
    let end = ContinuousClock.now + .seconds(3)
    while !layout.restored && ContinuousClock.now < end { pauseFor(0.1) }
    guard layout.restored else { throw Failure("屏幕布局已变化，请在 Mac 上检查镜像和窗口") }
    pauseFor(0.45)
    try restore(saved)
    guard ready else { throw Failure("未能确认 TailRemote 屏幕镜像已启用") }
    guard !interrupted else { throw Failure("接管意外中断，已恢复屏幕和可识别窗口") }
    report("restored")
}

let args = Array(CommandLine.arguments.dropFirst())
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
do {
    if args == ["authorize"] {
        _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
        pauseFor(2)
    }
    if args.count == 5 && args[0] == "hold" {
        var path = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
        guard proc_pidpath(getppid(), &path, UInt32(path.count)) > 0,
              String(cString: path) == Bundle.main.executableURL?.path else { exit(2) }
        let lease = try Lease(args[1])
        let layout = try Layout()
        guard args[2] == String(getppid()), getppid() > 1, args[3] == String(layout.main),
              args[4] == String(layout.phone) else { exit(2) }
        try layout.apply()
        while lease.valid && args[2] == String(getppid()) { usleep(150000) }
        exit(0)
    }
    guard AXIsProcessTrusted() else { throw Failure("请在 Mac 系统设置的辅助功能中允许 TailAgentTakeover") }
    if args == ["check"] || args == ["authorize"] {
        report("ready")
    } else if args.count == 2 && args[0] == "start" {
        try start(Lease(args[1]))
    } else { throw Failure("接管参数无效") }
} catch {
    report("error " + ((error as? Failure)?.message ?? "无法启动屏幕镜像助手"))
    exit(1)
}
