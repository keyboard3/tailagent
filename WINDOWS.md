# Windows support for TailAgent

## Web 接管与交还

默认由电脑主控。本机浏览器（127.0.0.1 或 localhost）和经验证的同账号 Tailscale 浏览器点一次「接管电脑」即可开始交接。交接会等待当前任务完成并确认会话空闲，再正常退出桌面 Codex，等写锁释放后启动 Web 主控。通过 Windows 网页控制另一台 Mac 仍须单独授权。若无法确认空闲状态，请在「查看交接」中检查进度。不要强制结束进程或删除锁。

Web 主控期间，本机回环入口和同一 Tailscale 账号下已验证的浏览器可共享读写会话。其他本机用户也可能访问，因此只在可信个人电脑上启用。跨主机控制需在 Windows 私网页面确认。新建会话、发送消息和追加指令支持图片或文件，附件需要从目标主机的直接入口上传。点选建议立即发送，包括提交、推送和部署。多题问答选完后一起发送，有自填内容时点「提交回答」。这些操作会保留当前草稿。工具审批单独处理。任务结束后点「交还电脑」并确认，所有浏览器都会退出 Web 主控；若桌面 Codex 未运行，TailAgent 会尝试重新打开，失败时请手动启动。

## 单条会话交给桌面

如果接管前桌面已经打开了这条会话，Windows 直连页面会在读取会话时核对桌面实例、账号和写锁。确认仍由桌面持有后，页面显示「桌面模式」，可以通过原桌面队列发送文字，无需再次交接。无法核对时会暂停发送。若发送被明确拒绝，草稿会保留；若结果待核对，请先检查会话历史和桌面队列，避免重复发送。

在 Windows 直连页面的 Web 主控模式下，打开一条已结束当前轮次的会话，点击输入框下方的模型名，选择「将此会话交给桌面」。TailAgent 会启动并核对官方桌面应用，然后只释放这条会话的 Web 写锁，请求桌面打开原会话。其他会话仍可由 Web 操作。草稿不会发送。

页面确认桌面持锁后，可在此继续阅读进度。上一轮正常完成且没有排队消息时，可以发送下一条纯文字消息。入队回执只代表桌面队列收到请求，等待历史记录确认期间不要重发。原生 Computer Use 需要保持 Windows 解锁并允许目标应用，授权提示可能需要在电脑上确认。交接成功本身不代表已获得操作权限。

桌面持有会话期间，Web 不支持追加、打断、改模型、附件或审批。桌面结束任务后可能继续持锁。页面刷新会核对释放状态，连续确认空闲后恢复 Web 操作，下一次写入再取得独占锁。也可点击「核对并接回」主动核对。没有固定的接回倒计时，遇到未确认的交接时不会抢锁。

## Windows 管理器与系统更新

已有受管安装请先核对[更新来源迁移](docs/updates.md#已有安装的更新来源)。旧管理器使用固定地址，更新网页或修改 Git 的 `origin` 都无法切换更新来源。

手机端从 10443 侧栏进入 **切换平台 → 系统更新**。请先阅读[首次迁移和版本回退](docs/updates.md)。管理器接管后，可以在手机上检查 GitHub main、确认版本、等待空闲更新或重启，也可取消等待。旧进程无法通过刷新网页变成受管进程。

如需登录时自动启动，在已完成构建和版本标记的安装目录运行 `./scripts/install-windows-manager.ps1 -Tailscale`。省略 `-Tailscale` 仅在本机运行。任务名沿用 `MobiDesk Relay - <SID>`。计划任务以当前交互用户的普通权限在下次登录时运行。注册后沿用这一个任务，避免同时使用原来的手动或自启动入口。

已注册登录任务的安装，在安装根目录用 PowerShell 操作。网页打不开时先用第一条检查或恢复。需要重启时单独用第二条。

```powershell
.\scripts\restart-windows-manager.ps1 -EnsureRunning
.\scripts\restart-windows-manager.ps1
```

正常重启只替换工作进程。不要用临时脚本强杀管理器、工作进程或 Tailscale，也不要手改版本指针。成功会显示 VERIFIED，表示本机和已启用的 10443 入口都通过检查。RECOVERED 表示恢复期间管理器发生变化，不能据此判定原重启请求的结果。REFUSED 表示没有投递。PENDING 表示操作可能仍在继续，请先用 `-EnsureRunning` 核对，不要再次请求重启。检查日志见 `.local/supervisor/manager.log` 和 `.local/supervisor/restart.log`。

After installation and build, start one supervisor in place of `npm.cmd start`. Omit `--tailscale` for loopback only. Apply the private access restrictions below first.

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

Use `status` to check completion. Restart and stop wait for active work, handoffs and writes to finish. Use `cancel` while the request is waiting. Planned restarts close the managed child before starting a new one. A restart clears device grants. Windows can restore Web control if the saved host, account and Desktop state pass verification. Recheck control and conversation history before submitting anything again. Crash recovery has a bounded retry count and does not replay messages. The supervisor itself does not register a Windows task.

For a one-time migration, add `--standby` to the start command while a legacy TailAgent still holds port 4327. The supervisor waits for that instance to exit on its own. Finishing a chat alone does not free the port. In standby, `stop` only stops the waiting supervisor.

## 电脑主控模式（自 0.2.0-rc.2 起）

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

Use an interactive Windows desktop with the Microsoft Store build of Codex open and signed in. Run as the same user and in the same session. Use a Node.js version with built-in node:sqlite and Zstandard support. This build was checked with Node.js 22.22.0. Use the default Codex data directory on NTFS.

From the root of the [TailAgent repository](https://github.com/keyboard3/tailagent), use PowerShell.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run test:windows
npm.cmd run doctor
npm.cmd start
```

Open http://127.0.0.1:4327 locally. For private mobile access, stop the local instance and run `npm.cmd start -- --tailscale` with Tailscale running and MagicDNS enabled. Use the HTTPS address on port 10443 printed by Serve. The foreground route ends with the process. Never reset other Serve routes. Restrict access to trusted personal devices in your tailnet before enabling this. There is no separate web login. Do not expose the service publicly.

在电脑上打开[连接手机](http://127.0.0.1:4327/#connect)，查看环境检查和私网二维码。如果带 `--tailscale` 启动失败，可先用 `npm.cmd start` 启动本机服务，按[连接说明](README.zh-CN.md#扫码连接手机)排查。检查不会修改已有路由。

The Windows path checks Desktop identity and the active account, limits session history to verified threads, and uses the official app-server over stdio. It can display projects, history, tasks and images. Sending and pinning depend on the individual thread state. In desktop mode, keep Desktop open. An accepted message may still be waiting for Desktop. Check history before acting on an uncertain receipt. Web Push is disabled on Windows. Preserve the private local submission ledger on upgrades. Never commit or share it.

The Windows tests include mock dispatch, lock ownership, account isolation and duplicate submission handling. macOS uses its existing socket transport and needs its own regression check.

The full `npm.cmd test` command still includes macOS and POSIX fixtures, including Unix socket paths, file modes and Web Push storage. Run that suite separately in its supported environment. The Windows command does not exercise a real send.
