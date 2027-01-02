# TailAgent 远程工作区

## 目标和已确认决策

用户选定 A2。在手机会话中准备适配的 Mac 虚拟屏、打开 Chrome / Finder / 终端、移动和还原窗口，再进入 TailRemote，返回时保留会话和阅读位置。授权改为 A1，同账号 Tailscale 设备直连自动可用，Mac 本机可按节点停用和重新启用。共享会话本身不授予桌面操作权限。

## 产品与实现边界

TailRemote 管理显示器、画面、输入和连接，TailAgent 负责省去手动准备屏幕、拖窗口和找入口的步骤。复用工作台设备入口，按需显示。未安装、权限不足、显示器缺失和动作失败需给出准确状态。仅允许固定应用与动作，窗口选择须核对实时归属。

## 证据与停点

本机 TailRemote 2.4.0 内置命令支持 status、url、display add。状态接口实测虚拟屏 id 为 virtual，逻辑尺寸 640 × 1312。/display/virtual 返回 TailRemote 页面。此前实测 AppleScript 可移动 Chrome 窗口，其他应用待验。

用户确认 A1 取代 B1.1 浏览器配对。Tailscale Serve 分别暴露 TailAgent 10443 和 TailRemote 7443，后者独立受 Tailscale 策略控制。停用仅阻止后续 TailAgent 工作区操作。校验 Serve 登录身份，再以 Serve 转发的来源 IP 匹配同账号无标签节点。按节点 ID 独立持久停用，忽略旧配对凭据，委派路径禁用。

实施中发现 TailRemote 2.4.0 将 display add --help 当作创建操作，误改了正在使用的屏幕。只允许顶级 --help。已有屏幕必须复用，恢复原屏需用户确认。

## 验收与恢复

核对本机确认、设备隔离、重启后授权、撤销及并发请求、未授权操作被拒。验证有屏复用、无屏准备、窗口目标与还原、跳转返回、明暗主题及单助手路径。部署前核对工作树中同时进行的其他功能，隔离构建，核对实际线上资源。

## 当前进度

已实现 src/remote-{workspace,grants,mac}.mjs、HTTP 入口与主站共享 RemoteWorkspace.vue。主站 Codex 及外部助手直连入口复用组件。独立 companion 无本机确认服务。复用现有屏幕，新建时按手机视口取竖向尺寸。授权仅对后续操作生效，已交给系统的动作无法撤回。

12 项 remote-*.test.mjs 及 remote-workspace-smoke.mjs、shared-picker-smoke.mjs 通过，三个 AppleScript 编译通过。以当前安装内容为基线隔离构建部署，实测 Mac 本机可管理，Tailscale 空凭据返回 none，核对线上 JS、CSS、SW。未授予实际浏览器权限，未实测通过 Relay 控制窗口或新建空屏。提交时注意多个共享文件还有其他开发中的修改。

用户确认 A1 后，在无活动连接时恢复了原虚拟屏。macOS 与 TailRemote 均确认逻辑尺寸 640 × 1312、实际像素 1280 × 2624，位置恢复到主屏左侧。

自动授权版已部署，10 项测试及浏览器回归通过。本机经 Tailscale 无 Cookie 请求已取得设备状态，本机管理页列出 6 个节点。已核对线上 JS、CSS、SW。实际手机访问待用户体验。

## 手机接管桌面 A1

用户选择正式接入，沿用同账号设备授权，无额外配对。新增独立接管入口，保留原工作区。Mac 组件需要单独的系统辅助功能授权，临时 WindowFitProbe 已撤权。此前分开实测镜像进程退出后三屏配置恢复、Chrome 移动缩放校正并恢复、终端复位。上述实验未验证完整手机链路。

TailRemote 禁止 iframe 和同机自连。接管后当前页进入 TailRemote，由 Mac 检查虚拟屏会话并续期。无连接等待 30 秒，已观察到的会话消失、变化、设备被撤权或查询失败则停止。助手独立检测 10 秒无续期、最长两小时。镜像仅在子进程存活期间有效，父进程保留可识别的窗口快照并在屏幕恢复后复位。助手本身被强杀时窗口恢复无法保证。已有虚拟屏继续复用，不能覆盖用户的屏幕配置。

正式接管已隔离构建部署至本机 MobiDesk Relay 的 relay 目录。构建命令 bash scripts/build-remote-takeover.sh TailAgentTakeover.app，签名更新可能需重新授权。工作区路由复用 grants，拒绝本机自连，启动中取消等待助手退出。前台只适配有快照的普通窗口，最小宽度超过屏幕时保持左上可见。25 项 remote 测试、模拟浏览器回归通过，线上主 JS、CSS 和 SW 与构建一致。正式应用已申请 AX 权限，等待用户确认。TailRemote 会话只按首个独占 virtual ID 跟踪，未证实能与发起节点绑定。待真机验证接管、断网、返回及恢复，不能用已通过的单独实验代替。

## 横屏优先

用户认可轻微窗口偏移，选择默认横屏、保留原始桌面并折叠竖屏。此前竖屏正式组件已授权，租约失效后三屏恢复，窗口复位曾超时。横屏独立工具由 bash scripts/build-remote-landscape.sh TailAgentLandscape 构建，使用实体主屏临时模式，不需 AX、不改竖屏助手。跟踪主屏会话 ID，原始桌面直接跳转，输入交给 TailRemote。已部署当前实例并核对 JS、CSS、SW 和实际主屏地址。27 项测试和明暗浏览器模拟通过。实测主屏 3440 × 1440 切换至 1600 × 900 后释放恢复，TailRemote 主屏 ID 不变，系统挪动的终端已复位。真机手机断网、触控和外接鼠标未测。

## A1 独立远程组件与 MIT 约束

用户要求 Android PWA 锁定竖屏时，远程画面、工具栏和输入坐标同时横向旋转。现有切换 Mac 分辨率未实现该目标。用户确认优先研究统一安装、独立程序，TailAgent 主项目保留 MIT 为硬约束。调研结果见 [架构评估](source_materials/mit-integration.md)。本机版本号已核实为 2.6.1。上游按同版本标签查证，未引入其代码、未变更许可或部署。组合发行的独立性、直连撤权、安卓真机和两平台安装仍需验证。现阶段仅完成方案，未取得外部仓库修改或发布授权。

## A1 横屏体验原型

用户确认 A1 优先于统一安装。按架构评估第一步，仅在主站远程工作区增加独立模拟桌面。原型为本仓原创代码，无 TailRemote 源码、实际输入或新服务。保持真实横屏、竖屏和原始桌面路径。测试画面采用 1600 × 900 逻辑尺寸，竖向视口旋转 90°，可手动翻向。通过内置英数键盘演示横向输入，不改变 Android 系统输入法。

只读 Android 14 模拟器锁定竖屏，使用临时离线 WebView 加载构建及模拟会话，四角和中心 5/5 命中、键盘输入和系统返回通过。Chrome 首次使用需要用户接受条款，未代为操作。浏览器测试覆盖模拟鼠标、滚轮、双指缩放、方向切换和关闭。跨站测试使用独立模拟页面，发现浏览器离页时覆盖阅读书签，在跳转前保存并避免后续离页覆盖。原型本身同页打开。安卓已安装 PWA 真机、真实输入与跨来源远程端联调仍未验收。

A1 鼠标方向修正已部署并核对线上资源。Android 从体验入口请求全屏和系统横屏，按实际视口决定是否旋转。仍为竖向时，鼠标按独立位移移动模拟光标，手指继续逆旋转定位。退出释放本次请求的方向锁与全屏。35 项定向测试通过，Chrome 模拟方向锁成功和拒绝，覆盖双向旋转、点击和返回。未实测 Android PWA 外接鼠标，回退时系统指针到达边缘后可能停止提供位移。真实 TailRemote 页面未改。

## A2 真实远程横屏接入

用户反馈 A1 体验初步正常，同意接入真实远程桌面，保留主项目 MIT、独立维护引擎，最终统一安装。本轮 A2 指实施阶段，沿用架构评估中的独立定制程序方向。已部署工作台侧链接约定，仅横屏接管成功后带 orientation=landscape，原始桌面和竖屏不传。35 项定向测试和 Chrome 模拟跨站跳转回归通过，核对线上主 JS、CSS、SW 和体验资源。官方 2.6.1 页面不会执行这个偏好。未改变正式版、权限和网络设置。待用户单独授权在 ~/work/tailremote-landscape 创建和修改独立本地源码副本。引擎端真实输入、锁屏回退、跨站真机和统一安装尚未完成。

## A2 公开 fork 与远程端开发（2027-01-02）

用户确认在 GitHub 公开 fork 并独立开发。已验证 https://github.com/keyboard3/tailremote 是 LewisOrton/tailremote 的公开 fork，克隆到 ~/work/tailremote，基线 main 322f71e。原计划的 tailremote-landscape 副本路径作废。工作台 MIT 不变，远程端保留 AGPL。当前远程端修改只在本地，未提交、未推送、未替换正式版、未发布。待明确批准后再从 fork 的 main 建长期 landscape 分支并推送。公开体验或发行前补齐与实际构建对应的源码入口、署名、权限、签名和独立安装验收。

独立副本 web/landscape.js 在 orientation=landscape 时请求 Android 方向锁，全屏用 HTML 根元素避免浏览器移除旋转，失败按视口旋转，逻辑坐标覆盖舞台、手势、工具栏和鼠标。Chrome 模拟拒绝方向锁复核通过，真实网页以替代视频和数据通道验证点击包、物理鼠标方向、左右边缘、全屏和切横恢复，Python 3.13 tests/web_smoke.py --landscape-only 通过，Node 24 tests/*.test.mjs 51 项通过。鼠标移到本地控件仍由本地处理，悬停隐藏虚拟指针。未测 Android 真机、实际主机视频传输和鼠标回传。完整浏览器回归未通过，剪贴板回环在原始上游同样超时，排除后还曾遇到视频监测时序、双指先后抬起失败。

单独复测时，未改动的上游与开发副本均复现 trackpad staggered tap 空事件。

## A2 公开分支与 Mac 构建（2027-01-02）

用户批准创建和推送长期维护分支。独立 fork 从 main 322f71e 创建 [landscape](https://github.com/keyboard3/tailremote/tree/landscape)，已提交并推送 [b9b2bb5](https://github.com/keyboard3/tailremote/commit/b9b2bb55ce7ec2724d53ccbaf1497113925174e1)。git ls-remote 确认提交一致、main 未变化，独立工作树干净。未提交或推送 TailAgent 主仓。复测 Node 24 的 51 项测试和英文 Chrome 横屏专项通过。未重跑此前失败的完整浏览器套件。

从 git archive HEAD 隔离构建 Apple Silicon 调试包，SIGN_IDENTITY=- bash macos/build.sh --debug 成功，codesign 校验通过，包内 landscape.js 和 input.js 逐字节一致。开发机的 Mbed TLS 对象针对 macOS 15 构建，链接目标 13 有警告，不能当作 13/14 兼容证据。调试包未安装、未启动、未发布。ADB 无连接设备。定制版和本机官方版的 CFBundleIdentifier 均为 com.reddawn.tailremote，CLI 也按该 ID 识别，Updater.swift 仍使用官方更新源。工作台只查固定的 /Applications/TailRemote.app 和 7443 地址。统一安装前需确认已有官方版的切换策略，隔离标识、设置和升级渠道，避免并行服务。仍需真机联调、准确版本源码入口和独立发行校验。

## A1 Mac 独立身份和切换（2027-01-02）

用户确认保留官方版并支持主动切换。独立 fork landscape 本地工作树新增 TailRemote Landscape，应用标识 io.github.keyboard3.tailremote.landscape，安装脚本写入 ~/Applications 和 ~/.local/bin/tailremote-landscape，拒绝已有目标。独立设置目录、密钥、浏览器偏好、Direct Cookie 名、守护程序及 socket，默认不注册登录项。当前定制版更新为源码渠道，禁止自动拉取或安装官方更新。未发布签名安装包。共用原有 Serve 入口，同源隔离仅区分名称，不能视为安全边界。

本机命令 tailremote-landscape switch landscape 或 switch official 持有独占锁。官方版无原子排空接口，不能以旧的空闲快照代替退出授权。命令等待用户自行断开并退出旧版，60 秒后超时，不调用终止命令。验证新应用路径和本地监听进程，录屏、控制授权和网络仍需另验。不能控制用户直接启动官方版或其已有登录项。TailAgent 已部署 src/remote-mac.mjs 与 src/http-routes.mjs 的双版本识别，两个同时运行或都没启动时要求用户在电脑上选择。Relay 正常重启，内网首页与控制面板均为 200，remoteWorkspace=true，原版继续由同一进程监听。

Mac 定向 26 项、网页单元 52 项、Chrome 横屏专项、工作台定向 36 项通过。临时 HOME 安装与重复安装拒绝、保留官方版占位、签名及更新命令检查通过。Mbed TLS 最低版本警告仍在。未在真实用户目录安装、未切换运行中的远程服务、未做 Android 真机联调。本轮两个仓库均未提交或推送。

## A1 Mac 本机安装（2027-01-02）

用户同意安装独立开发版并继续联调。已用 SIGN_IDENTITY=- bash macos/install.sh --debug 安装 ~/Applications/TailRemote Landscape.app 与 ~/.local/bin/tailremote-landscape，核对应用及守护进程标识、ad hoc 签名、CLI help/update、全部 Web 资源与开发树一致。官方版仍是 /Applications/TailRemote.app，安装前后同一 PID 监听 17581。部署中的 TailAgent 识别两版并存，选中运行的官方版，内网控制面板 200 且 remoteWorkspace=true。安装前官方版状态为零连接。切换必须由用户退出旧版，不代替用户批准系统权限。开发包来自本地工作树，公开分支尚未包含本轮隔离改动。

实测切换等待 60 秒后因旧版仍在运行而安全退出，未启动开发版。待用户从菜单栏退出官方版，再运行 tailremote-landscape switch landscape 并核对系统权限和真实画面。

## 2027-01-02 接管组件整合

官方版已退出，当前安装的 Landscape 录屏和辅助功能已授权。用户同意整合。TailAgent 继续管理设备授权、连接检查和续约。按当前宿主及 Info.plist 的 TailRemoteWorkspaceDisplayVersion 选择组件，官方版和无标记版本保留旧助手。新版通过同一应用 workspace-display 子命令执行横屏分辨率调整、竖屏镜像、窗口适配和恢复。独立进程持有临时显示配置。强杀监督进程会丢失内存中的窗口快照，切换宿主前需先结束接管。

已通过 Node 37 项、Swift Landscape 5 项、隔离 debug 构建和签名校验，新包横屏 check 返回 1600×900 / 3440×1440，无效租约拒绝。仅部署 TailAgent 两个远程模块，Relay 重启后 remoteWorkspace=true。未替换当前 ad hoc 签名的 Landscape，仍走旧助手。下一步需用户接受重签可能重新授权和短暂中断，再切换验证真实授权归属、显示和窗口恢复、断网及多进程退出行为。验收前保留旧助手。未推送。

## 2027-01-02 竖屏恢复复测

整合版已安装，用户重新授权后录屏和辅助功能均为真。横屏停止续约后由 1600×900 恢复到 3440×1440。竖屏复现 hold 退出 3 秒后主屏仍镜像 900×1600 虚拟屏，阻断窗口复位。修复在原显示器集合、镜像关系及副屏坐标匹配时显式解除镜像并复原本次会话坐标。使用从修复源码提取的独立探针配合已授权应用验证，主动结束和停止续约均恢复屏幕，接管前后 20 个可见窗口几何一致；主动结束那次 AX 仍报部分窗口未恢复，停止续约那次返回 restored。临时虚拟屏均已移除。待严格复查窗口、换包后整体实测，清理旧助手以整体验收为前提。

## 2027-01-02 固定本机签名

安装了包含镜像恢复和 AX 末轮复核的本地签名包。此 Mac 后续开发构建使用 ~/.local/bin/tailremote-landscape-build --debug，固定 Landscape 专用证书并校验 identifier 和 certificate leaf。原始 build.sh 的自动选择只看有效受信身份，可能回退 ad hoc。未修改系统信任设置。隔离测试包改 CFBundleVersion 后 CDHash 不同，指定要求相同，交叉校验通过。等待用户重新授予两项权限，需实测升级保留权限和正式包两种退出路径，再清理旧助手。

## 2027-01-02 固定签名与竖屏恢复验收

用户授权后实测切换不同构建号、切回及安装含真实代码变更的版本，两项权限持续有效。首次主动退出时 8 秒超时，Chrome 一窗偏移，已单独复位。改为批读、差异写入、整轮等待及限时复查，5 项 Landscape 测试通过。用固定签名入口安装后，900×1600 临时屏主动结束及不续约均返回 ready / restored，两轮 20 个可见窗口与三屏几何 diff 为空。测试屏移除后两实体屏无镜像，原始坐标一致。证据 .tmp/portrait-final.nM0bax。未模拟真实网络设备掉线。已将安装目录 TailAgentTakeover.app、TailAgentLandscape 及两份 ad hoc 回退包移至废纸篓，重置旧助手辅助功能授权。复查当前 Relay 选择 Landscape，远程工作区可用，两项权限为真。官方版仍在，但若切回需要旧助手才能使用旧版临时接管。未提交或推送。

## 2027-01-02 A1 自适应横屏

已部署 TailAgent 三个远程模块和手机网页。集成版按点击时可用视口长短边传参，短边目标 900、长边上限 2048，取偶数。独占临时虚拟屏，沿用镜像和 AX 前台窗口适配，跳转 virtual 并带横屏方向。既有虚拟屏不替换，退出时校验屏幕编号、状态和尺寸再移除。旧请求保留固定模式。51 项测试和 Chrome 手机视口回归通过。Mac 实测 1842×900 主动退出与 1948×900 未连接超时均恢复实体屏并清理虚拟屏。线上 JS/CSS/首页/SW 比对通过。未实测 Android 真机跨站后视口变化或真实网络中断，不承诺隐藏系统栏。未提交推送。
