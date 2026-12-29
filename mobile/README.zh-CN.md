# TailAgent 移动端打包与使用

[English](README.md) · [项目首页](../README.zh-CN.md) · [iOS](#ios) · [Android](#android) · [连接电脑](#连接电脑) · [通知与灵动岛](#ios-任务通知与实时活动) · [分发构建](#分发构建) · [常见问题](#常见问题) · [开发验证](#开发验证)

只想在手机上试用？按[扫码连接手机](../README.zh-CN.md#扫码连接手机)打开网页，也可将它添加到主屏幕。以下步骤适用于想自行编译和安装 App 的用户。**所有命令均从仓库根目录执行。**

| 目标 | 构建环境 | 调试产物 |
| --- | --- | --- |
| [iPhone](#ios) · iOS 16.2+ | Mac、Xcode、真机开发签名 | `TailAgent.app`，内含 `TailAgentLive.appex` |
| [Android](#android) · Android 8.0+ | JDK 17 或 21、Android SDK 35 | `app-debug.apk`，自动使用调试签名 |

iOS 使用 SwiftUI 和 WKWebView，Android 使用 Kotlin 和系统 WebView。两个 App 直接加载电脑上 Relay 提供的页面，共用桌面会话。构建 App 无需先构建网页，也无需推送密钥。使用时电脑必须在线。网页改动在电脑端运行 `npm run build` 并按原方式部署，原生代码或签名变动才需要重新构建相应的 App。

## iOS

### 用 Xcode 安装到 iPhone

在 Mac 上安装支持目标 iPhone 的 Xcode，无需 CocoaPods。

```sh
open mobile/ios/TailAgent.xcodeproj
```

1. 在 Xcode 的设置中登录自己的 Apple 账号。连接并解锁 iPhone，按系统提示信任电脑、启用开发者模式。
2. 选中项目，在 **Build Settings** 里将 `TAILAGENT_BUNDLE_ID` 改为自己独立的标识符。主应用使用该值，扩展自动追加 `.Live`。请保留这层关联。
3. 分别选中 `TailAgent` 和 `TailAgentLive` 两个 target，在 **Signing & Capabilities** 中选择同一个 Team 并启用自动签名。普通调试可将 `TAILAGENT_PUSH_ENTITLEMENTS` 留空。
4. 选中 `TailAgent` scheme 和自己的 iPhone，执行 **Product → Run**。看到「扫码连接」即可[连接电脑](#连接电脑)。[Apple 真机运行说明](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices)

Xcode 可能将签名设置写入 `project.pbxproj`。请保留在本机，提交前检查差异。也可以通过下方命令临时传值。

### 命令行构建和安装

只验证编译时，安装 iOS 模拟器平台后执行以下命令。生成的模拟器包仅供模拟器使用。

```sh
xcodebuild -project mobile/ios/TailAgent.xcodeproj -scheme TailAgent \
  -configuration Debug -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$PWD/.tmp/ios-simulator" build
```

真机打包需要本机已有的开发证书和匹配两个 target 的描述文件。首次签名可先用 Xcode 运行一次。在同一终端分别执行 `read -r TEAM_ID` 和 `read -r BUNDLE_ID`。每次执行后输入对应的 Team ID 或主应用标识符并回车。这些值仅用于当前终端会话。默认不启用远程推送。

```sh
xcodebuild -project mobile/ios/TailAgent.xcodeproj -scheme TailAgent \
  -configuration Debug -destination 'generic/platform=iOS' \
  -derivedDataPath "$PWD/.tmp/ios-device" \
  DEVELOPMENT_TEAM="${TEAM_ID:?Set TEAM_ID}" \
  TAILAGENT_BUNDLE_ID="${BUNDLE_ID:?Set BUNDLE_ID}" \
  TAILAGENT_PUSH_ENTITLEMENTS="${TAILAGENT_PUSH_ENTITLEMENTS:-}" build
```

构建成功后运行 `xcrun devicectl list devices`。执行 `read -r DEVICE_ID`，粘贴目标 iPhone 的 Identifier 并回车。保持手机解锁，安装以下 Debug 产物，再在手机上打开 TailAgent。如果工具无法列出设备，请改用上方的 Xcode 真机运行步骤。

```sh
xcrun devicectl device install app --device "${DEVICE_ID:?Set DEVICE_ID}" \
  .tmp/ios-device/Build/Products/Debug-iphoneos/TailAgent.app
```

## Android

安装 JDK 17 或 21、Android SDK Platform 35、Build Tools 35.0.0 和 Platform Tools。手机需要可用的新版系统 WebView。可在 Android Studio 打开 [mobile/android](android)，等待 Gradle 同步后选择设备运行。命令行用户请将 `ANDROID_HOME` 指向本机 SDK 目录。项目自带 Gradle Wrapper，首次运行需要联网下载 Gradle 和依赖。

**macOS 或 Linux** 上打包调试 APK

```sh
./mobile/android/gradlew -p mobile/android :app:assembleDebug
```

**Windows PowerShell** 中打包调试 APK

```powershell
.\mobile\android\gradlew.bat -p mobile/android :app:assembleDebug
```

产物位于 `mobile/android/app/build/outputs/apk/debug/app-debug.apk`。可以将 APK 传到自己的测试手机安装。也可启用 USB 调试，授权电脑并将 SDK 的 `platform-tools` 加入 `PATH`。用 `adb devices` 确认只有目标设备在线，再执行以下命令。

```sh
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

调试签名只用于测试。Android 客户端尚未接入原生推送，需要提醒时可尝试[主屏幕网页通知](../docs/guide.zh-CN.md#windows-与-mac-的系统通知)。

## 连接电脑

1. 按[快速开始](../README.zh-CN.md#快速开始)在 Windows 或 Mac 上启动 Relay 和私网 HTTPS 入口。电脑和手机使用同一账号接入 Tailscale。保持电脑唤醒。若 TCP 10443 已被其他服务占用，请保留原路由并暂停设置。
2. 在电脑本机打开[连接手机](http://127.0.0.1:4327/#connect)或选择「切换平台 → 连接手机」。用手机浏览器先试一次该页面给出的私网地址。
3. 在 App 内点「扫码连接」或粘贴完整地址。只接受形如 `https://computer.example.ts.net:10443/` 的私网首页。核对域名后点「连接电脑」。扫码只填写地址。iOS 使用 VisionKit，Android 使用 ZXing，设备不支持扫码或未授权相机时可粘贴。
4. 打开独立测试会话，发送一条消息，核对手机和桌面是否都显示同一条回复。断线后先在原会话检查发送结果，避免重复发送。
5. 下次启动会连接上次使用的电脑。点右侧「⋮」可切换电脑、重新加载或在浏览器打开。Android 也可用返回手势打开菜单。切换前请检查草稿和未完成的操作。

> [!WARNING]
> App 没有独立登录。请仅连接自己的可信电脑，并限制只有自己的设备能够访问 Relay。不要向公网或共享局域网开放服务，不要启用 Funnel。

## iOS 任务通知与实时活动

这组原生功能需要直连同账号的 **Mac Relay** 和 Codex 共享工作区。升级时先构建网页并重启 Relay。iPhone 连接后点右侧「⋮」，按需打开「任务通知」和「锁屏与灵动岛」。两个开关相互独立。首次获取快照只记录基线。角标统计待处理会话与有未读回复的会话。

**显示任务标题** 默认关闭，按设备选择。开启后，通知、锁屏和灵动岛会显示简短的 Codex 会话名称。启用远程推送时 Apple 也会收到这部分文字，命名时请避免敏感信息。未开启、没有正式名称或名称疑似包含路径时，使用稳定的任务短编号。不会用聊天正文或工作目录补齐标题。订阅文件不保存标题。关闭开关时请保持私网连接，以便撤销原订阅并清除本机已有的标题提醒。

**完成提醒** 从本轮完成起至少等 5 秒。发送前再核对 Codex 桌面端的未读标记、最新轮次和 TailAgent 的已读回执。已读或已有更新一轮时会跳过该提醒。推送重试也要重新核对。缺少完成时间时从第一次发现完成开始计时。轮询、时间戳精度、网络和系统调度可能让实际送达稍晚。失败、待回答、待批准和实时活动状态更新不等待这 5 秒。

- 未配置推送时，启用任务通知的 App 在前台约每 4 秒检查一次状态，完成提醒到期时会提前复查。可用「测试本机通知」验证系统权限。真实任务开始后回到主屏幕，支持灵动岛的 iPhone 可长按展开。没有任务时可点「预览灵动岛」。退到后台后不会持续轮询，过期时卡片提示重新连接。
- 启用开发推送后，Mac 通过 Apple 推送通知服务（APNs）发送提醒、更新或结束已启动的实时活动。实时活动从 App 前台启动，不支持从后台远程新建。点按灵动岛打开当前任务列表。点按通知时重新核对账号及事件，已过期的事件回到任务列表，任何情况下都不会代替用户批准或发送消息。
- 只检查当前共享账号最近 50 个主会话。对最近一小时更新的会话检查最新一轮终态。只在两次采样之间短暂出现的请求可能漏报。多个会话共用一张卡片。紧凑视图显示优先任务，长按展开最多列出三项，依次优先显示待批准、待回答和最近活跃的任务。点按可进入任务列表。

### 配置 Mac 上的 APNs 沙盒

仅测试后台推送时需要此步骤。当前 Relay 只支持 APNs 开发沙盒。

1. 在 Apple Developer 为主应用的独立 App ID 启用 Push Notifications，更新开发描述文件。在 Xcode 主应用的 Debug 构建设置中添加 `TAILAGENT_PUSH_ENTITLEMENTS`，值为 `TailAgent/Push.entitlements`。命令行用户可在当前终端执行 `export TAILAGENT_PUSH_ENTITLEMENTS=TailAgent/Push.entitlements`，再按上方步骤重新构建并安装真机包。确认签名包含 `aps-environment=development`。
2. 仅使用此应用的沙盒密钥。在**运行中 Relay 的安装根目录**下建立 `.local/ios-push/`。将密钥保存为 `AuthKey.p8`，在同目录创建 `apns.json`。目录权限设为 `0700`，两个文件设为 `0600`，均由运行 Relay 的用户持有。用主应用标识符（不含 `.Live`）、Team ID 和 Key ID 替换以下占位符。后两项均为 10 位大写字母或数字。

```json
{
  "environment": "sandbox",
  "bundle": "<MAIN_APP_BUNDLE_ID>",
  "team": "<APPLE_TEAM_ID>",
  "keyId": "<APNS_KEY_ID>"
}
```

3. 重启 Relay，打开 App 并启用「任务通知」。看到「已注册 Apple 开发推送」后点「测试远程通知」。App 会在 12 秒内检查本次远程通知是否送达。Apple 接受发送请求仅表示服务端提交成功。让一个真实会话在退到后台后结束，点按灵动岛返回。设置中的「上次收到任务推送」来自 iOS 通知中心或系统回调，「实时活动推送时间」来自 ActivityKit 收到的服务端时间戳。前台轮询不会生成这两项记录。
4. 设备订阅保存在本机同目录 `devices.json`，有效期 7 天，前台使用会续期。仅有已订阅的设备时 Relay 才定时检查，发送前复查 Tailscale 归属和共享账号。切换电脑或停用推送前请保持旧电脑在线，以便撤销注册。停用服务时先在手机关闭两个开关，再从安装目录移除密钥和配置、重启 Relay，按需在 Apple 后台撤销这把专用密钥。

## 分发构建

- **iOS** · 以上调试命令只生成 `.app`。要导出或通过 TestFlight 分发，请使用自己的开发者团队，检查两个 target 的 Release 签名、版本号和构建号，保持沙盒推送设置为空。在 Xcode 选择 iOS 真机目标，执行 **Product → Archive**，在 Organizer 验证归档并选择 **Distribute App**。按分发资格选择导出 IPA 或通过 App Store Connect 上传。TestFlight 和 App Store 需要加入 Apple Developer Program。当前沙盒推送无法用于这些分发包。[Apple 分发指南](https://developer.apple.com/documentation/xcode/distributing-your-app-for-beta-testing-and-releases)
- **Android** · 项目未配置 Release 签名。在 Android Studio 选择 **Build → Generate Signed Bundle / APK**，选择 APK（直接安装）或 Android App Bundle（上传 Google Play），选择 `app` 模块、自己的签名密钥、输出目录和 `release` 变体。升级时保持签名兼容并递增 `versionCode`。妥善备份密钥。[Android 签名指南](https://developer.android.com/studio/publish/app-signing)

**提交前检查** · 个人 Team ID、Bundle ID、设备标识、私网域名和本机路径不要写进共享工程或示例。不要提交 `.local/`、`local.properties`、签名密码、证书、密钥库、描述文件、推送密钥、设备订阅、日志或构建产物。分享问题截图前遮盖二维码和地址。

## 常见问题

| 现象 | 排查方法 |
| --- | --- |
| App 不接受地址 | 从电脑「连接手机」重新复制完整 HTTPS 首页。不要用本机回环地址、IP、其他端口、会话链接或带参数的地址。 |
| 已连接但网页打不开 | 先在手机浏览器打开同一地址。检查电脑是否休眠、Relay、Tailscale、DNS 和代理设置，恢复后点「重新连接」。[连接排查](../docs/guide.zh-CN.md#连接排查) |
| Xcode 签名失败 | 检查两个 target 的 Team、主应用标识符与 `.Live` 扩展的描述文件。普通安装时清空推送设置，命令行可用 `unset TAILAGENT_PUSH_ENTITLEMENTS`。 |
| Gradle 找不到 SDK 或 JDK | 检查 `ANDROID_HOME`、`java -version` 和 Android Studio 的 SDK Manager，确认已安装 Platform 35 与 Build Tools。 |
| iPhone 只显示「测试本机通知」 | 检查是否直连 Mac、主应用是否使用推送签名、Relay 的沙盒配置是否匹配主应用，以及系统权限和设备注册状态。 |
| 收到两份通知 | 网页和 iOS App 各自订阅，关闭其中一处即可。 |

## 开发验证

按平台选择检查。Swift 测试验证地址和导航，Node 测试使用内存发送器，不连接 Apple。Android 命令执行单元测试、Lint 和打包。

```sh
mkdir -p .tmp
swiftc mobile/ios/TailAgent/Endpoint.swift mobile/ios/Tests/main.swift -o .tmp/tailagent-ios-tests
.tmp/tailagent-ios-tests
node --test test/ios-notifications.test.mjs
```

```sh
./mobile/android/gradlew -p mobile/android :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
```

### iOS Debug 诊断

下列变量只用于本机调试。冷启动时传入，核对文件修改时间是否属于本次运行。不要把个人参数保存到共享 scheme。

- `TAILAGENT_URL` 在没有已保存地址时填入合法的私网首页。`TAILAGENT_CHECK=1` 将加载状态写到应用缓存 `Library/Caches/TailAgentCheck.txt`。`mounted` 表示 Vue 已挂载，`workspace` 表示已显示会话工作区。
- `TAILAGENT_NOTIFICATION_CHECK=1` 只在 App 和系统都允许通知时安排本机提醒。`Library/Caches/TailAgentNotificationCheck.txt` 记录本机提醒、设备令牌和真实活动的状态。`Library/Caches/TailAgentRemoteCheck.txt` 记录远程测试、任务和实时活动的时间戳。注册成功或本机提醒出现都无法证明远程送达。

请勿在共享构建中启用编译条件 `TAILAGENT_INITIAL_TITLES`。它仅用于设备主人明确同意的单机 Debug 升级，且只对已注册推送、还没有标题偏好的安装生效。

### 真机验收

- 现有 Web 功能随电脑版本变化。App 没有本地会话副本或后台常驻服务。浏览器、主屏幕 PWA 和原生 App 的草稿与偏好分别保存。切换电脑会保留之前站点的数据。
- 仅允许当前电脑的 HTTPS 首页作为主页面。用户点击外部网页链接时交给系统浏览器。首版没有支持额外的 10444 跨端口跳转，不向远程网页提供原生脚本桥。
- Android 上传文件使用系统文件选择器，拍照只授权相机写入本次临时文件。
- 真机验收覆盖冷启动、取消扫码、非法地址、断网重连、键盘与安全区、外链、相册多选、拍照及取消、草稿恢复、确认弹窗的取消分支。在独立测试会话验证发送、回复和审批。确认关闭或切换 App 后不会自动重发。
