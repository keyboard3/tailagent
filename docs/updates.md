# 系统更新

管理器独立于 Relay 工作进程。它在本机提供版本检查、更新排队、取消、重启和回退，不监听新的 Web 端口。网页上的旧版「发现新版本」提示只刷新前端。系统更新会在本机运行 GitHub 仓库 keyboard3/mobidesk-relay 的 main 分支代码及构建、测试流程，仅在信任该仓库、提交者和私网设备时启用。构建使用独立目录，不提供操作系统级代码沙箱。

## Windows 旧实例等待空闲后迁移

仅适用于独立控制台中的旧版 Windows Relay 与它自己的 Tailscale Serve。先备份和部署新文件，检查登录任务的目录和参数，启动管理器并确认它处于 `standby`。在单独的 PowerShell 进程中运行 `powershell.exe -NoProfile -File scripts/migrate-windows-manager.ps1 -LegacyPid <旧 Relay PID> -ServePid <该 Relay 的 Serve PID>` 只做检查。核实后加上 `-WhenIdle` 才会启动一次迁移。

工具最多等待 30 分钟，要求连续 5 次观察到空闲。通过原服务交还电脑后，只在确认控制台成员仅为旧 Relay、其 Serve 和迁移程序时发送一次 Ctrl+C。控制权、版本或进程变化会取消迁移。管理器等端口释放后启动新版。检查 `.local/supervisor/migration.log` 中的 `verified` 和版本号。检查失败时请先核对服务状态，避免重复操作。迁移不会注销系统，也不会强制终止旧 Relay。

## 手动迁移

1. 备份完整安装目录，特别是私有的 `.local`。在干净、固定的安装副本内安装锁定依赖、完成构建并核对版本。不要在托管期间对该目录执行 git pull、重新构建或覆盖文件。Windows 双入口安装需保留 10443 入口的 data-companion 标记。
2. 首次构建后把对应的 40 位提交号写到安装根目录的 `.mobidesk-revision`，UTF-8 无 BOM 或 ASCII。Windows 的干净 Git 副本可用 `git rev-parse HEAD | Set-Content .mobidesk-revision -Encoding ascii`，Mac 用 `git rev-parse HEAD > .mobidesk-revision`。版本未登记时，管理器仍可重启，禁止切换未知版本。
3. 确认没有运行中的任务、交接或待核对消息，在手机上交还电脑。未受管的旧实例需要从原启动环境正常退出一次。`--standby` 只等本机 4327 可用，不会关闭旧实例。不要强行结束 Codex、清理锁或同时启动两个执行端。
4. Windows 参考 [Windows 安装说明](../WINDOWS.md)，可手动运行 `node scripts/supervisor.mjs start --standby --tailscale`，或单独注册当前用户的登录任务，等下次登录。登录任务名为 MobiDesk Relay 加用户 SID；可在任务计划程序中停用后续自启。不要用任务计划程序的「结束」打断活跃的管理器。管理员权限和系统服务账号都不需要。
5. macOS 沿用用户自己的 LaunchAgent。将原 `src/main.mjs` 参数改为 `scripts/supervisor.mjs` 和 `start` 两个独立参数，保留 Node 绝对路径、工作目录、PATH、MOBILE_TAILNET_HOST 与原 Serve 配置。Mac 不传 `--tailscale`。在任务空闲时重新加载用户代理。Mac 真机启动及交接需要本机验证。
6. 在安装根运行 `node scripts/supervisor.mjs status` 检查 phase。standby 表示尚在等原服务退出，listening 表示工作进程已监听。再从原私网网页核对「系统更新」显示当前提交，确认控制端和网页可用。

## 从手机操作

在本机侧栏打开「切换平台 → 系统更新」。管理入口仅允许本机或本人 Tailscale 私网直连，不向其他主从设备转发。手机主控时，远程写操作限原接管浏览器。选择「检查更新」仅查询 main，确认更新后只接受刚检查过的提交。若 GitHub 在此期间变化，请重新检查。管理器使用严格 HTTPS 校验。需要本机 HTTP 代理时，可设置环境变量 MOBIDESK_GIT_PROXY 或在 `.local/supervisor/git-proxy.txt` 只填本机回环 HTTP 代理地址。Git 的对应代理设置优先。没有交互式 Git 凭证提示。

- 候选版本在 `.mobidesk-releases/<提交号>` 独立构建，复用安装根已锁定的依赖。依赖或锁文件变化时停止并提示手动升级。旧版保留，用户数据继续使用安装根的 `.local`。管理器自身和依赖的升级需要单独维护。
- 后端源码与依赖相同时只重载网页进程。后端更新需等受管工作进程确认可退出，手机可关闭页面。等待阶段可以取消。启动重启或更新的授权最长一小时，控制状态和设备授权变化会中止授权。空闲判定只覆盖 Relay 能核验的活动，不能判断所有独立桌面任务。
- 只有旧进程确认安全退出才试运行新版。管理器按本机入口核对首页、脚本内容、主控与管理接口，通过后原子记录当前版本及上一版本。新版启动退出或健康检查失败时尝试恢复旧版。遇到端口冲突、清理失败、执行端无响应等无法安全切换的情况会停止推进，请核对状态。私网连通性需另外确认。
- 完整重启会短暂断开连接，并重置主控和设备授权。重新核对会话、授权和已提交任务。浏览器保存的文字草稿继续保留，待发附件可能需要重选。不会自动重发。回退仅切换代码和网页，不回退会话、文件、数据或任务结果。
- 同时使用 10444 的 Windows 独立平台服务时，它继续单独运行，不参与 10443 的重启。不要在 10444 或代理视图操作主端更新。

在构建网页后运行 `npm run test:updates`，使用隔离的本地进程、模拟平台及 Edge 测试。
