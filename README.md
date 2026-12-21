# MobiDesk Relay

[简体中文](README.zh-CN.md) · [Demo](docs/assets/demo.gif) · [MIT](LICENSE)

Continue an existing Codex conversation from your phone while your Mac stays at home. Browse projects and pinned threads, read a finished answer, and send a follow-up with photos or files. The web app runs on your Mac and works with the desktop app's usual startup mode.

This is an unofficial, self-hosted beta for one trusted user. The interface is currently in Simplified Chinese. This project is independent of OpenAI.

> [!WARNING]
> **There is no app login.** Anyone who can reach the service may be able to read conversations and images, upload files, change pins and submit instructions to Codex on your Mac. Use a trusted personal Mac. Restrict network access to your own devices before enabling remote access. Never expose this service to the public internet or a shared LAN.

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

## What to expect

- Browse ordinary, unarchived threads for the active account. Pin changes use the desktop grouping. Avoid changing the same pin on both devices at once.
- Read Markdown, Mermaid diagrams and images. Scroll to hide navigation and the composer. Tap ordinary text to bring them back.
- The app polls saved history and queues messages. The desktop app controls execution. Updates can lag. Token-by-token streaming is not guaranteed.
- Foreground alerts check every eight seconds for the latest completed answer in each of the 24 most recently updated threads, looking back up to 12 turns and 24 hours. First use establishes a baseline. Read markers stay in this browser. There is no background push.
- Send up to six attachments totaling 20 MiB per message. Each image is limited to 8 MiB and each other file to 16 MiB. Uploaded files may remain under `.local/uploads/`. Request IDs are retained under `.local/submissions/` to prevent duplicates. Drafts stay in the browser. Protect these locations. Check the desktop conversation before retrying an uncertain submission.
- Use the desktop app for approvals, native question responses, stopping a run, steering an active turn and changing models. The model and reasoning effort shown on the phone are read-only.

## Development

Run `npm test` for fixture-based tests. After building, install Google Chrome and run the isolated mobile checks.

```sh
npm run test:mobile
npm run test:replies
npm run test:media
npm run test:upload
```

`npm run test:live` inspects the real local desktop and daemon connections. Remove private hostnames, paths, identifiers, screenshots and conversation content before filing a public issue.
