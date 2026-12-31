# TailAgent — Codex Web UI & Mobile App

**A self-hosted web and mobile client for OpenAI Codex, Hermes Agent, DeepSeek Harness and Antigravity.**

Run TailAgent on your Windows PC or Mac. Connect over your private Tailscale network from a mobile browser, a Home Screen web app or a self-built iOS or Android app. Your assistants and projects stay on your computer. Keep it awake and online.

[简体中文](README.md) · [Quick start](#quick-start) · [Supported assistants](#supported-assistants) · [User guide](docs/guide.md) · [MIT license](LICENSE)

## On your phone

| Browse conversations | Answer a question | Review the result |
| :---: | :---: | :---: |
| <img src="docs/assets/shared-list.png" width="280" alt="Codex shared conversations on a phone"> | <img src="docs/assets/shared-question.png" width="280" alt="Answering a Codex question in the original thread"> | <img src="docs/assets/shared-result.png" width="280" alt="Reading the result of a Codex task"> |

*Screenshots show the current Codex shared workspace with simulated data. TailAgent is an unofficial, self-hosted beta for one person. The interface is in Simplified Chinese. The project is independent of OpenAI.*

## Key features

- **Track several projects.** Pin frequent conversations and open **会话与进度** to find questions, approvals and unread replies. On wide screens, the quick switch button sits to the left of the model selector in the composer toolbar. When the toolbar is unavailable, use the button in the sidebar. Switching assistants leaves running tasks active.
- **Keep work moving.** Answer questions, review supported approvals and send follow-up instructions in a shared Codex thread. If a task stops and **恢复执行** appears, resume it in the same thread.
- **Check the result.** Read replies, inspect execution steps and review code changes. Open links that allow embedding in a movable, resizable window alongside the conversation.
- **Monitor context usage.** See how much of the context window a conversation uses when the assistant reports usage and capacity.

## Moving between devices

Start a task on your computer and answer questions from your phone. Keep your Windows PC or Mac awake and online with Tailscale running. Join the same tailnet on your phone or another computer. Use the same HTTPS address from **连接手机** on Wi-Fi and cellular data. Add it to your Home Screen for quick access.

**Already use a proxy on Android?** Choose FlClash with built-in Tailscale. Route connections to your host through the Tailscale outbound while keeping your usual rules for other traffic. On iPhone and iPad, use official Tailscale. See [network setup and routing examples](docs/network.md).

## Quick start

> [!WARNING]
> **There is no app login.** Anyone who can reach the service, including other local users, may be able to read conversations and images, upload files, change pins and send instructions to your assistants. Use a trusted personal computer. Restrict Tailscale access to your own devices before enabling remote access. Keep the service off the public internet and shared LANs. Never enable Funnel.

For a new installation, run these commands on the computer that runs your assistant.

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

**For your first shared Codex connection**, follow [Mac shared startup and phone access](docs/guide.md#macos-shared-startup-and-phone-access). Save work first, as the launcher may quit and reopen all of ChatGPT.app. For local use with an existing shared connection, run `npm start`. Phone access also requires an HTTPS hostname and Tailscale Serve. The route persists after the web process exits.

### Connect a phone

1. On the host computer, open [连接手机](http://127.0.0.1:4327/#connect) or choose **切换平台 → 连接手机**. The checks leave existing routes unchanged.
2. Once the host verifies its private route and HTTPS home page, open the address in your phone’s browser or scan the QR code inside the [mobile app](mobile/README.md) on the same tailnet. Select a thread. If the list is empty, create a thread on the desktop first.
3. The code contains only the private home URL. It disappears after one minute, but the URL stays valid. Tap **重新检查** to show it again. Scanning does not grant write access. [Troubleshoot the connection](docs/guide.md#connection-checks)

## Supported assistants

| Assistant and mode | Conversations | Questions and approvals |
| --- | --- | --- |
| Codex Web UI & Mobile App · Shared workspace | Start, resume, steer, interrupt and inspect execution steps | Respond to supported requests on your phone |
| Hermes Agent Web UI (experimental) | Resume, load history and see tool summaries through the desktop gateway, with ACP fallback | When the gateway reports a wait, respond in Hermes |
| DeepSeek Harness Web UI (experimental) | Browse by project and resume via ACP. History previews depend on local logs and runtime support. | No pending requests inferred from ACP |
| Antigravity Desktop (macOS, experimental) | Stream replies and supported tool activity in an existing App conversation and send text. Requires the local TailAgent sidecar. | Handle approvals and stops in the App. If delivery is uncertain, check the App before retrying. |
| Antigravity CLI (experimental) | Install and sign in to `agy`. Use `/resume` → Other to import an App conversation, then refresh. Replies stay in the CLI copy. | Only the directly connected main client can approve a tool once |

In direct connections, open the account panel for CLI quota and reset times. The App may use a different account. CLI chats display streamed replies, model and effort controls, and context usage when provided by ACP. Desktop conversations preselect the last generation’s model and effort when its exact ID is available in the CLI list. Each message requests the selected variant. You can change it before sending. Unmatched models fall back to the App default. A notice appears when the App reports a different model for your request. The live view shows streamed text and the App’s context estimate. A running tool may initially have a generic label until the App reports its type. The indexed view can lag during reconnection. You can edit drafts while sending is paused. When the live view returns and the conversation is idle, check the history before sending manually. Reconnecting does not resend messages.

On macOS, start Antigravity App first. Run `/usr/bin/python3 -IB scripts/install-agy-sidecar.py` once to enable the local bridge. This updates the App configuration directly, without its review dialog. It grants no tool permissions. The bridge lets the current OS user and authorized direct TailAgent clients read indexed conversations and continue them as the user. Disable it under Automations → TailAgent 桌面会话. Search results may lag or omit content.

Each assistant uses its own local permissions and billing settings. [Assistant setup and limits](docs/guide.md#local-assistants-experimental)

## Further reading

- [Reading and copying](docs/guide.md#mobile-reading) · [Images and documents](docs/guide.md#images-and-documents) · [Projects and change previews](docs/guide.md#projects-and-change-previews)
- [Device switching](docs/guide.md#device-switching-experimental). Compatible personal devices on the same Tailscale account automatically share read and write access.
- [Mac verification](docs/collaboration.md) (legacy Web control experiment). Approve each read-only check from a Windows project thread. Both computers need clean copies of the same repository at the same commit.
- [Updates and rollback](docs/guide.md#updates-and-rollback) · [Windows login task](WINDOWS.md#windows-管理器与系统更新) · [macOS LaunchAgent](docs/guide.md#macos-shared-startup-and-phone-access)
- [Mobile apps and PWA](docs/guide.md#mobile-apps) · [Notifications](docs/guide.md#windows-and-mac-notifications)
- [Tests and historical verification](docs/verification.md) · [Live checks (Chinese)](docs/live-acceptance.md)
