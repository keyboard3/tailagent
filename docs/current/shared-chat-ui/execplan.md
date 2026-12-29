# 三平台会话 UI 渐进复用

## 目标与进度

2026-12-30 用户确认 B2 和 A2。Codex、Hermes、DeepSeek Harness 的共同能力保持一致的视觉与交互，逐步抽取主站和独立站可直接复用的 Vue 组件。首版以 Codex 共享会话为视觉参考。基线 a816630。用户随后确认优先统一消息区、工具折叠、快捷回复、输入框与导航，图片持久化独立推进。

## 当前停点

- 已部署 Mac 主站 index-cvioWmR3.js，双入口资源与服务状态核对通过。三平台固定当前会话行，Codex 旧链接按摘要核对，Hermes 和 DeepSeek 的浏览器置顶按设备作用域、平台和会话隔离。聚合列表及平台侧栏均支持长按取消。快捷列表左滑移出保存在本标签页，重新访问或新进度恢复，待处理项受保护。两包构建、共享设备、旧链接、置顶、快捷切换、平台交互及活动模拟通过。用户要求今后部署跳过旧版备份。本次未新增备份。

- 主站和独立站的 Hermes、DeepSeek 已接入公共气泡、回复操作、代码复制、工具折叠和快捷采用。共用 PlatformThreadList、WorkspaceHeading、PlatformComposerTools 和 platformChrome.css。快捷操作复用既有发送路径，仅发送选项，保留草稿。桌面工具栏单行排列，避免继承 Codex 专用网格分行规则。
- 两包构建通过。平台 Node 测试 91/91。platform-experience-smoke.mjs 的两包 × 两平台 × 手机/桌面共 8 组通过，含复制、折叠、快捷回复防重、草稿保留、输入布局、导航。platform-history-smoke.mjs 和 platform-activity-smoke.mjs 各 4 组通过，suggestions-smoke.mjs 通过。均为本地模拟。待用户验收真实视觉与交互。独立站未发布。
- 用户确认图片方案 B2、C1。执行主机为通过 TailAgent 新发送的图片保存副本及消息关联，跟随会话长期保留，明确删除会话后清理。列表缺失、断连、归档、分页截断或权限丢失均不足以触发清理。
- src/platform-upload.mjs、src/hermes_gateway.py 和 src/deepseek-history.mjs 显示原生图片可能由 Hermes 托管或经 ACP 内联发送。历史投影缺少稳定图片关联键。web/src/useSentDiffs.ts 的临时位置和正文匹配无法证明长期归属。禁止用相同正文、序号或文件路径猜测归属。
- 用户确认 D1。外部删除无法核实时保留图片副本，提供手动清理入口。主站 src/platforms.mjs:674 与 platform-companion/src/platforms.mjs:667 的会话操作均缺少删除回执，现有外部平台上传接口也未提供历史附件读取授权。下一步核验原生消息关联与删除证据，直连读取须复核当前身份、会话与图片归属。验证重复正文、发送失败和结果未知、重启、分页、跨账号与跨设备拒绝、误删防护及清理重试。

- 原生关联静态核查（详见本机 .tmp/p1-native-key.md）。Hermes 网关在 session_controls.py、session_display.py 和 session_transcript.py 中可把 input_id 对到可见用户行的 display_metadata.submission_id，合批可能多对一。DeepSeek Harness 的 dsh-acp/src/session.ts 只在内部保留 messageId，prompt 返回 stopReason。图片内容引用可用于验证媒体，无法唯一标识某次发送。尚未验证真实会话。任何会改写外发正文的关联标记须另行确认。

## 改造前入口与差异

| 区域 | 主站 Codex | 主站 Hermes / DeepSeek | platform-companion |
| --- | --- | --- | --- |
| 消息 | PhoneWorkspace.vue:1910，另有 App.vue:2074 分支 | PlatformWorkspace.vue:768，Hermes 提示走 HermesReport | PlatformWorkspace.vue:721，独立 MessageBody 和 markdown.ts |
| 操作 | CopyAnswer、执行过程菜单、整段会话复制 | 有单条复制 | 缺单条及代码块复制 |
| 图片和 Diff | ChatImages、SentPicture、SentDiff，预览受作用域限制 | 有附件发送和 PlatformSentDiff，历史缺少图片引用 | 同样按发送记录关联 Diff，复用 DiffView |
| 工具 | SharedSteps 按轮次，另有 ToolActivity | Hermes 历史提供脱敏摘要，DeepSeek 本地历史只投影可见正文，两者运行活动另取 | 外部平台模板另存一份 |
| 输入与导航 | 主控、审批、权限和会话设置 | 复用 OwnerAttachments、QuickSwitch，输入和运行控制单独编排 | 独立入口，Codex 回主站，跨设备和更新路径不同 |

历史依据见 ../platform-history/execplan.md 的 P4、P5 和 G1–G3。保留只读渠道、分页、停止权限和重连后只读核对。数据依据见 src/hermes_gateway.py:88、src/deepseek-history.mjs:90、src/platforms.mjs:373。静态核对无法确认各实机版本的可用能力。

## 组件边界与顺序

1. P1a 消息正文与操作。先统一回复操作行、气泡和间距，主站与独立站复用 CopyAnswer，额外操作通过插槽接入。统一代码块复制时同步处理 Markdown 输出与点击事件，核对代码原文和复制失败反馈。保留 Hermes 报告、问题回复和 Codex 专用链接处理。
2. P1b 工具与媒体。抽取折叠按钮与详情布局，适配层传入可见标签、状态、稳定标识和详情。保持事件原顺序，缺状态时只展示已知内容。用户图用 72px 缩略图和原图查看器，助手图独立。复用 DiffView，各平台保留附件关联与读取权限。历史图片若需新增持久化、跨设备读取或授权协议，先确认范围。
3. P2 输入区。共用附件栏、输入布局、发送和停止按钮。平台提供可执行动作与禁用原因，保留草稿、发送回执、取消与重连处理。
4. P3 导航。统一标题、项目分组、会话行、运行和未读标记。由各入口决定可用设备、账号、置顶与分页能力。
5. P4 工作区。根据已稳定的组件组合提取外壳。保持独立站可独立构建运行，主控、审批和平台连接由各入口管理。

## 验收与恢复

每次迁移核对主站三个平台和独立站两个平台，在手机与桌面宽度用合成数据验证。P1 检查长文和代码复制、操作行与工具摘要之间无多余间距、折叠与展开、运行及失败状态、历史无工具数据、长截图缩放、多图换行、缺失附件、Diff 和只读消息。保留现有权限与脱敏，避免从正文路径推导图片访问权。用户验收视觉密度。

两包分别运行 npm run build。根目录运行 node --test test/platform*.test.mjs 和上述浏览器脚本。恢复时先核对 git status 和当前提交，确认部署与验收情况。图片持久化单独核对关联与授权。发布和真实会话操作单独确认。
