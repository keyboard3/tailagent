# TailAgent

**Keep your AI coding assistants working on your computer. Follow along from your phone.**

Give Codex a task before you head out. On your phone, see which projects need an answer, respond to approval requests and review code changes and test results. If something needs work, send feedback to the same thread. Pick it up again at your desk.

Self-host TailAgent on Windows or macOS. Connect over your private Tailscale network from a phone browser, a Home Screen web app or a self-built iOS or Android app. Your assistants and projects stay on the host computer. Keep it awake and online.

[简体中文](README.zh-CN.md) · [Quick start](#quick-start) · [Mobile apps](#mobile-apps) · [Supported assistants](#supported-assistants) · [User guide](docs/guide.md) · [Roadmap](#roadmap) · [MIT license](LICENSE)

| Find tasks waiting for you | Answer in the original thread | Review changes and test results |
| :---: | :---: | :---: |
| <img src="docs/assets/phone-inbox.png" width="280" alt="Inbox with a question about recipe search, an installation approval and a dark mode change awaiting review"> | <img src="docs/assets/phone-question.png" width="280" alt="Codex asks whether searching for tomato should match ingredients as well as recipe names"> | <img src="docs/assets/phone-review.png" width="280" alt="Two changed files and three passing checks, with buttons to request changes or accept the work"> |

*Screenshots show simulated conversations from the legacy Web control mode. TailAgent is an unofficial, self-hosted beta for one person. The interface is in Simplified Chinese. The project is independent of OpenAI.*

## Follow a task from your phone

1. **Open a conversation.** On Windows and Mac, open or create a thread once Desktop and Relay share the same App Server.
2. **Respond to requests.** Tap the bottom-left button to open **会话与进度** (inbox). Questions and approvals from authorized hosts come first. Tap a request marked **手机可处理** to open it without submitting a response. [Notifications](docs/guide.md#windows-and-mac-notifications) are optional.
3. **Review the result.** Open the thread from **未读回复** (unread replies). To inspect the process, choose **更多操作 → 查看执行过程**. Send feedback in the same thread.
4. **Return to your desk.** Continue in Desktop without transferring control. The shared workspace has no separate acceptance step.

## Quick start

> [!WARNING]
> **There is no app login.** Anyone who can reach the service, including other local users, may be able to read conversations and images, upload files, change pins and send instructions to your assistants. Use a trusted personal computer. Restrict Tailscale access to your own devices before enabling remote access. Keep the service off the public internet and shared LANs. Never enable Funnel.

Upgrading from MobiDesk Relay? Keep the original installation directory and follow the [migration guide](docs/updates.md). For a new installation, run these commands on the computer that runs your assistant.

```sh
git clone https://github.com/keyboard3/tailagent.git
cd tailagent
```

**For phone access**, connect both devices to the same personal tailnet with the same account. Enable MagicDNS and HTTPS. Restrict TCP 10443 on the host to your own devices. Run `tailscale serve status` first. If another service uses the port, leave its routes intact and pause remote setup.

**For local use**, skip Tailscale, follow the startup instructions for your OS and open [127.0.0.1:4327](http://127.0.0.1:4327/). The server listens only on loopback.

### Windows

Sign in to the Microsoft Store version of Codex. Open PowerShell as the same user in the same interactive session. Keep the default Codex data directory on NTFS. Node.js needs built-in SQLite and Zstandard support. Use Node.js 22.22.0 to match the tested setup. [Windows requirements](WINDOWS.md)

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run doctor
```

Use your existing [interactive login task](WINDOWS.md#windows-管理器与系统更新) if installed. For a first manual launch, run `node src/main.mjs --windows-shared-login` in the same interactive session. For phone access, append `--tailscale` if port 10443 is free. The private route closes when the manual process exits.

**If Codex is running independently, the launcher waits for idle tasks, requests a normal quit and reopens the app with the shared connection.** Save work in other windows first. Once connected, [connect your phone](#connect-a-phone).

### macOS

Use Node.js 22.22+ and npm. Open `/Applications/ChatGPT.app` as usual with its local Codex daemon running under the same user. Other installation paths and standalone apps are unverified.

```sh
npm ci --ignore-scripts
npm run build
npm run doctor
```

The Mac workspace requires Desktop and Relay to share the bundled App Server. Writes pause when the connection or writer lock cannot be verified. With an existing shared connection, run `npm start`. Manual Relay startup leaves Desktop running. Re-enable notifications for the current account if your previous subscription was machine-only.

On a local or verified same-account direct connection, create shared chats from the sidebar. While a chat is idle, select the model below the composer to change the model, reasoning effort, sandbox or approval policy. Unchanged settings follow Desktop. Full access requires explicit confirmation. Review commands, file changes and turn-scoped permissions in the browser. Handle secret inputs and incomplete requests in Desktop.

**Optional shared startup at macOS login**

After building, run `npm run shared:install` as the current user from a stable installation directory. At the next graphical login, the official server and Relay start first. **If ChatGPT.app is running independently, the launcher waits for idle tasks, requests a normal quit of the entire app and reopens it with the shared connection. Other windows may close.** An existing verified connection is reused. Set `MOBILE_TAILNET_HOST` and `MOBILE_RELAY_PORT` during installation as needed. The default port is 4327. Match your existing proxy port. The installer leaves Tailscale routes untouched.

- For a fresh installation with no existing jobs loaded, stop any manual Relay and run `npm run shared:start` to run this startup sequence immediately.
- `npm run shared:status` reports installation and live connection separately. Look for `shared`. Logs and backups live in `~/Library/Application Support/TailAgent/shared/`.
- Reinstall after moving the checkout or changing Node paths. Run `npm run shared:uninstall` to restore prior login jobs. Installation and removal leave running sessions alone and take effect on logout and login. Keep the directory until logout.

For phone access, install the Tailscale CLI and `jq` and make sure you can configure [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve). Start the web app with the allowed HTTPS host.

```sh
MOBILE_TAILNET_HOST="$(tailscale status --json | jq -r '.Self.DNSName | rtrimstr(".")'):10443" npm start
```

In a second terminal, run the following commands if 10443 is free. If a dedicated HTTPS root route already points to `http://127.0.0.1:4327` on that port, just check its status.

```sh
tailscale serve --bg --https=10443 http://127.0.0.1:4327
tailscale serve status
```

On Mac, the route persists after the web app exits. Run `tailscale serve --https=10443 off` to remove that route and stop the web process separately.

### Connect a phone

1. On the host computer, open [连接手机](http://127.0.0.1:4327/#connect) or choose **切换平台 → 连接手机**. The checks leave existing routes unchanged.
2. Once the host verifies its private route and HTTPS home page, open the address in your phone’s browser or scan the QR code inside the [mobile app](#mobile-apps) on the same tailnet. Select a thread. If the list is empty, create a thread on the desktop first.
3. The code contains only the private home URL. It disappears after one minute, but the URL stays valid. Tap **重新检查** to show it again. Scanning does not grant write access. [Troubleshoot the connection](docs/guide.md#connection-checks)

### Mobile apps

| On your phone | How to get started |
| --- | --- |
| Browser | [Open the private URL](#connect-a-phone). No mobile build required. |
| Home Screen web app (PWA) | Add the page to your Home Screen from the browser. [Web notifications](docs/guide.md#windows-and-mac-notifications) are optional. |
| iPhone · iOS 16.2+ | [Build and run in Xcode on a Mac](mobile/README.md#ios). A Mac Relay also supports [Codex alerts and Live Activities](mobile/README.md#ios-notifications). |
| Android 8.0+ | [Build a debug APK](mobile/README.md#android) with Android Studio or Gradle. The WebView app has no native push support. |

Both apps load the same private page from Relay. **`npm run build` builds the web UI only.** Deploy web changes on the host. Rebuild the app when its native code changes. See the [mobile guide](mobile/README.md) for signing, installation, first connection and troubleshooting.

## Supported assistants

| Assistant and mode | Conversations | Questions and approvals |
| --- | --- | --- |
| Codex · Shared workspace | Start, resume, steer, interrupt and inspect execution steps | Respond to supported requests on your phone |
| Hermes (experimental) | Resume, load history and see tool summaries through the desktop gateway, with ACP fallback | When the gateway reports a wait, respond in Hermes |
| DeepSeek Harness (experimental) | Browse by project and resume via ACP. History previews depend on local logs and runtime support. | No pending requests inferred from ACP |

Switching assistants leaves running tasks active. Each assistant uses its own local permissions and billing settings. [Assistant setup and limits](docs/guide.md#local-assistants-experimental)

## Advanced use

- [Reading and copying](docs/guide.md#mobile-reading) · [Images and documents](docs/guide.md#images-and-documents) · [Projects and change previews](docs/guide.md#projects-and-change-previews)
- [Device switching](docs/guide.md#device-switching-experimental). Compatible personal devices on the same Tailscale account automatically share read and write access.
- [Mac verification](docs/collaboration.md) (legacy Web control experiment). Approve each read-only check from a Windows project thread. Both computers need clean copies of the same repository at the same commit.
- [Updates and rollback](docs/guide.md#updates-and-rollback) · [Windows login task](WINDOWS.md#windows-管理器与系统更新) · [macOS LaunchAgent](docs/guide.md#optional-macos-launchagent)

## Roadmap

**2026-12-28** · Historical checks at `0b64fe2` predate the Windows shared workspace.

| Feature | Verification status |
| --- | --- |
| R1 Unified inbox · R2 Answers and approvals | Two-host simulation passed. Live two-computer trial pending. |
| R3 Notifications | Simulation passed. Lock-screen trial pending. |
| R4 Legacy task review | Codex Web control simulation passed. |
| R5 First connection | Windows generated a QR code on a live host. Phone scan pending. |
| R6 Cross-device verification | Two-host simulation passed. Live Mac and Safari trial pending. |

Later candidates include Claude Code support, browser and app window previews, and remote control with separate authorization.

[Tests and verification](docs/verification.md) · [Live checks (Chinese)](docs/live-acceptance.md) · [中文迭代计划](README.zh-CN.md#迭代计划)
