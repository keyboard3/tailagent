# 跨设备访问 TailAgent

[返回首页](../README.md) · [English](network.md)

在电脑上启动任务，出门后用手机查看进度、回答问题。无论手机连的是家里的 Wi-Fi 还是蜂窝网络，都用电脑「连接手机」面板给出的同一个 HTTPS 地址。换网络时连接可能短暂中断，恢复后重新打开原会话即可。

## 先让电脑可达

1. 在运行助手的 Windows 电脑或 Mac 上安装并登录官方 Tailscale，按[快速开始](../README.md#快速开始)配置 MagicDNS、HTTPS 和 Tailscale Serve。保持电脑联网、唤醒，TailAgent 和 Tailscale 持续运行。
2. TailAgent 没有独立登录。先在 Tailscale 中将主机 TCP 10443 的访问权限限制到自己的可信设备。不要开放公网端口或启用 Funnel。在电脑「切换平台 → 连接手机」中核对完整地址，例如 `https://studio.example-tailnet.ts.net:10443/`。下文的域名和 IP 都是示例。
3. 电脑还需要日常代理时，优先让代理只接管需要它的应用。使用系统代理时，将主机完整域名加入绕过列表。若使用 TUN，另查路由和 DNS，确保私网流量由官方 Tailscale 接管。其他电脑也可登录同一私网，用浏览器打开该地址。

## 手机怎么选

- **只需要访问私网**：Android、iPhone 和 iPad 都可使用官方 Tailscale。用同一账号登录后，在浏览器打开上面的地址，可添加到主屏幕或用 TailAgent 客户端扫码。
- **Android 日常还用代理**：推荐用带内置 Tailscale 的 [FlClash](https://github.com/concord-net/FlClash/releases)。让同一个客户端处理私网和日常代理分流。
- **iPhone / iPad 还需要代理**：[FlClash 发布平台](https://github.com/concord-net/FlClash)不含 iOS。可用官方 Tailscale 配合应用自身的代理设置，或选明确支持 Tailscale 出站和私网域名解析的单一客户端。先确认具体版本支持。手机通常只能同时运行一个系统 VPN，见 [Tailscale 的共存限制](https://tailscale.com/docs/reference/faq/other-vpns)。

## Android：在 FlClash 中接入 Tailscale

1. 保留现有订阅、代理组和分流规则。断开手机上单独运行的 Tailscale VPN，启动 FlClash，切到规则模式。确认浏览器和 TailAgent 在 VPN 接管范围内。
2. 打开 FlClash 的 **Tailscale** 设置，选择 **启用 Tailscale**，使用浏览器登录电脑所在的个人账号。检查设备列表里能看到目标电脑。内置节点与官方 App 的节点身份可能不同，请核对并仅授权这台新设备。
3. 在本地附加规则中，把下面两条放到可能提前匹配的直连、代理和兜底规则之前。将域名替换为面板里的主机名（不含协议和端口），IP 换成主机在 Tailscale 设备列表里的 IPv4。用本地覆写可避免订阅更新覆盖修改。

```yaml
rules:
  - DOMAIN,studio.example-tailnet.ts.net,TAILSCALE
  - IP-CIDR,100.101.102.103/32,TAILSCALE,no-resolve
```

已有 `rules:` 时只插入列表项。第一条匹配主机名，第二条匹配已经解析成主机地址的连接。其他流量仍按原规则走。访问多台电脑时逐台添加。手机无需开放入站端口，也无需选出口节点。「前置代理」影响 Tailscale 自身如何联网，日常代理节点继续由原规则选择。

### 没有内置入口时

仅在内核明确支持 [Mihomo 的 Tailscale 出站](https://wiki.metacubex.one/config/proxies/tailscale/)且客户端允许自定义配置时，才使用以下替代方案。与上面的内置方案二选一。合并到现有 `proxies:`，并把上面两条规则中的 `TAILSCALE` 改成 `TailAgent-Private`。

```yaml
proxies:
  - name: TailAgent-Private
    type: tailscale
    hostname: tailagent-phone
```

首次访问匹配的地址会触发连接。在本机日志中打开交互登录链接，完成授权后重试。请勿分享登录链接、上传含密钥的配置或把密钥写进订阅。若报不支持的代理类型，恢复原配置，改用支持内置入口的版本或官方 Tailscale。

## 验证与排查

- **验证分流**：用完整 HTTPS 域名打开会话，检查 FlClash 连接记录中的出站。再打开平时使用代理的网站，确认命中原策略。关闭 Wi-Fi，改用蜂窝网络重新打开同一地址，检查能否看到同一会话。
- **域名解析失败**：分流规则本身不提供 DNS。检查电脑的 MagicDNS 名称与客户端 DNS 接管。若客户端无法解析私网域名，可在支持本地 hosts 映射的客户端把该完整域名映射到主机的 Tailscale IPv4。浏览器仍用原域名访问，保留证书校验。
- **已连接但打不开**：检查新节点授权、主机唤醒状态和 Serve 路由。若需隔离问题，先停用 FlClash，再用官方 Tailscale 测试同一地址。参见[连接排查](guide.zh-CN.md#连接排查)。
