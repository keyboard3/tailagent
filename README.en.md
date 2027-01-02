# TailAgent · A personal AI workspace across devices

Start a coding task on your computer, then check progress, answer questions and approve actions from your phone. Send selected text to Hermes for a follow-up task, or open the remote desktop to inspect the result yourself.

TailAgent is a self-hosted Codex Web UI and mobile client with support for Hermes Agent, DeepSeek Harness and Antigravity. Your assistants and projects stay on your Windows PC or Mac. Your phone connects over a private Tailscale network. **Start with Codex alone. Hermes and remote desktop access are optional.**

[简体中文](README.md) · [Quick start](#quick-start) · [Supported assistants](#supported-assistants) · [Remote desktop](#remote-desktop-experimental) · [User guide](docs/guide.md)

## On your phone

| Check installed assistants | Review a handoff to Hermes | Choose a Windows display mode |
| :---: | :---: | :---: |
| <img src="docs/assets/agent-management.png" width="280" alt="Check installed assistants"> | <img src="docs/assets/hermes-handoff.png" width="280" alt="Review a handoff to Hermes"> | <img src="docs/assets/windows-workspace.png" width="280" alt="Choose a Windows display mode"> |

*Screenshots show the running web client with sample conversations and simulated devices. The third screen shows the desktop launcher. TailAgent is an unofficial personal beta with a Simplified Chinese interface and no affiliation with OpenAI.*

- **Continue a task.** Find questions, approvals, running tasks and unread replies in the inbox. Add instructions in the original thread, inspect tool activity and review attachments and code changes. [Respond to requests](docs/guide.md#respond-to-requests)
- **Switch computers.** Browse projects and Codex conversations on compatible devices under the same account, subject to device permissions. Upload files through a direct connection to the target host. [Device switching (experimental)](docs/guide.md#device-switching-experimental)
- **Hand work to Hermes.** Connect the main client directly to Codex and the Hermes desktop gateway on the same host. Select text, check the destination and edit the task. Only the text you confirm is sent. Follow the receipt to the new conversation and return to the source message. Switching assistants never forwards a conversation automatically. [Handoffs and subtasks (experimental)](docs/guide.md#local-assistants-experimental)
- **Get notified.** Enable notifications on supported devices and browsers to catch requests and review results. [Notification setup](docs/guide.md#windows-and-mac-notifications)

<details>
<summary>See a shared Codex conversation</summary>

| Find a pending question | Answer in the original thread | Review the result |
| :---: | :---: | :---: |
| <img src="docs/assets/shared-list.png" width="260" alt="Shared conversations"> | <img src="docs/assets/shared-question.png" width="260" alt="Answer a Codex question"> | <img src="docs/assets/shared-result.png" width="260" alt="Review the Codex reply"> |

</details>

## Moving between devices

Start a task on your computer and answer questions from your phone. Keep your Windows PC or Mac awake and online with Tailscale running. Join the same tailnet on your phone or another computer. Use the same HTTPS address from **连接手机** on Wi-Fi and cellular data. Add it to your Home Screen for quick access.

**Already use a proxy on Android?** Choose FlClash with built-in Tailscale. Route connections to your host through the Tailscale outbound while keeping your usual rules for other traffic. On iPhone and iPad, use official Tailscale. See [network setup and routing examples](docs/network.md).

## Quick start

Give this prompt to a coding assistant on your host computer, or follow the manual steps below.

> Install TailAgent on this computer using the README at https://github.com/keyboard3/tailagent. Check existing services and Tailscale routes first and preserve their settings. Set up the shared Codex connection for this OS, then verify local and private phone access. Tell me before any sign-in, permission prompt or desktop app restart.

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

## Remote desktop (experimental)

Connect directly to the host and open **远程工作区** in the conversation toolbar. TailRemote is an optional, separately installed component. Restrict TCP 7443 to your own devices as well. Disabling a device in TailAgent only controls access through the workspace.

| Host | Supported behavior |
| --- | --- |
| Windows 10/11 x64 | The custom viewer supports rotation. With **自适应横屏**, a single touch viewer can temporarily switch the physical primary display to a supported resolution. Some letterboxing may remain. The host attempts to restore the original mode after the last viewer disconnects. |
| macOS | The separate Landscape development app supports landscape takeover and virtual displays. Grant Screen Recording and Accessibility permissions. Mirroring and window adjustments affect the local desktop. |

After setting up TailAgent on a new Windows PC, give your local assistant this prompt.

> Follow SKILL.md at https://github.com/keyboard3/tailremote/tree/landscape to set up adaptive landscape on Windows. Check the installed version, run `node windows/install-landscape.mjs` from the fork in an elevated terminal as the same desktop user, and verify the viewer and TailAgent entry. Preserve the existing installation if versions conflict.

The installer targets TailRemote 2.6.1. Check touch input, aspect ratio and restoration with a real phone. [Windows and Mac setup and verification](docs/guide.md#optional-tailremote-desktop-access) · [Separate fork and AGPL-3.0 license](https://github.com/keyboard3/tailremote/blob/landscape/LICENSE)

## Supported assistants

| Assistant and mode | Conversations | Questions and approvals |
| --- | --- | --- |
| Codex shared workspace | Start, resume, steer, interrupt and inspect execution steps | Respond to supported requests on your phone, including one-time approval for some MCP actions |
| Hermes Agent (experimental) | Desktop gateway history, tool summaries, subtasks and handoffs. ACP fallback has fewer capabilities. | Answer individual questions over a direct gateway connection and steer eligible tasks. Handle multi-select, batches and tool approvals in Hermes. |
| DeepSeek Harness (experimental) | Browse by project and resume via ACP. History previews depend on local logs and runtime support. | No pending requests inferred from ACP |
| Antigravity Desktop (macOS, experimental) | Use the local sidecar to continue original conversations, stream replies, view available tool activity and preselect models. | Approve and stop in the desktop app. Check uncertain sends before retrying. |
| Antigravity CLI (experimental) | Sign in to `agy` to create, replay and resume via ACP. After importing an app conversation with `/resume` → Other, replies stay in the CLI copy. | Only the directly connected main client can approve a tool once |

<details>
<summary>Antigravity setup, model selection and reconnection</summary>

In direct connections, open the account panel for CLI quota and reset times. The App may use a different account. CLI chats display streamed replies, model and effort controls, and context usage when provided by ACP. Desktop conversations preselect the last generation’s model and effort when its exact ID is available in the CLI list. Each message requests the selected variant. You can change it before sending. Unmatched models fall back to the App default. A notice appears when the App reports a different model for your request. The live view shows streamed text and the App’s context estimate. A running tool may initially have a generic label until the App reports its type. The indexed view can lag during reconnection. You can edit drafts while sending is paused. When the live view returns and the conversation is idle, check the history before sending manually. Reconnecting does not resend messages.

On macOS, start Antigravity App first. Run `/usr/bin/python3 -IB scripts/install-agy-sidecar.py` once to enable the local bridge. This updates the App configuration directly, without its review dialog. It grants no tool permissions. The bridge lets the current OS user and authorized direct TailAgent clients read indexed conversations and continue them as the user. Disable it under Automations → TailAgent 桌面会话. Search results may lag or omit content.

</details>

Each assistant uses its own local permissions and billing settings. [Assistant setup and limits](docs/guide.md#local-assistants-experimental) · [TailAgent MIT license](LICENSE)

## Further reading

- [Reading and copying](docs/guide.md#mobile-reading) · [Images and documents](docs/guide.md#images-and-documents) · [Projects and change previews](docs/guide.md#projects-and-change-previews)
- [Device switching](docs/guide.md#device-switching-experimental). Check which devices on your Tailscale account can read and write Codex conversations.
- [Mac verification](docs/collaboration.md) (legacy Web control experiment). Approve each read-only check from a Windows project thread. Both computers need clean copies of the same repository at the same commit.
- [Updates and rollback](docs/guide.md#updates-and-rollback) · [Windows login task](WINDOWS.md#windows-管理器与系统更新) · [macOS LaunchAgent](docs/guide.md#macos-shared-startup-and-phone-access)
- [Mobile apps and PWA](docs/guide.md#mobile-apps) · [Notifications](docs/guide.md#windows-and-mac-notifications)
- [Tests and historical verification](docs/verification.md) · [Live checks (Chinese)](docs/live-acceptance.md)
