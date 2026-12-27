# MobiDesk Relay

[系统更新与故障回退](docs/updates.md) · 在本机平台菜单选择「系统更新」。需先启用独立管理器。

[English](README.md) · [Windows 安装](WINDOWS.md) · [macOS 安装](#在-mac-上试用) · [演示](docs/assets/demo.gif) · [MIT 许可证](LICENSE)

**滚动时，整屏留给正文。轻点正文，继续对话。**

用手机接着读电脑上的 Codex 会话。读长回答、小说或代码时，顶部导航和底部输入框会自动收起。想追问时，在正文空白处轻点一下就能唤回控件，无需滚回末尾。对话中，左侧竖线标记回复，右侧竖线标记你发的消息。会话名保留在侧栏。

| 常规模式 · 阅读区占 78.0% | 沉浸模式 · 阅读区占 100% |
| :---: | :---: |
| <img src="docs/assets/reading-normal.png" width="310" alt="常规模式下，顶部导航和底部输入框之间可看到轮渡故事的前两节"> | <img src="docs/assets/reading-immersive.png" width="310" alt="沉浸模式收起上下控件，同一屏还能读到第三节等船的人"> |

同一段模拟会话，同样的字号与起点。在 Windows 手机独占模式下，用 Edge 模拟 **390 × 820 CSS 像素**的触屏视口，阅读区从 640 增至 820 像素，**一屏多出 180 像素，约 28% 的阅读空间**。占比按可用阅读高度除以应用可视高度计算。系统栏、浏览器外框和软键盘不计入，段落留白计入阅读区。不同设备和页面状态下结果会变化。

## 在手机上继续工作

- 按项目浏览会话和置顶内容，阅读 Markdown、Mermaid 图表和图片。可将网页添加到主屏幕。
- Web 接管期间，侧栏依次显示处理中（转圈）、未读回复（圆点）和手动置顶。新回复出现在屏幕上后，会话恢复原有排序。同一台 Relay 的直连浏览器共享已读状态，交还或重启后清空。
- 在支持的 Windows 环境中，从侧栏接管电脑，新建会话、选择模型、追加指令、打断任务，结束后交还电脑。具体条件见 [Windows 指南](WINDOWS.md)。
- 本机浏览器和经验证的同一 Tailscale 账号点一次「接管电脑」即可开始交接。任务结束后自动退出桌面 Codex，各浏览器可同时读写 Web 工作区。其他本机用户也可能访问，请只在可信的个人电脑上使用。跨设备控制需在主端确认。
- 新建、发送和追加支持图片与文件。点选建议立即发送，包括提交、推送和部署。多题问答选完最后一题后一起发送，有自填内容时点「提交回答」。这些操作会保留草稿。工具审批单独处理。

## 切换到本机其他平台（实验）

手机左下角的会话按钮显示最多四条候选，右侧标出平台。它优先列出当前标签页最近 30 分钟打开过的会话，排除正在阅读的会话，余位用当前平台的常用或近期会话补齐。选择记录时会回到对应平台核对会话，草稿独立保存。

**Windows 主端与 Mac 副端（实验功能）**。两台电脑都运行新版 Relay 后，在 Windows 的 10443 私网网页打开「切换平台 → 设备管理」，点击同账号的在线 Mac 即可只读浏览。需要操作时，在同一页面点「允许控制」并确认。详见[设备连接、交接和撤销](docs/devices.md)。

### 项目和代码预览

Web 主控时，打开 **新建会话 → 选择项目**，可以使用最近项目、添加电脑上已有的文件夹、创建空文件夹，或开启不关联项目的临时会话。添加和创建会在 Codex 内注册项目，保留输入草稿，直到点击发送。临时会话使用账号专属的工作目录，聊天记录仍然保留。

默认可选目录包括已存在的 `~/Developer`、`~/dev`，以及安装目录的上一级（仅当名称为 dev、Developer 或 projects 时）。可用 `MOBIDESK_PROJECT_ROOTS` 指定更小的范围。多个绝对路径在 Windows 用分号分隔，在 macOS 用冒号分隔。不要添加含有私密资料的目录。这个范围控制新增项目，已有会话仍可使用原工作目录。

在当前账号的 Codex 会话里，点开 **代码变更** 可按编辑记录查看已完成的文件修改。预览来自 Codex 保存的文件变更，按次展示，不包含终端命令直接写盘的改动。超长内容显示截断标记。仅热更新前端时，添加项目和代码预览需要等执行端同步升级。

### 本机平台

打开侧栏，点当前平台即可查看本机检测到的 **Codex、Hermes、DeepSeek Harness**。在列表里选择平台后才启动相应的本地服务。切换视图会保留原任务，电脑主控和 Web 主控仍是 Codex 自己的设置。请只在受信任的个人设备上使用。

- 每个平台分别恢复上次的会话、草稿和阅读位置。可新建会话、发送文字、查看回复和工具计数、请求停止。若工具要求授权，当前版本取消该请求并显示提示。
- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/acp-app/README.md) 按项目分组，每组默认显示 6 条，可展开更多。优先用 ACP 原生回放。若 ACP 只支持续聊，Relay 仅为当前连接列出且会话 ID、工作目录完全匹配的记录，从本机 v3/v4 压缩日志补充标题、时间和可见对话。预览成功后，发送时才恢复原会话。
- 压缩历史需要 Node.js 内置的 Zstandard 解压能力。预览最多保留最近 400 条消息和 80 万个 UTF-16 码元，不展示推理和工具原文。Node.js 20、日志过大或记录无法核实时，可能只能续聊。大文件列表中的标题可能在打开后更新。
- [Hermes](https://hermesagent.com/docs/developer-guide/acp-internals) 连接本机桌面网关时，可以加载更早的消息，展开连续工具调用的分类摘要。仅显示能确认的状态，不转发工具参数或输出。回退到 ACP 时，列表和回放范围以 ACP 为准。
- 原会话沿用原工作目录，新会话使用独立工作区。断开连接前先等任务结束。工具执行与费用由所选平台的本机配置决定。仅检测程序不会发起模型请求。请同步更新所用网页及其执行端。

这是个人自托管的非官方项目，与 OpenAI 没有隶属关系。电脑需要保持在线。

> **仅供个人可信设备使用。** 应用没有登录。能访问服务的本机进程和私网设备可能读取会话、查看图片、上传文件、变更置顶并向本机 Codex 提交任务。请勿开放到公网、普通局域网或多人共享的网络。私网接入前先限制可访问的用户和设备。

<p align="center">
  <img src="docs/assets/threads.png" width="30%" alt="置顶与项目列表">
  <img src="docs/assets/conversation.png" width="30%" alt="会话阅读界面">
  <img src="docs/assets/demo.gif" width="30%" alt="打开会话，填写草稿，切换侧栏">
</p>

截图与动图均使用模拟会话。

## 在 Mac 上试用

需要 macOS、Node.js 20.19+ 和 npm。当前实现依赖安装在 `/Applications/ChatGPT.app` 的桌面应用及其本地 Codex 服务。其他安装路径、独立应用或不同版本的兼容性尚未验证。

按日常方式启动桌面应用，在项目根目录运行以下命令。

```sh
npm ci --ignore-scripts
npm run doctor
npm run build
npm start
```

打开 [本机页面](http://127.0.0.1:4327/)。诊断工具检查服务连接和桌面运行模式。只有独立模式下才会继续逐会话核对写入条件。如果显示只读，请保留原有启动方式和写锁，在桌面端处理进行中的任务。停止网页服务不能撤回已入队消息。

## 可选的手机私网访问

Mac 和手机需要连接同一个可信的 Tailscale 网络。Mac 需要可用的 Tailscale CLI、jq、HTTPS 和配置 Serve 的权限。先核对[私网访问策略](https://tailscale.com/docs/features/tailscale-serve)，确保只有预期设备可以访问该 Mac 的 TCP 10443。用 `tailscale serve status` 确认端口未被其他服务占用。

停止前面的网页进程，用下面的命令启动。应用仍只监听本机回环地址，环境变量用于校验私网请求的主机名。

```sh
MOBILE_TAILNET_HOST="$(tailscale status --json | jq -r '.Self.DNSName | rtrimstr(".")'):10443" npm start
```

首次配置时另开终端运行以下命令，已有相同路由时只需核对状态。

```sh
tailscale serve --bg --https=10443 http://127.0.0.1:4327
tailscale serve status
```

在手机打开状态输出中端口为 10443 的 HTTPS 地址。Android Chrome 可从菜单安装，iPhone Safari 可从分享菜单添加到主屏幕。用 `tailscale serve --https=10443 off` 关闭该入口。网页进程需单独停止。

## macOS 电脑主控模式的能力和限制

- 只处理当前账号可见的普通、未归档会话。通过本地服务读取已保存的内容并将消息入队。更新速度取决于桌面端写入进度，不保证逐字同步。
- 手机可查看最近保存的模型和思考强度。切换模型、审批、停止、原生答题及忙时追加请在桌面操作。
- 前台约每 8 秒检查最近更新的 24 个会话，最多回看每个会话 12 轮，提醒近一天的最新完成回复。首次打开建立基线，已读状态保存在当前浏览器，不写回桌面端。可按设备开启锁屏推送。
- 草稿保存在浏览器本地。发送的附件可能保留在 Mac 的 `.local/uploads/`，提交去重记录保存在 `.local/submissions/`。请保护这些目录。投递状态不明时先在桌面核对，避免重复提交。
- 每条最多 6 个附件，共 20 MiB。单张图片最多 8 MiB，普通文件最多 16 MiB。发送前请确认会话可访问这些文件。
- 静默自动化结果（`DONT_NOTIFY`）不显示在会话里，也不会触发未读或推送。`NOTIFY` 结果以卡片展示。若首屏没有可见消息，会向前再查最多六页，之后可手动继续加载。

## 可选的 macOS 登录自启

完成构建，停止手动启动的网页进程。将[示例文件](docs/local.mobidesk-relay.plist.example)复制为 `~/Library/LaunchAgents/local.mobidesk-relay.plist`。用 `node -p process.execPath` 和项目目录下的 `pwd` 获取两个绝对路径，替换模板内的占位符。移除旧版 Node 后需更新路径。

模板默认仅接受本机访问。需要手机访问时，先完成上面的 Tailscale 检查，再在 plist 中添加 `EnvironmentVariables` 字典，把手动启动时使用的 `MOBILE_TAILNET_HOST` 实际值填进去。plist 不会执行 shell 命令替换。

```sh
plutil -lint ~/Library/LaunchAgents/local.mobidesk-relay.plist
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/local.mobidesk-relay.plist
launchctl print "gui/$(id -u)/local.mobidesk-relay"
```

服务会在用户登录后启动，进程退出后自动重启。维护时用 `launchctl bootout "gui/$(id -u)/local.mobidesk-relay"` 停止服务。如果后续登录也不再需要自启，请将该文件移出 LaunchAgents 目录。

## 主屏幕角标与系统通知

默认关闭。用 HTTPS 将网页安装到手机主屏幕，从图标启动，进入侧栏的「本地设置」，开启通知并允许系统权限。关闭开关可取消本设备的订阅。若已拒绝权限，请先检查系统通知设置。

- iOS 16.4 及以上可显示未读会话数，需在系统设置中允许角标。Android 通常显示通知圆点，具体取决于启动器。划掉系统通知可能清掉圆点，网页内仍保留未读。
- 有设备订阅时，Mac 约每 10 秒检查一次回复。即使网页已关闭，也可通过浏览器厂商的推送服务提醒。Mac 需保持运行并能联网，通知送达时间由系统决定。点击后仍需连接私网。
- 系统通知只显示「有新回复」。加密载荷包含会话及回复标识、完成时间和未读会话数，不含标题、正文和附件。推送服务可见投递地址与时间。部署者可用 `MOBILE_PUSH_SUBJECT` 指定有效的 HTTPS 或 mailto 联系地址，默认使用公开项目的 Issues 地址。
- Mac 在 `.local/push/` 保存签名密钥、订阅和各设备的回复状态，请勿公开。后台脚本不缓存会话，不提供离线阅读。

推送仍属实验功能。推送服务会收到 VAPID 联系地址。退订时若 Mac 不可达，本地订阅记录可能保留到过期或后续投递返回 404、410。测试手机上的 Android Edge 注册未成功，应用内未读列表可独立使用。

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
