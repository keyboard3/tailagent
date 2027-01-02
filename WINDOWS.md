# Windows support for TailAgent

## Windows 共享工作区

已注册登录任务时，使用当前用户的交互式登录任务启动 Relay。手动首次启动请在同一用户的交互式桌面运行 `node src/main.mjs --windows-shared-login`。需要手机访问时追加 `--tailscale`。普通启动只能复用已有共享服务。

**若桌面 Codex 已独立运行，启动程序会等待任务空闲、核对账号和提交记录，正常退出后重新打开应用。** 请先保存其他窗口的工作。连接未确认时查看网页提示，保留写锁。

共享连接就绪后，桌面与网页使用同一 App Server。直接打开或新建会话，在原会话查看回复、追加意见或处理受支持的请求。写入状态无法核实时先检查原会话，避免重复提交。附件需从目标主机的直连入口上传。跨设备控制需单独授权。

## Windows 管理器与系统更新

手机端从 10443 侧栏进入 **切换平台 → 系统更新**。请先阅读[启用管理器和版本回退](docs/updates.md)。启用管理器后，可以在手机上检查 GitHub main、确认版本、等待空闲更新或重启，也可取消等待。刷新网页不会将手动启动的进程交给管理器。

如需登录时自动启动，在已完成构建和版本标记的安装目录运行 `./scripts/install-windows-manager.ps1 -Tailscale`。省略 `-Tailscale` 仅在本机运行。任务名为 `TailAgent - <SID>`。计划任务以当前交互用户的普通权限在下次登录时运行。注册后沿用这一个任务，避免同时使用原来的手动或自启动入口。

已注册登录任务的安装，在安装根目录用 PowerShell 操作。网页打不开时先用第一条检查或恢复。需要重启时单独用第二条。

```powershell
.\scripts\restart-windows-manager.ps1 -EnsureRunning
.\scripts\restart-windows-manager.ps1
```

正常重启只替换工作进程。不要用临时脚本强杀管理器、工作进程或 Tailscale，也不要手改版本指针。成功会显示 VERIFIED，表示本机和已启用的 10443 入口都通过检查。RECOVERED 表示恢复期间管理器发生变化，不能据此判定原重启请求的结果。REFUSED 表示没有投递。PENDING 表示操作可能仍在继续，请先用 `-EnsureRunning` 核对，不要再次请求重启。检查日志见 `.local/supervisor/manager.log` 和 `.local/supervisor/restart.log`。

For a manual managed installation without a login task, start one supervisor after building. Omit `--tailscale` for loopback only. Apply the private access restrictions below first.

```powershell
node scripts/supervisor.mjs start --tailscale
```

Run management commands from another terminal in the same directory.

```powershell
node scripts/supervisor.mjs status
node scripts/supervisor.mjs restart
node scripts/supervisor.mjs cancel
node scripts/supervisor.mjs stop
```

Use `status` to check completion. Restart and stop wait for active work, handoffs and writes to finish. Use `cancel` while the request is waiting. Planned restarts close the managed child before starting a new one. A restart clears device grants. Relay checks the shared connection and account after restart. Recheck the connection and conversation history before submitting anything again. Crash recovery has a bounded retry count and does not replay messages. The supervisor itself does not register a Windows task.

To switch from manual startup to managed updates, add `--standby` to the start command while a standalone TailAgent still holds port 4327. The supervisor waits for that instance to exit on its own. Finishing a chat alone does not free the port. In standby, `stop` only stops the waiting supervisor.

## 旧版电脑主控模式（自 0.2.0-rc.2 起）

以下历史说明仅适用于旧版，当前共享工作区请参阅[安装步骤](#installation)。

需要同一 Windows 用户在交互式桌面上打开并登录 Microsoft Store 版 Codex，使用默认数据目录和 NTFS。推荐使用已测试的 Node.js 22.22.0。按下文 PowerShell 命令安装锁定的依赖、构建、测试和启动。仅自用设备可访问此服务。没有独立的 Web 登录，开启 Tailscale Serve 前请先限制可访问设备，不要开放公网。

- 首次打开时用列表占位行显示加载状态。同一账号刷新时保留已有会话。等待回执的消息也靠右显示。设置中可核对实际加载的界面版本。
- 点输入框下的模型行打开会话控制。可请求 Windows 打开当前会话，可能切换电脑上的窗口。请求已提交只表示系统接到了打开请求。
- 选项来自当前账号。保存会改变此会话后续轮次的模型和思考强度。需要最近一轮已正常完成、无排队或未确认消息、目标未运行。空闲且未被占用时可直接保存。
- 若唯一持有者是当前桌面端，选择模型和思考强度后点「预约切换模型」。Windows TailAgent 每约 12 秒检查一次，手机可以关掉页面。预约只保存在当前 TailAgent 内存中，最多两小时。桌面端释放时间无法保证，消息显示「已完成」也可能仍占用。重启 TailAgent、桌面端重启或检测到账户切换会使原预约失效。
- 预约期间保留原模型和草稿，暂停从手机向此会话发送。点「管理预约」可以取消恢复发送。释放后重新核验账号、写锁、最近一轮、消息队列和原设置。若已变化会停止，结果不明时不自动重发。成功须由全新连接读回。请勿通过删锁文件或强行结束桌面进程尝试提前生效。
- 目标状态在打开面板时读取，重新打开可以更新。任务中心保留查看能力。当前版本不在手机上中断其他连接的任务、替用户审批、代答桌面问题或启停目标。最新问题的选项可填入空白手机草稿，用户仍须在桌面端正式作答。
- 备份并保留原有私有目录 .local，尤其是提交记录。后台重启会轮换账号访问范围，先保留未发送草稿并等发送结束。单纯更新静态界面时有更新提示，旧页面首次可能需要重新打开。

## Controller boundaries

The standalone Windows adapter uses the Store app's bundled app-server. It has no Jarvis, Hermes, browser debugging or remote shell dependency. See the [app-server protocol](https://learn.chatgpt.com/docs/app-server) and [desktop commands](https://learn.chatgpt.com/docs/app/commands). The settings and goal calls are version-sensitive. The tested Desktop build was 26.1029.7803.0 with bundled CLI 0.166.0-alpha.6. A different CLI on PATH is not a substitute.

The desktop-mode controller accepts open, settings, defer and cancel. It never accepts an arbitrary RPC method, URI, keyboard sequence, file path or approval. The adapter verifies account membership, history, queue, expected settings and exclusive writer ownership. A reservation can wait for the verified desktop writer to release a thread. A timer only triggers revalidation. Settings are read back on a fresh connection. Ambiguous writes are never replayed. Another driver could implement the same adapter interface later. No external driver is bundled.

Windows-only tests use fixtures and native lock checks. Separate isolated tests used temporary synthetic threads to verify settings persistence and paused goal reads. They did not run a model turn. The mobile previews use simulated data. Desktop focus changes and changes to real personal conversations were not tested.

## Installation

Use an interactive Windows desktop with the Microsoft Store build of Codex open and signed in. Run as the same user and in the same session. Use a Node.js version with built-in node:sqlite and Zstandard support. The legacy adapter was checked with Node.js 22.22.0. Use the default Codex data directory on NTFS.

From the root of the [TailAgent repository](https://github.com/keyboard3/tailagent), use PowerShell.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run test:windows
npm.cmd run doctor
node src/main.mjs --windows-shared-login
```

Open http://127.0.0.1:4327 locally. For private mobile access, stop the local instance and run `node src/main.mjs --windows-shared-login --tailscale` with Tailscale running and MagicDNS enabled. Use the HTTPS address on port 10443 printed by Serve. The foreground route ends with the process. Never reset other Serve routes. Restrict access to trusted personal devices in your tailnet before enabling this. There is no separate web login. Do not expose the service publicly.

在电脑上打开[连接手机](http://127.0.0.1:4327/#connect)，查看环境检查和私网二维码。如果带 `--tailscale` 启动失败，可先用 `node src/main.mjs --windows-shared-login` 启动本机服务，按[连接说明](README.md#扫码连接手机)排查。检查不会修改已有路由。

Desktop and Relay share the official App Server through a local connection. Use the existing interactive login task if configured instead of starting a second instance. If a submission is uncertain, check the original thread before retrying. Preserve the private submission ledger on upgrades.

The Windows tests include mock dispatch, lock ownership, account isolation and duplicate submission handling. macOS uses its existing socket transport and needs its own regression check.

The full `npm.cmd test` command still includes macOS and POSIX fixtures, including Unix socket paths, file modes and Web Push storage. Run that suite separately in its supported environment. The Windows command does not exercise a real send.

## Optional TailRemote desktop access

**可选安装 Windows 自适应横屏。** 先完成上方主站安装，用同一桌面账号启动 TailAgent 并启用 Tailscale 访问。确认 MagicDNS 和 HTTPS 已开启，限制 TCP 7443 仅供自己的设备访问。关闭所有远控连接。在仓库外的父目录中打开管理员 PowerShell，首次安装执行以下命令。已有 `landscape` 检出目录时，直接进入该目录运行最后一行。

脚本适用于 Windows 10/11 x64，要求 Node.js 20.19+，主站仍建议使用 22.22.0。新机会安装官方 2.6.1 主机；已装该版本时请先启动，其他版本会提示冲突并停止。仅测试构建可加 `--check`。完成后按[中文指南](docs/guide.zh-CN.md#可选的-tailremote-桌面访问)在手机上核对触控和断开恢复。

To use **自适应横屏** from a phone, use a Windows 10/11 x64 host with Node.js 20.19 or later. Sign in to Tailscale, enable MagicDNS and HTTPS, and confirm that TailAgent is running with Tailscale access. Close remote viewers. If TailRemote 2.6.1 is already installed, start its host. Restrict TCP 7443 to your own devices. Open an elevated PowerShell under the same desktop account in the parent directory where you want to clone the fork. For an existing `landscape` checkout, run only the last command from its root. [Fork installation instructions at `2ec1226`](https://github.com/keyboard3/tailremote/blob/2ec1226/README.md#landscape-viewer-development-fork)

```powershell
git clone --branch landscape --single-branch https://github.com/keyboard3/tailremote.git
cd tailremote
node windows/install-landscape.mjs
```

On a fresh machine, the script verifies and installs the upstream 2.6.1 x64 host in Program Files. It preserves other host versions. It replaces the host's viewer HTML, CSS and JavaScript and checks the served viewer on 7443 and local TailAgent on 4327. Rerun it after replacing the host files. `node windows/install-landscape.mjs --check` performs an isolated build and staging test without touching the installed host.

1. From a second touch device on your tailnet, choose **自适应横屏** in TailAgent. After the first frame, check the picture and touch input. The viewer requests one temporary resolution change for a single viewer on the physical primary display. Pending restores take precedence, and supported display modes may leave narrow bars.
2. Disconnect the last viewer and check that the original resolution returns after three seconds of host idle time. Use **Restore** in the TailRemote Display panel if needed.
3. Choose **横屏打开桌面** to check rotation alone.

On Mac, the fork instead builds a separate **TailRemote Landscape** app using `bash macos/install.sh --debug`. See the [Mac development installation and permission steps](https://github.com/keyboard3/tailremote/blob/2ec1226/README.md#macos-development-install).
