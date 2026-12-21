# MobiDesk Relay

[English](README.md) · [演示](docs/assets/demo.gif) · [MIT 许可证](LICENSE)

用手机浏览器查看和继续 Mac 上已有的 Codex 会话。这个非官方社区项目由你自己托管，与 OpenAI 没有隶属关系。

可在侧栏按项目浏览、同步置顶，查看 Markdown、Mermaid 和图片，发送文字和附件。手机浏览器可将页面添加到主屏幕。Mac 需要保持在线。

> **仅供个人可信设备使用。** 应用没有登录。能访问服务的本机进程和私网设备可能读取会话、查看图片、上传文件、变更置顶并向本机 Codex 提交任务。请勿开放到公网、普通局域网或多人共享的网络。私网接入前先限制可访问的用户和设备。

<p align="center">
  <img src="docs/assets/threads.png" width="30%" alt="置顶与项目列表">
  <img src="docs/assets/conversation.png" width="30%" alt="会话阅读界面">
  <img src="docs/assets/demo.gif" width="30%" alt="打开会话，填写草稿，切换侧栏">
</p>

截图与动图均使用模拟会话。滚动时隐藏导航和输入框，轻点正文即可唤出。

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

## 能力和限制

- 只处理当前账号可见的普通、未归档会话。通过本地服务读取已保存的内容并将消息入队。更新速度取决于桌面端写入进度，不保证逐字同步。
- 手机可查看最近保存的模型和思考强度。切换模型、审批、停止、原生答题及忙时追加请在桌面操作。
- 前台约每 8 秒检查最近更新的 24 个会话，最多回看每个会话 12 轮，提醒近一天的最新完成回复。首次打开建立基线，已读状态保存在当前浏览器，不写回桌面端。没有锁屏推送。
- 草稿保存在浏览器本地。发送的附件可能保留在 Mac 的 `.local/uploads/`，提交去重记录保存在 `.local/submissions/`。请保护这些目录。投递状态不明时先在桌面核对，避免重复提交。
- 每条最多 6 个附件，共 20 MiB。单张图片最多 8 MiB，普通文件最多 16 MiB。发送前请确认会话可访问这些文件。

## 本地验证

`npm test` 使用模拟数据。构建后安装 Google Chrome，可运行以下隔离测试。

```sh
npm run test:mobile
npm run test:replies
npm run test:media
npm run test:upload
```

`npm run test:live` 会检查真实的本机连接。报告问题时请去掉真实会话内容、私网域名、账号信息及本机路径。
