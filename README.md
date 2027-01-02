# TailAgent · 跨设备的个人 AI 工作台

在电脑上让 Codex 修改项目，出门后用手机查看进度、回答问题、审批操作。需要另一个助手接手时，把选中的内容交给 Hermes。要亲自检查桌面效果，打开远程工作区。

TailAgent 是自托管的 Codex Web UI 和移动客户端，也支持 Hermes Agent、DeepSeek Harness 和 Antigravity。助手与项目留在 Windows 电脑或 Mac 上，手机通过 Tailscale 私网连接。**只用 Codex 时，装好主站就能开始，Hermes 和远程桌面均为可选。**

[English](README.en.md) · [快速开始](#快速开始) · [支持的助手](#支持的助手) · [远程桌面](#远程桌面实验) · [使用指南](docs/guide.zh-CN.md)

## 手机上能做什么

| 查看本机助手与连接状态 | 核对交给 Hermes 的内容 | 选择 Windows 横屏模式 |
| :---: | :---: | :---: |
| <img src="docs/assets/agent-management.png" width="280" alt="查看本机助手与连接状态"> | <img src="docs/assets/hermes-handoff.png" width="280" alt="核对交给 Hermes 的内容"> | <img src="docs/assets/windows-workspace.png" width="280" alt="选择 Windows 横屏模式"> |

*截图来自实际网页界面，使用演示会话和模拟设备。第三张展示远控入口。TailAgent 是非官方个人测试版，界面为简体中文，与 OpenAI 无隶属关系。*

- **接着做电脑上的任务。** 在「会话与进度」找到待答、待审批、运行中和未读会话。打开原会话补充指令，查看工具执行过程、附件和代码改动。[手机处理待办](docs/guide.zh-CN.md#处理待办)
- **管理多台电脑。** 在兼容的同账号设备间切换，查看项目和 Codex 会话。附件从目标电脑的直连入口上传。跨设备访问仍受设备权限限制。[设备切换（实验）](docs/guide.zh-CN.md#设备切换实验)
- **把一段工作交给 Hermes。** 主站直连同一台电脑的 Codex 和 Hermes 桌面网关时，可选中文字、核对目标配置并编辑任务。确认后只发送预览中的文字。可从原消息查看受理记录、进入目标会话跟进，再返回来源。切换助手不会自动转发对话。[交接与子任务（实验）](docs/guide.zh-CN.md#本机平台切换实验)
- **及时收到提醒。** 按设备和浏览器支持情况启用通知，回来处理提问和审批，或检查任务结果。[通知设置](docs/guide.zh-CN.md#windows-与-mac-的系统通知)

<details>
<summary>查看 Codex 共享会话示例</summary>

| 找到待答会话 | 在原会话回答问题 | 查看任务结果 |
| :---: | :---: | :---: |
| <img src="docs/assets/shared-list.png" width="260" alt="共享会话列表"> | <img src="docs/assets/shared-question.png" width="260" alt="回答 Codex 提问"> | <img src="docs/assets/shared-result.png" width="260" alt="查看 Codex 回复"> |

</details>

## 跨端使用推荐

电脑上启动任务，出门后用手机回答问题。Windows 或 Mac 保持联网、唤醒并运行 Tailscale。手机和其他电脑加入同一私网后，在 Wi-Fi 和蜂窝网络之间切换时，仍用「连接手机」里的同一个 HTTPS 地址。常用手机可以把网页添加到主屏幕。

**Android 上还需要日常代理？** 推荐用内置 Tailscale 的 FlClash，把目标电脑的连接交给 Tailscale 出站，其他流量沿用原有规则。iPhone 和 iPad 可用官方 Tailscale。详见[跨端网络配置与分流示例](docs/network.zh-CN.md)。

## 快速开始

可以把下面这段话发给运行在目标电脑上的编程助手，也可以按下方步骤手动安装。

> 请按 https://github.com/keyboard3/tailagent 的 README 在这台电脑上安装 TailAgent。先检查已有服务和 Tailscale 路由，保留已有配置。按当前系统建立 Codex 共享连接，验证本机网页和手机私网入口。需要登录、授权或重启桌面应用时先提醒我。

> [!WARNING]
> **应用没有登录。** 能访问服务的人，包括其他本机用户，可能读取会话、查看图片、上传文件、修改置顶并向助手发送指令。请只在可信的个人电脑上使用。远程访问前先将 Tailscale 权限限制在自己的设备上，切勿开放到公网或共享局域网，也不要启用 Funnel。

首次安装请在运行助手的电脑上执行以下命令。

```sh
git clone https://github.com/keyboard3/tailagent.git
cd tailagent
```

**要用手机访问**，请让两台设备用同一账号加入个人 Tailscale 私网，启用 MagicDNS 和 HTTPS，限制只有自己的设备能访问电脑的 TCP 10443。用 `tailscale serve status` 检查已有路由。若端口被其他服务占用，请保留原配置并暂停远程设置。

**只在本机试用**，可以跳过 Tailscale 配置，按下方对应系统的说明启动，打开 [127.0.0.1:4327](http://127.0.0.1:4327/)。服务只监听本机回环地址。

### Windows

打开并登录 Microsoft Store 版 Codex。在同一用户的交互式桌面上使用 PowerShell，使用 NTFS 上的默认 Codex 数据目录。Node.js 需内置 SQLite 和 Zstandard，建议使用已测试的 22.22.0 版。[Windows 环境要求](WINDOWS.md)

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run doctor
```

已有[交互式登录任务](WINDOWS.md#windows-管理器与系统更新)时，沿用该任务启动。手动首次启动时，在同一用户的交互式桌面运行 `node src/main.mjs --windows-shared-login`。需要手机访问且 10443 空闲时，在命令末尾加 `--tailscale`。私网入口随手动进程退出而关闭。

**若桌面 Codex 已独立运行，启动程序会等待任务空闲，正常退出并重新打开应用以建立共享连接。** 请先保存其他窗口的工作。连接就绪后可[扫码连接手机](#扫码连接手机)。

### macOS

需要 Node.js 22.22+ 和 npm。正常打开 `/Applications/ChatGPT.app`，使用当前用户的本地 Codex 服务。其他安装位置和独立应用尚未验证。

```sh
npm ci --ignore-scripts
npm run build
npm run doctor
```

**首次建立 Codex 共享连接**，请按[Mac 共享启动与手机访问](docs/guide.zh-CN.md#macos-共享启动与手机访问)配置。启动器可能退出并重新打开整个 ChatGPT.app，请先保存其他窗口的工作。已有共享连接且仅本机试用时，运行 `npm start`。手机访问需另配 HTTPS 主机名和 Tailscale Serve，关闭网页进程后路由仍会保留。

### 扫码连接手机

1. 在电脑上打开[连接手机](http://127.0.0.1:4327/#connect)，或选择「切换平台 → 连接手机」。面板只检查现有配置，不会改动路由。
2. 电脑核验私网入口和 HTTPS 首页后，手机接入同一私网，在浏览器打开地址或用[移动客户端](mobile/README.zh-CN.md)内的扫码功能连接，然后选择会话。列表为空时，先在桌面创建一条会话。
3. 二维码只含私网首页地址，一分钟后隐藏，地址仍然有效。点「重新检查」可再次显示。扫码不会授予写入权限。[连接排查](docs/guide.zh-CN.md#连接排查)

## 远程桌面（实验）

手机直连目标电脑后，打开会话顶栏的「远程工作区」。TailRemote 是独立安装的可选组件。请将其 TCP 7443 访问权限也限制在自己的设备上。TailAgent 的设备停用设置只约束工作台入口。

| 电脑 | 支持范围 |
| --- | --- |
| Windows 10/11 x64 | 定制查看器支持横屏旋转。选「自适应横屏」后，单个触屏观看会话可临时切换实体主屏分辨率。仅使用系统支持的模式，可能保留黑边。最后一个连接结束后，主机会尝试恢复。 |
| macOS | 独立的 Landscape 开发版支持横屏接管和虚拟屏。需要录屏、辅助功能等权限。镜像和窗口调整会影响本机桌面。 |

Windows 新机装好主站后，可将下面这段话交给本机助手。

> 请按 https://github.com/keyboard3/tailremote/tree/landscape 的 SKILL.md 安装 Windows 自适应横屏，检查已有版本，在同一桌面用户的管理员终端运行 `node windows/install-landscape.mjs`，核对查看器和 TailAgent 入口。遇到版本冲突时保留现有安装。

脚本面向 TailRemote 2.6.1。手机端还需实测触控、显示比例和断开恢复。[Windows 与 Mac 安装及验收](docs/guide.zh-CN.md#可选的-tailremote-桌面访问) · [独立 fork 与 AGPL-3.0 许可证](https://github.com/keyboard3/tailremote/blob/landscape/LICENSE)

## 支持的助手

| 助手与模式 | 会话能力 | 待答与审批 |
| --- | --- | --- |
| Codex 共享工作区 | 新建、续聊、追加指令、打断、查看执行过程 | 手机处理受支持的问题和审批，包括部分 MCP 单次审批 |
| Hermes Agent（实验） | 桌面网关支持历史、工具摘要、子任务和交接。可回退到 ACP，能力取决于连接方式 | 直连网关可回答普通单题，符合条件时能补充指令。多选、批量问题和工具审批在 Hermes 处理 |
| DeepSeek Harness（实验） | 按项目浏览，通过 ACP 续聊。历史预览依赖本机日志和运行环境 | 不从 ACP 推断待办 |
| Antigravity 桌面（macOS，实验） | 通过本机 Sidecar 在原会话续聊，查看实时回复、可用工具状态和模型预选 | 审批和停止在桌面处理。发送结果不明时先核对原会话 |
| Antigravity CLI（实验） | 登录 `agy` 后通过 ACP 新建、回放和续聊。用 `/resume` → Other 导入桌面会话后，回复留在 CLI 副本中 | 仅直连主站支持单次工具审批 |

<details>
<summary>Antigravity 安装、模型选择和断线处理</summary>

直连时可在「账号与用量」查看 CLI 账号额度和重置时间，桌面应用可能使用其他账号。CLI 会话按 ACP 事件显示流式回复、模型、思考强度和可用的上下文用量。打开桌面原会话时，若最近一次实际生成的模型 ID 能在 CLI 候选中精确匹配，界面会自动选中该模型和思考强度，发送时明确指定。也可手动改选。无法匹配时使用「桌面默认」。若桌面报告的实际模型与本次请求不同，界面会提示。工具运行中可能先显示「调用工具」，确认类型后更新名称。「实时」表示已订阅桌面事件，上下文圆环显示应用估算值。订阅中断时自动重连，「索引」表示暂时显示搜索历史，回复可能延迟。此时可编辑草稿，发送暂停。恢复实时连接并确认空闲后，可核对会话并手动发送。重连不会重发消息。

在 Mac 上先启动 Antigravity App，再运行一次 `/usr/bin/python3 -IB scripts/install-agy-sidecar.py`。脚本直接更新配置启用桥接，跳过应用内审阅框，不预授工具权限。当前系统用户和获授权的直连主控端可读取已索引的对话并以用户身份续聊。搜索索引可能延迟或缺少内容。可在 Automations → TailAgent 桌面会话中停用。

</details>

工具权限和费用沿用各助手的本机配置。[平台切换与限制](docs/guide.zh-CN.md#本机平台切换实验) · [TailAgent MIT 许可证](LICENSE)

## 进阶文档

- [手机阅读与复制](docs/guide.zh-CN.md#手机阅读) · [图片和文档](docs/guide.zh-CN.md#图片和文档) · [项目与代码预览](docs/guide.zh-CN.md#项目和代码预览)
- [设备切换](docs/devices.md)。核对同一 Tailscale 账号下哪些设备可以读写 Codex 会话。
- [邀请 Mac 验证](docs/collaboration.md)（旧版 Web 主控实验）。在 Windows 项目会话中逐次批准 Mac 只读检查，两端需为同一仓库、同一提交且工作区干净。
- [系统更新与回退](docs/guide.zh-CN.md#系统更新与回退) · [Windows 登录任务](WINDOWS.md#windows-管理器与系统更新) · [macOS 登录自启](docs/guide.zh-CN.md#macos-共享启动与手机访问)
- [移动客户端与网页应用](docs/guide.zh-CN.md#移动客户端) · [系统通知](docs/guide.zh-CN.md#windows-与-mac-的系统通知)
- [测试与历史验收](docs/verification.zh-CN.md) · [真机验收记录](docs/live-acceptance.md)
