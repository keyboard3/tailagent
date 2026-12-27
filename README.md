# MobiDesk Relay

[Managed updates and rollback](docs/updates.md) · Enable the supervisor once, then open **系统更新** in the local platform menu.

[简体中文](README.zh-CN.md) · [Windows setup](WINDOWS.md) · [macOS setup](#try-it-on-your-mac) · [Demo](docs/assets/demo.gif) · [MIT](LICENSE)

**Scroll to read edge to edge. Tap to bring the conversation controls back.**

Pick up a Codex conversation on your phone. As you scroll through a long answer, story or code sample, the header and composer slide away. Tap a quiet spot in the text to reply without scrolling to the end. A slim line on the left marks replies, and one on the right marks your messages. Thread titles stay in the sidebar.

| Standard · 78.0% reading height | Immersive · 100% reading height |
| :---: | :---: |
| <img src="docs/assets/reading-normal.png" width="310" alt="With the header and composer visible, the story reaches its second section"> | <img src="docs/assets/reading-immersive.png" width="310" alt="With controls hidden, the same view includes the third section of the story"> |

Same sample conversation, text size and starting point. In Edge touch emulation with a **390 × 820 CSS pixel** viewport and phone control on Windows, the reading area grew from 640 to 820 pixels. That’s **180 extra pixels, or about 28% more vertical room**. The percentages measure available conversation height divided by the visible app height. They include whitespace and exclude system bars, browser chrome and the soft keyboard. Results vary by device and screen state.

## Continue from your phone

- Browse projects and pinned threads, read Markdown, Mermaid diagrams and images, and add the web app to your home screen.
- During Web control, running threads (spinner) and unread replies (dot) appear above pinned threads, in that order. A thread returns to its usual position when the new reply comes into view. Direct browsers on the same Relay share read status until handback or restart.
- On supported Windows setups, take control from the sidebar, create a thread, choose a model, steer or interrupt a running task, then hand control back. See the [Windows guide](WINDOWS.md).
- Open the local address on the host or use a verified browser on the same Tailscale account. Click **接管电脑** once to wait for idle tasks and hand control to the Web workspace. These browsers can then read and write together. Other local users may also have access. Use a trusted personal computer. Only enable remote control for trusted devices on your personal account.
- Start or steer a conversation with images and files on the host’s direct page. Clicking a suggestion sends it immediately, including suggestions to push code or deploy. Selecting the last answer sends all choices together. For typed answers, click Submit answers. These actions preserve your draft. Tool approvals remain separate.

## Local platform switching (experimental)

On phones, the lower-left switcher shows up to four conversations with platform labels. Recent visits in this tab take priority for 30 minutes. Remaining slots show local suggestions. Drafts and reading positions stay separate.

**Experimental Windows primary and Mac secondary.** Run the updated Relay on both computers. Open the platform menu on the Windows private HTTPS endpoint (10443), select Device Management (设备管理) and choose the Mac. Select the device to read its conversations. For write access, choose **允许控制** and confirm on the same page. Both Relays must be up to date and reachable via private HTTPS in both directions. See [access and revocation](docs/devices.md).

### Projects and change previews

In phone control mode, **新建会话 → 选择项目** lets you select a recent project, register an existing folder, create an empty project or start an unassigned conversation. Unassigned conversations share an account-specific scratch directory and retain their history. Registration does not send the draft.

For direct connections the picker uses existing `~/Developer`, `~/dev`, `~/work` and `~/projects` directories, plus the parent of the installation if named dev, Developer or projects. Override with `MOBIDESK_PROJECT_ROOTS` using absolute directories separated by semicolons on Windows or colons on macOS. Choose trusted project folders only. This setting controls adding projects. Existing conversations retain their original working directories.

Expand **代码变更** to inspect completed file edits recorded by Codex for the current account. Large patches are truncated and labeled. Direct shell writes may be absent. Folder management and previews require the updated Relay backend.

### Local agents

Open the sidebar and tap the current platform to select Codex, Hermes or DeepSeek Harness when detected. Direct pages connect to detected agents and list conversations automatically. Discovery never starts a conversation or sends a prompt. A view change keeps running tasks alive. The Codex handoff controls stay independent. Drafts and reading positions are scoped per platform and session.

The **全部会话** overview uses cached lists. Loopback and verified same-account Tailscale browsers share connections. Connections started offline stay local. Once online, disconnect and refresh the platform to share it.

Use **选择项目** to select or create a folder on the execution host before starting a conversation. Selections expire after 30 minutes of inactivity. **新建会话** uses the default working directory. Delegated browsers retain their original Codex scope and cannot manage third-party directories.

**账号与用量** shows available model, provider and usage fields. Context usage and session tokens are distinct from account balances. Third-party billing and account switching are unavailable.

In the Codex web workspace, local and verified same-account browsers can enlarge verified uploads and assistant pictures. Delegated browsers cannot retrieve these images.

To share an assistant screenshot, save it directly in the host installation’s `.local/previews/<thread UUID>/` and reference its absolute path in a Markdown link or image. Wrap paths containing spaces in angle brackets. PNG, JPEG, GIF and WebP files up to 8 MiB are supported. Other local links in Web control mode retain the copy-path action. This preview feature never imports them automatically.

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/acp-app/README.md) groups sessions by project and shows six per group by default. Native ACP replay takes priority. When ACP only supports resuming, Relay can preview titles, timestamps and visible dialogue from local v3/v4 logs. Both the session ID and working directory must match the current ACP listing. A successful preview defers resuming the session until you send a message.
- Compressed history requires built-in Node.js Zstandard decompression. Previews keep up to 400 recent messages and 800,000 UTF-16 code units, excluding reasoning and raw tool records. On Node.js 20 or with oversized or unverifiable logs, only resume may be available. Titles for large logs may update after opening.
- [Hermes](https://hermesagent.com/docs/developer-guide/acp-internals) supports loading earlier messages through its local desktop gateway. Expand groups of tool calls to see categories and known statuses. Tool arguments and outputs stay off the page. In ACP fallback mode the session list and replay depend on ACP capabilities.

Active sessions appear first, followed by verified unread replies from the current connection. Seeing a reply clears its marker. Only confirmed runs started through this Relay can be stopped here. Reconnecting refreshes status without resending messages.

Open the target computer’s page directly and use **＋** or paste to attach images and documents. Send up to six attachments per message, up to 8 MiB per image, 16 MiB per document and 20 MiB total. Re-select pending files after reloading or switching platforms.

Relay uses native image input when available. Documents such as PDFs and Word files, and images on connections without native image input, are saved in the target computer’s private `.local/uploads/` directory. The platform receives their absolute paths in the conversation. Reading them depends on the agent’s tools and permissions. Files may remain on disk after submission or when the outcome is uncertain. Check the original conversation before retrying.

The selected agent's local settings and billing apply. New chats use separate private working folders. Update the web interface and the corresponding Relay backend together.

This unofficial, self-hosted beta is for one trusted user. Keep your computer online. The interface is in Simplified Chinese. This project is independent of OpenAI.

> [!WARNING]
> **There is no app login.** Anyone who can reach the service may be able to read conversations and images, upload files, change pins and submit instructions to Codex on your computer. Use a trusted personal device. Restrict network access to your own devices before enabling remote access. Never expose this service to the public internet or a shared LAN.

<p align="center">
  <img src="docs/assets/threads.png" width="30%" alt="Project and pinned conversation list">
  <img src="docs/assets/conversation.png" width="30%" alt="Markdown answer on a phone">
  <img src="docs/assets/demo.gif" width="30%" alt="Opening a thread, drafting a reply and returning to the sidebar">
</p>

The screenshots and animation use fictional conversations.

## Try it on your Mac

You need macOS, Node.js 20.19+ and npm. The current integration expects the desktop installation at `/Applications/ChatGPT.app` and a running local Codex daemon for the same macOS user. Other app layouts and versions may be incompatible.

Open the desktop app as usual. From the source directory run

```sh
npm ci --ignore-scripts
npm run doctor
npm run build
npm start
```

Open [127.0.0.1:4327](http://127.0.0.1:4327/). The diagnostic checks connectivity and desktop mode. Each thread is checked separately before sending. If the page is read-only, check the desktop app and let active tasks finish. Keep existing write locks intact. Stopping the server does not cancel a queued message.

## Connect your phone with Tailscale

1. Connect the Mac and phone to your tailnet. You need the Tailscale CLI, jq, HTTPS support and permission to configure [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve). Check your tailnet policy first. Only your trusted devices should be able to reach TCP 10443 on this Mac.
2. Run `tailscale serve status`. If another service uses 10443, leave it in place and stop here. Stop the local web process with Ctrl+C, then restart it with the allowed HTTPS host.

   ```sh
   MOBILE_TAILNET_HOST="$(tailscale status --json | jq -r '.Self.DNSName | rtrimstr(".")'):10443" npm start
   ```

3. In another terminal, create the route if it does not already exist.

   ```sh
   tailscale serve --bg --https=10443 http://127.0.0.1:4327
   tailscale serve status
   ```

4. Open the HTTPS address on port 10443 from your phone. Use the browser menu in Android Chrome or the Share menu in iPhone Safari to add it to the home screen. Keep the Mac awake and the server running.

To remove only this route, run `tailscale serve --https=10443 off`. Stop the web process separately. The server listens on loopback even when Tailscale Serve is enabled.

## What to expect in Mac desktop control mode

- Browse ordinary, unarchived threads for the active account. Pin changes use the desktop grouping. Avoid changing the same pin on both devices at once.
- Read Markdown, Mermaid diagrams and images. Scroll to hide navigation and the composer. Tap ordinary text to bring them back.
- The app polls saved history and queues messages. The desktop app controls execution. Updates can lag. Token-by-token streaming is not guaranteed.
- Foreground alerts check every eight seconds for the latest completed answer in each of the 24 most recently updated threads, looking back up to 12 turns and 24 hours. First use establishes a baseline. Read markers are specific to this browser. Optional notifications sync reply identifiers and read status with your Mac.
- Send up to six attachments totaling 20 MiB per message. Each image is limited to 8 MiB and each other file to 16 MiB. Uploaded files may remain under `.local/uploads/`. Request IDs are retained under `.local/submissions/` to prevent duplicates. Drafts stay in the browser. Protect these locations. Check the desktop conversation before retrying an uncertain submission.
- Use the desktop app for approvals, native question responses, stopping a run, steering an active turn and changing models. The model and reasoning effort shown on the phone are read-only.
- Quiet automation results (`DONT_NOTIFY`) are hidden from the timeline and reply alerts. `NOTIFY` results appear as cards. If the first page is empty, the app checks up to six earlier pages. You can keep loading older history manually.

## Optional macOS LaunchAgent

After building, stop the manually started server. Copy the [example](docs/local.mobidesk-relay.plist.example) to `~/Library/LaunchAgents/local.mobidesk-relay.plist`. Replace the two placeholders with the absolute Node executable path (`node -p process.execPath`) and the project directory (`pwd`). Update the Node path if you remove that runtime.

The example is loopback-only. For private phone access, first complete the Tailscale checks above. Add an `EnvironmentVariables` dictionary with the same literal `MOBILE_TAILNET_HOST` value used for manual startup. Shell substitutions do not run inside a plist.

```sh
plutil -lint ~/Library/LaunchAgents/local.mobidesk-relay.plist
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/local.mobidesk-relay.plist
launchctl print "gui/$(id -u)/local.mobidesk-relay"
```

This starts the service at login and restarts it after exit. To stop it for maintenance, run `launchctl bootout "gui/$(id -u)/local.mobidesk-relay"`. Move the plist out of LaunchAgents to disable automatic startup at future logins.

## Home screen badges and Web Push

Notifications are off by default. Install the app on your phone over HTTPS. In the sidebar open **本地设置** (local settings), turn on notifications and allow the OS prompt. Disable them here to unsubscribe this device. Permission denied? Check the OS notification settings for the installed app.

- On iOS 16.4 or later, use the installed Home Screen app and enable badges. Android launchers generally show a notification dot rather than a number. Dismissing the system notification may remove that dot independently of the in-app unread list.
- While subscribed, your Mac checks the reply feed about every ten seconds. Keep the server running with internet access. Delivery depends on the browser push service. Opening a thread still requires access to the private network.
- Notifications say “有新回复” (new reply). The encrypted payload includes identifiers, a completion timestamp and the unread thread count. No title, message body or attachment is sent. The browser provider handles delivery and can see routing and timing information. Set `MOBILE_PUSH_SUBJECT` to a valid HTTPS or mailto contact for your own deployment. The default VAPID contact is the public project issues URL.
- Protect `.local/push/` on the Mac. It contains private signing keys, subscriptions and per-device reply state. Do not publish this directory. The worker does not cache conversation data or add offline access.

Push is experimental. The provider receives the VAPID contact address. If the Mac is unreachable when you unsubscribe, it may retain the subscription record until expiry or a later delivery returns 404 or 410. Android Edge registration failed on the tested phone. The in-app unread list works independently.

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
