# Build and use the TailAgent mobile apps

[简体中文](README.zh-CN.md) · [Project home](../README.en.md) · [iOS](#ios) · [Android](#android) · [Connect](#connect-to-your-computer) · [Notifications](#ios-notifications) · [Distribution](#distribution-builds) · [Troubleshooting](#troubleshooting) · [Developer checks](#developer-checks)

To try TailAgent without compiling an app, [open the site on your phone](../README.en.md#connect-a-phone). You can also add it to your Home Screen. To build an app from source, choose your platform below. **Run all commands from the repository root.**

| Target | Build requirements | Debug output |
| --- | --- | --- |
| [iPhone](#ios) · iOS 16.2+ | Mac, Xcode and development signing for a physical device | `TailAgent.app` with `TailAgentLive.appex` inside |
| [Android](#android) · Android 8.0+ | JDK 17 or 21 and Android SDK 35 | `app-debug.apk` signed with a debug key |

The iOS app uses SwiftUI and WKWebView. The Android app uses Kotlin and the system WebView. Both load the web UI from Relay on your computer and share the desktop conversations. You can build either app without a web build or push credentials. Keep the computer online during use. For web changes, run `npm run build` and deploy on the host as usual. Rebuild the affected app when its native code or signing changes.

## iOS

### Run on an iPhone with Xcode

Install a version of Xcode that supports your iPhone. The project has no CocoaPods dependencies.

```sh
open mobile/ios/TailAgent.xcodeproj
```

1. Sign in with your Apple Account in Xcode settings. Connect and unlock your iPhone. Trust the Mac and enable Developer Mode when prompted.
2. Select the project. In **Build Settings**, set `TAILAGENT_BUNDLE_ID` to your own unique identifier. The app uses that value directly and the extension appends `.Live`. Keep the two identifiers linked.
3. For **both** the `TailAgent` and `TailAgentLive` targets, open **Signing & Capabilities**, select the same Team and enable automatic signing. Leave `TAILAGENT_PUSH_ENTITLEMENTS` empty for a basic build.
4. Choose the `TailAgent` scheme and your iPhone, then **Product → Run**. When you see **扫码连接** (scan to connect), [connect to your computer](#connect-to-your-computer). [Apple’s device setup guide](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices)

Xcode may write personal signing settings to `project.pbxproj`. Review the diff and keep those changes local. You can also supply the values at build time as shown below.

### Build and install from the command line

To check compilation without device signing, install the iOS Simulator platform and build for the simulator. This app runs only in Simulator.

```sh
xcodebuild -project mobile/ios/TailAgent.xcodeproj -scheme TailAgent \
  -configuration Debug -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$PWD/.tmp/ios-simulator" build
```

A physical device build needs a local development certificate and provisioning profiles for both targets. Run once in Xcode to set up signing if needed. In the same terminal, run `read -r TEAM_ID`, enter your team identifier and press Return. Then run `read -r BUNDLE_ID` and enter the main app’s bundle identifier. These variables last for the current shell session. Remote push is off by default.

```sh
xcodebuild -project mobile/ios/TailAgent.xcodeproj -scheme TailAgent \
  -configuration Debug -destination 'generic/platform=iOS' \
  -derivedDataPath "$PWD/.tmp/ios-device" \
  DEVELOPMENT_TEAM="${TEAM_ID:?Set TEAM_ID}" \
  TAILAGENT_BUNDLE_ID="${BUNDLE_ID:?Set BUNDLE_ID}" \
  TAILAGENT_PUSH_ENTITLEMENTS="${TAILAGENT_PUSH_ENTITLEMENTS:-}" build
```

Run `xcrun devicectl list devices`. Run `read -r DEVICE_ID`, paste your iPhone’s Identifier and press Return. With the phone unlocked, install the Debug app below and open TailAgent on the phone. If the tool cannot list your device, use the Xcode steps above.

```sh
xcrun devicectl device install app --device "${DEVICE_ID:?Set DEVICE_ID}" \
  .tmp/ios-device/Build/Products/Debug-iphoneos/TailAgent.app
```

## Android

Install JDK 17 or 21, Android SDK Platform 35, Build Tools 35.0.0 and Platform Tools. The phone needs an up-to-date system WebView. In Android Studio, open [mobile/android](android), let Gradle sync and run on your device. For command-line builds, set `ANDROID_HOME` to the local SDK directory. The included Gradle Wrapper downloads Gradle and dependencies on the first run.

Build a debug APK on **macOS or Linux**

```sh
./mobile/android/gradlew -p mobile/android :app:assembleDebug
```

Build a debug APK in **Windows PowerShell**

```powershell
.\mobile\android\gradlew.bat -p mobile/android :app:assembleDebug
```

The APK is at `mobile/android/app/build/outputs/apk/debug/app-debug.apk`. Transfer it to your own test phone to install it directly. For USB installation, enable USB debugging, authorize the computer and add the SDK’s `platform-tools` directory to `PATH`. Check that `adb devices` shows only your intended device online, then run the following command.

```sh
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

Use this debug signature only for testing. The Android app has no native push integration. Try [Home Screen web notifications](../docs/guide.md#windows-and-mac-notifications) if you need alerts.

## Connect to your computer

1. Follow the [quick start](../README.en.md#quick-start) to start Relay and the private HTTPS route on Windows or macOS. Use the same Tailscale account on your phone and computer. Keep the computer awake. If a different service uses TCP 10443, leave its route intact and pause setup.
2. On the host, open [连接手机](http://127.0.0.1:4327/#connect) or choose **切换平台 → 连接手机**. Test the private URL shown there in your phone’s browser.
3. In the app, tap **扫码连接** or paste the full URL. The app accepts only private home URLs like `https://computer.example.ts.net:10443/`. Scanning just fills in the address. Verify the hostname and tap **连接电脑** (connect). Scanning uses VisionKit on iOS and ZXing on Android. Paste the address if the camera is unavailable.
4. Send a message in a separate test conversation and check for the same reply on the phone and desktop. If the connection drops, check the thread before sending again.
5. The app remembers the last computer. Tap **⋮** on the right to switch hosts, reload or open the page in your browser. On Android, the back gesture also opens this menu. Check unsent drafts and pending actions before switching.

> [!WARNING]
> There is no separate app login. Connect only to a trusted personal computer. Limit Relay access to your devices. Keep the service off shared LANs and the public internet. Never enable Funnel.

## iOS notifications

Native Codex alerts and Live Activities require a direct, same-account connection to a **Mac Relay** with a shared Codex workspace. When upgrading, rebuild the web UI and restart Relay. Tap **⋮** on the iPhone. Enable **任务通知** (task alerts) and **锁屏与灵动岛** (Lock Screen and Dynamic Island) independently. The first snapshot establishes a baseline. Badges count conversations with pending requests or unread replies.

**Task titles** are off by default. Enable **显示任务标题** on each device where you want short conversation titles on notifications, the Lock Screen and Dynamic Island. When you use remote push, Apple also receives those titles. Avoid sensitive names. The app uses a short task code when titles are off, missing or resemble a path. It never fills in missing titles from messages or working directories. The subscription file omits titles. Stay connected when disabling titles so the app can remove the old subscription and clear existing title alerts.

**Completion alerts** wait at least five seconds. Before delivery and on retries, Relay checks the latest turn, Desktop’s unread flag and TailAgent read receipts. Reading the reply or starting another turn suppresses that alert. If the completion time is missing, the delay starts when Relay observes completion. Polling, timestamp precision and delivery scheduling can add time. Failures, questions, approvals and Live Activity updates skip this delay.

- **Without remote push**, the foreground app checks roughly every four seconds and can recheck sooner when an alert is due. Tap **测试本机通知** to test local permission or **预览灵动岛** for a demo. Return to the Home Screen and long-press the Dynamic Island on supported iPhones. Polling stops in the background. Stale cards prompt you to reconnect.
- **With development push**, the Mac uses Apple Push Notification service (APNs) to deliver alerts and update or end an existing Live Activity. Start the activity in the foreground. Tapping the Dynamic Island opens the inbox. Tapping a notification rechecks the account and event. Expired events return to the inbox. Tapping never approves requests or sends messages.
- Relay checks the 50 most recent main conversations for the shared account. It checks the latest turn for completion or failure in threads updated within the last hour. Short requests between samples can be missed. One card covers multiple conversations. The compact view prioritizes one task. Expand it to see up to three, with approvals first, then questions and recent activity.

### Optional APNs sandbox on the Mac

Only background push tests need this setup. Relay currently supports the APNs development sandbox only.

1. Enable Push Notifications for the main App ID in Apple Developer and refresh the development profile. In the main target’s Debug build settings, add `TAILAGENT_PUSH_ENTITLEMENTS` with the value `TailAgent/Push.entitlements`. For the command-line build, run `export TAILAGENT_PUSH_ENTITLEMENTS=TailAgent/Push.entitlements` in the current shell. Rebuild and reinstall on the phone. Check that the signature includes `aps-environment=development`.
2. Use a sandbox key dedicated to this app. Create `.local/ios-push/` under the **running Relay’s installation root**. Save the key as `AuthKey.p8` and create `apns.json` alongside it. Set directory permissions to `0700` and both files to `0600`, owned by the user running Relay. Replace the placeholders with the main bundle ID (without `.Live`), Team ID and Key ID. The last two each contain 10 uppercase letters or digits.

```json
{
  "environment": "sandbox",
  "bundle": "<MAIN_APP_BUNDLE_ID>",
  "team": "<APPLE_TEAM_ID>",
  "keyId": "<APNS_KEY_ID>"
}
```

3. Restart Relay, open the app and enable task alerts. Once **已注册 Apple 开发推送** appears, tap **测试远程通知**. The app checks for receipt for 12 seconds. Apple accepting a request alone does not confirm delivery. Let a real task finish while the app is in the background, then tap the Dynamic Island. **上次收到任务推送** reflects a notification center record or callback. **实时活动推送时间** comes from ActivityKit. Foreground polling updates neither timestamp.
4. Relay stores subscriptions in `devices.json` in the same directory. They expire after seven days and renew during foreground use. Relay polls only with active subscriptions and rechecks Tailscale identity and the shared account before delivery. Keep the previous host online when switching or unsubscribing. To retire push, turn off both switches on the phone, remove the local key and configuration, restart Relay and revoke the dedicated key in Apple Developer as appropriate.

## Distribution builds

- **iOS** · The Debug commands produce a `.app` bundle. To export or use TestFlight, check Release signing for both targets, the version and the build number with your own team. Leave the sandbox push setting empty. Select an iOS device destination and choose **Product → Archive** in Xcode. Validate the archive in Organizer and choose **Distribute App**. Select an eligible IPA export method or upload to App Store Connect. TestFlight and App Store distribution require Apple Developer Program membership. These builds cannot use Relay’s sandbox push. [Apple distribution guide](https://developer.apple.com/documentation/xcode/distributing-your-app-for-beta-testing-and-releases)
- **Android** · The project has no release signing configuration. In Android Studio, select **Build → Generate Signed Bundle / APK**. Choose APK for direct installation or Android App Bundle for Google Play. Select the `app` module, your own signing key, an output directory and the `release` variant. Keep signing compatible for updates, increment `versionCode` and back up your key securely. [Android signing guide](https://developer.android.com/studio/publish/app-signing)

**Before contributing**, check shared project files and examples for personal team and bundle IDs, device identifiers, private hostnames and local paths. Keep `.local/`, `local.properties`, signing passwords, certificates, keystores, profiles, push keys, device subscriptions, logs and build outputs out of commits. Redact QR codes and private URLs from screenshots.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The app rejects the URL | Copy the complete HTTPS home URL from **连接手机**. Avoid loopback addresses, IPs, other ports, thread links and query parameters. |
| The page fails to load | Try the same URL in the phone browser. Check host sleep, Relay, Tailscale, DNS and proxy settings. Tap **重新连接** to retry. [Connection checks](../docs/guide.md#connection-checks) |
| Xcode signing fails | Check the Team and profiles for the main identifier and its `.Live` extension. Clear the optional push setting for a basic build. In the shell use `unset TAILAGENT_PUSH_ENTITLEMENTS`. |
| Gradle cannot find the SDK or JDK | Check `ANDROID_HOME`, `java -version` and the Android Studio SDK Manager for Platform 35 and Build Tools. |
| Only **测试本机通知** appears | Check the direct Mac connection, push signing, Relay’s sandbox configuration and matching bundle ID, notification permissions and device registration. |
| Duplicate alerts | The web app and iOS app subscribe separately. Disable one subscription. |

## Developer checks

Choose the checks for your platform. Swift tests cover URLs and navigation. The Node tests use an in-memory sender without contacting Apple. The Android command runs unit tests, lint and the debug build.

```sh
mkdir -p .tmp
swiftc mobile/ios/TailAgent/Endpoint.swift mobile/ios/Tests/main.swift -o .tmp/tailagent-ios-tests
.tmp/tailagent-ios-tests
node --test test/ios-notifications.test.mjs
```

```sh
./mobile/android/gradlew -p mobile/android :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
```

### iOS Debug diagnostics

Use these launch variables locally on a cold start. Check file modification times against the current run. Keep personal settings out of the shared scheme.

- `TAILAGENT_URL` supplies a valid private home URL only if no address is saved. `TAILAGENT_CHECK=1` writes loading status to `Library/Caches/TailAgentCheck.txt`. Look for `mounted` after Vue mounts and `workspace` once the chat workspace appears.
- `TAILAGENT_NOTIFICATION_CHECK=1` schedules a local alert only with existing app and system permission. `Library/Caches/TailAgentNotificationCheck.txt` records local alert, token availability and active non-demo activity status. `Library/Caches/TailAgentRemoteCheck.txt` records remote test, task and Live Activity timestamps. Registration or a local alert alone cannot confirm remote delivery.

Keep the `TAILAGENT_INITIAL_TITLES` compilation condition out of shared builds. It is reserved for a single-device Debug upgrade with the owner’s explicit consent. It applies only to installations already registered for push without a saved title preference.

### Device checks

- Relay supplies the web features. The apps keep no separate conversation database or always-on background service. The browser, PWA and apps keep their own drafts and preferences. Switching computers preserves the previous site’s data.
- The main page stays on the selected HTTPS home URL. External links open in the system browser. The apps have no cross-port navigation to 10444 or native scripting bridge exposed to the page.
- Android uses the system file picker. Camera write access is limited to the temporary capture file.
- Check cold start, canceled scans, invalid URLs, reconnects, keyboard and safe area, external links, multiple photos, camera cancellation, draft recovery and canceling confirmations. Test messages, replies and approvals in a separate conversation. Check that closing or switching apps never resends a message.
