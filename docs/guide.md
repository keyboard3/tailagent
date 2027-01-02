# TailAgent user guide

[Back to the README](../README.en.md) · [简体中文](guide.zh-CN.md)

[Connection checks](#connection-checks) · [Shared workspace](#codex-shared-workspace) · [Inbox](#respond-to-requests) · [Review](#review-results) · [Notifications](#windows-and-mac-notifications) · [Assistants](#local-assistants-experimental) · [Attachments](#images-and-documents) · [Updates](#updates-and-rollback)

## Connection checks

Follow the [quick start](../README.en.md#quick-start) to start the server, then open **切换平台 → 连接手机** on the host. [See the connection panel](assets/connect.png).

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

On Windows and Mac, Desktop and Relay connect to the same App Server. Follow the [quick start](../README.en.md#quick-start) for your host. Once connected, open or create a thread locally or over a verified same-account direct connection. Continue in Desktop without handing the thread back. If the connection drops or a write is uncertain, check the thread in Desktop before resending.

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

The inbox covers accessible threads. Codex under web control reports requests from the current turn. Desktop coverage depends on the runtime status the host reports. Quick Switch distinguishes questions, approvals and combined waits when the Hermes desktop gateway identifies them. Open Hermes to respond. Older gateways may only report a generic wait. ACP connections do not infer pending requests. The panel flags offline authorized hosts and unavailable status feeds. Opening the inbox never grants control or approves requests.

### Suggestions and questions

Quick replies appear beside the corresponding suggestion. Text in Markdown tables does not produce buttons. **Tapping a suggestion sends it immediately**, including instructions to commit, push or deploy. For multiple questions, the last choice submits all answers. Use **提交回答** for typed answers. These actions preserve your draft. Tool approvals are separate.

## Review results

Under Codex web control, select **完成后验收** when creating a thread or sending a new turn. Once the turn finishes successfully with a visible final reply, open **待验收** in the inbox. Reading, reloading or changing devices leaves the decision pending. Failed or interrupted turns and turns without a visible final reply cannot be accepted.

The review card links to the final reply, previews edits recorded by Codex and shows up to 12 recent test, build, type check or lint results. It uses recorded command status and exit codes. Edits outside the recorded changes and compound commands may be missing. Select **确认完成** to accept or **退回修改** to send feedback to the original thread. The revised turn will also need review. Feedback drafts stay separate from ordinary drafts. If the acknowledgement is missing, check the thread before trying again.

Only the latest turn can be reviewed. Finish the review before starting another task, or use **退回修改** to keep tracking it. The host stores decisions by account, thread and turn. Read-only devices cannot act on reviews. Desktop control and other assistants are not yet supported.

[See the review card](assets/phone-review.png)

## Windows and Mac notifications

**Hermes** notifications have a separate switch on the main site. Connect directly to the desktop gateway with the same account over HTTPS. Open **设置与账号 → 通知 → 开启通知** in Hermes. On mobile, launch from the home screen if required. Disabling Hermes notifications leaves Codex subscriptions alone.

The lock screen shows only a generic alert for new requests, completions or failures from attached conversations. Opening it rechecks the connection and conversation. Re-enable after disconnecting, restarting the service or pairing again. Delivery is best effort, with no backfill or retries.

**Codex** notifications are off by default. Connect directly to the host over HTTPS and install the app on your phone’s home screen. In desktop mode, enable notifications in **本地设置** (local settings). Under web control, open **设置与账号 → 账号与用量** (account and usage) in the sidebar and enable inbox alerts. Allow the OS prompt. Enable each mode separately. After an account change or a Windows service restart, enable notifications again if prompted. Turning them off unsubscribes this device from the site.

- On iOS 16.4 or later, use the installed Home Screen app and enable badges. Android launchers generally show a notification dot rather than a number. Dismissing the system notification may remove that dot independently of the in-app unread list.
- The subscribed host checks about every ten seconds. Web control deduplicates requests by their current-turn request ID. Desktop mode keeps reply alerts and sends one reminder per thread and type of uninterrupted wait. A new wait can trigger another reminder after the previous one clears. Requests that start and end between polls may be missed.
- Web Push shows the Codex conversation name and up to 140 characters of a reply or question on new and existing subscriptions. Anyone who can see the lock screen may read them. Approval alerts describe the request type. Open the inbox to review the action. Use the menu beside the switch to send a test notification.
- Keep the host running and online. Opening a notification requires private network access. The provider sees the delivery address, timing and VAPID contact. Set `MOBILE_PUSH_SUBJECT` to an HTTPS or mailto address to override the default project issues URL. Keep `.local/push/` private. It stores signing keys, subscriptions and deduplication state. Windows encrypts the file with current-user DPAPI. Mac uses private file permissions.

Push is experimental. If the host is unreachable during unsubscribe, the record may remain until expiry or a later 404 or 410 response. Registration failed in an earlier Android Edge test. The in-app inbox remains available without notifications.

## Mobile reading

Scroll to hide the header and composer. Tap a quiet spot in the text to bring them back. A line on the left marks replies, and one on the right marks your messages.

Tap **复制 Markdown** below a reply to preserve its formatting, or copy an individual code block. Under Codex Web control, use **复制会话为 Markdown** in the header to preview the conversation. A direct connection tries to retrieve all saved dialogue. Through another host or after a failed fetch, only loaded messages are available. Attachments appear by name only.

## Images and documents

Open the target computer’s page directly and use **＋** or paste to attach images and documents. Send up to six attachments per message, up to 8 MiB per image, 16 MiB per document and 20 MiB total. Re-select pending files after reloading or switching platforms.

TailAgent uses native image input when available. Documents such as PDFs and Word files, and images on connections without native image input, are saved in the target computer’s private `.local/uploads/` directory. The platform receives their absolute paths in the conversation. Reading them depends on the agent’s tools and permissions. Files may remain on disk after submission or when the outcome is uncertain. Check the original conversation before retrying.

On a direct Hermes connection, each attachment shows whether it used native image input or a local path. The desktop gateway reports acceptance. ACP reports only the attempted method. Neither confirms the model read the file. If ACP later reports a failed or uncertain send, you can restore the latest attempt into an empty draft. Check the original conversation before retrying.

You can enlarge recent images and save files on the sending page. Reloading clears this page cache. Connect directly to the same host and Hermes desktop gateway with the same Tailscale account to reopen or save an image from its message. The host keeps copies of new images sent through TailAgent after the gateway confirms acceptance. This feature excludes documents, ACP and connections through another host.

Viewing a copy requires a complete turn receipt and a matching user message. Merged or rewritten messages, missing native image references or changes in access can prevent viewing. TailAgent never fetches images from paths in old messages. If saving a copy fails, you do not need to resend an accepted message.

Use **设置与账号 → 高级设置 → 管理图片副本** in the Hermes sidebar to select batches by time, count and size, then confirm deletion. The host stores private copies in `.local/hermes-images/` with limits of 1 GiB and 10,000 files including metadata. External deletion or archiving does not automatically remove copies. Removing copies leaves Hermes messages, files on the sending page and original uploads intact.

In the Codex web workspace, local and verified same-account browsers can enlarge verified uploads and assistant pictures. Browsers connected through another host cannot retrieve these images.

To share an assistant screenshot, save it directly in the host installation’s `.local/previews/<thread UUID>/` and reference its absolute path in a Markdown link or image. Wrap paths containing spaces in angle brackets. PNG, JPEG, GIF and WebP files up to 8 MiB are supported. Other local links in Web control mode retain the copy-path action. This preview feature never imports them automatically.

## Local assistants (experimental)

Open the sidebar and select the current platform to see available assistants. Direct pages connect to detected agents and list conversations automatically. Discovery never starts a conversation or sends a prompt. A view change keeps running tasks alive. Codex handoff controls stay independent. Each assistant uses its local settings and billing. New chats use separate private working folders. Drafts and reading positions are scoped per platform and session.

The **全部会话** overview uses cached lists. Loopback and verified same-account Tailscale browsers share connections. Connections started offline stay local. Once online, disconnect and refresh the platform to share it.

Connect directly to the execution host and open **选择工作目录** in Hermes or **选择项目** in DeepSeek Harness. Add an existing folder and start a new conversation there. Selections expire after 30 minutes of inactivity. **新建会话** uses the default directory. Existing conversations keep their original directories. Browsers connected through another host retain their original Codex scope and cannot manage third-party directories.

The Hermes desktop gateway shows **工作目录已确认** after verifying the local working directory. Over ACP, check the actual directory in Hermes after TailAgent requests it.

Choose a model below the composer. During a run, **下轮预选** queues your selection for the next send. If Hermes reports a different setting, TailAgent keeps your draft and stops before sending. Select **重新核对** to check the session again. If no alternative is available, select the question mark next to the model for details. If prompted, sign in again in Hermes on the computer and reopen the session.

Open **设置与账号 → 模型与供应商** at the bottom of the sidebar. You can also enter from the current assistant in agent management or from the model menu.

Connect directly over HTTPS to the Hermes host with the same account. For supported desktop gateway providers, select **添加密钥** or **管理**. Check the host and profile, then enter the API key. Hermes may rotate shared credentials. Avoid concurrent edits. TailAgent neither stores a separate copy nor displays existing secrets.

Each provider list permits one save and expires after five minutes. Select **刷新后管理** to refresh it and check the provider again before editing another key. Saving does not verify access, check credit or switch the current model. If the result is unknown, check Hermes before retrying. Follow the host instructions for subscriptions, managed installs, ACP, proxies or unsupported providers.

For an open, non-channel session on a direct Hermes desktop gateway connection, choose **设置与账号 → 账号与用量 → 查询额度**. Hermes may contact the provider for this session’s current or next turn and query Nous. Missing data does not imply a zero balance. This does not validate a newly entered key.

Use **查看子任务** in the Hermes conversation header to inspect and refresh up to 32 attributed child tasks. An empty list does not establish completion. This view provides no controls to stop or reassign work.

Optionally, open **切换平台 → 智能体管理 → 协作基座** on the main site. Choose **核对 Hermes 配置**, check the host and profile, then set the default for this browser and host. Only the local Hermes desktop gateway currently qualifies. After switching profiles in Hermes, verify again and choose **替换默认基座**. Choose **清除默认** to resume manual handoffs. Switching assistants or changing the default sends nothing. Earlier tasks remain linked to their original destination.

On the main site, connect directly to Codex and the Hermes desktop gateway on the same computer. In a writable Codex conversation, select text within a message and choose **交给 Hermes**. With no selection, the preview contains the entire message. Check the host, profile and editable text, especially on phones where the browser may clear the selection. Rewrite text containing `@` or starting with `/` or `!` to avoid native references or commands.

Confirmation sends only the reviewed text to a new Hermes session using its default directory and permissions. Attachments, other messages and Codex permissions stay behind. Results stay in Hermes until you share them yourself.

Open the handoff count below a message to see the time, profile, input method and receipt status. **已受理** means Hermes accepted the task. Choose **查看进度** to inspect the original target session. If opening fails, **重新打开** retries navigation only. If the receipt is uncertain, check Hermes before sending again.

After opening Hermes from a handoff record, choose **返回 Codex 原消息** at the end of the conversation. TailAgent briefly highlights the source without sending the result to Codex. It can load up to three earlier pages. Choose **继续查找原消息** for older pages or retry a failed lookup. If switching is blocked, check for unsaved drafts or attachments. Older records without a message ID return to the conversation only. This shortcut is specific to the current visit and connection. After a reload, reopen the handoff from its record.

This browser keeps up to 40 records per source conversation without storing the task text in the records. **其他交接记录** at the end of the conversation includes older records and those whose source message is hidden or unloaded. If saving fails before dispatch, the task stays unsent until you explicitly choose **仍然发送**. The temporary record lasts only for this page. If saving the final receipt fails after dispatch, reloading may leave only the pending status.

**账号与用量** shows available model, provider and usage fields. Context usage and session tokens are distinct from account balances. Third-party billing and account switching are unavailable.

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/acp-app/README.md) groups sessions by project and shows six per group by default. Native ACP replay takes priority. When ACP only supports resuming, TailAgent can preview titles, timestamps and visible dialogue from local v3/v4 logs. Both the session ID and working directory must match the current ACP listing. A successful preview defers resuming the session until you send a message.
- Compressed history requires built-in Node.js Zstandard decompression. Previews keep up to 400 recent messages and 800,000 UTF-16 code units, excluding reasoning and raw tool records. On Node.js 20 or with oversized or unverifiable logs, only resume may be available. Titles for large logs may update after opening.
- [Hermes](https://hermesagent.com/docs/developer-guide/programmatic-integration) shows the current connection under **设置与账号 → 高级设置**. The desktop gateway supports earlier messages and expandable tool summaries. Your chat draft stays in place while you handle pending requests. ACP may show less history or fewer pending requests. If a prompt directs you back to Hermes, check it there. Dismissing a card does not confirm an answer.
  In the Hermes session list, search loaded titles and projects. Select **更多会话** to expand the search. When reconnecting directly to the desktop gateway, TailAgent checks up to three additional pages for the same session ID. When reopening a session, it can load up to three pages of earlier messages to verify your reading position. If history has changed or is incomplete, follow the prompt to find your place manually.
  On a direct Hermes desktop gateway connection, **补充** appears when TailAgent can verify that a task submitted through this connection is executing. Enter text, tap **补充**, then confirm. Hermes may redirect work, pause an automatic goal and withdraw its scheduled wake-ups, or handle the text in a later turn of the same task. Acknowledgement confirms receipt only. During a voice chat, a standalone stop phrase may end the voice chat without reaching the task. Supplements exclude attachments and next-turn model selections. If delivery is uncertain, check Hermes before selecting **已核对**. This does not resend the text.
  In a direct Hermes desktop gateway session, select one option or enter a free-form answer and press **提交回答**. Leaving the page does not skip the question. Check Hermes if delivery is uncertain. Handle multiple selections, batches and approvals in Hermes.
  On a phone authorized for the Mac’s remote workspace, **前往 Hermes 处理** opens the native session under the default profile in Chrome on the virtual display and takes you to TailRemote. **打开 Hermes** opens the app when only the instance is known. Otherwise use the remote workspace to find the window. Sign in to Hermes in Chrome and check the session and request before acting. Returning refreshes the status and leaves the window open on the Mac.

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

First restrict private access and check the port as described in the [quick start](../README.en.md#quick-start). For phone access, install the Tailscale CLI and `jq` and make sure you can configure [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve). For manual startup, use the command below. For login startup, replace `npm start` with `npm run shared:install` and follow the startup steps above. Run only one Relay.

```sh
MOBILE_TAILNET_HOST="$(tailscale status --json | jq -r '.Self.DNSName | rtrimstr(".")'):10443" npm start
```

In a second terminal, run the following commands if 10443 is free. If a dedicated HTTPS root route already points to `http://127.0.0.1:4327` on that port, just check its status.

```sh
tailscale serve --bg --https=10443 http://127.0.0.1:4327
tailscale serve status
```

On Mac, the route persists after the web app exits. Run `tailscale serve --https=10443 off` to remove that route and stop the web process separately.

## Optional TailRemote desktop access

For adaptive landscape on Windows, start TailAgent with Tailscale access on Windows 10/11 x64 with Node.js 20.19 or later. Sign in to Tailscale and enable MagicDNS and HTTPS. Close remote viewers, then run `node windows/install-landscape.mjs` as administrator under the same desktop account from the TailRemote fork's `landscape` checkout. The script installs the upstream 2.6.1 host on a fresh machine and replaces its web viewer assets. `--check` runs an isolated build and staging test. [Fork installation instructions at `2ec1226`](https://github.com/keyboard3/tailremote/blob/2ec1226/README.md#landscape-viewer-development-fork)

From a second touch device on the tailnet, open **自适应横屏** in TailAgent and check the display after the first frame. Temporary resolution changes require one viewer on the physical primary display and use supported resolutions. Disconnect the last viewer and check that the original resolution returns after three seconds of idle time. Choose **横屏打开桌面** for rotation alone. See the [Windows installation and verification steps](../WINDOWS.md#optional-tailremote-desktop-access) for details.

On Mac, `bash macos/install.sh --debug` builds a separate **TailRemote Landscape** app under `~/Applications` with its own settings and permissions. The Mac app can temporarily change resolution or mirror a portrait display and fit windows. [Mac development installation and display permissions](https://github.com/keyboard3/tailremote/blob/2ec1226/README.md#macos-development-install)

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
