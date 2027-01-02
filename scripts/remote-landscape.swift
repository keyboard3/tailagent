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

struct Landscape {
    let main = CGMainDisplayID()
    let original: CGDisplayMode
    let target: CGDisplayMode

    init() throws {
        guard main != 0, CGDisplayIsActive(main) != 0, CGDisplayIsInMirrorSet(main) == 0,
              CGDisplayRotation(main) == 0,
              let screen = NSScreen.screens.first(where: { [main] in
                  ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == main
              }), screen.localizedName != "TailRemote Display",
              let current = CGDisplayCopyDisplayMode(main) else {
            throw Failure("请先在 Mac 上确认主屏可用、未旋转且未开启镜像")
        }
        original = current
        let modes = CGDisplayCopyAllDisplayModes(main, nil) as? [CGDisplayMode] ?? []
        func rank(_ mode: CGDisplayMode) -> (Int, Int, Double, Int) {
            (abs(mode.width - 1600), mode.width, abs(mode.refreshRate - current.refreshRate), -mode.pixelWidth)
        }
        guard let selected = modes.filter({
            $0.isUsableForDesktopGUI() && $0.width > 0 && $0.width * 9 == $0.height * 16
        }).min(by: { rank($0) < rank($1) }) else {
            throw Failure("Mac 主屏没有可用的 16:9 横屏分辨率")
        }
        target = current.width == selected.width && current.height == selected.height ? current : selected
        guard matches(original) else { throw Failure("Mac 主屏已变化，请重试") }
    }

    var dimensions: [String] {
        [target.width, target.height, original.width, original.height].map(String.init)
    }

    var identity: [String] {
        [String(main), String(original.ioDisplayModeID), String(target.ioDisplayModeID)]
    }

    func matches(_ mode: CGDisplayMode) -> Bool {
        guard CGMainDisplayID() == main, CGDisplayIsActive(main) != 0,
              CGDisplayIsInMirrorSet(main) == 0, CGDisplayRotation(main) == 0,
              let active = CGDisplayCopyDisplayMode(main) else { return false }
        return active.ioDisplayModeID == mode.ioDisplayModeID &&
            active.width == mode.width && active.height == mode.height
    }

    func apply(_ lease: Lease) throws {
        var config: CGDisplayConfigRef?
        let failure = Failure("Mac 未能切换主屏分辨率")
        guard CGBeginDisplayConfiguration(&config) == .success else { throw failure }
        guard CGConfigureDisplayWithDisplayMode(config, main, target, nil) == .success,
              matches(original), lease.valid else {
            CGCancelDisplayConfiguration(config)
            throw failure
        }
        // kCGConfigureForAppOnly is zero. WindowServer reverts when the holder exits.
        guard CGCompleteDisplayConfiguration(config, CGConfigureOption(rawValue: 0)) == .success else {
            throw failure
        }
    }
}

func start(_ lease: Lease, _ dimensions: [String]) throws {
    signal(SIGTERM) { _ in stopping = 1 }
    signal(SIGINT) { _ in stopping = 1 }
    signal(SIGHUP) { _ in stopping = 1 }
    let screen = try Landscape()
    guard dimensions == screen.dimensions, lease.valid else { throw Failure("主屏或接管凭据已变化，请重新确认") }
    let child = Process()
    child.executableURL = Bundle.main.executableURL
    child.arguments = ["hold", lease.path, String(getpid())] + screen.identity + dimensions
    child.standardOutput = FileHandle.nullDevice
    try child.run()
    let deadline = ContinuousClock.now + .seconds(3)
    while child.isRunning && lease.valid && !screen.matches(screen.target) && ContinuousClock.now < deadline {
        pauseFor(0.1)
    }
    let ready = child.isRunning && lease.valid && screen.matches(screen.target)
    if ready {
        report("ready")
        while child.isRunning && lease.valid && screen.matches(screen.target) { pauseFor(0.25) }
    }
    let interrupted = lease.valid
    if child.isRunning { child.terminate() }
    child.waitUntilExit()
    let end = ContinuousClock.now + .seconds(3)
    while !screen.matches(screen.original) && ContinuousClock.now < end { pauseFor(0.1) }
    guard screen.matches(screen.original) else { throw Failure("未能确认主屏恢复，请在 Mac 上检查分辨率") }
    guard ready else { throw Failure("未能确认横屏分辨率已启用") }
    guard !interrupted else { throw Failure("横屏接管意外中断，已恢复主屏分辨率") }
    report("restored")
}

let args = Array(CommandLine.arguments.dropFirst())
do {
    if args == ["check"] {
        report("ready " + (try Landscape()).dimensions.joined(separator: " "))
    } else if args.count == 6 && args[0] == "start" {
        try start(Lease(args[1]), Array(args.dropFirst(2)))
    } else if args.count == 10 && args[0] == "hold" {
        var path = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
        let parent = getppid()
        guard parent > 1, args[2] == String(parent), proc_pidpath(parent, &path, UInt32(path.count)) > 0,
              String(cString: path) == Bundle.main.executableURL?.path else { throw Failure("接管进程无效") }
        let lease = try Lease(args[1])
        let screen = try Landscape()
        guard Array(args.dropFirst(3)) == screen.identity + screen.dimensions, getppid() == parent else {
            throw Failure("Mac 主屏已变化")
        }
        if screen.target !== screen.original { try screen.apply(lease) }
        while lease.valid && getppid() == parent { usleep(150000) }
    } else { throw Failure("横屏接管参数无效") }
} catch {
    report("error " + ((error as? Failure)?.message ?? "无法启动横屏接管助手"))
    exit(1)
}
