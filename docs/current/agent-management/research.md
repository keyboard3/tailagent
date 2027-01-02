# P1 桌面管理端调研摘要

基于 2027-01-01 工作树，基线 ac8f393。只读核对源码、说明和测试用例，未连接实际助手。以下路径相对仓库根目录，行号用于定位本次基线。

## A. 系统边界

- 桌面端已有浏览器工作台。Windows 的管理脚本负责服务运行，用户操作平台的界面在 Web 主站与独立配套站。见 README.md「支持的助手」、scripts/windows-manager.mjs:10、web/src/main.ts:14、platform-companion/web/src/main.ts:15。
- 本机菜单、跨设备筛选和会话内操作处在不同权限边界。主站紧凑菜单有时只过滤列表，点助手并不意味着把当前设备切到该平台。设备管理与连接手机另有显示条件。见 web/src/PlatformMenu.vue:12–44、58–86。

## B. 入口与流程

| 场景 | 现有行为 | 证据 |
|---|---|---|
| 主站直接访问 | DevicePortal 承载 OwnerShell。后者按执行端及权限选择工作区，恢复上次平台，切换时处理一次性目标。 | web/src/DevicePortal.vue:432、OwnerShell.vue:114–198、526–603 |
| 分离模式 | 无远程设备且走分离路径时，主站可预填 Hermes、DeepSeek 和 Antigravity 三个跳转项。选择后跨站导航，实际发现留给配套站。 | web/src/OwnerShell.vue:34、114–143、195–198 |
| 配套站 | 首页已有「选择平台」，读本机检测结果，Codex 回原入口，其他平台在站内打开。首页和打开动作会更新地址与最近选择。 | platform-companion/web/src/Companion.vue:38–81、90–113、PlatformMenu.vue:23–37 |
| 重新检测 | 两处 scan 在 autoConnect 为真时还可能对非当前助手发起 ensure。首次连接可能创建目录、启动客户端并列会话。 | web/src/OwnerShell.vue:165–185、platform-companion/web/src/Companion.vue:69–78、src/platforms.mjs:140–220、835–860 |

## C. 模块与可复用边界

- 两套前端分别维护 platform.ts 和 PlatformMenu。主站的 Hub 暴露当前选择、候选列表、整体检测与错误、切换和重扫。单条错误文本无法充当稳定的逐助手状态。见 web/src/platform.ts:1–17。
- 配套站已经复用主站的会话列表、面板和样式，但宿主导航独立。见 platform-companion/web/src/PlatformWorkspace.vue:5–34、725–747、902。既有决策见 docs/current/platform-history/execplan.md 的 G4 与跨平台体验记录。切换可能清除未发送附件，不能把跨平台切换等同于原地返回。

## D. 证据能说明什么

| 来源 | 能说明 | 不能推出 |
|---|---|---|
| GET /platforms | 该执行端在已知路径找到启动入口。显式发现会强制刷新，可合并进行中的发现请求。其他路径可使用 30 秒缓存。 | 未命中不证明没安装。Codex 不在这个列表，分离模式的预填项也不能充当发现结果。 |
| GET /platforms/{助手} | 当前访问范围内已有连接的缓存快照，可能附带会话行。无可见连接返回 connected=false。 | 不能判定账号可用、助手离线或另一个身份是否正在使用。与 /activity 及主动连接有别。 |
| 原工作区的连接尝试 | 有同一助手、同一身份、最近一次明确失败的证据时可说明连接失败。 | 超时、权限拒绝、未曾尝试、查询失败不能一律说成程序缺失。 |

依据为 src/platforms.mjs:134–138、751–797、platform-companion/src/platforms.mjs:655–685 和 src/owner-mode.mjs:392–415。代理身份与只读角色不能互换，服务端仍逐次核验。见 test/platform-direct.test.mjs:86–124。

平台差异见 src/platform-discovery.mjs:18–63、platform-companion/src/platform-discovery.mjs:7–45、src/platforms.mjs:773–785。Antigravity 桌面依赖 macOS 侧车等条件，CLI 是另一入口。DSH Phone 为 Windows 主站的可选桥接入口。两者都不在配套站的发现清单内。Codex 使用自身工作区状态。

## G. 未确认点与验证

- U1 浏览器返回、草稿、未发送附件与滚动位置能否同时保留。补同页往返测试，分别核对主站和配套站，不能只查最近平台记录。
- U2 哪些宿主能提供逐助手失败原因、身份有效期和已连接快照。实施时用同一身份的成功、失败、切换身份、乱序返回样例核对。没有证据就不显示该断言。
- U3 实际 Windows 分离入口和 macOS 直连的键盘、窗口、授权体验还需验证。现有 test/platform-experience-smoke.mjs:85–96、378–380 与 platform-companion/test/companion.test.mjs:68–139 提供模拟基线，未覆盖本次新页面。
