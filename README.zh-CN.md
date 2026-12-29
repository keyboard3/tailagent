# TailAgent

**让 AI 在电脑上继续工作，在手机上掌握进度。**

出门前把任务交给 Codex。路上打开手机，看看哪个项目在等你回答，处理审批，检查代码变更和测试结果。需要再改一轮？把意见发回原会话。回到电脑后，接着做。

TailAgent 运行在你自己的 Windows 电脑或 Mac 上。可用手机浏览器、主屏幕网页应用或自行构建的 iOS 和 Android App 通过 Tailscale 私网访问。助手和项目都留在原电脑上。远程使用时，请保持电脑联网并避免休眠。

[English](README.md) · [快速开始](#快速开始) · [移动客户端](#移动客户端) · [支持的助手](#支持的助手) · [使用指南](docs/guide.zh-CN.md) · [迭代计划](#迭代计划) · [MIT 许可证](LICENSE)

| 找到等你处理的任务 | 回到原会话回答问题 | 检查改动，确认或退回 |
| :---: | :---: | :---: |
| <img src="docs/assets/phone-inbox.png" width="280" alt="会话与进度中，食谱搜索等待回答，安装依赖等待审批，深色模式等待验收"> | <img src="docs/assets/phone-question.png" width="280" alt="Codex 询问搜索番茄时是否包含食材匹配，并提供两种选择"> | <img src="docs/assets/phone-review.png" width="280" alt="查看食谱搜索的两个文件变更、测试和构建结果，选择退回修改或确认完成"> |

*图为旧版 Web 主控下的模拟会话。TailAgent 是面向个人的非官方测试版，界面为简体中文，与 OpenAI 没有隶属关系。*

## 在手机上跟进任务

1. **打开会话。** Windows 和 Mac 的桌面应用与 Relay 连接到同一个 App Server 后，可直接打开或新建[共享会话](docs/guide.zh-CN.md#codex-共享工作区)。
2. **处理待办。** 点左下角的「会话与进度」，先看已授权设备上的待答和待审批。点「手机可处理」回到原请求，打开卡片不会自动提交。也可以开启[系统通知](docs/guide.zh-CN.md#windows-与-mac-的系统通知)。
3. **查看结果。** 从「未读回复」打开会话，查看最终回复。需要了解细节时，点「更多操作 → 查看执行过程」。在原会话发送修改意见即可继续。
4. **回到电脑。** 在桌面打开同一会话继续工作。共享工作区无需接管、交还或单独验收。

## 快速开始

> [!WARNING]
> **应用没有登录。** 能访问服务的人，包括其他本机用户，可能读取会话、查看图片、上传文件、修改置顶并向助手发送指令。请只在可信的个人电脑上使用。远程访问前先将 Tailscale 权限限制在自己的设备上，切勿开放到公网或共享局域网，也不要启用 Funnel。

从 MobiDesk Relay 升级时，请保留原安装目录，先看[迁移指南](docs/updates.md)。首次安装请在运行助手的电脑上执行以下命令。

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

Mac 的 Codex 工作区要求 Desktop 和 Relay 连接同一个官方 App Server。连接或写锁无法核实时暂停写入，保留原有锁。已有共享连接时可运行 `npm start`，手动启动 Relay 不会退出桌面。旧版仅绑定机器的推送订阅需在当前账号下重新开启。

在本机或通过同账号验证的直连网页中，可从侧栏新建共享会话，也可在会话空闲时点击输入框下方的模型，调整模型、思考强度、执行权限和审批策略。未修改的设置沿用桌面配置。完全访问需要额外确认。运行时可在网页处理命令、文件变更和本轮权限请求。涉及秘密输入或无法完整展示的请求请在 Desktop 处理。

**可选：登录 macOS 时自动启动共享模式**

构建后，在固定安装目录以当前用户运行 `npm run shared:install`。下次登录时先启动官方服务和网页，网页显示连接进度。**若 ChatGPT.app 已独立运行，程序会等任务空闲后自动请求退出整个应用，再指定共享连接重新打开，其他窗口也可能关闭。** 已正确连接时直接复用。安装保留原 Relay 环境，可指定 `MOBILE_TAILNET_HOST` 和 `MOBILE_RELAY_PORT`（默认 4327，已有转发到 4329 时设置为 4329）。安装不会更改 Tailscale 路由。

- 首次安装且没有加载旧登录服务时，停止手动运行的 Relay 后可运行 `npm run shared:start` 立即执行上述启动流程。
- `npm run shared:status` 分别显示本脚本是否已安装和实时连接状态。正常连接显示 `shared`。日志和备份位于 `~/Library/Application Support/TailAgent/shared/`。
- 更新 Node 或移动目录后重新安装。运行 `npm run shared:uninstall` 可还原安装前的登录配置。安装和卸载均不终止当前会话，注销再登录后生效。请在注销后再删除安装目录。

手机访问需要 Tailscale CLI、`jq` 和配置 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) 的权限。用以下命令启动网页。

```sh
MOBILE_TAILNET_HOST="$(tailscale status --json | jq -r '.Self.DNSName | rtrimstr(".")'):10443" npm start
```

另开终端。若 10443 空闲，运行以下命令。若已有专用 HTTPS 根路由指向 `http://127.0.0.1:4327`，只需核对状态。

```sh
tailscale serve --bg --https=10443 http://127.0.0.1:4327
tailscale serve status
```

Mac 的 Serve 路由在网页退出后仍然保留。要关闭该入口，运行 `tailscale serve --https=10443 off`，并单独停止网页进程。

### 扫码连接手机

1. 在电脑上打开[连接手机](http://127.0.0.1:4327/#connect)，或选择「切换平台 → 连接手机」。面板只检查现有配置，不会改动路由。
2. 电脑核验私网入口和 HTTPS 首页后，手机接入同一私网，在浏览器打开地址或用[移动客户端](#移动客户端)内的扫码功能连接，然后选择会话。列表为空时，先在桌面创建一条会话。
3. 二维码只含私网首页地址，一分钟后隐藏，地址仍然有效。点「重新检查」可再次显示。扫码不会授予写入权限。[连接排查](docs/guide.zh-CN.md#连接排查)

### 移动客户端

| 使用方式 | 如何开始 |
| --- | --- |
| 手机浏览器 | [打开私网地址](#扫码连接手机)，无需编译移动端。 |
| 主屏幕网页应用（PWA） | 在浏览器里将网页添加到主屏幕，可选开启[网页通知](docs/guide.zh-CN.md#windows-与-mac-的系统通知)。 |
| iPhone · iOS 16.2+ | 在 Mac 上[用 Xcode 构建并安装](mobile/README.zh-CN.md#ios)。连接 Mac 上的 Relay 还可开启 [Codex 通知和实时活动](mobile/README.zh-CN.md#ios-任务通知与实时活动)。 |
| Android 8.0+ | 用 Android Studio 或 Gradle [打包调试 APK](mobile/README.zh-CN.md#android)。目前使用 WebView，尚未接入原生推送。 |

两个 App 都加载 Relay 提供的私网网页。**`npm run build` 只构建网页。** 网页改动在电脑端更新即可，原生代码改动需要重新打包 App。签名、安装、首次连接和常见问题见[移动端指南](mobile/README.zh-CN.md)。

## 支持的助手

| 助手与模式 | 会话能力 | 待答与审批 |
| --- | --- | --- |
| Codex · 共享工作区 | 新建、续聊、追加指令、打断、查看执行过程 | 在手机处理受支持的问题和审批 |
| Hermes（实验） | 桌面网关支持续聊、加载历史和查看工具摘要，可回退到 ACP | 网关报告等待时，提示到 Hermes 处理 |
| DeepSeek Harness（实验） | 按项目浏览，通过 ACP 续聊，历史预览取决于本机日志和运行环境 | 不从 ACP 推断待办 |

切换助手后，原任务继续运行。工具权限和费用沿用各助手的本机配置。[平台切换与限制](docs/guide.zh-CN.md#本机平台切换实验)

## 进阶使用

- [手机阅读与复制](docs/guide.zh-CN.md#手机阅读) · [图片和文档](docs/guide.zh-CN.md#图片和文档) · [项目与代码预览](docs/guide.zh-CN.md#项目和代码预览)
- [设备切换](docs/devices.md)。同一 Tailscale 个人账号的共享设备自动互通，可直接读写 Codex 会话。
- [邀请 Mac 验证](docs/collaboration.md)（旧版 Web 主控实验）。在 Windows 项目会话中逐次批准 Mac 只读检查，两端需为同一仓库、同一提交且工作区干净。
- [系统更新与回退](docs/guide.zh-CN.md#系统更新与回退) · [Windows 登录任务](WINDOWS.md#windows-管理器与系统更新) · [macOS 登录自启](docs/guide.zh-CN.md#可选的-macos-登录自启)

## 迭代计划

**2026-12-28** · 以下为 `0b64fe2` 的历史记录，早于 Windows 共享工作区。

| 功能 | 验证进度 |
| --- | --- |
| R1 统一待办 · R2 回答与审批 | 双机模拟通过，待真实双机联调 |
| R3 系统通知 | 模拟通过，待手机锁屏实测 |
| R4 旧版任务验收 | Codex Web 主控模拟通过 |
| R5 首次连接 | Windows 实机已生成二维码，待手机扫码 |
| R6 跨设备验证 | 双端模拟通过，待真实 Mac 和 Safari 实测 |

后续候选包括 Claude Code 接入、浏览器和应用窗口预览，以及单独授权的远程操作。

[测试与验收](docs/verification.zh-CN.md) · [真机验收记录](docs/live-acceptance.md) · [English roadmap](README.md#roadmap)
