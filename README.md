# TailAgent — Codex Web UI 与手机客户端

**支持 OpenAI Codex、Hermes Agent、DeepSeek Harness 和 Antigravity 的自托管 Web 与移动客户端。**

TailAgent 在你的 Windows 电脑或 Mac 上运行。通过 Tailscale 私网，用手机浏览器、主屏幕网页应用或自行构建的 iOS、Android 客户端连接。助手和项目留在原电脑上，远程使用时请保持电脑联网并避免休眠。

[English](README.en.md) · [快速开始](#快速开始) · [支持的助手](#支持的助手) · [使用指南](docs/guide.zh-CN.md) · [MIT 许可证](LICENSE)

## 效果展示

| 找到待答会话 | 选择搜索范围 | 核对搜索结果 |
| :---: | :---: | :---: |
| <img src="docs/assets/shared-list.png" width="280" alt="手机上的 Codex 共享会话列表"> | <img src="docs/assets/shared-question.png" width="280" alt="在原会话中回答 Codex 的问题"> | <img src="docs/assets/shared-result.png" width="280" alt="阅读 Codex 的任务结果"> |

*截图使用当前 Codex 共享工作区和模拟数据。TailAgent 是面向个人的非官方测试版，界面为简体中文，与 OpenAI 没有隶属关系。*

## 核心能力

- **跟进多个项目。** 置顶常用会话，从「会话与进度」定位待答、待审批和未读回复。宽屏网页的「快速切换会话」按钮位于输入工具栏的模型选择器左侧。没有输入工具栏时，从侧栏进入。切换助手时，原任务继续运行。
- **接着在手机上处理。** 在 Codex 共享会话里回答问题、审批受支持的请求或追加指令。任务中断后，若出现「恢复执行」，可从原会话继续。
- **核对结果。** 阅读回复、查看执行过程和代码改动。用可移动、可缩放的网页浮窗对照支持嵌入的链接和会话内容。
- **查看上下文用量。** 助手提供用量和容量时，可查看当前会话占用的比例。

## 跨端使用推荐

电脑上启动任务，出门后用手机回答问题。Windows 或 Mac 保持联网、唤醒并运行 Tailscale。手机和其他电脑加入同一私网后，在 Wi-Fi 和蜂窝网络之间切换时，仍用「连接手机」里的同一个 HTTPS 地址。常用手机可以把网页添加到主屏幕。

**Android 上还需要日常代理？** 推荐用内置 Tailscale 的 FlClash，把目标电脑的连接交给 Tailscale 出站，其他流量沿用原有规则。iPhone 和 iPad 可用官方 Tailscale。详见[跨端网络配置与分流示例](docs/network.zh-CN.md)。

## 快速开始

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

## 支持的助手

| 助手与模式 | 会话能力 | 待答与审批 |
| --- | --- | --- |
| Codex Web UI 与手机 App · 共享工作区 | 新建、续聊、追加指令、打断、查看执行过程 | 在手机处理受支持的问题和审批 |
| Hermes Agent Web UI（实验） | 桌面网关支持续聊、加载历史和查看工具摘要，可回退到 ACP | 网关报告等待时，提示到 Hermes 处理 |
| DeepSeek Harness Web UI（实验） | 按项目浏览，通过 ACP 续聊，历史预览取决于本机日志和运行环境 | 不从 ACP 推断待办 |
| Antigravity 桌面（macOS，实验） | 通过本机 Sidecar 在原会话续聊，订阅实时答复和可用的工具状态。 | 审批和停止在桌面处理。发送结果不明时，先在桌面核对，避免重复发送。 |
| Antigravity CLI（实验） | 安装并登录 `agy`，通过 ACP 新建、回放和续聊。用 `/resume` → Other 导入桌面会话后刷新，回复只保存在 CLI 副本中。 | 仅直连主站支持单次工具审批 |

直连时可在「账号与用量」查看 CLI 账号额度和重置时间，桌面应用可能使用其他账号。CLI 会话按 ACP 事件显示流式回复、模型、思考强度和可用的上下文用量。打开桌面原会话时，若最近一次实际生成的模型 ID 能在 CLI 候选中精确匹配，界面会自动选中该模型和思考强度，发送时明确指定。也可手动改选。无法匹配时使用「桌面默认」。若桌面报告的实际模型与本次请求不同，界面会提示。工具运行中可能先显示「调用工具」，确认类型后更新名称。「实时」表示已订阅桌面事件，上下文圆环显示应用估算值。订阅中断时自动重连，「索引」表示暂时显示搜索历史，回复可能延迟。此时可编辑草稿，发送暂停。恢复实时连接并确认空闲后，可核对会话并手动发送。重连不会重发消息。

在 Mac 上先启动 Antigravity App，再运行一次 `/usr/bin/python3 -IB scripts/install-agy-sidecar.py`。脚本直接更新配置启用桥接，跳过应用内审阅框，不预授工具权限。当前系统用户和获授权的直连主控端可读取已索引的对话并以用户身份续聊。搜索索引可能延迟或缺少内容。可在 Automations → TailAgent 桌面会话中停用。

工具权限和费用沿用各助手的本机配置。[平台切换与限制](docs/guide.zh-CN.md#本机平台切换实验)

## 进阶文档

- [手机阅读与复制](docs/guide.zh-CN.md#手机阅读) · [图片和文档](docs/guide.zh-CN.md#图片和文档) · [项目与代码预览](docs/guide.zh-CN.md#项目和代码预览)
- [设备切换](docs/devices.md)。同一 Tailscale 个人账号的共享设备自动互通，可直接读写 Codex 会话。
- [邀请 Mac 验证](docs/collaboration.md)（旧版 Web 主控实验）。在 Windows 项目会话中逐次批准 Mac 只读检查，两端需为同一仓库、同一提交且工作区干净。
- [系统更新与回退](docs/guide.zh-CN.md#系统更新与回退) · [Windows 登录任务](WINDOWS.md#windows-管理器与系统更新) · [macOS 登录自启](docs/guide.zh-CN.md#macos-共享启动与手机访问)
- [移动客户端与网页应用](docs/guide.zh-CN.md#移动客户端) · [系统通知](docs/guide.zh-CN.md#windows-与-mac-的系统通知)
- [测试与历史验收](docs/verification.zh-CN.md) · [真机验收记录](docs/live-acceptance.md)
