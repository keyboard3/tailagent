# TailAgent testing and verification

[README](../README.md) · [Live checks (Chinese)](live-acceptance.md) · [简体中文](verification.zh-CN.md)

## Local tests

On Windows, run `npm.cmd run test:windows` from the project root. It uses fixtures and does not send messages to real threads. The full `npm test` suite includes tests that depend on macOS or POSIX behavior. See the [Windows guide](../WINDOWS.md).

After building and installing Google Chrome, run these isolated checks.

```sh
npm run test:mobile
npm run test:replies
npm run test:push
npm run test:media
npm run test:upload
```

Use `npm.cmd run doctor` on Windows for the local desktop check. On macOS, `npm run test:live` checks the desktop and daemon. Remove private hostnames, paths, identifiers, screenshots and conversation content before filing a public issue.

## Verification on 2026-12-28

These historical checks at `0b64fe2` predate the Windows shared workspace. Both Windows endpoints matched an independent build. Nine browser regression suites passed. The Mac service worker matched that build, but its entry JavaScript and CSS differed. Run `node scripts/check-live-build.mjs dist` on each computer to compare the running web app with its expected build. See the [results and Mac checks](live-acceptance.md#安装进度).

### R1 · Unified inbox

R1 checks cover [request state](../test/owner-inbox.test.mjs), [device permissions](../test/owner-devices.test.mjs) and the [mobile flow](../test/device-roundtrip.mjs). Edge at 360 × 780 with touch input passed simultaneous requests on simulated Windows and Mac hosts, resolution, disconnection and recovery. [View the screenshot](assets/inbox.png). A live two-computer trial is still pending.

### R2 · Answers and approvals

R2 [mobile tests](../test/inbox-actions-smoke.mjs) cover answers, approvals, declines, permission changes, replaced requests and reloading after a lost acknowledgement. The [two-host simulation](../test/device-roundtrip.mjs) verifies that requests open on the correct host even when thread IDs match and that both drafts survive switching.

### R3 · Notifications

R3 tests cover [subscription and opening alerts](../test/inbox-push-smoke.mjs), [deduplication and retries](../test/push-inbox.test.mjs) and [notification privacy](../test/notification-worker.test.mjs). For the live trial, connect to each host directly, lock the phone, trigger a question and an approval, and wait at least two polling cycles. Check for one alert per request with no sensitive content. Open old alerts after resolution or revocation, then disable push and verify the inbox still works.

### R4 · Task review

R4 [server tests](../test/owner-review.test.mjs) cover restarts, account isolation, stale actions and lost receipts. [Evidence tests](../test/review-evidence.test.mjs) check visibility and result classification. The [mobile flow](../test/review-smoke.mjs) covers reading, reloading, acceptance, revisions and draft retention. [View the review card](assets/review.png).

### R5 · First connection

R5 passed an offline install from the lockfile, a build and 16 focused tests in an isolated Windows directory. Tests cover the [host environment](../test/connect-environment.test.mjs), [Serve routes](../test/connect-tailnet.test.mjs), [HTTPS response](../test/first-connection.test.mjs) and [QR encoding](../test/connect-qr.test.mjs). The [Edge mobile simulation](../test/connect-smoke.mjs) used a loopback fixture to check offline recovery, QR expiry, certificate failure and opening a first thread. [View the sample screen](assets/connect.png). Live verification still requires scanning from both Windows and Mac hosts and opening a thread on a physical phone.

### R6 · Cross-device verification

The R6 [round trip](../test/collaboration-roundtrip.test.mjs) uses two local HTTP listeners with simulated OS, Git and Codex behavior to test device access, one-time approval, read-only creation and reporting. [Failure cases](../test/collaboration.test.mjs) cover revision drift, lost receipts, expiry and partial replies. The [mobile UI test](../test/collaboration-smoke.mjs) covers drafts, approval and plain-text reports. Follow the [live checklist](collaboration.md#验收) to verify a real Safari issue on two computers.

At the time, candidates for later work included Claude Code support, browser and app window previews, and remote control with separate authorization.

## Reading space in an earlier build

These screenshots and the animation document an earlier layout. See the [README](../README.md) for the current interface.

| Standard · 78.0% reading height | Immersive · 100% reading height |
| :---: | :---: |
| <img src="assets/reading-normal.png" width="310" alt="With the header and composer visible, the story reaches its second section"> | <img src="assets/reading-immersive.png" width="310" alt="With controls hidden, the same view includes the third section of the story"> |

Same sample conversation, text size and starting point. In Edge touch emulation with a **390 × 820 CSS pixel** viewport and Web control on Windows, the reading area grew from 640 to 820 pixels. That’s **180 extra pixels, or about 28% more vertical room**. The percentages measure available conversation height divided by the visible app height. They include whitespace and exclude system bars, browser chrome and the soft keyboard. Results vary by device and screen state.

<p align="center">
  <img src="assets/threads.png" width="30%" alt="Project and pinned conversation list">
  <img src="assets/conversation.png" width="30%" alt="Markdown answer on a phone">
  <img src="assets/demo.gif" width="30%" alt="Opening a thread, drafting a reply and returning to the sidebar">
</p>

The screenshots and animation use fictional conversations and may show the earlier MobiDesk Relay name.

## Maintaining the roadmap

When an iteration starts, gets blocked or passes verification, update the date, status and next step in both versions of this document in the same change. Record blockers and link to test results or a release when verified. Iteration numbers give the delivery order. Release dates are still open.
