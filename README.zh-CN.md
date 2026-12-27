# TailAgent

**通过 Tailscale，在任何设备上访问和控制你的 AI 编程助手。**

在自己的 Mac 或 Windows 电脑上运行 TailAgent，用手机或电脑浏览器继续对话、追加指令、查看代码变更。助手在原电脑上运行，远程使用时请保持这台电脑在线。

[English](README.md) · [Windows](#windows) · [macOS](#macos) · [设备切换](docs/devices.md) · [系统更新与回退](docs/updates.md) · [界面预览](#手机阅读) · [MIT 许可证](LICENSE)

- **Codex** 支持从桌面接管到 Web，新建会话、选择模型、追加指令、打断任务和查看已完成的编辑。工作结束后可交还电脑。
- **Hermes** 通过本机桌面网关或 ACP 续聊。桌面网关支持加载更早的消息和查看工具调用摘要。
- **DeepSeek Harness** 按项目浏览会话，通过 ACP 续聊。历史预览取决于本机日志和运行环境。

TailAgent 是供个人自托管的非官方测试版，界面为简体中文，与 OpenAI 没有隶属关系。

> [!WARNING]
> **应用没有登录。** 能访问服务的人，包括其他本机用户，可能读取会话、查看图片、上传文件、修改置顶并向助手发送指令。请只在可信的个人电脑上使用。远程访问前先将 Tailscale 权限限制在自己的设备上，切勿开放到公网或共享局域网，也不要启用 Funnel。

## 快速开始

已安装 MobiDesk Relay？请保留原安装路径，先阅读[升级说明](#系统更新与回退)。

首次安装时，克隆仓库并进入项目目录。

```sh
git clone https://github.com/keyboard3/tailagent.git
cd tailagent
```

服务只监听本机回环地址 [127.0.0.1:4327](http://127.0.0.1:4327/)。远程使用时，把设备接入同一个个人 Tailscale 网络，启用 MagicDNS 和 HTTPS。用 `tailscale serve status` 确认 TCP 10443 空闲，并限制访问范围。请保留其他服务的路由。

### Windows

在当前用户的交互式桌面上打开并登录 Microsoft Store 版 Codex，使用 NTFS 上的默认 Codex 数据目录。Node.js 需要内置 SQLite 和 Zstandard 支持。[Windows 指南](WINDOWS.md)列出了已测试的桌面版本。建议使用已测试的 Node.js 22.22.0。

在项目根目录用 PowerShell 运行以下命令。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run test:windows
npm.cmd run doctor
npm.cmd start
```

在本机打开 [127.0.0.1:4327](http://127.0.0.1:4327/)。远程访问时，停止本机进程，运行 `npm.cmd start -- --tailscale`，在同一私网的浏览器打开 Serve 输出的 10443 端口 HTTPS 地址。进程退出时该路由也会关闭。Windows 使用商店版内置的 app-server，暂不支持 Web Push。

### macOS

需要 macOS、Node.js 20.19+ 和 npm。当前实现依赖安装在 `/Applications/ChatGPT.app` 的桌面应用及其本地 Codex 服务。其他安装路径、独立应用或不同版本的兼容性尚未验证。

按日常方式启动桌面应用，在项目根目录运行以下命令。

```sh
npm ci --ignore-scripts
npm run doctor
npm run build
npm start
```

打开 [本机页面](http://127.0.0.1:4327/)。诊断工具检查服务连接和桌面运行模式。只有独立模式下才会继续逐会话核对写入条件。如果显示只读，请保留原有启动方式和写锁，在桌面端处理进行中的任务。停止网页服务不能撤回已入队消息。

#### Mac 通过 Tailscale 远程访问

Mac 和访问设备需要连接同一个可信的 Tailscale 网络。Mac 需要可用的 Tailscale CLI、jq、HTTPS 和配置 Serve 的权限。先核对[私网访问策略](https://tailscale.com/docs/features/tailscale-serve)，确保只有预期设备可以访问该 Mac 的 TCP 10443。用 `tailscale serve status` 确认端口未被其他服务占用。

停止前面的网页进程，用下面的命令启动。应用仍只监听本机回环地址，环境变量用于校验私网请求的主机名。

```sh
MOBILE_TAILNET_HOST="$(tailscale status --json | jq -r '.Self.DNSName | rtrimstr(".")'):10443" npm start
```

首次配置时另开终端运行以下命令，已有相同路由时只需核对状态。

```sh
tailscale serve --bg --https=10443 http://127.0.0.1:4327
tailscale serve status
```

在浏览器打开状态输出中端口为 10443 的 HTTPS 地址。Android Chrome 可从菜单安装，iPhone Safari 可从分享菜单添加到主屏幕。用 `tailscale serve --https=10443 off` 关闭该入口。网页进程需单独停止。

## Codex 接管与交还

1. 在本机回环页面或经验证的同一 Tailscale 账号浏览器中，从侧栏选择「接管电脑」。TailAgent 会等待任务完成并确认会话空闲，再启动 Web 主控。桌面应用会继续运行，仍由桌面占用的会话不会自动转移。交接停滞时请点「查看交接」核对进度，保留写锁。
2. 进入「Web 主控」后，直连浏览器共享工作区和已读状态。侧栏依次显示运行中、有未读回复和手动置顶的会话。回复进入可见区域后清除未读标记。各浏览器独立保存草稿。
3. 等任务结束后，选择「交还电脑」并确认。所有浏览器都会退出 Web 主控。桌面 Codex 会保持当前运行状态。交还或重启后清空共享的已读状态。

点选建议会立即发送，包括提交、推送和部署。多题问答选完最后一题后一起发送，有自填内容时点「提交回答」。这些操作会保留草稿。工具审批单独处理。

### 在 Windows 上把单条会话交给桌面

在 Windows 直连页面的 Web 主控模式下，打开已结束当前轮次的会话，点输入框下的模型名，选择「将此会话交给桌面」。TailAgent 核对官方应用后，只释放这条会话的 Web 写锁。其他会话仍由 Web 控制。

桌面持锁时可以查看进度。上一轮正常完成且没有排队消息时，可以发送下一条纯文字消息。此时 Web 暂停追加、打断、改模型、附件和审批。点「核对并接回」检查写锁是否释放。原生 Computer Use 需要 Windows 保持解锁并单独授权。详见 [Windows 指南](WINDOWS.md)。

### 项目和代码预览

Web 主控时，打开「新建会话 → 选择项目」，可以使用最近项目、注册已有文件夹、创建空项目，或开启不关联项目的临时会话。注册项目时保留草稿。临时会话共用账号专属的工作目录，保留聊天记录。

默认可选目录包括已存在的 `~/Developer`、`~/dev`、`~/work`、`~/projects`，以及安装目录的上一级（仅当名称为 dev、Developer 或 projects 时）。可用 `MOBIDESK_PROJECT_ROOTS` 指定可信的绝对路径，Windows 用分号分隔，macOS 用冒号分隔。这个范围只控制新增项目，已有会话沿用原工作目录。

展开「代码变更」可按次查看 Codex 为当前账号记录的已完成编辑。超长内容会标记截断，终端命令直接写盘的改动可能缺失。项目管理和代码预览需要同步更新网页和执行端。

## 本机平台切换（实验）

在侧栏点当前平台，查看本机检测到的助手。直连页面自动连接已检测到的助手并读取会话列表。切换视图时，原任务继续运行，Codex 主控设置独立保留。工具权限和费用由所选平台的本机配置决定。新会话使用独立工作目录。仅检测和连接不会发起新会话或发送消息。

手机左下角的会话按钮最多显示四条候选，优先列出本标签页最近 30 分钟访问过的会话。草稿和阅读位置按平台和会话分别保存。

- 「全部会话」读取连接缓存。回环地址与已验证的同账号 Tailscale 直连浏览器可共享连接。离线时建立的本机连接只供本机使用，联网后断开再通过刷新按钮重新连接即可共享。
- 在 Hermes 或 DeepSeek 的「选择项目」里，可以添加执行电脑上的已有文件夹或创建新目录，再在选中项目中新建会话。选择闲置 30 分钟后失效。跨设备代理不提供第三方目录操作，Codex 代理保留原范围。
- 「账号与用量」显示当前连接提供的模型、供应商和用量。会话 token 数和上下文占用不能代表账号余额。第三方账单和账号切换尚未接入。

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/acp-app/README.md) 按项目分组，每组默认显示 6 条，可展开更多。优先用 ACP 原生回放。若 ACP 只支持续聊，TailAgent 仅为当前连接列出且会话 ID、工作目录完全匹配的记录，从本机 v3/v4 压缩日志补充标题、时间和可见对话。预览成功后，发送时才恢复原会话。
- 压缩历史需要 Node.js 内置的 Zstandard 解压能力。预览最多保留最近 400 条消息和 80 万个 UTF-16 码元，不展示推理和工具原文。Node.js 20、日志过大或记录无法核实时，可能只能续聊。大文件列表中的标题可能在打开后更新。
- [Hermes](https://hermesagent.com/docs/developer-guide/acp-internals) 连接本机桌面网关时，可以加载更早的消息，展开连续工具调用的分类摘要。仅显示能确认的状态，不转发工具参数或输出。回退到 ACP 时，列表和回放范围以 ACP 为准。

执行中的会话排在最前，其次是当前连接内已确认的未读回复。回复出现在可见区域后清除标记。Web 只允许停止能核对到本次提交的任务，其他任务请在原平台停止。短暂断网后会重新读取状态，不会自动重发消息。

常规安装只需一个入口。已有 Windows 独立平台服务使用 10444 时，参见[双入口部署](docs/devices.md)。

## 图片和文档

直接打开目标电脑的网页，点 **＋** 或粘贴添加图片和文档。每条最多 6 个附件，单张图片最多 8 MiB，单个文档最多 16 MiB，合计最多 20 MiB。刷新页面或切换平台后需重新选择未发送的附件。

图片优先走平台原生接口。PDF、Word 等文档和缺少原生图片支持时的图片会保存在目标电脑的私有目录 `.local/uploads/`。平台会话会记录文件的绝对路径，代理能否读取取决于工具和权限。已提交或结果不确定的文件可能保留在磁盘上，重试前请先在原平台核对。

- 在 Codex Web 主控中，本机或同账号直连浏览器可以放大已核验的上传图片和助手回复图片。跨设备代理无法取图。
- 分享助手效果图时，将图片直接保存在执行主机的 `.local/previews/<会话 UUID>/` 下，用 Markdown 链接或图片语法引用绝对路径。路径含空格时用尖括号包住。支持 8 MiB 以内的 PNG、JPEG、GIF 和 WebP。Web 主控下其他本机文件链接仍可复制路径，预览功能不会自动导入。

## 设备切换（实验）

两台电脑都运行新版 TailAgent，使用同一 Tailscale 个人账号和无标签节点，允许双方通过私网 HTTPS 访问对方的 10443 端口。在 Windows 的 10443 页面打开「切换平台 → 设备管理」，选择 Mac 即可只读浏览。需要操作时，点「允许控制」并确认。如果 Codex 仍由桌面主控，还需单独点「接管 Mac」。授权绑定发起连接的浏览器，最长 12 小时。撤销授权会断开连接，已启动的任务继续执行。详见[设备连接、交接和撤销](docs/devices.md)。

## 系统更新与回退

**从 MobiDesk Relay 升级**时，请备份整个安装目录，尤其是 `.local/` 和 `.local/submissions/`。保留原来的计划任务名、LaunchAgent 标识、环境变量、`.mobidesk-revision` 和 `.mobidesk-releases/`。

旧版管理器禁止跟随 GitHub 重定向。请按[迁移指南](docs/updates.md)升级安装根目录的管理器，核对 `src/release-source.mjs` 中的固定仓库地址。仅修改 Git 的 `origin`、更新网页或工作进程，管理器仍会访问旧仓库。已注册 Windows 登录任务时，按指南从独立的新版可信副本运行 `scripts/migrate-tailagent-source.ps1`。macOS 或手动启动的管理器按指南在原目录更新地址。

按[更新指南](docs/updates.md)登记版本并启用独立管理器后，在目标电脑的直连页面打开「切换平台 → 系统更新」。管理器会在本机运行 GitHub 上 `keyboard3/tailagent` 的 `main` 分支代码。请确认信任仓库和提交者后再启用。依赖变化时需手动升级。完整重启会清空设备授权。Windows 会在核验主机、账号和 Desktop 状态后尝试恢复 Web 主控，发送前请核对。回退仅切换软件版本。

已注册 Windows 登录任务时，在安装根目录运行 `.\scripts\restart-windows-manager.ps1 -EnsureRunning` 检查或恢复服务。日常重启用 `.\scripts\restart-windows-manager.ps1`。若显示 `PENDING`，先核对状态，避免重复重启。详见 [Windows 管理器说明](WINDOWS.md#windows-管理器与系统更新)。

## 手机阅读

滚动时，顶部导航和底部输入框自动收起。轻点正文空白处即可唤回控件。左侧竖线标记回复，右侧竖线标记你发的消息。

| 常规模式 · 阅读区占 78.0% | 沉浸模式 · 阅读区占 100% |
| :---: | :---: |
| <img src="docs/assets/reading-normal.png" width="310" alt="常规模式下，顶部导航和底部输入框之间可看到轮渡故事的前两节"> | <img src="docs/assets/reading-immersive.png" width="310" alt="沉浸模式收起上下控件，同一屏还能读到第三节等船的人"> |

同一段模拟会话，同样的字号与起点。在 Windows Web 主控模式下，用 Edge 模拟 **390 × 820 CSS 像素**的触屏视口，阅读区从 640 增至 820 像素，**一屏多出 180 像素，约 28% 的阅读空间**。占比按可用阅读高度除以应用可视高度计算。系统栏、浏览器外框和软键盘不计入，段落留白计入阅读区。不同设备和页面状态下结果会变化。

<p align="center">
  <img src="docs/assets/threads.png" width="30%" alt="置顶与项目列表">
  <img src="docs/assets/conversation.png" width="30%" alt="会话阅读界面">
  <img src="docs/assets/demo.gif" width="30%" alt="打开会话，填写草稿，切换侧栏">
</p>

截图与动图均使用模拟会话，可能显示更名前的 MobiDesk Relay 标识。

## 电脑主控模式

桌面应用执行已入队的任务。入队回执只确认桌面收到了请求。提交结果不明时，先核对原会话再重试。Windows 的模型预约、任务中心及操作限制见 [Windows 指南](WINDOWS.md)。

## macOS 电脑主控模式的能力和限制

- 只处理当前账号可见的普通、未归档会话。通过本地服务读取已保存的内容并将消息入队。更新速度取决于桌面端写入进度，不保证逐字同步。
- 手机可查看最近保存的模型和思考强度。切换模型、审批、停止、原生答题及忙时追加请在桌面操作。
- 前台约每 8 秒检查最近更新的 24 个会话，最多回看每个会话 12 轮，提醒近一天的最新完成回复。首次打开建立基线，已读状态保存在当前浏览器，不写回桌面端。可按设备开启锁屏推送。
- 草稿保存在浏览器本地。发送的附件可能保留在 Mac 的 `.local/uploads/`，提交去重记录保存在 `.local/submissions/`。请保护这些目录。投递状态不明时先在桌面核对，避免重复提交。
- 每条最多 6 个附件，共 20 MiB。单张图片最多 8 MiB，普通文件最多 16 MiB。发送前请确认会话可访问这些文件。
- 静默自动化结果（`DONT_NOTIFY`）不显示在会话里，也不会触发未读或推送。`NOTIFY` 结果以卡片展示。若首屏没有可见消息，会向前再查最多六页，之后可手动继续加载。

## 可选的 macOS 登录自启

未启用管理器时，完成构建后停止手动启动的网页进程。将[示例文件](docs/local.mobidesk-relay.plist.example)复制为 `~/Library/LaunchAgents/local.mobidesk-relay.plist`。用 `node -p process.execPath` 和项目目录下的 `pwd` 获取两个绝对路径，替换模板内的占位符。移除旧版 Node 后需更新路径。

模板默认仅接受本机访问。需要手机访问时，先完成上面的 Tailscale 检查，再在 plist 中添加 `EnvironmentVariables` 字典，把手动启动时使用的 `MOBILE_TAILNET_HOST` 实际值填进去。plist 不会执行 shell 命令替换。

```sh
plutil -lint ~/Library/LaunchAgents/local.mobidesk-relay.plist
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/local.mobidesk-relay.plist
launchctl print "gui/$(id -u)/local.mobidesk-relay"
```

服务会在用户登录后启动，进程退出后自动重启。维护时用 `launchctl bootout "gui/$(id -u)/local.mobidesk-relay"` 停止服务。如果后续登录也不再需要自启，请将该文件移出 LaunchAgents 目录。

## macOS 主屏幕角标与系统通知

默认关闭。用 HTTPS 将网页安装到手机主屏幕，从图标启动，进入侧栏的「本地设置」，开启通知并允许系统权限。关闭开关可取消本设备的订阅。若已拒绝权限，请先检查系统通知设置。

- iOS 16.4 及以上可显示未读会话数，需在系统设置中允许角标。Android 通常显示通知圆点，具体取决于启动器。划掉系统通知可能清掉圆点，网页内仍保留未读。
- 有设备订阅时，Mac 约每 10 秒检查一次回复。即使网页已关闭，也可通过浏览器厂商的推送服务提醒。Mac 需保持运行并能联网，通知送达时间由系统决定。点击后仍需连接私网。
- 系统通知只显示「有新回复」。加密载荷包含会话及回复标识、完成时间和未读会话数，不含标题、正文和附件。推送服务可见投递地址与时间。部署者可用 `MOBILE_PUSH_SUBJECT` 指定有效的 HTTPS 或 mailto 联系地址，默认使用公开项目的 Issues 地址。
- Mac 在 `.local/push/` 保存签名密钥、订阅和各设备的回复状态，请勿公开。后台脚本不缓存会话，不提供离线阅读。

推送仍属实验功能。推送服务会收到 VAPID 联系地址。退订时若 Mac 不可达，本地订阅记录可能保留到过期或后续投递返回 404、410。此前在 Android Edge 上测试时注册未成功，应用内未读列表可独立使用。

## 本地验证

`npm test` 使用模拟数据。构建后安装 Google Chrome，可运行以下隔离测试。

```sh
npm run test:mobile
npm run test:replies
npm run test:push
npm run test:media
npm run test:upload
```

`npm run test:live` 会检查真实的本机连接。报告问题时请去掉真实会话内容、私网域名、账号信息及本机路径。
