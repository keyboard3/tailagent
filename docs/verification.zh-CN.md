# TailAgent 测试与验收

[返回首页](../README.zh-CN.md) · [真机验收记录](live-acceptance.md) · [English](verification.md)

## 本地验证

Windows 可在项目根目录运行 `npm.cmd run test:windows`。这些测试使用模拟数据，不会向真实会话发送消息。完整的 `npm test` 包含依赖 macOS 或 POSIX 环境的用例，详见 [Windows 指南](../WINDOWS.md)。

完成构建并安装 Google Chrome 后，可运行以下独立检查。

```sh
npm run test:mobile
npm run test:replies
npm run test:push
npm run test:media
npm run test:upload
```

Windows 使用 `npm.cmd run doctor` 检查桌面连接。macOS 使用 `npm run test:live` 检查本机桌面和守护进程。报告问题时请去掉真实会话内容、私网域名、账号信息及本机路径。

## 2026-12-28 验收进度

以下为 `0b64fe2` 的历史记录，早于 Windows 共享工作区。

Windows 的本机和私网入口均与独立构建一致，9 组浏览器回归通过。Mac 的通知脚本与该构建一致，入口 JS 和 CSS 有差异。请在各自电脑上运行 `node scripts/check-live-build.mjs dist`，将运行中的网页与预期构建比对。详见[验收记录与 Mac 本机核验步骤](live-acceptance.md#安装进度)。

### R1 · 统一待办

R1 验证记录见[请求状态测试](../test/owner-inbox.test.mjs)、[跨设备授权测试](../test/owner-devices.test.mjs)和[手机回归](../test/device-roundtrip.mjs)。在 Edge 的 360 × 780 触屏视口中，模拟 Windows 和 Mac 同时等待、请求处理、离线与恢复均通过。[查看截图](assets/inbox.png) · 真实双机联调待验证。

### R2 · 回答与审批

R2 的[手机操作测试](../test/inbox-actions-smoke.mjs)覆盖答题、批准、拒绝、权限变化、请求替换和丢失回执后刷新页面。[双机模拟](../test/device-roundtrip.mjs)验证了两台设备使用相同会话 ID 时仍能定位到各自的请求，并保留两边的草稿。

### R3 · 系统通知

R3 覆盖[订阅与通知点击](../test/inbox-push-smoke.mjs)、[去重与重试](../test/push-inbox.test.mjs)和[锁屏文案](../test/notification-worker.test.mjs)。真机验收时分别直连 Windows 和 Mac，锁屏后各触发一次提问和审批，等待至少两个轮询周期，确认每个请求只提醒一次且没有敏感内容。处理请求或撤销权限后再点旧通知，确认无法误操作。最后关闭推送，验证站内待办仍可用。

### R4 · 任务验收

R4 的[服务端测试](../test/owner-review.test.mjs)覆盖重启恢复、账号隔离、过期操作和回执丢失。[验证记录测试](../test/review-evidence.test.mjs)检查可见性和结果判断。[手机回归](../test/review-smoke.mjs)覆盖查看、刷新、确认、退回重做及草稿保留。[查看验收卡截图](assets/review.png)。

### R5 · 扫码连接

R5 在 Windows 隔离目录用锁定依赖离线安装并构建，16 项专项测试通过。[环境检查](../test/connect-environment.test.mjs)、[路由检查](../test/connect-tailnet.test.mjs)、[HTTPS 探测](../test/first-connection.test.mjs)和[二维码测试](../test/connect-qr.test.mjs)覆盖只读状态、路由冲突与异常入口。[Edge 手机模拟](../test/connect-smoke.mjs)通过本机回环服务模拟私网，验证离线恢复、二维码隐藏、证书失败和打开首条会话。[查看示例截图](assets/connect.png)。真机验收需分别用 Windows 和 Mac 生成入口，在手机上扫码并核对会话。

### R6 · 跨设备验证

R6 的[双端回传测试](../test/collaboration-roundtrip.test.mjs)在两个本地 HTTP 服务间完成授权、单次审批、只读创建和报告回传，模拟了 Git、Codex 和操作系统。[异常测试](../test/collaboration.test.mjs)覆盖版本漂移、回执丢失、过期和非最终答复。[手机界面测试](../test/collaboration-smoke.mjs)验证草稿、审批和纯文本报告。按[验收说明](collaboration.md#验收)继续真实双机测试。

当时的后续候选包括 Claude Code 接入、浏览器和应用窗口预览，以及单独授权的远程操作。

## 早期版本的阅读区对比

以下截图和动图记录了早期版本的布局。当前界面见[首页](../README.zh-CN.md)。

| 常规模式 · 阅读区占 78.0% | 沉浸模式 · 阅读区占 100% |
| :---: | :---: |
| <img src="assets/reading-normal.png" width="310" alt="常规模式下，顶部导航和底部输入框之间可看到轮渡故事的前两节"> | <img src="assets/reading-immersive.png" width="310" alt="沉浸模式收起上下控件，同一屏还能读到第三节等船的人"> |

同一段模拟会话，同样的字号与起点。在 Windows Web 主控模式下，用 Edge 模拟 **390 × 820 CSS 像素**的触屏视口，阅读区从 640 增至 820 像素，**一屏多出 180 像素，约 28% 的阅读空间**。占比按可用阅读高度除以应用可视高度计算。系统栏、浏览器外框和软键盘不计入，段落留白计入阅读区。不同设备和页面状态下结果会变化。

<p align="center">
  <img src="assets/threads.png" width="30%" alt="置顶与项目列表">
  <img src="assets/conversation.png" width="30%" alt="会话阅读界面">
  <img src="assets/demo.gif" width="30%" alt="打开会话，填写草稿，切换侧栏">
</p>

截图与动图均使用模拟会话，可能显示更名前的 MobiDesk Relay 标识。

## 维护迭代计划

迭代开始、受阻或通过验收时，在同一次变更中更新本页中英文版 的日期、状态和下一步。受阻时写明原因，通过验收后附测试记录或版本链接。迭代编号表示交付顺序，发布日期另行确定。
