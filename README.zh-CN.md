# TailAgent

**通过 Tailscale，在任何设备上访问和控制你的 AI 编程助手。**

在自己的 Mac 或 Windows 电脑上运行 TailAgent，用手机或电脑浏览器继续对话、追加指令、查看代码变更。助手在原电脑上运行，远程使用时请保持这台电脑在线。

[English](README.md) · [Windows](#windows) · [macOS](#macos) · [设备切换](docs/devices.md) · [系统更新与回退](docs/updates.md) · [界面预览](#手机阅读) · [迭代计划](#迭代计划) · [MIT 许可证](LICENSE)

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

启动后，在电脑上打开[连接手机](http://127.0.0.1:4327/#connect)，也可以从「切换平台 → 连接手机」进入。先按下方系统说明启用私网入口，再[扫码打开第一条会话](#扫码连接手机)。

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

在本机打开 [127.0.0.1:4327](http://127.0.0.1:4327/)。远程访问时，停止本机进程，运行 `npm.cmd start -- --tailscale`，在同一私网的浏览器打开 Serve 输出的 10443 端口 HTTPS 地址。进程退出时该路由也会关闭。Windows 使用商店版内置的 app-server。Windows 和 Mac 均可选择开启 Web Push。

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

### 扫码连接手机

1. 在运行 TailAgent 的电脑上打开[连接手机](http://127.0.0.1:4327/#connect)。检查只读取当前状态，不会创建或重置 Serve 路由。Windows 带 `--tailscale` 启动失败时，可先运行 `npm.cmd start`，用本机入口排查。
2. 确认手机用本人账号连接同一个 Tailscale 私网。电脑核验 10443 路由和 HTTPS 首页后会在本地生成二维码。扫码或复制地址，用手机浏览器打开并选择会话。列表为空时，先在桌面创建一条会话。
3. 二维码一分钟后隐藏，点击「重新检查」可再次显示。二维码仅包含私网首页地址，隐藏后地址仍有效。Codex 连接状态单独显示，每条会话的写入权限仍需核对。

未显示二维码时，按面板提示检查 MagicDNS、HTTPS 证书和 `tailscale serve status`。如果电脑通过而手机打不开，请确认手机已连接、访问策略允许该手机访问这台电脑的 TCP 10443，且电脑保持唤醒。不要跳过证书验证或启用 Funnel。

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

**[邀请 Mac 只读验证](docs/collaboration.md)**　在 Windows 私网页面授权并接管 Mac，回到 Windows Web 主控项目会话，点「Mac 验证模板」编辑 Safari 检查请求。主模型选择调用工具时，核对提交和任务后点「允许本次协作」。展开原会话的「Mac 协作」查看[模拟报告示例](docs/assets/mac-verification.png)。

## 本机平台切换（实验）

在侧栏点当前平台，查看本机检测到的助手。直连页面自动连接已检测到的助手并读取会话列表。切换视图时，原任务继续运行，Codex 主控设置独立保留。工具权限和费用由所选平台的本机配置决定。新会话使用独立工作目录。仅检测和连接不会发起新会话或发送消息。

点手机左下角的会话按钮，打开[「会话与进度」](docs/assets/inbox.png)。橙色角标统计等待你处理的会话数，同一会话有多个请求也只计一次。待答和待审批排在最前，接着是待验收、运行中、未读和最近会话，包含你正在看的会话。点一行可回到对应设备的原会话。草稿和阅读位置按平台和会话分别保存。

点「手机可处理」的待办会重新读取会话，定位到原问题或审批卡片。打开卡片不会提交答复。标有「需在电脑处理」或「仅查看」的请求请回到有权限的设备处理。协作审批如果限定发起浏览器，其他有控制权的浏览器只能拒绝。

如果原请求已失效，先点「核对请求」再处理新请求。回执不明时，只要同一请求仍在，此标签页就会禁用重复提交。「核对请求」只刷新状态，不会重发答复。请在原会话确认执行结果。

**[任务验收](docs/assets/review.png)**　在 Codex Web 主控中新建会话或发送新一轮消息时，可勾选「完成后验收」。本轮成功结束并产生可见的最终回复后，点「会话与进度」中的「待验收」查看结果。阅读、刷新或切换设备都不会代你确认。任务失败、中断或没有最终回复时，不能确认完成。

验收卡可跳到最后回复、展开 Codex 记录的代码变更，并显示最近 12 条可识别的测试、构建、类型检查和 Lint 结果。这里只覆盖本轮明确记录的命令及退出状态，未记录的改动或组合命令可能不显示。点「确认完成」保存验收决定。要继续修改，点「退回修改」填写意见，发送后新一轮会继续等待验收。意见与普通草稿分开保存，回执不明时先核对原会话。

验收只针对当前最新轮次。请在另起任务前完成验收，或通过「退回修改」继续跟进。验收记录由执行主机按账号、会话和轮次保存。仅有查看权限的设备不能操作，桌面主控和其他助手尚未接入。

列表只汇总当前可访问的会话。Codex Web 主控显示当前轮次的请求，桌面模式取决于桌面服务报告的状态。Hermes 桌面网关明确报告等待时，会提示在 Hermes 中确认。ACP 连接不推断待办。已授权设备离线或状态无法核实时，面板会提示。查看列表不会授予控制权或代你审批。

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

## Windows 与 Mac 的系统通知

通知默认关闭。通过 HTTPS 直连要接收提醒的电脑，把网页添加到手机主屏幕并从图标打开。桌面模式在侧栏「本地设置」中开启系统通知，Web 主控在侧栏「账号与用量」中开启待办通知。首次开启需允许系统权限。两种模式分别确认，切换账号或重启 Windows 服务后，若提示重新开启，请在对应模式下操作。关闭会取消此设备在该站点的订阅。

- iOS 16.4 及以上可显示未读会话数，需在系统设置中允许角标。Android 通常显示通知圆点，具体取决于启动器。划掉系统通知可能清掉圆点，网页内仍保留未读。
- 有订阅时，主机约每 10 秒检查一次。Web 主控按当前轮的请求编号去重。桌面模式保留新回复通知，并按会话和等待类型提醒。桌面只报告状态，持续待答或待审批各提醒一次，确认结束后再次等待会重新提醒。两次检查间出现又消失的请求可能漏报。
- 待办通知只显示待答或待审批，载荷只有类型和随机事件编号。点击后先核对账号与权限，列出本机仍可访问的 Codex 待办，不会自动答复或审批。新回复通知只显示「有新回复」，加密载荷含会话及回复标识、完成时间和未读会话数。两类通知都不发送标题、正文、命令或附件。
- 主机需运行并联网，点开通知需连回私网。推送服务可见投递地址、时间和 VAPID 联系地址，可用 `MOBILE_PUSH_SUBJECT` 指定 HTTPS 或 mailto 地址，默认使用项目 Issues 地址。签名密钥、订阅和去重记录保存在 `.local/push/`，请勿公开。Windows 用当前用户的 DPAPI 加密，Mac 限制本机文件权限。

推送仍属实验功能。主机离线时退订，记录可能保留到订阅过期或投递返回 404、410。此前 Android Edge 注册曾失败。无法开启或未收到通知时，可直接打开「会话与进度」查看待办。

## 迭代计划

**2026-12-28 更新 · Windows 已核验至 `0b64fe2`。Mac 已提供新版网页功能，待本机核对版本。手机扫码、锁屏通知和 Safari 实测待完成。** [English roadmap](README.md#roadmap)

目标是让你离开电脑后，能在手机上发现卡住的任务、处理请求、验收结果，回到电脑后继续用原来的助手和会话。

**真机验收进度**　Windows 的本机和私网入口均与独立构建一致，9 组浏览器回归通过。Mac 的通知脚本与该构建一致，入口 JS 和 CSS 有差异。请在各自电脑上运行 `node scripts/check-live-build.mjs dist`，将运行中的网页与预期构建比对。详见[验收记录与 Mac 本机核验步骤](docs/live-acceptance.md#安装进度)。

R1 验证记录见[请求状态测试](test/owner-inbox.test.mjs)、[跨设备授权测试](test/owner-devices.test.mjs)和[手机回归](test/device-roundtrip.mjs)。在 Edge 的 360 × 780 触屏视口中，模拟 Windows 和 Mac 同时等待、请求处理、离线与恢复均通过。[查看截图](docs/assets/inbox.png) · 真实双机联调待验证。

R2 的[手机操作测试](test/inbox-actions-smoke.mjs)覆盖答题、批准、拒绝、权限变化、请求替换和丢失回执后刷新页面。[双机模拟](test/device-roundtrip.mjs)验证了两台设备使用相同会话 ID 时仍能定位到各自的请求，并保留两边的草稿。

R3 覆盖[订阅与通知点击](test/inbox-push-smoke.mjs)、[去重与重试](test/push-inbox.test.mjs)和[锁屏文案](test/notification-worker.test.mjs)。真机验收时分别直连 Windows 和 Mac，锁屏后各触发一次提问和审批，等待至少两个轮询周期，确认每个请求只提醒一次且没有敏感内容。处理请求或撤销权限后再点旧通知，确认无法误操作。最后关闭推送，验证站内待办仍可用。

R4 的[服务端测试](test/owner-review.test.mjs)覆盖重启恢复、账号隔离、过期操作和回执丢失。[验证记录测试](test/review-evidence.test.mjs)检查可见性和结果判断。[手机回归](test/review-smoke.mjs)覆盖查看、刷新、确认、退回重做及草稿保留。[查看验收卡截图](docs/assets/review.png)。

R5 在 Windows 隔离目录用锁定依赖离线安装并构建，16 项专项测试通过。[环境检查](test/connect-environment.test.mjs)、[路由检查](test/connect-tailnet.test.mjs)、[HTTPS 探测](test/first-connection.test.mjs)和[二维码测试](test/connect-qr.test.mjs)覆盖只读状态、路由冲突与异常入口。[Edge 手机模拟](test/connect-smoke.mjs)通过本机回环服务模拟私网，验证离线恢复、二维码隐藏、证书失败和打开首条会话。[查看示例截图](docs/assets/connect.png)。真机验收需分别用 Windows 和 Mac 生成入口，在手机上扫码并核对会话。

| 迭代 | 进度 | 交付内容与验收标准 |
| --- | --- | --- |
| R1 · 统一待处理 | 模拟验收通过 | 在「会话与进度」中把待答、待审批排在运行中和未读之前。两台已授权电脑各有一个请求时，手机同屏显示设备、平台、项目和等待原因。已处理的请求在刷新后消失，离线或状态未知时给出提示。 |
| R2 · 直接处理请求 | 模拟验收通过 | 点待办直达原请求，标明「手机可处理」「需在电脑处理」或「仅查看」。分别验证答题、批准和拒绝。请求已失效、权限已撤销或回执不明时，禁止重复提交并给出核对入口。 |
| R3 · 主动通知 | 模拟通过，待锁屏实测 | 优先补齐 Windows 主机推送，扩展 Mac 现有的新回复通知。用手机锁屏实测待答和待审批提醒。同一请求去重，锁屏隐藏正文和命令，点开后重新核验权限。推送不可用时仍可查看站内待办。 |
| R4 · 任务验收 | Web 主控模拟通过 | 对需要验收的任务，助手结束后进入「待验收」。手机可查看最后回复、可用的代码变更和验证结果，确认完成或附意见退回原会话。仅阅读回复不会自动验收。 |
| R5 · 首次连接 | Windows 实机出码通过，待手机扫码 | 提供环境检查、私网入口二维码和连接诊断。在全新安装上验证从电脑启动到手机打开首条会话的流程。未连入私网或 HTTPS 配置异常时，指出具体修复步骤。 |
| R6 · 跨设备验证 | 双端模拟通过，待 Safari 实测 | Windows 主会话经用户确认后，请 Mac 对同一份代码做只读验证。以 Safari 兼容性问题实测，原会话应收到环境、提交、证据和未验证项。两端仓库或提交不一致、有未提交改动时不派发。 |

R6 的[双端回传测试](test/collaboration-roundtrip.test.mjs)在两个本地 HTTP 服务间完成授权、单次审批、只读创建和报告回传，模拟了 Git、Codex 和操作系统。[异常测试](test/collaboration.test.mjs)覆盖版本漂移、回执丢失、过期和非最终答复。[手机界面测试](test/collaboration-smoke.mjs)验证草稿、审批和纯文本报告。按[验收说明](docs/collaboration.md#验收)继续真实双机测试。

后续候选包括 Claude Code 接入、浏览器和应用窗口预览，以及单独授权的远程操作。

**进度维护**　迭代开始、受阻或通过验收时，在同一次变更中更新两份 README 的日期、状态和下一步。受阻时写明原因，通过验收后附测试记录或版本链接。迭代编号表示交付顺序，发布日期另行确定。

## 本地验证

`npm test` 使用模拟数据。构建后安装 Google Chrome，可运行以下隔离测试。

```sh
npm run test:mobile
npm run test:replies
npm run test:push
npm run test:media
npm run test:upload
```

Windows 使用 `npm.cmd run doctor` 检查桌面连接。macOS 使用 `npm run test:live` 检查本机桌面和守护进程。报告问题时请去掉真实会话内容、私网域名、账号信息及本机路径。
