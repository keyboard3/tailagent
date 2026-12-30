# Access TailAgent across devices

[Project home](../README.en.md) · [简体中文](network.zh-CN.md)

Start a task on your computer and answer questions from your phone while you're out. Use the same HTTPS address from **连接手机** on home Wi-Fi and cellular data. A network change may interrupt the connection briefly. Reopen the same thread once it reconnects.

## Set up the host

1. Install the official Tailscale client on the Windows PC or Mac running your assistant. Sign in and follow the [quick start](../README.en.md#quick-start) to configure MagicDNS, HTTPS and Tailscale Serve. Keep the host awake and online with TailAgent and Tailscale running.
2. TailAgent has no separate login. Restrict access to TCP 10443 on the host to your trusted devices in Tailscale first. Keep public ports closed and Funnel off. Check the full URL under **切换平台 → 连接手机**, for example `https://studio.example-tailnet.ts.net:10443/`. Replace the sample hostname and IP throughout this guide.
3. If you also use a proxy, apply it only to apps that need it where possible. For a system proxy, add the full hostname to its bypass list. With a TUN interface, check routing and DNS separately so the official Tailscale client handles private traffic. Other computers can join the same tailnet and open the URL in a browser.

## Choose a mobile setup

- **Private access only** — Use the official Tailscale app on Android, iPhone or iPad. Sign in with the same account. Open the URL in your browser, add it to your Home Screen or scan the QR code in the TailAgent app.
- **Android with an everyday proxy** — Use a [FlClash release](https://github.com/concord-net/FlClash/releases) with built-in Tailscale to handle both private and regular proxy traffic.
- **iPhone or iPad with a proxy** — [FlClash](https://github.com/concord-net/FlClash) does not list iOS as a supported platform. Use official Tailscale with app-specific proxy settings or a single client that explicitly supports a Tailscale outbound and private DNS. Check your build first. Phones generally allow only one active system VPN. See [Tailscale VPN compatibility](https://tailscale.com/docs/reference/faq/other-vpns).

## Android with built-in Tailscale in FlClash

1. Keep your subscription, proxy groups and rules. Disconnect the standalone Tailscale VPN on the phone. Start FlClash in rule mode and make sure its VPN covers your browser and the TailAgent app.
2. Open **Tailscale** settings, enable Tailscale and use browser sign-in with the same personal account as the host. Check that the host appears in the device list. The embedded client may have a different device identity from the official app. Verify that identity before granting the new device access.
3. Add these local rules above any matching direct, proxy or catch-all rules. Use the hostname from the connection panel without the scheme or port, and the host's Tailscale IPv4 from the device list. A local override keeps subscription refreshes from overwriting your edits.

```yaml
rules:
  - DOMAIN,studio.example-tailnet.ts.net,TAILSCALE
  - IP-CIDR,100.101.102.103/32,TAILSCALE,no-resolve
```

If you already have a `rules:` section, insert only the list items. The first matches the hostname and the second covers connections already resolved to the host IP. Other traffic follows your existing rules. Repeat for each host. Leave inbound ports and exit nodes unset on the phone. The upstream proxy setting controls how Tailscale itself connects. Your regular rules still select the proxy for everyday traffic.

### If the built-in option is missing

Use this alternative only if the core supports [Mihomo's Tailscale outbound](https://wiki.metacubex.one/config/proxies/tailscale/) and the app allows custom configuration. Choose one method. Merge this entry into `proxies:` and replace `TAILSCALE` in both rules above with `TailAgent-Private`.

```yaml
proxies:
  - name: TailAgent-Private
    type: tailscale
    hostname: tailagent-phone
```

The first matching request triggers the connection. Open the interactive sign-in link from the local log, authorize the device and retry. Keep the link private. Never upload configurations containing keys or store keys in a subscription. If the proxy type is unsupported, restore the previous configuration and use a build with the built-in option or official Tailscale.

## Check the connection

- **Routing** — Open a thread using the full HTTPS hostname and check the outbound in FlClash's connection log. Verify that a site you normally proxy still uses its usual policy. Turn off Wi-Fi and reopen the same address on cellular data. Check that you can see the same thread.
- **DNS failure** — Routing rules alone do not provide DNS. Check the host's MagicDNS name and which resolver handles the request. If private names fail and the client supports local hosts entries, map the full hostname to the host's Tailscale IPv4. Keep using the hostname in the browser and leave certificate checks enabled.
- **Connected but unreachable** — Check access for the new device, host wake status and the Serve route. To isolate the cause, stop FlClash before testing the same URL with official Tailscale. See [connection checks](guide.md#connection-checks).
