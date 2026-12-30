# TailAgent user guide

[Back to the README](../README.md) · [简体中文](guide.zh-CN.md)

[Connection checks](#connection-checks) · [Shared workspace](#codex-shared-workspace) · [Inbox](#respond-to-requests) · [Review](#review-results) · [Notifications](#windows-and-mac-notifications) · [Assistants](#local-assistants-experimental) · [Attachments](#images-and-documents) · [Updates](#updates-and-rollback)

## Connection checks

Follow the [quick start](../README.md#quick-start) to start the server, then open **切换平台 → 连接手机** on the host. [See the connection panel](assets/connect.png).

1. Open [连接手机](http://127.0.0.1:4327/#connect) on the host. Checks leave Serve routes unchanged. If Windows fails to start with `--tailscale`, run `npm.cmd start` to diagnose the problem locally.
2. Sign in to Tailscale on the phone with the same account and connect to the same tailnet. Once the host verifies the 10443 route and its own HTTPS home page, the browser generates a QR code locally. Scan it or copy the address, open it on your phone and select a thread. If the list is empty, create a thread on the desktop first.
3. The QR code contains only the private home URL. It disappears after one minute, but the URL remains valid. Choose **重新检查** to check again. Codex status appears separately. Write access still depends on the thread.

If the code is missing, follow the panel instructions to check MagicDNS, HTTPS certificates and `tailscale serve status`. If the host passes but the phone cannot connect, keep the host awake, check the phone's Tailscale connection and verify that your policy allows that phone to reach TCP 10443 on the host. Keep certificate checks enabled and Funnel off.

If `tailscale` works in your shell but the panel cannot find it, check its location. The Windows launcher and connection panel use `%ProgramFiles%\Tailscale\tailscale.exe`. On macOS the panel checks these paths in order.

- `/Applications/Tailscale.app/Contents/MacOS/Tailscale`
- `/opt/homebrew/bin/tailscale`
- `/usr/local/bin/tailscale`

Windows starts Serve in the foreground. Port 10443 must be free and no other route may already proxy local port 4327. On Mac you can reuse a dedicated HTTPS route that matches the [setup instructions](#configure-phone-access) exactly. Leave unrelated routes intact.

## Codex shared workspace

On Windows and Mac, Desktop and Relay connect to the same App Server. Follow the [quick start](../README.md#quick-start) for your host. Once connected, open or create a thread locally or over a verified same-account direct connection. Continue in Desktop without handing the thread back. If the connection drops or a write is uncertain, check the thread in Desktop before resending.

## Codex handoff

The following handoff steps apply only to legacy Web control.

1. In the sidebar, select **接管电脑** from the host's loopback page or a verified Tailscale browser on the same account. TailAgent verifies that tasks are idle and requests a normal desktop shutdown. Web control starts only after the app exits and session write locks clear. If the handoff stalls, check **查看交接** and leave the write locks intact.
2. In **Web 主控** (Web control), direct browsers share the workspace and read status. Running threads appear above unread replies, then pinned threads. A reply is marked read when it comes into view. Drafts stay in each browser.
3. Wait for work to finish, then select **全部交还电脑** and confirm. This ends Web control for all browsers. TailAgent reopens the desktop app if needed. If it fails to launch, open it manually. Handback or restart clears shared read status.

### Hand one thread back to Windows

On the direct Windows page in Web control, open a thread whose turn has finished. Select the model name below the composer, then **将此会话交给桌面**. TailAgent checks the official app and releases the Web write lock for that thread only. Other threads stay under Web control.

Once the desktop holds the lock, you can follow progress and queue a plain text message after a successful turn with an empty queue. While the desktop holds the thread, steering, interruption, model changes, attachments and approvals are unavailable in the web app. Use **核对并接回** to check for release. Native Computer Use requires an unlocked desktop and separate permissions. See the [Windows guide](../WINDOWS.md).

### Projects and change previews

In Web control, **新建会话 → 选择项目** lets you choose a recent project, register an existing folder, create an empty project or start an unassigned conversation. Registering a folder keeps your draft. Unassigned conversations share an account-specific scratch directory and retain their history.

The picker includes existing `~/Developer`, `~/dev`, `~/work` and `~/projects` directories, plus the parent of the installation if named dev, Developer or projects. Set `TAILAGENT_PROJECT_ROOTS` to trusted absolute paths separated by semicolons on Windows or colons on macOS. This limits which folders you can add. Existing conversations retain their working directories.

Expand **代码变更** to inspect completed edits recorded by Codex for the current account. Large patches are truncated and labeled. Direct shell writes may be absent. Update both the web interface and backend for project management and previews.

## Respond to requests

On phones, tap the lower-left switcher to open [会话与进度 (conversations and activity)](assets/phone-inbox.png). The orange badge counts each thread waiting for you once, even if it has several requests. Questions and approvals appear first, followed by reviews, running threads, unread replies and recent threads, including requests in the current conversation. Tap a row to return to the original thread on its host.

Tap a request marked **手机可处理** to refresh the conversation and focus the original question or approval. Opening a card never submits a response. For **需在电脑处理** (desktop required) or **仅查看** (read-only), use a device with the required access. When approval is restricted to the browser that started a collaboration, other browsers with control can only decline it.

If a request has expired, tap **核对请求** before acting on its replacement. If an acknowledgement is missing, this tab blocks repeat submissions while the same request is pending. **核对请求** refreshes the status without resending your response. Check the original conversation for the outcome.

The inbox covers accessible threads. Codex under web control reports requests from the current turn. Desktop coverage depends on the runtime status the host reports. A waiting signal from the Hermes desktop gateway directs you to Hermes for confirmation. ACP connections do not infer pending requests. The panel flags offline authorized hosts and unavailable status feeds. Opening the inbox never grants control or approves requests.

### Suggestions and questions

Quick replies appear beside the corresponding suggestion. Text in Markdown tables does not produce buttons. **Tapping a suggestion sends it immediately**, including instructions to commit, push or deploy. For multiple questions, the last choice submits all answers. Use **提交回答** for typed answers. These actions preserve your draft. Tool approvals are separate.

## Review results

Under Codex web control, select **完成后验收** when creating a thread or sending a new turn. Once the turn finishes successfully with a visible final reply, open **待验收** in the inbox. Reading, reloading or changing devices leaves the decision pending. Failed or interrupted turns and turns without a visible final reply cannot be accepted.

The review card links to the final reply, previews edits recorded by Codex and shows up to 12 recent test, build, type check or lint results. It uses recorded command status and exit codes. Edits outside the recorded changes and compound commands may be missing. Select **确认完成** to accept or **退回修改** to send feedback to the original thread. The revised turn will also need review. Feedback drafts stay separate from ordinary drafts. If the acknowledgement is missing, check the thread before trying again.

Only the latest turn can be reviewed. Finish the review before starting another task, or use **退回修改** to keep tracking it. The host stores decisions by account, thread and turn. Read-only devices cannot act on reviews. Desktop control and other assistants are not yet supported.

[See the review card](assets/phone-review.png)

## Windows and Mac notifications

Notifications are off by default. Connect directly to the host over HTTPS and install the app on your phone’s home screen. In desktop mode, enable notifications in **本地设置** (local settings). Under web control, open **账号与用量** (account and usage) in the sidebar and enable inbox alerts. Allow the OS prompt. Enable each mode separately. After an account change or a Windows service restart, enable notifications again if prompted. Turning them off unsubscribes this device from the site.

- On iOS 16.4 or later, use the installed Home Screen app and enable badges. Android launchers generally show a notification dot rather than a number. Dismissing the system notification may remove that dot independently of the in-app unread list.
- The subscribed host checks about every ten seconds. Web control deduplicates requests by their current-turn request ID. Desktop mode keeps reply alerts and sends one reminder per thread and type of uninterrupted wait. A new wait can trigger another reminder after the previous one clears. Requests that start and end between polls may be missed.
- Inbox alerts show only that a question or approval is waiting. The payload contains a type and a random event ID. Opening an alert rechecks access and lists current Codex requests on that host. It never submits a response. Reply alerts say “有新回复” (new reply) and their encrypted payload contains identifiers, a completion time and the unread count. Neither type includes titles, message text, commands or attachments.
- Keep the host running and online. Opening a notification requires private network access. The provider sees the delivery address, timing and VAPID contact. Set `MOBILE_PUSH_SUBJECT` to an HTTPS or mailto address to override the default project issues URL. Keep `.local/push/` private. It stores signing keys, subscriptions and deduplication state. Windows encrypts the file with current-user DPAPI. Mac uses private file permissions.

Push is experimental. If the host is unreachable during unsubscribe, the record may remain until expiry or a later 404 or 410 response. Registration failed in an earlier Android Edge test. The in-app inbox remains available without notifications.

## Mobile reading

Scroll to hide the header and composer. Tap a quiet spot in the text to bring them back. A line on the left marks replies, and one on the right marks your messages.

Tap **复制 Markdown** below a reply to preserve its formatting, or copy an individual code block. Under Codex Web control, use **复制会话为 Markdown** in the header to preview the conversation. A direct connection tries to retrieve all saved dialogue. Through another host or after a failed fetch, only loaded messages are available. Attachments appear by name only.

## Images and documents

Open the target computer’s page directly and use **＋** or paste to attach images and documents. Send up to six attachments per message, up to 8 MiB per image, 16 MiB per document and 20 MiB total. Re-select pending files after reloading or switching platforms.

TailAgent uses native image input when available. Documents such as PDFs and Word files, and images on connections without native image input, are saved in the target computer’s private `.local/uploads/` directory. The platform receives their absolute paths in the conversation. Reading them depends on the agent’s tools and permissions. Files may remain on disk after submission or when the outcome is uncertain. Check the original conversation before retrying.

In the Codex web workspace, local and verified same-account browsers can enlarge verified uploads and assistant pictures. Browsers connected through another host cannot retrieve these images.

To share an assistant screenshot, save it directly in the host installation’s `.local/previews/<thread UUID>/` and reference its absolute path in a Markdown link or image. Wrap paths containing spaces in angle brackets. PNG, JPEG, GIF and WebP files up to 8 MiB are supported. Other local links in Web control mode retain the copy-path action. This preview feature never imports them automatically.

## Local assistants (experimental)

Open the sidebar and select the current platform to see available assistants. Direct pages connect to detected agents and list conversations automatically. Discovery never starts a conversation or sends a prompt. A view change keeps running tasks alive. Codex handoff controls stay independent. Each assistant uses its local settings and billing. New chats use separate private working folders. Drafts and reading positions are scoped per platform and session.

The **全部会话** overview uses cached lists. Loopback and verified same-account Tailscale browsers share connections. Connections started offline stay local. Once online, disconnect and refresh the platform to share it.

In Hermes or DeepSeek Harness, use **选择项目** to select or create a folder on the execution host before starting a conversation. Selections expire after 30 minutes of inactivity. **新建会话** uses the default working directory. Browsers connected through another host retain their original Codex scope and cannot manage third-party directories.

**账号与用量** shows available model, provider and usage fields. Context usage and session tokens are distinct from account balances. Third-party billing and account switching are unavailable.

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/acp-app/README.md) groups sessions by project and shows six per group by default. Native ACP replay takes priority. When ACP only supports resuming, TailAgent can preview titles, timestamps and visible dialogue from local v3/v4 logs. Both the session ID and working directory must match the current ACP listing. A successful preview defers resuming the session until you send a message.
- Compressed history requires built-in Node.js Zstandard decompression. Previews keep up to 400 recent messages and 800,000 UTF-16 code units, excluding reasoning and raw tool records. On Node.js 20 or with oversized or unverifiable logs, only resume may be available. Titles for large logs may update after opening.
- [Hermes](https://hermesagent.com/docs/developer-guide/acp-internals) supports loading earlier messages through its local desktop gateway. Expand groups of tool calls to see categories and known statuses. Tool arguments and outputs stay off the page. In ACP fallback mode the session list and replay depend on ACP capabilities.

Active sessions appear first, followed by verified unread replies from the current connection. Seeing a reply clears its marker. You can stop a run here only if TailAgent can verify that this instance started it. Reconnecting refreshes status without resending messages.

A standard installation uses one endpoint. For an existing Windows setup with a separate platform service on 10444, see [dual endpoints](devices.md).

## Device switching (experimental)

Use untagged personal devices on the same Tailscale account with private HTTPS on port 10443 allowed in both directions. Select **全部设备** for recent conversations across devices or choose a computer to open its workspace. Read and write access is automatic. Disabling a peer stops forwarding between these two relays. Direct browser access remains subject to Tailscale policy.

**[Ask a Mac to verify a change](collaboration.md)**. From the private Windows page, grant control and put the Mac under Web control. Return to a Windows project thread and use **Mac 验证模板** to draft a Safari check. If the model invokes the tool, review the commit and task before selecting **允许本次协作**. Expand **Mac 协作** in the original thread to read the report. [View a simulated result](assets/mac-verification.png).

## Desktop control mode

The desktop app runs queued tasks. A queue receipt confirms that the desktop received the request. Keep it open and check the original conversation if delivery is uncertain. See the [Windows guide](../WINDOWS.md) for deferred model changes, the task panel and other limitations.

### macOS desktop control

- Browse ordinary, unarchived threads for the active account. Pin changes use the desktop grouping. Avoid changing the same pin on both devices at once.
- Read Markdown, Mermaid diagrams and images. Scroll to hide navigation and the composer. Tap ordinary text to bring them back.
- The app polls saved history and queues messages. The desktop app controls execution. Updates can lag. Token-by-token streaming is not guaranteed.
- Foreground alerts check every eight seconds for the latest completed answer in each of the 24 most recently updated threads, looking back up to 12 turns and 24 hours. First use establishes a baseline. Read markers are specific to this browser. Optional notifications sync reply identifiers and read status with the host.
- Drafts stay in the browser. Request IDs are retained under `.local/submissions/` to prevent duplicates. Check the desktop conversation before retrying an uncertain submission.
- Use the desktop app for approvals, native question responses, stopping a run, steering an active turn and changing models. The model and reasoning effort shown on the phone are read-only.
- Quiet automation results (`DONT_NOTIFY`) are hidden from the timeline and reply alerts. `NOTIFY` results appear as cards. If the first page is empty, the app checks up to six earlier pages. You can keep loading older history manually.

## Updates and rollback

**Upgrading from MobiDesk Relay?** Back up the full installation, especially `.local/` and `.local/submissions/`. Keep the existing task names, LaunchAgent identifiers, environment variables, `.mobidesk-revision` and `.mobidesk-releases/`.

Older managers block GitHub redirects. Follow the [migration guide](updates.md) to update the manager in the installation root, including its fixed repository URL in `src/release-source.mjs`. Changing Git's `origin` or updating the web app or worker alone leaves the old manager pointing at the old repository. For a registered Windows login task, the guide uses `scripts/migrate-tailagent-source.ps1` from a separate trusted copy. For macOS or a manually started manager, follow the instructions for updating the source URL in place.

For managed updates, record the installed revision and enable the optional manager as described in [updates and rollback](updates.md). On the host's direct page, open **切换平台 → 系统更新**. The manager runs code from `keyboard3/tailagent` on GitHub's `main` branch locally. Enable it only if you trust the repository and its contributors. Dependency changes require manual upgrades. A full restart clears device grants. On Windows, TailAgent attempts to restore Web control after verifying the host, account and Desktop state. Check control before sending. Rollback restores software only.

For a registered Windows login task, run `.\scripts\restart-windows-manager.ps1 -EnsureRunning` from the installation root to check or recover the service. Use `.\scripts\restart-windows-manager.ps1` for a planned restart. If the result is `PENDING`, check status before retrying. See [Windows supervisor instructions](../WINDOWS.md#windows-管理器与系统更新).

## macOS shared startup and phone access

The Mac workspace requires Desktop and Relay to share the bundled App Server. Writes pause when the connection or writer lock cannot be verified. With an existing shared connection, run `npm start`. Manual Relay startup leaves Desktop running. Re-enable notifications for the current account if your previous subscription was machine-only.

On a local or verified same-account direct connection, create shared chats from the sidebar. While a chat is idle, select the model below the composer to change the model, reasoning effort, sandbox or approval policy. Unchanged settings follow Desktop. Full access requires explicit confirmation. Review commands, file changes and turn-scoped permissions in the browser. Handle secret inputs and incomplete requests in Desktop.

### First shared connection and login startup

For phone access, [set the HTTPS hostname](#configure-phone-access) when installing. After building, run `npm run shared:install` as the current user from a stable installation directory. At the next graphical login, the official server and Relay start first. **If ChatGPT.app is running independently, the launcher waits for idle tasks, requests a normal quit of the entire app and reopens it with the shared connection. Other windows may close.** An existing verified connection is reused. Set `MOBILE_TAILNET_HOST` and `MOBILE_RELAY_PORT` during installation as needed. The default port is 4327. Match your existing proxy port. The installer leaves Tailscale routes untouched.

- For a fresh installation with no existing jobs loaded, stop any manual Relay and run `npm run shared:start` to run this startup sequence immediately.
- `npm run shared:status` reports installation and live connection separately. Look for `shared`. Logs and backups live in `~/Library/Application Support/TailAgent/shared/`.
- Reinstall after moving the checkout or changing Node paths. Run `npm run shared:uninstall` to restore prior login jobs. Installation and removal leave running sessions alone and take effect on logout and login. Keep the directory until logout.

### Configure phone access

First restrict private access and check the port as described in the [quick start](../README.md#quick-start). For phone access, install the Tailscale CLI and `jq` and make sure you can configure [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve). For manual startup, use the command below. For login startup, replace `npm start` with `npm run shared:install` and follow the startup steps above. Run only one Relay.

```sh
MOBILE_TAILNET_HOST="$(tailscale status --json | jq -r '.Self.DNSName | rtrimstr(".")'):10443" npm start
```

In a second terminal, run the following commands if 10443 is free. If a dedicated HTTPS root route already points to `http://127.0.0.1:4327` on that port, just check its status.

```sh
tailscale serve --bg --https=10443 http://127.0.0.1:4327
tailscale serve status
```

On Mac, the route persists after the web app exits. Run `tailscale serve --https=10443 off` to remove that route and stop the web process separately.

## Mobile apps

| On your phone | How to get started |
| --- | --- |
| Browser | [Open the private URL](#connection-checks). No mobile build required. |
| Home Screen web app (PWA) | Add the page to your Home Screen from the browser. [Web notifications](#windows-and-mac-notifications) are optional. |
| iPhone · iOS 16.2+ | [Build and run in Xcode on a Mac](../mobile/README.md#ios). A Mac Relay also supports [Codex alerts and Live Activities](../mobile/README.md#ios-notifications). |
| Android 8.0+ | [Build a debug APK](../mobile/README.md#android) with Android Studio or Gradle. The WebView app has no native push support. |

Both apps load the same private page from Relay. **`npm run build` builds the web UI only.** Deploy web changes on the host. Rebuild the app when its native code changes. See the [mobile guide](../mobile/README.md) for signing, installation, first connection and troubleshooting.

## Optional macOS LaunchAgent

This older web-only login job cannot establish a shared connection. Use it only if you already have one and do not use the shared login job.

For an unmanaged installation, stop the manually started server after building. Copy the [example](local.tailagent.web.plist.example) to `~/Library/LaunchAgents/local.tailagent.web.plist`. Replace the two placeholders with the absolute Node executable path (`node -p process.execPath`) and the project directory (`pwd`). Update the Node path if you remove that runtime.

The example is loopback-only. For private remote access, first complete the [Tailscale setup](#configure-phone-access). Add an `EnvironmentVariables` dictionary with the same literal `MOBILE_TAILNET_HOST` value used for manual startup. Shell substitutions do not run inside a plist.

```sh
plutil -lint ~/Library/LaunchAgents/local.tailagent.web.plist
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/local.tailagent.web.plist
launchctl print "gui/$(id -u)/local.tailagent.web"
```

This starts the service at login and restarts it after exit. To stop it for maintenance, run `launchctl bootout "gui/$(id -u)/local.tailagent.web"`. Move the plist out of LaunchAgents to disable automatic startup at future logins.
