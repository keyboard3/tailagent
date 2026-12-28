# TailAgent

**Keep your AI coding assistants working on your computer. Follow along from your phone.**

Give Codex a task before you head out. On your phone, see which projects need an answer, respond to approval requests and review code changes and test results. If something needs work, send feedback to the same thread. Pick it up again at your desk.

Self-host TailAgent on Windows or macOS and connect your phone’s browser over a private Tailscale network. Your assistants and projects stay on the host computer. Keep it awake and online.

[简体中文](README.zh-CN.md) · [Quick start](#quick-start) · [Supported assistants](#supported-assistants) · [User guide](docs/guide.md) · [Roadmap](#roadmap) · [MIT license](LICENSE)

| Find tasks waiting for you | Answer in the original thread | Review changes and test results |
| :---: | :---: | :---: |
| <img src="docs/assets/phone-inbox.png" width="280" alt="Inbox with a question about recipe search, an installation approval and a dark mode change awaiting review"> | <img src="docs/assets/phone-question.png" width="280" alt="Codex asks whether searching for tomato should match ingredients as well as recipe names"> | <img src="docs/assets/phone-review.png" width="280" alt="Two changed files and three passing checks, with buttons to request changes or accept the work"> |

*Screenshots use simulated Codex conversations under Web control. TailAgent is an unofficial, self-hosted beta for one person. The interface is in Simplified Chinese. The project is independent of OpenAI.*

## Follow a task from your phone

1. **Take control.** Select **接管电脑** in the sidebar. TailAgent checks that tasks are idle and requests a normal desktop shutdown. Web control starts only after the app exits and session write locks clear. Under Web control you can start threads, choose a model, steer a run or interrupt it. [How handoff works](docs/guide.md#codex-handoff)
2. **Respond to requests.** Tap the bottom-left button to open **会话与进度** (inbox). Questions and approvals from authorized hosts come first. Tap a request marked **手机可处理** to open it without submitting a response. [Notifications](docs/guide.md#windows-and-mac-notifications) are optional.
3. **Review the result.** Select **完成后验收** when sending a task. Once it finishes successfully, open **待验收** to inspect the final reply, recorded edits and available checks. Choose **确认完成** to accept or **退回修改** to send feedback. Reading the reply leaves the decision pending. [Review limits](docs/guide.md#review-results)
4. **Return to your desk.** When work finishes, select **全部交还电脑** and confirm to end Web control for all browsers. If the desktop app is not running, TailAgent tries to reopen it. Start it manually if that fails. On Windows you can also [hand back a single thread](docs/guide.md#hand-one-thread-back-to-windows).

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

Once the desktop connects and port 10443 is free, run `npm.cmd start -- --tailscale`. The private route closes when the process exits. For local use or troubleshooting, run `npm.cmd start` instead. Next, [connect your phone](#connect-a-phone).

### macOS

Use Node.js 20.19+ and npm. Open `/Applications/ChatGPT.app` as usual with its local Codex daemon running under the same user. Other installation paths and standalone apps are unverified.

```sh
npm ci --ignore-scripts
npm run build
npm run doctor
```

When Desktop and Relay share the bundled App Server (`shared`), eligible threads for the current account support sending, steering and stopping the current turn without a takeover. Writes require a verified server and writer lock check. In independent mode, write access is checked per thread. If the daemon is unavailable, check the desktop app and keep existing write locks intact. For local use, run `npm start`.

On a local or verified same-account direct connection, create shared chats from the sidebar. While a chat is idle, select the model below the composer to change the model, reasoning effort, sandbox or approval policy. Unchanged settings follow Desktop. Full access requires explicit confirmation. Review commands, file changes and turn-scoped permissions in the browser. Handle secret inputs and incomplete requests in Desktop.

**Optional shared startup at macOS login**

After building, run `npm run shared:install` from a stable installation directory as the current user without sudo. At the next graphical login, launchd starts the bundled app-server, sets `CODEX_APP_SERVER_WS_URL` for the login session, opens Desktop and verifies its connection before starting Relay. A health job checks the connection every minute. The installer preserves existing Relay environment settings and accepts `MOBILE_TAILNET_HOST` as shown below. It does not configure Tailscale or SSH forwarding.

- For a fresh install with no existing jobs loaded, quit Desktop and any manual Relay, then run `npm run shared:start` to start immediately. If an independent Desktop started first, quit it normally and the waiting job will reopen it.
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
2. Once the host verifies its private route and HTTPS home page, scan the QR code or copy the address. Open it in your phone’s browser on the same tailnet and select a thread. If the list is empty, create a thread on the desktop first.
3. The code contains only the private home URL. It disappears after one minute, but the URL stays valid. Tap **重新检查** to show it again. Scanning does not grant write access. [Troubleshoot the connection](docs/guide.md#connection-checks)

## Supported assistants

| Assistant and mode | Conversations | Questions and approvals | Task review |
| --- | --- | --- | :---: |
| Codex · Web control | Start, resume, steer, interrupt and inspect edits | Respond to supported requests on your phone | Yes |
| Codex · Desktop control | Read saved history and queue messages when allowed | See waits reported by the desktop and respond there | — |
| Hermes (experimental) | Resume, load history and see tool summaries through the desktop gateway, with ACP fallback | When the gateway reports a wait, respond in Hermes | — |
| DeepSeek Harness (experimental) | Browse by project and resume via ACP. History previews depend on local logs and runtime support. | No pending requests inferred from ACP | — |

Switching assistants leaves running tasks active. Each assistant uses its own local permissions and billing settings. [Assistant setup and limits](docs/guide.md#local-assistants-experimental)

## Advanced use

- [Reading and copying](docs/guide.md#mobile-reading) · [Images and documents](docs/guide.md#images-and-documents) · [Projects and change previews](docs/guide.md#projects-and-change-previews)
- [Device switching](docs/guide.md#device-switching-experimental) (experimental). Use any Mac or Windows PC to browse another device. Control requires a separate grant.
- [Mac verification](docs/collaboration.md) (experimental). Approve each read-only check from a Windows project thread. Both computers need clean copies of the same repository at the same commit.
- [Updates and rollback](docs/guide.md#updates-and-rollback) · [Windows login task](WINDOWS.md#windows-管理器与系统更新) · [macOS LaunchAgent](docs/guide.md#optional-macos-launchagent)

## Roadmap

**2026-12-28** · Windows was verified at `0b64fe2`. The Mac serves the new web features and still needs a local version check.

| Feature | Verification status |
| --- | --- |
| R1 Unified inbox · R2 Answers and approvals | Two-host simulation passed. Live two-computer trial pending. |
| R3 Notifications | Simulation passed. Lock-screen trial pending. |
| R4 Task review | Codex Web control simulation passed. |
| R5 First connection | Windows generated a QR code on a live host. Phone scan pending. |
| R6 Cross-device verification | Two-host simulation passed. Live Mac and Safari trial pending. |

Later candidates include Claude Code support, browser and app window previews, and remote control with separate authorization.

[Tests and verification](docs/verification.md) · [Live checks (Chinese)](docs/live-acceptance.md) · [中文迭代计划](README.zh-CN.md#迭代计划)
