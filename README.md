# TailAgent

**Access and control your AI coding assistants from any device over Tailscale.**

Self-host TailAgent on your Mac or Windows PC. Open the web app on your phone or desktop to pick up a conversation, send instructions and review changes. Your assistants run on the host computer. Keep it online.

[简体中文](README.zh-CN.md) · [Windows](#windows) · [macOS](#macos) · [Device switching](docs/devices.md) · [Updates and rollback](docs/updates.md) · [Screenshots](#mobile-reading) · [Roadmap](#roadmap) · [MIT](LICENSE)

- **Codex** — Hand control to the web app to start a thread, choose a model, steer a run or interrupt it. Review completed edits and hand control back to the desktop.
- **Hermes** — Continue conversations through the local desktop gateway or ACP. The gateway can load earlier messages and show tool activity summaries.
- **DeepSeek Harness** — Browse sessions by project and resume them through ACP. History previews depend on the local logs and runtime.

TailAgent is an unofficial beta for one trusted user. The interface is in Simplified Chinese. The project is independent of OpenAI.

> [!WARNING]
> **There is no app login.** Anyone who can reach the service, including other local users, may be able to read conversations and images, upload files, change pins and send instructions to your assistants. Use a trusted personal computer. Restrict Tailscale access to your own devices before enabling remote access. Keep the service off the public internet and shared LANs. Never enable Funnel.

## Quick start

Already using MobiDesk Relay? Keep the original installation path and follow the [upgrade steps](#updates-and-rollback) before switching repositories.

For a new installation, clone the repository and enter its directory.

```sh
git clone https://github.com/keyboard3/tailagent.git
cd tailagent
```

The server listens on [127.0.0.1:4327](http://127.0.0.1:4327/) on the host. For remote access, connect your devices to the same personal tailnet, enable MagicDNS and HTTPS, and check `tailscale serve status`. Make sure TCP 10443 is free and accessible only to your trusted devices. Leave unrelated routes intact.

### Windows

Open the Microsoft Store version of Codex and sign in. Run TailAgent as the same user in the same interactive Windows session. Use the default Codex data directory on NTFS and a Node.js version with built-in SQLite and Zstandard support. The [Windows guide](WINDOWS.md) lists the tested desktop build. Use Node.js 22.22.0 to match the tested environment.

Run these commands in PowerShell from the repository root.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run test:windows
npm.cmd run doctor
npm.cmd start
```

Open [127.0.0.1:4327](http://127.0.0.1:4327/) locally. For remote access, stop the local process and run `npm.cmd start -- --tailscale`. Open the HTTPS address printed by Serve on port 10443 in a browser on the same tailnet. The route ends with the process. Windows uses the Store app's bundled app-server. Web Push is disabled on Windows.

### macOS

You need macOS, Node.js 20.19+ and npm. The current integration expects the desktop installation at `/Applications/ChatGPT.app` and a running local Codex daemon for the same macOS user. Other app layouts and versions may be incompatible.

Open the desktop app as usual. From the source directory run

```sh
npm ci --ignore-scripts
npm run doctor
npm run build
npm start
```

Open [127.0.0.1:4327](http://127.0.0.1:4327/). The diagnostic checks connectivity and desktop mode. Each thread is checked separately before sending. If the page is read-only, check the desktop app and let active tasks finish. Keep existing write locks intact. Stopping the server does not cancel a queued message.

#### Connect your Mac with Tailscale

1. Connect the Mac and your other device to your tailnet. You need the Tailscale CLI, jq, HTTPS support and permission to configure [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve). Check your tailnet policy first. Only your trusted devices should be able to reach TCP 10443 on this Mac.
2. Run `tailscale serve status`. If another service uses 10443, leave it in place and stop here. Stop the local web process with Ctrl+C, then restart it with the allowed HTTPS host.

   ```sh
   MOBILE_TAILNET_HOST="$(tailscale status --json | jq -r '.Self.DNSName | rtrimstr(".")'):10443" npm start
   ```

3. In another terminal, create the route if it does not already exist.

   ```sh
   tailscale serve --bg --https=10443 http://127.0.0.1:4327
   tailscale serve status
   ```

4. Open the HTTPS address on port 10443 from your browser. On phones, use the browser menu in Android Chrome or the Share menu in iPhone Safari to add it to the home screen. Keep the Mac awake and the server running.

To remove only this route, run `tailscale serve --https=10443 off`. Stop the web process separately. The server listens on loopback even when Tailscale Serve is enabled.

## Codex handoff

1. In the sidebar, select **接管电脑** from the host's loopback page or a verified Tailscale browser on the same account. TailAgent waits for active tasks to finish and verifies the session is idle before starting Web control. The desktop app stays open, and sessions still owned by Desktop are not transferred automatically. If the handoff stalls, check **查看交接** and leave the write locks intact.
2. In **Web 主控** (Web control), direct browsers share the workspace and read status. Running threads appear above unread replies, then pinned threads. A reply is marked read when it comes into view. Drafts stay in each browser.
3. Wait for work to finish, then select **交还电脑** and confirm. This ends Web control for all browsers. The desktop app stays open if running and stays closed otherwise. Handback or restart clears shared read status.

Suggestions send immediately, including suggestions to commit, push or deploy. For multiple questions, the last choice submits all answers. Use **提交回答** for typed answers. These actions preserve your draft. Tool approvals are separate.

### Hand one thread back to Windows

On the direct Windows page in Web control, open a thread whose turn has finished. Select the model name below the composer, then **将此会话交给桌面**. TailAgent checks the official app and releases the Web write lock for that thread only. Other threads stay under Web control.

Once the desktop holds the lock, you can follow progress and queue a plain text message after a successful turn with an empty queue. While the desktop holds the thread, steering, interruption, model changes, attachments and approvals are unavailable in the web app. Use **核对并接回** to check for release. Native Computer Use requires an unlocked desktop and separate permissions. See the [Windows guide](WINDOWS.md).

### Projects and change previews

In Web control, **新建会话 → 选择项目** lets you choose a recent project, register an existing folder, create an empty project or start an unassigned conversation. Registering a folder keeps your draft. Unassigned conversations share an account-specific scratch directory and retain their history.

The picker includes existing `~/Developer`, `~/dev`, `~/work` and `~/projects` directories, plus the parent of the installation if named dev, Developer or projects. Set `MOBIDESK_PROJECT_ROOTS` to trusted absolute paths separated by semicolons on Windows or colons on macOS. This limits which folders you can add. Existing conversations retain their working directories.

Expand **代码变更** to inspect completed edits recorded by Codex for the current account. Large patches are truncated and labeled. Direct shell writes may be absent. Update both the web interface and backend for project management and previews.

## Local assistants (experimental)

Open the sidebar and select the current platform to see available assistants. Direct pages connect to detected agents and list conversations automatically. Discovery never starts a conversation or sends a prompt. A view change keeps running tasks alive. Codex handoff controls stay independent. Each assistant uses its local settings and billing. New chats use separate private working folders. Drafts and reading positions are scoped per platform and session.

On phones, the lower-left switcher shows up to four conversations. Recent visits in this tab take priority for 30 minutes.

The **全部会话** overview uses cached lists. Loopback and verified same-account Tailscale browsers share connections. Connections started offline stay local. Once online, disconnect and refresh the platform to share it.

In Hermes or DeepSeek Harness, use **选择项目** to select or create a folder on the execution host before starting a conversation. Selections expire after 30 minutes of inactivity. **新建会话** uses the default working directory. Browsers connected through another host retain their original Codex scope and cannot manage third-party directories.

**账号与用量** shows available model, provider and usage fields. Context usage and session tokens are distinct from account balances. Third-party billing and account switching are unavailable.

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/acp-app/README.md) groups sessions by project and shows six per group by default. Native ACP replay takes priority. When ACP only supports resuming, TailAgent can preview titles, timestamps and visible dialogue from local v3/v4 logs. Both the session ID and working directory must match the current ACP listing. A successful preview defers resuming the session until you send a message.
- Compressed history requires built-in Node.js Zstandard decompression. Previews keep up to 400 recent messages and 800,000 UTF-16 code units, excluding reasoning and raw tool records. On Node.js 20 or with oversized or unverifiable logs, only resume may be available. Titles for large logs may update after opening.
- [Hermes](https://hermesagent.com/docs/developer-guide/acp-internals) supports loading earlier messages through its local desktop gateway. Expand groups of tool calls to see categories and known statuses. Tool arguments and outputs stay off the page. In ACP fallback mode the session list and replay depend on ACP capabilities.

Active sessions appear first, followed by verified unread replies from the current connection. Seeing a reply clears its marker. You can stop a run here only if TailAgent can verify that this instance started it. Reconnecting refreshes status without resending messages.

A standard installation uses one endpoint. For an existing Windows setup with a separate platform service on 10444, see [dual endpoints](docs/devices.md).

## Images and documents

Open the target computer’s page directly and use **＋** or paste to attach images and documents. Send up to six attachments per message, up to 8 MiB per image, 16 MiB per document and 20 MiB total. Re-select pending files after reloading or switching platforms.

TailAgent uses native image input when available. Documents such as PDFs and Word files, and images on connections without native image input, are saved in the target computer’s private `.local/uploads/` directory. The platform receives their absolute paths in the conversation. Reading them depends on the agent’s tools and permissions. Files may remain on disk after submission or when the outcome is uncertain. Check the original conversation before retrying.

In the Codex web workspace, local and verified same-account browsers can enlarge verified uploads and assistant pictures. Browsers connected through another host cannot retrieve these images.

To share an assistant screenshot, save it directly in the host installation’s `.local/previews/<thread UUID>/` and reference its absolute path in a Markdown link or image. Wrap paths containing spaces in angle brackets. PNG, JPEG, GIF and WebP files up to 8 MiB are supported. Other local links in Web control mode retain the copy-path action. This preview feature never imports them automatically.

## Device switching (experimental)

Update both computers before connecting. Use the same personal Tailscale account and allow private HTTPS on port 10443 in both directions. On the Windows 10443 page, open **切换平台 → 设备管理** and select the Mac for read-only access. To write, choose **允许控制** and confirm. If the desktop still controls Codex, select **接管 Mac** separately. Both hosts must use untagged nodes. Grants are tied to the requesting browser and last up to 12 hours. Revoking access disconnects the browser. Running tasks continue. See [access and revocation](docs/devices.md).

## Updates and rollback

**Upgrading from MobiDesk Relay?** Back up the full installation, especially `.local/` and `.local/submissions/`. Keep the existing task names, LaunchAgent identifiers, environment variables, `.mobidesk-revision` and `.mobidesk-releases/`.

Older managers block GitHub redirects. Follow the [migration guide](docs/updates.md) to update the manager in the installation root, including its fixed repository URL in `src/release-source.mjs`. Changing Git's `origin` or updating the web app or worker alone leaves the old manager pointing at the old repository. For a registered Windows login task, the guide uses `scripts/migrate-tailagent-source.ps1` from a separate trusted copy. For macOS or a manually started manager, follow the instructions for updating the source URL in place.

For managed updates, record the installed revision and enable the optional manager as described in [updates and rollback](docs/updates.md). On the host's direct page, open **切换平台 → 系统更新**. The manager runs code from `keyboard3/tailagent` on GitHub's `main` branch locally. Enable it only if you trust the repository and its contributors. Dependency changes require manual upgrades. A full restart clears device grants. On Windows, TailAgent attempts to restore Web control after verifying the host, account and Desktop state. Check control before sending. Rollback restores software only.

For a registered Windows login task, run `.\scripts\restart-windows-manager.ps1 -EnsureRunning` from the installation root to check or recover the service. Use `.\scripts\restart-windows-manager.ps1` for a planned restart. If the result is `PENDING`, check status before retrying. See [Windows supervisor instructions](WINDOWS.md#windows-管理器与系统更新).

## Mobile reading

Scroll to hide the header and composer. Tap a quiet spot in the text to bring them back. A line on the left marks replies, and one on the right marks your messages.

| Standard · 78.0% reading height | Immersive · 100% reading height |
| :---: | :---: |
| <img src="docs/assets/reading-normal.png" width="310" alt="With the header and composer visible, the story reaches its second section"> | <img src="docs/assets/reading-immersive.png" width="310" alt="With controls hidden, the same view includes the third section of the story"> |

Same sample conversation, text size and starting point. In Edge touch emulation with a **390 × 820 CSS pixel** viewport and Web control on Windows, the reading area grew from 640 to 820 pixels. That’s **180 extra pixels, or about 28% more vertical room**. The percentages measure available conversation height divided by the visible app height. They include whitespace and exclude system bars, browser chrome and the soft keyboard. Results vary by device and screen state.

<p align="center">
  <img src="docs/assets/threads.png" width="30%" alt="Project and pinned conversation list">
  <img src="docs/assets/conversation.png" width="30%" alt="Markdown answer on a phone">
  <img src="docs/assets/demo.gif" width="30%" alt="Opening a thread, drafting a reply and returning to the sidebar">
</p>

The screenshots and animation use fictional conversations and may show the earlier MobiDesk Relay name.

## Desktop control mode

The desktop app runs queued tasks. A queue receipt confirms that the desktop received the request. Keep it open and check the original conversation if delivery is uncertain. See the [Windows guide](WINDOWS.md) for deferred model changes, the task panel and other limitations.

### macOS desktop control

- Browse ordinary, unarchived threads for the active account. Pin changes use the desktop grouping. Avoid changing the same pin on both devices at once.
- Read Markdown, Mermaid diagrams and images. Scroll to hide navigation and the composer. Tap ordinary text to bring them back.
- The app polls saved history and queues messages. The desktop app controls execution. Updates can lag. Token-by-token streaming is not guaranteed.
- Foreground alerts check every eight seconds for the latest completed answer in each of the 24 most recently updated threads, looking back up to 12 turns and 24 hours. First use establishes a baseline. Read markers are specific to this browser. Optional notifications sync reply identifiers and read status with your Mac.
- Drafts stay in the browser. Request IDs are retained under `.local/submissions/` to prevent duplicates. Check the desktop conversation before retrying an uncertain submission.
- Use the desktop app for approvals, native question responses, stopping a run, steering an active turn and changing models. The model and reasoning effort shown on the phone are read-only.
- Quiet automation results (`DONT_NOTIFY`) are hidden from the timeline and reply alerts. `NOTIFY` results appear as cards. If the first page is empty, the app checks up to six earlier pages. You can keep loading older history manually.

## Optional macOS LaunchAgent

For an unmanaged installation, stop the manually started server after building. Copy the [example](docs/local.mobidesk-relay.plist.example) to `~/Library/LaunchAgents/local.mobidesk-relay.plist`. Replace the two placeholders with the absolute Node executable path (`node -p process.execPath`) and the project directory (`pwd`). Update the Node path if you remove that runtime.

The example is loopback-only. For private remote access, first complete the Tailscale checks above. Add an `EnvironmentVariables` dictionary with the same literal `MOBILE_TAILNET_HOST` value used for manual startup. Shell substitutions do not run inside a plist.

```sh
plutil -lint ~/Library/LaunchAgents/local.mobidesk-relay.plist
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/local.mobidesk-relay.plist
launchctl print "gui/$(id -u)/local.mobidesk-relay"
```

This starts the service at login and restarts it after exit. To stop it for maintenance, run `launchctl bootout "gui/$(id -u)/local.mobidesk-relay"`. Move the plist out of LaunchAgents to disable automatic startup at future logins.

## macOS home screen badges and Web Push

Notifications are off by default. Install the app on your phone over HTTPS. In the sidebar open **本地设置** (local settings), turn on notifications and allow the OS prompt. Disable them here to unsubscribe this device. Permission denied? Check the OS notification settings for the installed app.

- On iOS 16.4 or later, use the installed Home Screen app and enable badges. Android launchers generally show a notification dot rather than a number. Dismissing the system notification may remove that dot independently of the in-app unread list.
- While subscribed, your Mac checks the reply feed about every ten seconds. Keep the server running with internet access. Delivery depends on the browser push service. Opening a thread still requires access to the private network.
- Notifications say “有新回复” (new reply). The encrypted payload includes identifiers, a completion timestamp and the unread thread count. No title, message body or attachment is sent. The browser provider handles delivery and can see routing and timing information. Set `MOBILE_PUSH_SUBJECT` to a valid HTTPS or mailto contact for your own deployment. The default VAPID contact is the public project issues URL.
- Protect `.local/push/` on the Mac. It contains private signing keys, subscriptions and per-device reply state. Do not publish this directory. The worker does not cache conversation data or add offline access.

Push is experimental. The provider receives the VAPID contact address. If the Mac is unreachable when you unsubscribe, it may retain the subscription record until expiry or a later delivery returns 404 or 410. Registration failed in a previous Android Edge test. The in-app unread list works independently.

## Roadmap

**Updated 2026-12-28 · Up next is R1, “Who needs me?”** [中文迭代计划](README.zh-CN.md#迭代计划)

The goal is to spot stalled tasks, respond to requests and review results on your phone, then return to the same assistants and conversations at your desk.

The activity list already brings together running threads, unread replies and recently finished runs. The Codex desktop task center can show pending questions and approvals. Under web control you can handle supported requests inside a thread. R1 brings those signals into one place.

| Iteration | Status | What to deliver and how to verify it |
| --- | --- | --- |
| R1 · Unified inbox | Next | Show questions and approvals above running threads and unread replies. With a request on each of two authorized computers, show both on one phone screen with the host, assistant, project and reason for waiting. Clear resolved requests on refresh and flag offline or unknown states. |
| R2 · Respond from the inbox | Planned | Open the exact request and label it actionable on the phone, desktop only or read-only. Test answering, approving and declining. If a request expires, access is revoked or a receipt is uncertain, prevent duplicate submissions and show where to check the outcome. |
| R3 · Notifications | Planned | Add push support for Windows hosts first and extend existing Mac reply notifications. Test questions and approvals on a locked phone. Deduplicate alerts, hide message text and commands, and recheck access on open. Keep the inbox usable without push. |
| R4 · Review results | Planned | Move tasks that require review to “Awaiting review” when the assistant stops. Show the final reply, available edits and verification results. Let the user accept the work or send feedback to the same thread. Reading a reply alone leaves review pending. |
| R5 · First connection | Planned | Add environment checks, a QR code for the private URL and connection diagnostics. Test a clean install through opening the first thread on a phone. Give specific recovery steps for missing tailnet access or an HTTPS configuration error. |
| R6 · Cross-device verification | Experimental | With user approval, have a Windows thread ask a Mac to verify the same code in read-only mode. Test a Safari issue and return the environment, commit, evidence and unverified items to the original thread. Block dispatch if repositories or commits differ or either working tree has local changes. |

R1–R3 take priority. R6 has a separate prototype awaiting a two-computer trial. Later candidates include Claude Code support, browser and app window previews, and remote control with separate authorization.

**Tracking progress** — When an iteration starts, gets blocked or passes verification, update the date, status and next step in both READMEs in the same change. Record blockers and link to test results or a release when verified. Iteration numbers give the delivery order. Release dates are still open.

## Development

Run `npm test` for fixture-based tests. After building, install Google Chrome and run the isolated mobile checks.

```sh
npm run test:mobile
npm run test:replies
npm run test:push
npm run test:media
npm run test:upload
```

`npm run test:live` inspects the real local desktop and daemon connections. Remove private hostnames, paths, identifiers, screenshots and conversation content before filing a public issue.
